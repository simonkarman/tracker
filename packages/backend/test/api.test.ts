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
  assert.equal((await call('PUT', '/settings', { name: 'Other project' })).status, 200);
  assert.equal((await store.loadTracker('other')).name, 'Other project');
});
