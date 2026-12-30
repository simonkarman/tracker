import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { createHandler as mcpHandler } from '../src/mcp/handler.ts';
import { createHandler as apiHandler } from '../src/api/handler.ts';
import { MemoryStore } from '../src/store/memory.ts';
import { TrackerService } from '../src/service.ts';
import { hashKey } from '../src/keys.ts';

const KEY = 'trk_test-key';

async function setup() {
  const store = new MemoryStore();
  await store.putSettings({
    id: 'kmr', name: 'KMR Tracker', owner: 'simon', description: 'A cube.', context: 'Simon decides.',
    sessionTypes: [{ id: 'car', name: 'Car', minutes: 25, style: 'One question at a time.' }, { id: 'desk', name: 'Desk', minutes: 120, style: 'Lists are fine.' }],
    defaultCapacity: { car: 6, desk: 2 },
  });
  await store.putHarness({ trackerId: 'kmr', id: 'claude', name: 'Claude', createdAt: '2026-11-28', context: 'Use Claude Docs.' });
  await store.putKey({ trackerId: 'kmr', harnessId: 'claude', id: 'k-1', user: 'simon@example.com', keyHash: hashKey(KEY), keyHint: '-key', createdAt: '2026-11-28' });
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
  const guide = await call(h, 'read_guide', { id: 'finish-session' /* its old name still works */ });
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
  await h(event('POST', '/api/harnesses', { preset: 'codex' }));
  const k = JSON.parse((await h(event('POST', '/api/harnesses/codex/keys', {}))).body!);
  assert.match(k.key, /^trk_/);
  const t = JSON.parse((await h(event('GET', '/api/tracker'))).body!);
  assert.equal(t.tracker.items.length, 1);
  assert.ok(t.tracker.harnesses.every((x: { keys: Record<string, unknown>[] }) => x.keys.every((y) => !('keyHash' in y))));
  await h(event('POST', `/api/harnesses/codex/keys/${k.harnessKey.id}/revoke`));
  const m = mcpHandler(() => store);
  assert.equal((await m(event('POST', '/mcp', rpc('ping'), k.key))).statusCode, 401);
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

test('web api: harnesses are apps with a key per person', async () => {
  const store = await setup();
  const api = apiHandler(() => store, 'kmr');
  const call2 = async (m: string, path: string, b?: unknown) => { const r = await api(event(m, `/api${path}`, b, undefined)); return { status: r.statusCode, body: JSON.parse(r.body!) }; };
  const h = await call2('POST', '/harnesses', { preset: 'codex', project: '/Users/simon/kmr' });
  assert.equal(h.body.id, 'codex');
  assert.equal((await call2('POST', '/harnesses', { preset: 'codex' })).status, 400);
  assert.equal((await call2('POST', '/harnesses', { preset: 'claude-code' })).status, 400);
  assert.equal((await call2('PUT', '/harnesses/claude', { project: 'KMR' })).status, 400);
  assert.equal((await call2('PUT', '/harnesses/claude', { project: 'https://claude.ai/project/01a14357-15c7-7683-89db-de8b95ee0f7b' })).body.project, '01a14357-15c7-7683-89db-de8b95ee0f7b');
  const k1 = await call2('POST', '/harnesses/codex/keys', { user: 'Lisa@Example.com' });
  assert.match(k1.body.key, /^trk_/);
  assert.equal(k1.body.harnessKey.user, 'lisa@example.com');
  const k2 = await call2('POST', '/harnesses/codex/keys', { user: 'lisa@example.com' });
  const t = (await call2('GET', '/tracker')).body.tracker;
  const codex = t.harnesses.find((x: { id: string }) => x.id === 'codex');
  assert.equal(codex.keys.length, 2);
  assert.equal(codex.keys.filter((k: { revokedAt?: string }) => !k.revokedAt).length, 1);
  assert.equal(codex.keys.some((k: { keyHash?: string }) => k.keyHash), false);
  // The old key no longer signs in, the new one does, and changes are recorded under Lisa.
  const mcp = mcpHandler(() => store);
  const as = (key: string, b: unknown) => mcp({ ...event('POST', '/mcp', b), headers: { authorization: `Bearer ${key}` } } as never);
  assert.equal((await as(k1.body.key, rpc('ping'))).statusCode, 401);
  const r = await as(k2.body.key, rpc('tools/call', { name: 'create_item', arguments: { parentId: null, level: 'epic', fields: { title: 'Art' } } }));
  const id = JSON.parse(JSON.parse(r.body!).result.content[0].text).created;
  const item = (await store.loadTracker('kmr')).items.find((i) => i.id === id)!;
  assert.equal(item.updatedBy, 'codex:lisa@example.com');
  assert.equal((await call2('DELETE', `/harnesses/codex/keys/${k2.body.harnessKey.id}`)).status, 400);
  assert.equal((await call2('POST', `/harnesses/codex/keys/${k2.body.harnessKey.id}/revoke`)).status, 200);
  assert.equal((await as(k2.body.key, rpc('ping'))).statusCode, 401);
  assert.equal((await call2('PUT', '/harnesses/codex', { name: 'Codex app' })).body.name, 'Codex app');
});

test('older harnesses with one key each are merged into one harness per app', async () => {
  const store = await setup();
  const legacy = (id: string, name: string, owner: string | undefined, key: string) => ({
    trackerId: 'kmr', id, name, preset: name === 'Claude' ? 'claude' : undefined, keyHash: hashKey(key), keyHint: key.slice(-4),
    createdAt: '2026-11-30', ...(owner ? { owner } : {}),
  });
  store.harnesses.clear();
  store.keys.clear();
  store.harnesses.set('kmr/claude', legacy('claude', 'Claude', 'simon@example.com', KEY));
  store.harnesses.set('kmr/claude-lisa', legacy('claude-lisa', 'Claude', 'lisa@example.com', 'trk_lisa'));
  const epic = { created: (await new TrackerService(store, 'kmr', 'simon').createItem(null, 'epic', { title: 'Art', harness: 'claude-lisa' })).id };
  const h = mcpHandler(() => store);
  assert.equal((await h(event('POST', '/mcp', rpc('ping')))).statusCode, 200);
  const t = await store.loadTracker('kmr');
  assert.deepEqual(t.harnesses.map((x) => x.id), ['claude']);
  assert.deepEqual(t.harnesses[0].keys.map((k) => k.user).sort(), ['lisa@example.com', 'simon@example.com']);
  assert.equal(t.items.find((i) => i.id === epic.created)?.harness, 'claude');
  // Lisa's old key still works, now as her key on the Claude harness.
  const r = await h({ ...event('POST', '/mcp', rpc('ping')), headers: { authorization: 'Bearer trk_lisa' } } as never);
  assert.equal(r.statusCode, 200);
});

test('sessions on every level and defaults for new items', async () => {
  const store = await setup();
  const h = mcpHandler(() => store);
  const epic = JSON.parse((await call(h, 'create_item', { parentId: null, level: 'epic', fields: { title: 'Art' } })).text);
  const feat = JSON.parse((await call(h, 'create_item', { parentId: epic.created, level: 'feature', fields: { title: 'Mood' } })).text);
  const task = JSON.parse((await call(h, 'create_item', { parentId: feat.created, level: 'task', fields: { title: 'Board' } })).text);
  const get = async (id: string) => JSON.parse((await call(h, 'get_item', { id })).text);
  assert.equal((await get(epic.created)).moreToCome, true);
  assert.equal((await get(epic.created)).parentId, null);
  await call(h, 'update_item', { id: task.created, fields: { harness: 'claude' } });
  await call(h, 'update_item', { id: task.created, fields: { harness: null } });
  assert.equal((await get(task.created)).harness, undefined);
  assert.equal((await get(feat.created)).moreToCome, undefined);
  assert.equal((await get(task.created)).moreToCome, undefined);
  assert.match((await get(epic.created)).color, /^#[0-9a-f]{6}$/);
  const brief = (await call(h, 'start_session', { itemId: feat.created, sessionType: 'desk' })).text;
  assert.match(brief, /Plan or do\?/);
  assert.match(brief, /read_conversation/);
  assert.match(brief, /Board \(t-/);
  const f = await get(feat.created);
  assert.equal(f.status, 'in_progress');
  const sub = JSON.parse((await call(h, 'create_item', { parentId: task.created, level: 'subtask', fields: { title: 'Sketch' } })).text);
  assert.match((await call(h, 'start_session', { itemId: sub.created })).text, /Your subtask: Sketch/);
  assert.equal((await get(sub.created)).status, 'in_progress');
});

test('a chat link can be added to any item, and the AI that starts next joins it', async () => {
  const store = await setup();
  const svc = new TrackerService(store, 'kmr', 'simon@example.com');
  const epic = await svc.createItem(null, 'epic', { title: 'Art' });
  const url = 'https://claude.ai/chat/7c5a1393-e677-3ae4-8ffe-9b53d9f4a5dd';
  const api = apiHandler(() => store, 'kmr');
  const post = (body: unknown) => api(event('POST', `/api/items/${epic.id}/chat`, body, undefined));
  assert.equal((await post({ url: 'javascript:alert(1)' })).statusCode, 400);
  assert.match(JSON.parse((await post({ url: 'https://claude.ai/share/9a0c0467-232b-47e5-ac9a-48b72aacecb6' })).body!).error, /share link/);
  const a = JSON.parse((await post({ url })).body!);
  assert.equal(a.sessions.length, 1);
  assert.equal(a.sessions[0].harness, 'claude');
  assert.equal(a.status, 'todo');
  assert.equal(JSON.parse((await post({ url })).body!).sessions.length, 1);
  const h = mcpHandler(() => store);
  assert.match((await call(h, 'start_session', { itemId: epic.id })).text, new RegExp(`session ${epic.id}~1`));
  const joined = JSON.parse((await call(h, 'get_item', { id: epic.id })).text);
  assert.equal(joined.sessions.length, 1);
  assert.equal(joined.sessions[0].url, url);
  // An epic's status follows from what is under it, so a session or an update doesn't change it.
  assert.equal(joined.status, 'todo');
  const set = await call(h, 'update_item', { id: epic.id, fields: { status: 'done' } });
  assert.equal(set.isError, true);
  assert.match(set.text, /can't be set/);
  // A next chat is a new session; its link, pasted afterwards, goes on that session.
  await call(h, 'start_session', { itemId: epic.id });
  const b = JSON.parse((await post({ url: 'https://claude.ai/chat/00000000-0000-4000-8000-000000000000' })).body!);
  assert.equal(b.sessions.length, 2);
  assert.match(b.sessions[1].url, /00000000/);
});

test('moving an item changes the levels under it, and placing keeps the order', async () => {
  const store = await setup();
  const svc = new TrackerService(store, 'kmr', 'simon@example.com');
  const e = await svc.createItem(null, 'epic', { title: 'Art' });
  const [a, b, c] = [await svc.createItem(e.id, 'feature', { title: 'A' }), await svc.createItem(e.id, 'feature', { title: 'B' }), await svc.createItem(e.id, 'feature', { title: 'C' })];
  const t = await svc.createItem(b.id, 'task', { title: 'T' });
  const order = async () => (await svc.view()).children(e.id).map((i) => i.title).join('');
  await svc.placeItem(c.id, e.id, a.id);
  assert.equal(await order(), 'CAB');
  await svc.placeItem(c.id, e.id, b.id);
  assert.equal(await order(), 'ACB');
  await svc.placeItem(a.id, e.id, null);
  assert.equal(await order(), 'CBA');
  for (let i = 0; i < 60; i++) await svc.placeItem(i % 2 ? a.id : c.id, e.id, b.id); // runs out of room between two, and renumbers
  assert.equal(await order(), 'CAB');

  await svc.placeItem(b.id, a.id, null);
  let v = await svc.view();
  assert.equal(v.get(b.id)!.level, 'task');
  assert.equal(v.get(t.id)!.level, 'subtask');
  await assert.rejects(svc.placeItem(a.id, t.id, null), /inside itself/);
  await assert.rejects(svc.placeItem(a.id, c.id, null), /deeper than a subtask/);
  await svc.placeItem(b.id, null, null);
  v = await svc.view();
  assert.equal(v.get(b.id)!.level, 'epic');
  assert.equal(v.get(t.id)!.level, 'feature');
  assert.ok(v.get(b.id)!.planned.start && v.get(b.id)!.color);

  // c waits on t, so c can't move under t's epic when that epic waits on c.
  await svc.addDependency(b.id, a.id);
  await svc.addDependency(a.id, c.id);
  await svc.addDependency(c.id, e.id).catch(() => undefined);
  const x = await svc.createItem(null, 'epic', { title: 'X' });
  const y = await svc.createItem(null, 'epic', { title: 'Y' });
  const yf = await svc.createItem(y.id, 'feature', { title: 'YF' });
  await svc.addDependency(x.id, yf.id);
  await assert.rejects(svc.placeItem(y.id, x.id, null), /loop/);
});

test('a restored item follows a parent that changed level', async () => {
  const store = await setup();
  const svc = new TrackerService(store, 'kmr', 'simon@example.com');
  const e = await svc.createItem(null, 'epic', { title: 'E' });
  const f = await svc.createItem(e.id, 'feature', { title: 'F' });
  const g = await svc.createItem(e.id, 'feature', { title: 'G' });
  const t = await svc.createItem(g.id, 'task', { title: 'T' });
  const { deletionId } = await svc.deleteItem(t.id);
  await svc.placeItem(g.id, f.id, null);
  await svc.restoreDeleted(deletionId);
  assert.equal((await svc.view()).get(t.id)!.level, 'subtask');
});
