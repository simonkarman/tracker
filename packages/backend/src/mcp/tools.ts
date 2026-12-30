import { FRAMEWORK, buildBrief, guideById, total, type Item, type Level, type TrackerView } from '@tracker/core';
import { TrackerService, UserError, type ItemPatch } from '../service.ts';

type Json = Record<string, unknown>;
export interface ToolDef { name: string; title: string; description: string; inputSchema: Json; readOnly: boolean; destructive?: boolean; run: (svc: TrackerService, args: Json) => Promise<string> }

const str = (description: string) => ({ type: 'string', description });
const obj = (properties: Json, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

const fieldsSchema = {
  type: 'object',
  description: 'Fields to set. Any of: title, description (the expected outcome: Make / Why / Where), context, outcome (the actual outcome, written when finishing), status (todo | in_progress | done; not on sagas and epics, where it follows from the children), labels, estimate ({ "<sessionType>": n }), planned ({ start, end }), sessionType, harness, harnessSettings, childOrder (ordered | unordered), moreToCome (true when more children are expected later; new sagas and epics default to true, the rest to false), links ([{ label, url, kind }]), color, parentId (moves the item; it and everything under it take the level that fits there), position, actual ({ start, end }: only when logging past work).',
  additionalProperties: true,
};

/** A compact line for lists. */
function line(v: TrackerView, i: Item) {
  const parent = i.parentId ? v.get(i.parentId) : undefined;
  const est = v.estimateOf(i);
  return {
    id: i.id, level: i.level, title: i.title, status: v.statusWord(i),
    parent: parent ? `${parent.title} (${parent.id})` : undefined,
    epic: v.root(i) !== i ? v.root(i).title : undefined,
    estimate: est && total(est) ? est : undefined,
  };
}

function detail(v: TrackerView, i: Item) {
  return {
    ...i,
    derived: {
      status: v.statusWord(i),
      path: v.ancestors(i).reverse().map((a) => `${a.level} ${a.title} (${a.id})`),
      waitsOn: v.blockers(i).map((b) => ({ ...b, title: v.get(b.id)?.title })),
      neededBy: v.dependents(i.id).map((d) => ({ id: d.id, title: d.title })),
      children: v.children(i.id).map((c) => ({ id: c.id, level: c.level, title: c.title, status: v.statusWord(c), outcome: c.outcome })),
      harness: v.harnessOf(i)?.id,
      childEstimate: v.childEstimate(i),
      estimateWarning: v.estimateWarning(i),
      forecast: i.status === 'done' ? undefined : v.forecast(i),
      runsPastPlannedEnd: v.runsPastPlannedEnd(i),
    },
  };
}

const json = (x: unknown) => JSON.stringify(x, null, 2);
const reqStr = (a: Json, k: string) => {
  const v = a[k];
  if (typeof v !== 'string' || !v) throw new UserError(`${k} is required.`);
  return v;
};

export const TOOLS: ToolDef[] = [
  {
    name: 'list_guides', title: 'List guides', readOnly: true,
    description: 'Guides teach how to work with this tracker; there is one per thing you do. Returns each guide\'s id and when to read it.',
    inputSchema: obj({}),
    run: async () => json(FRAMEWORK.guides.map((g) => ({ id: g.id, name: g.name, description: g.description }))),
  },
  {
    name: 'read_guide', title: 'Read a guide', readOnly: true,
    description: 'Read one guide in full, by id (see list_guides).',
    inputSchema: obj({ id: str('Guide id: basics, plan, work, write or finish.') }, ['id']),
    run: async (_s, a) => {
      const g = guideById(reqStr(a, 'id'));
      if (!g) throw new UserError(`No guide ${a.id}. Known: ${FRAMEWORK.guides.map((x) => x.id).join(', ')}.`);
      return g.body;
    },
  },
  {
    name: 'start_session', title: 'Start a session', readOnly: false,
    description: 'Start a session on one item and get the session brief with all context. Works on any level, and marks a todo feature, task or subtask in progress. Call this first when the owner starts a session.',
    inputSchema: obj({
      itemId: str('The item to work on.'),
      sessionType: str('Kind of session, e.g. "car" or "desk". Defaults to the item\'s own.'),
      url: str('The link to this chat, if you know it: https://claude.ai/chat/<id> (in Claude, read_conversation with conversation_id "current" returns it) or codex://threads/<thread id>. Never a share link.'),
    }, ['itemId']),
    run: async (s, a) => {
      const r = await s.startSession(reqStr(a, 'itemId'), a.sessionType as string | undefined, a.url as string | undefined);
      const item = r.view.get(r.item.id)!;
      return buildBrief(r.view, item, { sessionType: r.item.sessions.at(-1)?.type, sessionId: r.sessionId, harnessId: s.harnessId });
    },
  },
  {
    name: 'end_session', title: 'End a session', readOnly: false,
    description: 'Close a session, when the owner asks to finish (read_guide "finish" first). Does not change the item\'s status.',
    inputSchema: obj({ sessionId: str('The session id from start_session, e.g. "t-abc123~2".') }, ['sessionId']),
    run: async (s, a) => { await s.endSession(reqStr(a, 'sessionId')); return 'Session closed.'; },
  },
  {
    name: 'link_session', title: 'Link a session to its chat', readOnly: false,
    description: 'Save the link back to the chat of a session, so the owner can open it from the tracker. Use it when you learn the link after start_session. An empty url removes the link.',
    inputSchema: obj({ sessionId: str('The session id from start_session, e.g. "t-abc123~2".'), url: str('https://claude.ai/chat/<id>, codex://threads/<thread id>, or another link to the chat itself. In Claude, read_conversation with conversation_id "current" returns it. Never a share link.') }, ['sessionId', 'url']),
    run: async (s, a) => { await s.linkSession(reqStr(a, 'sessionId'), String(a.url ?? '')); return a.url ? 'Session linked.' : 'Link removed.'; },
  },
  {
    name: 'get_brief', title: 'Get a brief', readOnly: true,
    description: 'The session brief for an item, without starting a session.',
    inputSchema: obj({ itemId: str('The item.'), sessionType: str('Kind of session, e.g. "car" or "desk".') }, ['itemId']),
    run: async (s, a) => {
      const v = await s.view();
      const i = v.get(reqStr(a, 'itemId'));
      if (!i) throw new UserError(`No item ${a.itemId}.`);
      return buildBrief(v, i, { sessionType: a.sessionType as string | undefined, harnessId: s.harnessId });
    },
  },
  {
    name: 'get_item', title: 'Get an item', readOnly: true,
    description: 'One item with everything stored on it, plus what the tracker works out: status, what it waits on, children, forecast.',
    inputSchema: obj({ id: str('Item id.') }, ['id']),
    run: async (s, a) => {
      const v = await s.view();
      const i = v.get(reqStr(a, 'id'));
      if (!i) throw new UserError(`No item ${a.id}.`);
      return json(detail(v, i));
    },
  },
  {
    name: 'find_items', title: 'Find items', readOnly: true,
    description: 'Search items by text, level, status, label or parent. Returns a compact list (max 50).',
    inputSchema: obj({
      query: str('Words to find in title or description.'), level: str('saga | epic | feature | task | subtask'),
      status: str('todo | in_progress | done | ready | waiting'), label: str('A label, e.g. a community name.'), parentId: str('Only direct children of this item.'),
    }),
    run: async (s, a) => {
      const v = await s.view();
      const q = typeof a.query === 'string' ? a.query.toLowerCase() : undefined;
      const hits = v.tracker.items.filter((i) =>
        (!q || i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)) &&
        (!a.level || i.level === a.level) &&
        (!a.status || i.status === a.status || v.statusWord(i) === a.status) &&
        (!a.label || i.labels.includes(a.label as string)) &&
        (!a.parentId || i.parentId === a.parentId));
      return json(hits.slice(0, 50).map((i) => line(v, i)));
    },
  },
  {
    name: 'list_ready', title: 'List ready work', readOnly: true,
    description: 'Units of work that can be picked up now (nothing they wait on is open), optionally for one session type.',
    inputSchema: obj({ sessionType: str('Only work for this session type, e.g. "car".') }),
    run: async (s, a) => {
      const v = await s.view();
      const ready = v.tracker.items.filter((i) => v.isUnit(i) && v.isReady(i) &&
        (!a.sessionType || (v.estimateOf(i)?.[a.sessionType as string] ?? 0) > 0 || i.sessionType === a.sessionType));
      if (!v.tracker.items.length) return 'The tracker has no items yet. Create an epic with create_item (read_guide "plan" first).';
      if (!ready.length) return 'Nothing is ready right now' + (a.sessionType ? ` for ${a.sessionType} sessions` : '') + '. find_items with status "in_progress" shows work to continue.';
      return json(ready.map((i) => line(v, i)));
    },
  },
  {
    name: 'create_item', title: 'Create an item', readOnly: false,
    description: 'Create an epic, feature, task or subtask. Agree it with the owner first (read_guide "write" before your first one). parentId is null only for epics and sagas.',
    inputSchema: obj({
      parentId: { type: ['string', 'null'], description: 'Parent item id, or null for an epic or saga.' },
      level: str('saga | epic | feature | task | subtask'),
      fields: { ...fieldsSchema, description: 'At least { title }. ' + fieldsSchema.description },
    }, ['parentId', 'level', 'fields']),
    run: async (s, a) => {
      const i = await s.createItem((a.parentId as string | null) ?? null, reqStr(a, 'level') as Level, a.fields as ItemPatch & { title: string });
      return json({ created: i.id, version: i.version, item: i });
    },
  },
  {
    name: 'update_item', title: 'Update an item', readOnly: false,
    description: 'Change fields on an item, or move it (read_guide "write" before your first change). Pass expectedVersion from your last read so you never overwrite someone else\'s change.',
    inputSchema: obj({ id: str('Item id.'), fields: fieldsSchema, expectedVersion: { type: 'number', description: 'The version you last read.' } }, ['id', 'fields']),
    run: async (s, a) => {
      const i = await s.updateItem(reqStr(a, 'id'), a.fields as ItemPatch, a.expectedVersion as number | undefined);
      return json({ updated: i.id, version: i.version });
    },
  },
  {
    name: 'add_dependency', title: 'Add a dependency', readOnly: false,
    description: 'Make an item wait until another item (any level, any epic) is done.',
    inputSchema: obj({ itemId: str('The item that waits.'), dependsOnId: str('The item it waits on.') }, ['itemId', 'dependsOnId']),
    run: async (s, a) => { const i = await s.addDependency(reqStr(a, 'itemId'), reqStr(a, 'dependsOnId')); return json({ updated: i.id, dependsOn: i.dependsOn }); },
  },
  {
    name: 'remove_dependency', title: 'Remove a dependency', readOnly: false,
    description: 'Remove a dependency between two items.',
    inputSchema: obj({ itemId: str('The item that waits.'), dependsOnId: str('The item it waits on.') }, ['itemId', 'dependsOnId']),
    run: async (s, a) => { const i = await s.removeDependency(reqStr(a, 'itemId'), reqStr(a, 'dependsOnId')); return json({ updated: i.id, dependsOn: i.dependsOn }); },
  },
  {
    name: 'delete_item', title: 'Delete an item', readOnly: false, destructive: true,
    description: 'Delete an item and everything under it. It can be restored as a whole for 48 hours (restore_deleted). Only after the owner says yes: tell them the title and how many items go (get_item shows the children). Prefer status "done" for finished work.',
    inputSchema: obj({ id: str('Item id.'), expectedVersion: { type: 'number', description: 'The version you last read.' } }, ['id']),
    run: async (s, a) => json(await s.deleteItem(reqStr(a, 'id'), a.expectedVersion as number | undefined)),
  },
  {
    name: 'list_deleted', title: 'List recently deleted', readOnly: true,
    description: 'Deletions from the last 48 hours that can still be restored, newest first.',
    inputSchema: obj({}),
    run: async (s) => {
      const list = await s.listDeleted();
      return list.length ? json(list.map(({ dependenciesRemoved: _d, ...e }) => e)) : 'Nothing was deleted in the last 48 hours.';
    },
  },
  {
    name: 'restore_deleted', title: 'Restore a deletion', readOnly: false,
    description: 'Put a deleted item back, with everything that was under it and the dependencies others had on it. Only after the owner says yes.',
    inputSchema: obj({ deletionId: str('Id from list_deleted or delete_item, e.g. "d-k3f9a2".') }, ['deletionId']),
    run: async (s, a) => json(await s.restoreDeleted(reqStr(a, 'deletionId'))),
  },
  {
    name: 'add_comment', title: 'Add a comment', readOnly: false,
    description: 'Add a comment to an item, for discussion or open questions that are not instructions.',
    inputSchema: obj({ itemId: str('Item id.'), body: str('The comment.') }, ['itemId', 'body']),
    run: async (s, a) => { const i = await s.addComment(reqStr(a, 'itemId'), reqStr(a, 'body')); return json({ updated: i.id, comments: i.comments.length }); },
  },
];
