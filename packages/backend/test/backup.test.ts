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
