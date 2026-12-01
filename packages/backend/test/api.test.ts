import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store/memory.ts';
import { createHandler } from '../src/api/handler.ts';

test('web api: a new deployment gets a tracker on the first sign-in, and its title can be changed', async () => {
  const store = new MemoryStore();
  const api = createHandler(() => store, 'other');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await api({ rawPath: `/api${path}`, headers: {},
      requestContext: { http: { method }, authorizer: { jwt: { claims: { email: 'Ann@Example.com' } } } },
      body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false } as never);
    return { status: r.statusCode!, body: JSON.parse(r.body as string) };
  };
  const first = await call('GET', '/tracker');
  assert.equal(first.status, 200);
  assert.equal(first.body.tracker.name, 'Tracker');
  assert.equal(first.body.tracker.owner, 'ann@example.com');
  assert.equal(first.body.tracker.setup, 'pending');
  const lines = [{ id: 'l-1', date: '2027-03-01', name: 'Release', emoji: '🚀' }];
  assert.equal((await call('PUT', '/settings', { name: 'Other project', lines, setup: null })).status, 200);
  const t = await store.loadTracker('other');
  assert.equal(t.name, 'Other project');
  assert.deepEqual(t.lines, lines);
  assert.equal('setup' in t, false);
});
