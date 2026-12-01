import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanAll } from '../src/backup/handler.ts';

test('scanAll follows pagination', async () => {
  const pages = [
    { Items: [{ pk: { S: 'a' } }], LastEvaluatedKey: { pk: { S: 'a' } } },
    { Items: [{ pk: { S: 'b' } }] },
  ];
  let calls = 0;
  const fake = { send: async () => pages[calls++] } as never;
  const items = await scanAll('tracker-data', fake);
  assert.deepEqual(items, [{ pk: { S: 'a' } }, { pk: { S: 'b' } }]);
  assert.equal(calls, 2);
});

test('web api: back up, restore from a backup or a file, and delete for good', async () => {
  const { MemoryStore } = await import('../src/store/memory.ts');
  const { MemoryBackups } = await import('../src/backup/backups.ts');
  const { createHandler } = await import('../src/api/handler.ts');
  const store = new MemoryStore();
  await store.putSettings({ id: 'kmr', name: 'KMR', owner: 'simon', description: '', sessionTypes: [], defaultCapacity: {} });
  await store.putHarness({ trackerId: 'kmr', id: 'claude', name: 'Claude', createdAt: '2026-12-01', launch: { kind: 'url', template: 'https://claude.ai/new?q={prompt}' } });
  const backups = new MemoryBackups(store, 'kmr');
  const api = createHandler(() => store, 'kmr', undefined, () => backups);
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await api({ rawPath: `/api${path}`, headers: {}, requestContext: { http: { method } }, body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false } as never);
    return { status: r.statusCode!, body: JSON.parse(r.body as string) };
  };
  const a = (await call('POST', '/items', { parentId: null, level: 'epic', fields: { title: 'Art' } })).body.id;
  const b1 = (await call('POST', '/backups')).body;
  assert.equal(b1.kind, 'manual');
  const b = (await call('POST', '/items', { parentId: null, level: 'epic', fields: { title: 'Story' } })).body.id;
  await call('PATCH', `/items/${a}`, { fields: { title: 'Art changed' } });
  const file = (await call('GET', `/backups/${b1.name}`)).body;
  assert.ok(file.items.length >= 2);

  const r = await call('POST', `/backups/${b1.name}/restore`);
  assert.equal(r.status, 200);
  const titles = async () => (await store.loadTracker('kmr')).items.map((i) => i.title).sort();
  assert.deepEqual(await titles(), ['Art']);
  assert.equal((await store.loadTracker('kmr')).harnesses.length, 1);
  assert.deepEqual((await call('GET', '/backups')).body.map((x: { kind: string }) => x.kind).sort(), ['before-restore', 'manual']);

  // The safety backup undoes the restore, here from the downloaded file.
  const safety = (await call('GET', `/backups/${r.body.safety}`)).body;
  assert.equal((await call('POST', '/restore', { file: safety })).status, 200);
  assert.deepEqual(await titles(), ['Art changed', 'Story']);
  assert.equal((await call('POST', '/restore', { file: { nope: 1 } })).status, 400);

  // Deleting for good.
  const del = (await call('DELETE', `/items/${b}`, {})).body.deletionId;
  assert.equal((await call('DELETE', `/deleted/${del}`)).status, 200);
  assert.equal((await call('GET', '/deleted')).body.length, 0);
  assert.equal((await call('DELETE', `/backups/${b1.name}`)).status, 200);
  assert.equal((await call('GET', `/backups/${b1.name}`)).status, 400);
  assert.equal((await call('GET', '/backups/..%2Fsecret')).status, 400);
});
