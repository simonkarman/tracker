import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { FRAMEWORK, HARNESS_APPS, appOf, claudeProjectId, type Harness, type HarnessApp, type HarnessKeyRecord, type HarnessRecord, type Level, type TrackerSettings, type WeekCapacity } from '@tracker/core';
import { randomBytes } from 'node:crypto';
import { newKey } from '../keys.ts';
import { DynamoStore } from '../store/dynamo.ts';
import { NotFound, VersionConflict, harnessOnly, type Store } from '../store/store.ts';
import { ensureMigrated } from '../migrate.ts';
import { TrackerService, UserError, type ItemPatch } from '../service.ts';
import { CognitoPeople, checkEmail, type People } from './users.ts';
import { S3Backups, checkName, restoreTracker, rowsOf, type Backups } from '../backup/backups.ts';

/**
 * The web app's API. API Gateway has already checked the person's Cognito id token before this runs;
 * changes are recorded under their email.
 *
 *   GET    /api/tracker                          everything the web app shows
 *   POST   /api/items                            { parentId, level, fields }
 *   PATCH  /api/items/{id}                       { fields, expectedVersion }
 *   DELETE /api/items/{id}                       { expectedVersion } -> deletes it and everything under it
 *   GET    /api/deleted                          deletions from the last 48 hours
 *   GET    /api/deleted/{id}                     one deletion with its items
 *   POST   /api/deleted/{id}/restore             puts it back
 *   DELETE /api/deleted/{id}                     forgets it for good
 *   GET    /api/backups                          backups in S3, newest first
 *   POST   /api/backups                          makes a backup now
 *   GET    /api/backups/{name}                   the backup as JSON (to download)
 *   DELETE /api/backups/{name}
 *   POST   /api/backups/{name}/restore           puts the tracker back as it was (after a safety backup)
 *   POST   /api/restore                          { file } -> the same, from a downloaded backup
 *   POST   /api/items/{id}/dependencies          { dependsOnId }
 *   DELETE /api/items/{id}/dependencies/{dep}
 *   POST   /api/items/{id}/comments              { body }
 *   DELETE /api/items/{id}/comments/{commentId}
 *   PUT    /api/settings                         tracker settings
 *   PUT    /api/weeks/{yyyy-mm-dd}               { sessions, note }
 *   PUT    /api/items/{id}/place                 { parentId, beforeId, expectedVersion? } -> moved: before that sibling, or last
 *   POST   /api/items/{id}/chat                  { url, harness?, sessionType? } -> the chat's link on its newest session, or a new one
 *   POST   /api/harnesses                        { preset: claude | codex, project?, context?, destination? } -> the harness
 *   PUT    /api/harnesses/{id}                   { name?, project?, context?, destination? }
 *   DELETE /api/harnesses/{id}                   the harness and its keys
 *   POST   /api/harnesses/{id}/keys              { user? } -> a new key for that person, shown once; their old key stops
 *   POST   /api/harnesses/{id}/keys/{keyId}/revoke
 *   DELETE /api/harnesses/{id}/keys/{keyId}      removes a revoked key from the list
 *   PUT    /api/sessions/{sessionId}/link        { url } -> sets or clears the link to the session's chat
 *   GET    /api/users                            everyone who can sign in
 *   POST   /api/users                            { email } -> invites them; Cognito emails a temporary password
 *   POST   /api/users/{email}/resend             sends the invite again
 *   PUT    /api/users/{email}/nickname           { nickname } -> the name the app shows; empty clears it
 */
type Res = APIGatewayProxyStructuredResultV2;
const json = (statusCode: number, body: unknown): Res => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });


/** The harness fields a person may set. */
function harnessFields(body: Record<string, unknown>): Partial<Harness> {
  const out: Partial<Harness> = {};
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : undefined);
  if (str('name') !== undefined) out.name = str('name');
  for (const k of ['context', 'destination'] as const) if (k in body) out[k] = str(k) || undefined;
  return out;
}
/** The project a harness opens: a Claude project's id (a link is fine too), or a folder for Codex. */
function projectField(app: HarnessApp | undefined, raw: unknown): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return undefined;
  if (app === 'claude') {
    const id = claudeProjectId(s);
    if (!id) throw new UserError('Paste the link of the Claude project, like https://claude.ai/project/….');
    return id;
  }
  if (!/^(\/|[A-Za-z]:[\\/])/.test(s)) throw new UserError('Give the full path of the folder, like /Users/you/project.');
  return s;
}


let defaultStore: Store | undefined;
let defaultPeople: People | undefined;
let defaultBackups: Backups | undefined;

export function createHandler(getStore: () => Store, trackerId = process.env.TRACKER_ID ?? 'tracker', getPeople?: () => People, getBackups?: () => Backups) {
  return async (event: APIGatewayProxyEventV2): Promise<Res> => {
    const store = getStore();
    const method = event.requestContext.http.method;
    const parts = event.rawPath.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    let body: Record<string, unknown> = {};
    if (event.body) {
      try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); }
      catch { return json(400, { error: 'Body is not valid JSON.' }); }
    }
    const claims = (event.requestContext as { authorizer?: { jwt?: { claims?: Record<string, unknown> } } }).authorizer?.jwt?.claims;
    const email = typeof claims?.email === 'string' ? claims.email.toLowerCase() : undefined;
    await ensureMigrated(store, trackerId, email);
    const svc = new TrackerService(store, trackerId, email ?? 'simon');
    const people = () => { if (!getPeople) throw new Error('No user pool configured'); return getPeople(); };
    const backups = () => { if (!getBackups) throw new Error('No backup bucket configured'); return getBackups(); };
    /** A safety backup first, so a restore can itself be undone. */
    const restoreFrom = async (file: unknown) => {
      const rows = rowsOf(file);
      const safety = await backups().create('before-restore');
      return { ...(await restoreTracker(store, trackerId, rows)), safety: safety.name };
    };
    const route = `${method} /${parts.map((p, i) => (i % 2 === 1 && ['items', 'harnesses', 'weeks', 'dependencies', 'deleted', 'users', 'sessions', 'keys', 'comments', 'backups'].includes(parts[i - 1]) ? ':id' : p)).join('/')}`;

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
        case 'PUT /items/:id/place':
          return json(200, await svc.placeItem(parts[1], (body.parentId as string | null) ?? null, (body.beforeId as string | null) ?? null, body.expectedVersion as number | undefined));
        case 'POST /items/:id/chat':
          return json(200, await svc.attachChat(parts[1], String(body.url ?? ''), body.harness as string | undefined, body.sessionType as string | undefined));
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
        case 'DELETE /items/:id/comments/:id':
          return json(200, await svc.deleteComment(parts[1], parts[3]));
        case 'POST /items/:id/comments':
          return json(200, await svc.addComment(parts[1], String(body.body ?? '')));
        case 'PUT /settings': {
          const cur = await store.loadTracker(trackerId);
          const { weeks: _w, harnesses: _h, items: _i, ...settings } = cur;
          const next: TrackerSettings = { ...settings, ...(body as Partial<TrackerSettings>), id: trackerId };
          // A field set to null is cleared.
          for (const [k, val] of Object.entries(next)) if (val === null) delete (next as unknown as Record<string, unknown>)[k];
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
          const app = HARNESS_APPS.find((a) => a.id === body.preset);
          if (!app) throw new UserError('Pick Claude or Codex.');
          const all = await store.listHarnesses(trackerId);
          if (all.some((x) => appOf(x) === app.id)) throw new UserError(`${app.name} is already there. Add a key to it instead.`);
          if (all.some((x) => x.id === app.id)) throw new UserError(`There is an older harness with the id ${app.id}. Delete it first.`);
          const rec: HarnessRecord = { ...harnessFields(body), id: app.id, name: app.name, preset: app.id, project: projectField(app.id, body.project), trackerId, createdAt: new Date().toISOString().slice(0, 10) };
          await store.putHarness(rec);
          return json(201, { ...harnessOnly(rec), keys: [] });
        }
        case 'PUT /harnesses/:id': {
          const cur = (await store.listHarnesses(trackerId)).find((x) => x.id === parts[1]);
          if (!cur) throw new NotFound(`No harness ${parts[1]}.`);
          const next: HarnessRecord = { ...harnessOnly(cur), ...harnessFields(body), ...('project' in body ? { project: projectField(appOf(cur), body.project) } : {}) };
          if (!next.name) throw new UserError('A harness needs a name.');
          for (const k of ['context', 'destination', 'preset'] as const) if (!next[k]) delete next[k];
          await store.putHarness(next);
          return json(200, next);
        }
        case 'DELETE /harnesses/:id': {
          for (const k of (await store.listKeys(trackerId)).filter((x) => x.harnessId === parts[1])) await store.deleteKey(trackerId, k.harnessId, k.id);
          await store.deleteHarness(trackerId, parts[1]);
          return json(200, { deleted: parts[1] });
        }
        case 'POST /harnesses/:id/keys': {
          if (!(await store.listHarnesses(trackerId)).some((x) => x.id === parts[1])) throw new NotFound(`No harness ${parts[1]}.`);
          const user = typeof body.user === 'string' && body.user.trim() ? checkEmail(body.user) : undefined;
          const now = new Date().toISOString();
          // One active key per person: the new key replaces theirs.
          for (const k of (await store.listKeys(trackerId)).filter((x) => x.harnessId === parts[1] && x.user === user && !x.revokedAt)) {
            await store.putKey({ ...k, revokedAt: now });
          }
          const k = newKey();
          const rec: HarnessKeyRecord = {
            trackerId, harnessId: parts[1], id: `k-${randomBytes(4).toString('hex')}`, keyHash: k.keyHash, keyHint: k.keyHint,
            createdAt: now.slice(0, 10), ...(user ? { user } : {}),
          };
          await store.putKey(rec);
          const { keyHash: _h, trackerId: _t, ...pub } = rec;
          return json(201, { key: k.key, harnessKey: pub });
        }
        case 'POST /harnesses/:id/keys/:id/revoke':
        case 'DELETE /harnesses/:id/keys/:id': {
          const k = (await store.listKeys(trackerId)).find((x) => x.harnessId === parts[1] && x.id === parts[3]);
          if (!k) throw new NotFound(`No key ${parts[3]} on ${parts[1]}.`);
          if (method === 'DELETE') {
            if (!k.revokedAt) throw new UserError('Revoke the key before removing it.');
            await store.deleteKey(trackerId, k.harnessId, k.id);
            return json(200, { deleted: k.id });
          }
          await store.putKey({ ...k, revokedAt: new Date().toISOString() });
          return json(200, { revoked: k.id });
        }
        case 'DELETE /deleted/:id':
          await store.removeDeleted(trackerId, parts[1]);
          return json(200, { deleted: parts[1] });
        case 'GET /backups':
          return json(200, await backups().list());
        case 'POST /backups':
          return json(201, await backups().create('manual'));
        case 'GET /backups/:id':
          return json(200, await backups().read(checkName(parts[1])));
        case 'DELETE /backups/:id':
          await backups().remove(checkName(parts[1]));
          return json(200, { deleted: parts[1] });
        case 'POST /backups/:id/restore':
          return json(200, await restoreFrom(await backups().read(checkName(parts[1]))));
        case 'POST /restore':
          return json(200, await restoreFrom(body.file));
        case 'PUT /sessions/:id/link':
          return json(200, await svc.linkSession(parts[1], body.url as string | undefined));
        case 'GET /users':
          return json(200, await people().list());
        case 'POST /users':
          return json(201, await people().invite(checkEmail(body.email)));
        case 'PUT /users/:id/nickname': {
          const email = checkEmail(parts[1]);
          const nick = String(body.nickname ?? '').trim();
          if (nick.length > 40) throw new UserError('Keep a nickname under 40 characters.');
          const cur = await store.loadTracker(trackerId);
          const { weeks: _w, harnesses: _h, items: _i, ...settings } = cur;
          const nicknames = { ...(settings.nicknames ?? {}) };
          if (nick) nicknames[email] = nick; else delete nicknames[email];
          await store.putSettings({ ...settings, nicknames });
          return json(200, { email, nickname: nick || undefined });
        }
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

export const handler = createHandler(() => (defaultStore ??= DynamoStore.fromEnv()), undefined, () => (defaultPeople ??= CognitoPeople.fromEnv()),
  () => (defaultBackups ??= S3Backups.fromEnv()));
