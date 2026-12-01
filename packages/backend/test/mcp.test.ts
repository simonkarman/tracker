import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { createHandler as mcpHandler } from '../src/mcp/handler.ts';
import { createHandler as apiHandler } from '../src/api/handler.ts';
import { MemoryStore } from '../src/store/memory.ts';
import { hashKey } from '../src/keys.ts';

const KEY = 'trk_test-key';

async function setup() {
  const store = new MemoryStore();
  await store.putSettings({
    id: 'kmr', name: 'KMR Tracker', owner: 'simon', description: 'A cube.', context: 'Simon decides.',
    sessionTypes: [{ id: 'car', name: 'Car', minutes: 25, style: 'One question at a time.' }, { id: 'desk', name: 'Desk', minutes: 120, style: 'Lists are fine.' }],
    defaultCapacity: { car: 6, desk: 2 },
  });
  await store.putHarness({ trackerId: 'kmr', id: 'claude', name: 'Claude', keyHash: hashKey(KEY), keyHint: '-key', createdAt: '2026-11-28', launch: { kind: 'url', template: '{prompt}' }, context: 'Use Claude Docs.' });
  return store;
}

const event = (method: string, path: string, body?: unknown, key: string | undefined = KEY) => ({
  rawPath: path, headers: key ? { authorization: `Bearer ${key}` } : {},
  requestContext: { http: { method } }, body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false,
}) as unknown as APIGatewayProxyEventV2;

let nextId = 1;
const rpc = (method: string, params?: unknown) => ({ jsonrpc: '2.0', id: nextId++, method, params });
const call = async (h: ReturnType<typeof mcpHandler>, name: string, args: unknown) => {
  const r = await h(event('POST', '/mcp', rpc('tools/call', { name, arguments: args })));
  const body = JSON.parse(r.body!);
  return { text: body.result.content[0].text as string, isError: !!body.result.isError };
};

test('rejects requests without a valid key', async () => {
  const h = mcpHandler(() => new MemoryStore());
  const r = await h(event('POST', '/mcp', rpc('initialize'), undefined));
  assert.equal(r.statusCode, 401);
});

test('initialize, list tools, notifications', async () => {
  const store = await setup();
  const h = mcpHandler(() => store);
  const init = JSON.parse((await h(event('POST', '/mcp', rpc('initialize', { protocolVersion: '2025-06-18' })))).body!);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.match(init.result.instructions, /KMR Tracker/);
  const note = await h(event('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(note.statusCode, 202);
  const tools = JSON.parse((await h(event('POST', '/mcp', rpc('tools/list')))).body!);
  assert.ok(tools.result.tools.some((t: { name: string }) => t.name === 'start_session'));
  assert.equal((await h(event('GET', '/mcp'))).statusCode, 405);
});

test('a full session through the tools', async () => {
  const store = await setup();
  const h = mcpHandler(() => store);
  const epic = JSON.parse((await call(h, 'create_item', { parentId: null, level: 'epic', fields: { title: 'Story', context: 'Rarity is frequency.' } })).text);
  const feat = JSON.parse((await call(h, 'create_item', { parentId: epic.created, level: 'feature', fields: { title: 'Aldous graves', childOrder: 'ordered' } })).text);
  const t1 = JSON.parse((await call(h, 'create_item', { parentId: feat.created, level: 'task', fields: { title: 'Rework Aldous', sessionType: 'car' } })).text);
  const t2 = JSON.parse((await call(h, 'create_item', { parentId: feat.created, level: 'task', fields: { title: 'Second grave', sessionType: 'car' } })).text);

  const bad = await call(h, 'create_item', { parentId: epic.created, level: 'task', fields: { title: 'Wrong level' } });
  assert.equal(bad.isError, true);

  const ready = JSON.parse((await call(h, 'list_ready', { sessionType: 'car' })).text);
  assert.deepEqual(ready.map((r: { id: string }) => r.id), [t1.created]);

  const brief = (await call(h, 'start_session', { itemId: t1.created, sessionType: 'car' })).text;
  assert.match(brief, /## Session type: Car/);
  assert.match(brief, /Rarity is frequency/);
  const sid = `${t1.created}~1`;
  assert.match(brief, new RegExp(sid.replace('~', '~')));
  assert.match(brief, /link_session\(/);
  assert.equal((await call(h, 'link_session', { sessionId: sid, url: 'javascript:alert(1)' })).isError, true);
  assert.equal((await call(h, 'link_session', { sessionId: sid, url: 'codex://threads/019a-thread' })).text, 'Session linked.');
  const linked = JSON.parse((await call(h, 'get_item', { id: t1.created })).text);
  assert.equal(linked.sessions[0].url, 'codex://threads/019a-thread');

  const sub = JSON.parse((await call(h, 'create_item', { parentId: t1.created, level: 'subtask', fields: { title: 'Retell the story' } })).text);
  assert.ok(sub.created.startsWith('s-'));
  assert.equal((await call(h, 'update_item', { id: sub.created, fields: { moreToCome: true } })).isError, true);
  await call(h, 'update_item', { id: feat.created, fields: { moreToCome: true } });
  assert.equal(JSON.parse((await call(h, 'get_item', { id: feat.created })).text).moreToCome, true);
  await call(h, 'update_item', { id: feat.created, fields: { status: 'done' } });
  assert.equal(JSON.parse((await call(h, 'get_item', { id: feat.created })).text).moreToCome, undefined);

  const item = JSON.parse((await call(h, 'get_item', { id: t1.created })).text);
  assert.equal(item.status, 'in_progress');
  const stale = await call(h, 'update_item', { id: t1.created, fields: { outcome: 'x' }, expectedVersion: 1 });
  assert.equal(stale.isError, true);
  await call(h, 'update_item', { id: t1.created, fields: { outcome: 'Section added.', status: 'done' }, expectedVersion: item.version });
  assert.equal((await call(h, 'end_session', { sessionId: sid })).text, 'Session closed.');

  const after = JSON.parse((await call(h, 'list_ready', {})).text);
  assert.ok(after.some((r: { id: string }) => r.id === t2.created));
  const loop = await call(h, 'add_dependency', { itemId: epic.created, dependsOnId: t2.created });
  assert.equal(loop.isError, true);
  const past = JSON.parse((await call(h, 'create_item', { parentId: epic.created, level: 'feature', fields: { title: 'Old work', status: 'done', actual: { start: '2025-01-06', end: '2025-03-28' } } })).text);
  assert.deepEqual(past.item.actual, { start: '2025-01-06', end: '2025-03-28' });
  const otherBrief = (await call(h, 'get_brief', { itemId: t2.created })).text;
  assert.match(otherBrief, /## Harness: Claude/);
  const guide = await call(h, 'read_guide', { id: 'finish-session' });
  assert.match(guide.text, /# Finish a session/);
});

test('web API: tracker, items and harness keys', async () => {
  const store = await setup();
  const h = apiHandler(() => store, 'kmr');
  const created = await h(event('POST', '/api/items', { parentId: null, level: 'epic', fields: { title: 'Art' } }));
  assert.equal(created.statusCode, 201);
  const id = JSON.parse(created.body!).id;
  const patched = await h(event('PATCH', `/api/items/${id}`, { fields: { description: 'Mood boards.' }, expectedVersion: 1 }));
  assert.equal(JSON.parse(patched.body!).version, 2);
  const conflict = await h(event('PATCH', `/api/items/${id}`, { fields: { description: 'x' }, expectedVersion: 1 }));
  assert.equal(conflict.statusCode, 409);
  const harness = JSON.parse((await h(event('POST', '/api/harnesses', { id: 'codex', name: 'Codex', launch: { kind: 'command', template: 'codex "{prompt}"' } }))).body!);
  assert.match(harness.key, /^trk_/);
  const t = JSON.parse((await h(event('GET', '/api/tracker'))).body!);
  assert.equal(t.tracker.items.length, 1);
  assert.ok(t.tracker.harnesses.every((x: Record<string, unknown>) => !('keyHash' in x)));
  await h(event('POST', '/api/harnesses/codex/revoke'));
  const m = mcpHandler(() => store);
  assert.equal((await m(event('POST', '/mcp', rpc('ping'), harness.key))).statusCode, 401);
});

test('delete removes the item, everything under it and dependencies on them', async () => {
  const store = await setup();
  const h = mcpHandler(() => store);
  const epic = JSON.parse((await call(h, 'create_item', { parentId: null, level: 'epic', fields: { title: 'Art' } })).text).created;
  const feat = JSON.parse((await call(h, 'create_item', { parentId: epic, level: 'feature', fields: { title: 'World' } })).text).created;
  const task = JSON.parse((await call(h, 'create_item', { parentId: feat, level: 'task', fields: { title: 'Mood board' } })).text).created;
  const other = JSON.parse((await call(h, 'create_item', { parentId: null, level: 'epic', fields: { title: 'Cards' } })).text).created;
  await call(h, 'add_dependency', { itemId: other, dependsOnId: task });
  const stale = await call(h, 'delete_item', { id: feat, expectedVersion: 99 });
  assert.equal(stale.isError, true);
  const r = JSON.parse((await call(h, 'delete_item', { id: feat })).text);
  assert.deepEqual(r.deleted.sort(), [feat, task].sort());
  assert.deepEqual(r.dependenciesRemoved, [other]);
  const left = JSON.parse((await call(h, 'find_items', {})).text).map((i: { id: string }) => i.id).sort();
  assert.deepEqual(left, [epic, other].sort());
  const o = JSON.parse((await call(h, 'get_item', { id: other })).text);
  assert.deepEqual(o.dependsOn, []);
  const tools = JSON.parse((await h(event('POST', '/mcp', rpc('tools/list')))).body!).result.tools;
  assert.equal(tools.find((t: { name: string }) => t.name === 'delete_item').annotations.destructiveHint, true);
});

test('a deletion can be restored as a whole within 48 hours', async () => {
  const store = await setup();
  const h = mcpHandler(() => store);
  const id = async (parentId: string | null, level: string, title: string) =>
    JSON.parse((await call(h, 'create_item', { parentId, level, fields: { title } })).text).created as string;
  const epic = await id(null, 'epic', 'Art');
  const feat = await id(epic, 'feature', 'World');
  const task = await id(feat, 'task', 'Mood board');
  await id(task, 'subtask', 'Sketch');
  const other = await id(null, 'epic', 'Cards');
  await call(h, 'add_dependency', { itemId: other, dependsOnId: task });

  const del = JSON.parse((await call(h, 'delete_item', { id: feat })).text);
  assert.equal(del.deleted.length, 3);
  assert.match(del.deletionId, /^d-/);
  const list = JSON.parse((await call(h, 'list_deleted', {})).text);
  assert.equal(list.length, 1);
  assert.equal(list[0].rootTitle, 'World');
  assert.equal(list[0].itemCount, 3);

  // Deleting the parent too: the feature can't come back before the epic does.
  const delEpic = JSON.parse((await call(h, 'delete_item', { id: epic })).text);
  const blocked = await call(h, 'restore_deleted', { deletionId: del.deletionId });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /Restore "Art"/);
  await call(h, 'restore_deleted', { deletionId: delEpic.deletionId });

  const back = JSON.parse((await call(h, 'restore_deleted', { deletionId: del.deletionId })).text);
  assert.equal(back.restored.length, 3);
  assert.deepEqual(back.dependenciesRestored, [other]);
  const t = JSON.parse((await call(h, 'get_item', { id: task })).text);
  assert.equal(t.parentId, feat);
  assert.equal(t.derived.children.length, 1);
  assert.deepEqual(JSON.parse((await call(h, 'get_item', { id: other })).text).dependsOn, [task]);
  assert.equal((await call(h, 'list_deleted', {})).text, 'Nothing was deleted in the last 48 hours.');

  // After 48 hours it is gone for good.
  const again = JSON.parse((await call(h, 'delete_item', { id: task })).text);
  store.deleted.get(`kmr/${again.deletionId}`)!.entry.expiresAt = '2000-01-01T00:00:00.000Z';
  assert.equal((await call(h, 'restore_deleted', { deletionId: again.deletionId })).isError, true);
});

test('web api: invites people by email', async () => {
  const { MemoryPeople } = await import('../src/api/users.ts');
  const people = new MemoryPeople();
  const store = await setup();
  const api = apiHandler(() => store, 'kmr', () => people);
  const bad = await api(event('POST', '/api/users', { email: 'nope' }, undefined));
  assert.equal(bad.statusCode, 400);
  const ok = await api(event('POST', '/api/users', { email: ' Lisa@Example.com ' }, undefined));
  assert.equal(ok.statusCode, 201);
  assert.equal(JSON.parse(ok.body!).email, 'lisa@example.com');
  const again = await api(event('POST', '/api/users', { email: 'lisa@example.com' }, undefined));
  assert.equal(again.statusCode, 400);
  const list = JSON.parse((await api(event('GET', '/api/users', undefined, undefined))).body!);
  assert.deepEqual(list.map((p: { email: string; status: string }) => `${p.email} ${p.status}`), ['simon@example.com active', 'lisa@example.com invited']);
  assert.equal((await api(event('POST', `/api/users/${encodeURIComponent('lisa@example.com')}/resend`, undefined, undefined))).statusCode, 200);
  assert.equal((await api(event('POST', `/api/users/${encodeURIComponent('simon@example.com')}/resend`, undefined, undefined))).statusCode, 400);
});

test('web api: harnesses get an id from their name and owner, and can be edited', async () => {
  const store = await setup();
  const api = apiHandler(() => store, 'kmr');
  const post = async (b: unknown) => api(event('POST', '/api/harnesses', b, undefined));
  const launch = { kind: 'url', template: 'https://claude.ai/new?q={prompt}' };
  const a = JSON.parse((await post({ name: 'Claude', launch, preset: 'claude', owner: 'Lisa@Example.com' })).body!);
  assert.equal(a.harness.id, 'claude-lisa');
  assert.equal(a.harness.owner, 'lisa@example.com');
  assert.match(a.key, /^trk_/);
  assert.equal((await post({ name: 'Claude', launch: { kind: 'url', template: 'javascript://x{prompt}' } })).statusCode, 400);
  assert.equal((await post({ name: 'Claude', launch: { kind: 'command', template: 'claude' } })).statusCode, 400);
  const b = JSON.parse((await post({ name: 'Claude', launch, owner: 'lisa@example.com' })).body!);
  assert.equal(b.harness.id, 'claude-lisa-2');
  const put = await api(event('PUT', '/api/harnesses/claude-lisa-2', { name: 'Claude Desktop', owner: '' }, undefined));
  assert.equal(put.statusCode, 200);
  const h = JSON.parse(put.body!);
  assert.equal(h.name, 'Claude Desktop');
  assert.equal(h.owner, undefined);
  assert.equal(h.keyHash, undefined);
});

test('planning chats and defaults for new items', async () => {
  const store = await setup();
  const h = mcpHandler(() => store);
  const epic = JSON.parse((await call(h, 'create_item', { parentId: null, level: 'epic', fields: { title: 'Art' } })).text);
  const feat = JSON.parse((await call(h, 'create_item', { parentId: epic.created, level: 'feature', fields: { title: 'Mood' } })).text);
  const task = JSON.parse((await call(h, 'create_item', { parentId: feat.created, level: 'task', fields: { title: 'Board' } })).text);
  const get = async (id: string) => JSON.parse((await call(h, 'get_item', { id })).text);
  assert.equal((await get(epic.created)).moreToCome, true);
  assert.equal((await get(feat.created)).moreToCome, true);
  assert.equal((await get(task.created)).moreToCome, undefined);
  assert.match((await get(epic.created)).color, /^#[0-9a-f]{6}$/);
  const brief = (await call(h, 'start_session', { itemId: feat.created, sessionType: 'desk' })).text;
  assert.match(brief, /planning chat/);
  assert.match(brief, /Board \(t-/);
  const f = await get(feat.created);
  assert.equal(f.status, 'todo');
  assert.equal(f.sessions[0].kind, 'plan');
});
