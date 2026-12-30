import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrackerView, buildBrief, type Item, type Tracker } from '../src/index.ts';

const item = (o: Partial<Item> & Pick<Item, 'id' | 'level' | 'title'>): Item => ({
  parentId: null, position: 1, childOrder: 'unordered', status: 'todo', dependsOn: [], labels: [],
  planned: {}, actual: {}, description: '', links: [], sessions: [], comments: [],
  updatedAt: '2026-11-28T00:00:00Z', updatedBy: 'simon', version: 1, ...o,
});

const tracker = (items: Item[]): Tracker => ({
  id: 'kmr', name: 'KMR Tracker', description: 'A cube.', context: 'Simon decides.', owner: 'simon',
  sessionTypes: [
    { id: 'car', name: 'Car', minutes: 25, style: 'One question at a time.' },
    { id: 'desk', name: 'Desk', minutes: 120, style: 'Lists are fine.' },
  ],
  defaultCapacity: { car: 6, desk: 2 }, weeks: [],
  harnesses: [{ id: 'claude', name: 'Claude', createdAt: '2026-11-28', context: 'Use Claude Docs.', keys: [] }],
  items,
});

const items = [
  item({ id: 'e-story', level: 'epic', title: 'Story', planned: { start: '2026-09-01' }, harness: 'claude', context: 'Rarity is frequency.' }),
  item({ id: 'f-ald', level: 'feature', title: 'Aldous graves', parentId: 'e-story', childOrder: 'ordered' }),
  item({ id: 't-1', level: 'task', title: 'Rework Aldous', parentId: 'f-ald', position: 1, sessionType: 'car', estimate: { car: 1 } }),
  item({ id: 't-2', level: 'task', title: 'Second grave', parentId: 'f-ald', position: 2, sessionType: 'car', estimate: { car: 1 } }),
  item({ id: 'f-shared', level: 'feature', title: 'Shared cards', parentId: 'e-story', position: 2, dependsOn: ['f-ald'], estimate: { car: 1 } }),
  item({ id: 't-3', level: 'task', title: 'Otto + Wendel', parentId: 'f-shared', sessionType: 'car', estimate: { car: 2 } }),
];

test('ready and waiting follow order and dependencies', () => {
  const v = new TrackerView(tracker(items), '2026-11-28');
  assert.equal(v.isReady(v.get('t-1')!), true);
  assert.deepEqual(v.blockers(v.get('t-2')!), [{ id: 't-1', reason: 'comes after' }]);
  assert.deepEqual(v.blockers(v.get('t-3')!), [{ id: 'f-ald', reason: 'parent depends on' }]);
});

test('estimate warning when children exceed the parent', () => {
  const v = new TrackerView(tracker(items), '2026-11-28');
  assert.equal(v.estimateWarning(v.get('f-shared')!), true);
  assert.equal(v.estimateWarning(v.get('f-ald')!), false);
});

test('forecast respects capacity and dependencies', () => {
  const t = tracker(items);
  t.defaultCapacity = { car: 1, desk: 0 };
  const v = new TrackerView(t, '2026-11-28'); // a Saturday; week of 23 Nov
  assert.deepEqual(v.forecast(v.get('t-1')!), { start: '2026-11-28', end: '2026-11-29' });
  assert.deepEqual(v.forecast(v.get('t-2')!), { start: '2026-11-30', end: '2026-12-06' });
  assert.equal(v.forecast(v.get('t-3')!)?.end, '2026-12-20');
});

test('brief has every layer in order', () => {
  const v = new TrackerView(tracker(items), '2026-11-28');
  const b = buildBrief(v, v.get('t-2')!, { sessionId: 't-2~1' });
  const order = ['# KMR Tracker', '## Start here', '## Guides', '## This tracker', '## Harness: Claude', '## Session type: Car', '## Epic: Story', '## Feature: Aldous graves', '## Your task: Second grave'];
  let last = -1;
  for (const h of order) { const at = b.indexOf(h); assert.ok(at > last, `${h} out of order`); last = at; }
  assert.match(b, /1\. Rework Aldous \(t-1, ready\)/);
  assert.match(b, /still waits on Rework Aldous/);
});

test('brief shows an item\'s actual outcome, apart from its expected outcome', () => {
  const v = new TrackerView(tracker(items.map((i) => i.id === 't-1'
    ? { ...i, status: 'in_progress' as const, description: 'Make: graves.', outcome: 'Half the graves placed.' } : i)), '2026-11-28');
  const b = buildBrief(v, v.get('t-1')!);
  assert.doesNotMatch(b, /no expected outcome yet/);
  assert.match(buildBrief(v, v.get('t-2')!), /no expected outcome yet/);
  assert.match(b, /## Your task: Rework Aldous[^]*Make: graves\.\nActual outcome so far: Half the graves placed\./);
});

test('progress counts units of work, or a unit\'s subtasks', () => {
  const extra = [
    item({ id: 's-1', level: 'subtask', title: 'Step one', parentId: 't-1', status: 'done' }),
    item({ id: 's-2', level: 'subtask', title: 'Step two', parentId: 't-1' }),
  ];
  const v = new TrackerView(tracker([...items.map((i) => i.id === 't-2' ? { ...i, status: 'done' as const } : i), ...extra]), '2026-11-28');
  assert.deepEqual(v.progress(v.get('e-story')!), { done: 1, total: 3 });
  assert.deepEqual(v.progress(v.get('f-ald')!), { done: 1, total: 2 });
  assert.deepEqual(v.progress(v.get('t-1')!), { done: 1, total: 2 });
  assert.deepEqual(v.progress(v.get('t-3')!), { done: 0, total: 0 });
});

test('more to come keeps progress below 100%', () => {
  const v = new TrackerView(tracker(items.map((i) =>
    i.id === 'f-ald' ? { ...i, moreToCome: true } : i.id === 't-1' || i.id === 't-2' ? { ...i, status: 'done' as const } : i)), '2026-11-28');
  assert.deepEqual(v.progress(v.get('f-ald')!), { done: 2, total: 3 });
  assert.deepEqual(v.progress(v.get('e-story')!), { done: 2, total: 4 });
});

test('dates come from actual, then planned, then forecast, for start and end apart', () => {
  const mk = (o: Partial<Item>, kids: Item[] = []) => { const v = new TrackerView(tracker([item({ id: 'e-x', level: 'epic', title: 'X', estimate: { car: 1 }, ...o }), ...kids]), '2026-11-28'); return v.dates(v.get('e-x')!); };
  assert.deepEqual(mk({ actual: { start: '2026-10-05' }, planned: { start: '2026-10-01', end: '2027-02-01' } }),
    { start: '2026-10-05', end: '2027-02-01', startFrom: 'actual', endFrom: 'planned' });
  assert.deepEqual(mk({ actual: { start: '2026-10-05' } }),
    { start: '2026-10-05', end: '2026-11-29', startFrom: 'actual', endFrom: 'forecast' });
  assert.deepEqual(mk({ planned: { start: '2026-11-01' } }), { start: '2026-11-01', end: '2026-11-29', startFrom: 'planned', endFrom: 'forecast' });
  assert.equal(mk({})!.startFrom, 'forecast');
  // Without dates of its own, finished work under it counts too.
  assert.equal(mk({}, [item({ id: 'f-y', level: 'feature', title: 'Y', parentId: 'e-x', status: 'done', actual: { start: '2025-01-01', end: '2025-02-01' } })])!.start, '2025-01-01');
  // A planned end before the actual start never gives a bar that runs backwards.
  assert.equal(mk({ actual: { start: '2026-10-05' }, planned: { end: '2026-09-01' } })!.end, '2026-10-05');
  assert.equal(mk({ estimate: undefined }, [item({ id: 'f-y', level: 'feature', title: 'Y', parentId: 'e-x', status: 'done' })]), undefined);
});

test('the status of epics and sagas follows from their children', () => {
  const st = (kids: Item['status'][], o: Partial<Item> = {}) => {
    const v = new TrackerView(tracker([
      item({ id: 'g-1', level: 'saga', title: 'Saga' }),
      // What is stored on an epic doesn't count.
      item({ id: 'e-1', level: 'epic', title: 'Epic', parentId: 'g-1', status: 'done', ...o }),
      ...kids.map((status, n) => item({ id: `f-${n}`, level: 'feature', title: `F${n}`, parentId: 'e-1', position: n, status })),
    ]), '2026-11-28');
    return [v.get('e-1')!.status, v.get('g-1')!.status];
  };
  assert.deepEqual(st([]), ['todo', 'todo']);
  assert.deepEqual(st([], { moreToCome: true }), ['todo', 'todo']);
  assert.deepEqual(st(['todo', 'todo']), ['todo', 'todo']);
  assert.deepEqual(st(['todo', 'in_progress']), ['in_progress', 'in_progress']);
  assert.deepEqual(st(['done', 'todo']), ['in_progress', 'in_progress']);
  assert.deepEqual(st(['done', 'done']), ['done', 'done']);
  assert.deepEqual(st(['done', 'done'], { moreToCome: true }), ['in_progress', 'in_progress']);
});

test('a feature keeps the status it was given, and the view leaves the stored items alone', () => {
  const stored = [
    item({ id: 'e-1', level: 'epic', title: 'Epic' }),
    item({ id: 'f-1', level: 'feature', title: 'F', parentId: 'e-1' }),
    item({ id: 't-1', level: 'task', title: 'T', parentId: 'f-1', status: 'done' }),
    item({ id: 'f-2', level: 'feature', title: 'G', parentId: 'e-1', status: 'done', actual: { start: '2026-10-01', end: '2026-10-09' } }),
  ];
  const v = new TrackerView(tracker(stored), '2026-11-28');
  assert.equal(v.get('f-1')!.status, 'todo');
  assert.equal(v.get('e-1')!.status, 'in_progress');
  assert.equal(stored[0].status, 'todo');
  assert.deepEqual(v.actualOf(v.get('e-1')!), { start: '2026-10-01', end: undefined });
});
