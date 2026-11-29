import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { FRAMEWORK, type Harness, type Level, type TrackerSettings, type WeekCapacity } from '@tracker/core';
import { newKey } from '../keys.ts';
import { DynamoStore } from '../store/dynamo.ts';
import { NotFound, VersionConflict, publicHarness, type Store } from '../store/store.ts';
import { TrackerService, UserError, type ItemPatch } from '../service.ts';
import { CognitoPeople, checkEmail, type People } from './users.ts';

/**
 * The web app's API. API Gateway has already checked the owner's Cognito token before this runs,
 * so every request here is the owner.
 *
 *   GET    /api/tracker                          everything the web app shows
 *   POST   /api/items                            { parentId, level, fields }
 *   PATCH  /api/items/{id}                       { fields, expectedVersion }
 *   DELETE /api/items/{id}                       { expectedVersion } -> deletes it and everything under it
 *   GET    /api/deleted                          deletions from the last 48 hours
 *   GET    /api/deleted/{id}                     one deletion with its items
 *   POST   /api/deleted/{id}/restore             puts it back
 *   POST   /api/items/{id}/dependencies          { dependsOnId }
 *   DELETE /api/items/{id}/dependencies/{dep}
 *   POST   /api/items/{id}/comments              { body }
 *   PUT    /api/settings                         tracker settings
 *   PUT    /api/weeks/{yyyy-mm-dd}               { sessions, note }
 *   POST   /api/harnesses                        { id, name, launch, context?, destination? } -> key, shown once
 *   POST   /api/harnesses/{id}/rotate            -> new key, shown once
 *   POST   /api/harnesses/{id}/revoke
 *   PUT    /api/sessions/{sessionId}/link        { url } -> sets or clears the link to the session's chat
 *   GET    /api/users                            everyone who can sign in
 *   POST   /api/users                            { email } -> invites them; Cognito emails a temporary password
 *   POST   /api/users/{email}/resend             sends the invite again
 */
type Res = APIGatewayProxyStructuredResultV2;
const json = (statusCode: number, body: unknown): Res => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

let defaultStore: Store | undefined;
let defaultPeople: People | undefined;

export function createHandler(getStore: () => Store, trackerId = process.env.TRACKER_ID ?? 'kmr', getPeople?: () => People) {
  return async (event: APIGatewayProxyEventV2): Promise<Res> => {
    const store = getStore();
    const method = event.requestContext.http.method;
    const parts = event.rawPath.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    let body: Record<string, unknown> = {};
    if (event.body) {
      try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); }
      catch { return json(400, { error: 'Body is not valid JSON.' }); }
    }
    const svc = new TrackerService(store, trackerId, 'simon');
    const people = () => { if (!getPeople) throw new Error('No user pool configured'); return getPeople(); };
    const route = `${method} /${parts.map((p, i) => (i % 2 === 1 && ['items', 'harnesses', 'weeks', 'dependencies', 'deleted', 'users', 'sessions'].includes(parts[i - 1]) ? ':id' : p)).join('/')}`;

    try {
      switch (route) {
        case 'GET /tracker': {
          const t = await store.loadTracker(trackerId);
          return json(200, { tracker: t, framework: { version: FRAMEWORK.version, guides: FRAMEWORK.guides.map(({ body: _b, ...g }) => g) } });
        }
        case 'POST /items':
          return json(201, await svc.createItem((body.parentId as string | null) ?? null, body.level as Level, body.fields as ItemPatch & { title: string }));
        case 'PATCH /items/:id':
          return json(200, await svc.updateItem(parts[1], body.fields as ItemPatch, body.expectedVersion as number | undefined));
        case 'DELETE /items/:id':
          return json(200, await svc.deleteItem(parts[1], body.expectedVersion as number | undefined));
        case 'GET /deleted':
          return json(200, await svc.listDeleted());
        case 'GET /deleted/:id':
          return json(200, await svc.getDeleted(parts[1]));
        case 'POST /deleted/:id/restore':
          return json(200, await svc.restoreDeleted(parts[1]));
        case 'POST /items/:id/dependencies':
          return json(200, await svc.addDependency(parts[1], body.dependsOnId as string));
        case 'DELETE /items/:id/dependencies/:id':
          return json(200, await svc.removeDependency(parts[1], parts[3]));
        case 'POST /items/:id/comments':
          return json(200, await svc.addComment(parts[1], String(body.body ?? '')));
        case 'PUT /settings': {
          const cur = await store.loadTracker(trackerId);
          const { weeks: _w, harnesses: _h, items: _i, ...settings } = cur;
          const next: TrackerSettings = { ...settings, ...(body as Partial<TrackerSettings>), id: trackerId };
          await store.putSettings(next);
          return json(200, next);
        }
        case 'PUT /weeks/:id': {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(parts[1])) throw new UserError('Week must be a date (the Monday).');
          const week: WeekCapacity = { week: parts[1], sessions: (body.sessions as WeekCapacity['sessions']) ?? {}, note: body.note as string | undefined };
          await store.putWeek(trackerId, week);
          return json(200, week);
        }
        case 'POST /harnesses': {
          const h = body as Partial<Harness>;
          if (!h.id || !/^[a-z0-9-]+$/.test(h.id) || !h.name || !h.launch) throw new UserError('A harness needs id (kebab-case), name and launch.');
          if ((await store.listHarnesses(trackerId)).some((x) => x.id === h.id)) throw new UserError(`Harness ${h.id} already exists.`);
          const k = newKey();
          const rec = { ...(h as Harness), trackerId, keyHash: k.keyHash, keyHint: k.keyHint, createdAt: new Date().toISOString().slice(0, 10) };
          await store.putHarness(rec);
          return json(201, { harness: publicHarness(rec), key: k.key });
        }
        case 'POST /harnesses/:id/rotate':
        case 'POST /harnesses/:id/revoke': {
          const cur = (await store.listHarnesses(trackerId)).find((x) => x.id === parts[1]);
          if (!cur) throw new NotFound(`No harness ${parts[1]}.`);
          if (parts[2] === 'revoke') {
            await store.putHarness({ ...cur, revokedAt: new Date().toISOString() });
            return json(200, { revoked: cur.id });
          }
          const k = newKey();
          await store.putHarness({ ...cur, keyHash: k.keyHash, keyHint: k.keyHint, revokedAt: undefined });
          return json(200, { harness: cur.id, key: k.key });
        }
        case 'PUT /sessions/:id/link':
          return json(200, await svc.linkSession(parts[1], body.url as string | undefined));
        case 'GET /users':
          return json(200, await people().list());
        case 'POST /users':
          return json(201, await people().invite(checkEmail(body.email)));
        case 'POST /users/:id/resend':
          return json(200, await people().resend(checkEmail(parts[1])));
        default:
          return json(404, { error: `No route ${method} ${event.rawPath}` });
      }
    } catch (e) {
      if (e instanceof UserError) return json(400, { error: e.message });
      if (e instanceof VersionConflict) return json(409, { error: e.message });
      if (e instanceof NotFound) return json(404, { error: e.message });
      console.error(e);
      return json(500, { error: 'Internal error' });
    }
  };
}

export const handler = createHandler(() => (defaultStore ??= DynamoStore.fromEnv()), undefined, () => (defaultPeople ??= CognitoPeople.fromEnv()));
