import {
  NEXT_LEVEL, TrackerView, newItemId, sessionId as makeSessionId, parseSessionId, todayIso,
  type Author, type Item, type Level,
} from '@tracker/core';
import { VersionConflict, type Store } from './store/store.ts';

export class UserError extends Error {}

/** Fields that can be changed with update_item / PATCH. Everything else is managed by the tracker. */
export const EDITABLE = [
  'title', 'description', 'context', 'outcome', 'status', 'labels', 'estimate', 'planned', 'sessionType',
  'harness', 'harnessSettings', 'childOrder', 'links', 'color', 'parentId', 'position', 'actual',
] as const;
export type ItemPatch = Partial<Pick<Item, (typeof EDITABLE)[number]>>;

const nowIso = () => new Date().toISOString();

/** Write logic shared by the MCP server and the web API, so both follow the same rules. */
export class TrackerService {
  constructor(readonly store: Store, readonly trackerId: string, readonly author: Author, readonly today = todayIso()) {}

  async view(): Promise<TrackerView> {
    return new TrackerView(await this.store.loadTracker(this.trackerId), this.today);
  }

  private async save(item: Item, expected: number | undefined) {
    item.updatedAt = nowIso();
    item.updatedBy = this.author;
    await this.store.putItem(this.trackerId, item, expected);
    return item;
  }
  private must(v: TrackerView, id: string): Item {
    const i = v.get(id);
    if (!i) throw new UserError(`No item with id ${id}.`);
    return i;
  }

  async createItem(parentId: string | null, level: Level, fields: ItemPatch & { title: string }): Promise<Item> {
    const v = await this.view();
    const parent = parentId ? this.must(v, parentId) : undefined;
    if (parent) {
      if (NEXT_LEVEL[parent.level] !== level) throw new UserError(`A ${parent.level} can only hold a ${NEXT_LEVEL[parent.level] ?? 'nothing'}, not a ${level}.`);
    } else if (level !== 'epic' && level !== 'saga') {
      throw new UserError(`Only an epic or saga can be created without a parent.`);
    }
    if (!fields.title?.trim()) throw new UserError('A title is required.');
    const siblings = v.children(parentId);
    let id = newItemId(level);
    while (v.get(id)) id = newItemId(level);
    const item: Item = {
      id, level, title: fields.title.trim(), parentId, position: Math.max(0, ...siblings.map((s) => s.position)) + 1,
      childOrder: 'unordered', status: 'todo', dependsOn: [], labels: [], planned: {}, actual: {}, description: '',
      links: [], sessions: [], comments: [], updatedAt: '', updatedBy: this.author, version: 1,
    };
    applyPatch(item, { ...fields, parentId, position: fields.position ?? item.position }, this.today);
    if ((level === 'epic' || level === 'saga') && !item.planned.start) item.planned = { ...item.planned, start: this.today };
    return this.save(item, undefined);
  }

  async updateItem(id: string, patch: ItemPatch, expectedVersion?: number): Promise<Item> {
    const v = await this.view();
    const cur = this.must(v, id);
    const expected = expectedVersion ?? cur.version;
    if (cur.version !== expected) throw new VersionConflict(id, cur.version);
    for (const k of Object.keys(patch)) if (!(EDITABLE as readonly string[]).includes(k)) throw new UserError(`Field ${k} can't be changed directly.`);
    if (patch.parentId !== undefined && patch.parentId !== cur.parentId) {
      const np = patch.parentId ? this.must(v, patch.parentId) : undefined;
      if (np ? NEXT_LEVEL[np.level] !== cur.level : cur.level !== 'epic' && cur.level !== 'saga') throw new UserError(`A ${cur.level} can't move there.`);
      if (np && [np, ...v.ancestors(np)].some((a) => a.id === id)) throw new UserError('An item can\'t move inside itself.');
    }
    const next = structuredClone(cur);
    applyPatch(next, patch, this.today);
    next.version = cur.version + 1;
    return this.save(next, expected);
  }

  async addDependency(id: string, dependsOnId: string): Promise<Item> {
    const v = await this.view();
    const cur = this.must(v, id);
    const dep = this.must(v, dependsOnId);
    if (id === dependsOnId) throw new UserError('An item can\'t depend on itself.');
    if (reaches(v, dep.id, id)) throw new UserError(`That would make a loop: ${dep.title} already waits on ${cur.title}.`);
    if (cur.dependsOn.includes(dependsOnId)) return cur;
    const next = { ...structuredClone(cur), dependsOn: [...cur.dependsOn, dependsOnId], version: cur.version + 1 };
    return this.save(next, cur.version);
  }

  async removeDependency(id: string, dependsOnId: string): Promise<Item> {
    const v = await this.view();
    const cur = this.must(v, id);
    const next = { ...structuredClone(cur), dependsOn: cur.dependsOn.filter((d) => d !== dependsOnId), version: cur.version + 1 };
    return this.save(next, cur.version);
  }

  async addComment(id: string, body: string): Promise<Item> {
    const v = await this.view();
    const cur = this.must(v, id);
    if (!body.trim()) throw new UserError('A comment needs text.');
    const next = structuredClone(cur);
    next.comments.push({ id: `c${cur.comments.length + 1}`, author: this.author, at: nowIso(), body: body.trim() });
    next.version = cur.version + 1;
    return this.save(next, cur.version);
  }

  async startSession(id: string, sessionType?: string): Promise<{ item: Item; sessionId: string; view: TrackerView }> {
    const v = await this.view();
    const cur = this.must(v, id);
    if (cur.status === 'done') throw new UserError(`${cur.title} is already done. Set it back to todo first if there is more to do.`);
    const type = sessionType ?? cur.sessionType ?? v.tracker.sessionTypes[0]?.id;
    if (!type || !v.tracker.sessionTypes.some((t) => t.id === type)) throw new UserError(`Unknown session type ${sessionType}.`);
    const next = structuredClone(cur);
    const sid = makeSessionId(id, cur.sessions.length + 1);
    next.sessions.push({ id: sid, harness: this.author, type, startedAt: nowIso() });
    if (next.status === 'todo') { next.status = 'in_progress'; next.actual = { ...next.actual, start: next.actual.start ?? this.today }; }
    next.version = cur.version + 1;
    await this.save(next, cur.version);
    return { item: next, sessionId: sid, view: await this.view() };
  }

  async endSession(sid: string): Promise<Item> {
    const parsed = parseSessionId(sid);
    if (!parsed) throw new UserError(`Not a session id: ${sid}.`);
    const v = await this.view();
    const cur = this.must(v, parsed.itemId);
    const next = structuredClone(cur);
    const s = next.sessions.find((x) => x.id === sid);
    if (!s) throw new UserError(`No session ${sid}.`);
    s.endedAt = nowIso();
    next.version = cur.version + 1;
    return this.save(next, cur.version);
  }
}

function applyPatch(item: Item, patch: ItemPatch, today: string) {
  const before = item.status;
  Object.assign(item, patch);
  if (patch.status && patch.status !== before && patch.actual === undefined) {
    if (patch.status === 'in_progress') item.actual = { ...item.actual, start: item.actual.start ?? today };
    if (patch.status === 'done') item.actual = { start: item.actual.start ?? today, end: today };
    if (patch.status === 'todo') item.actual = { ...item.actual, end: undefined };
  }
}

/** Does `from` (or anything it waits on) already wait on `target`? */
function reaches(v: TrackerView, from: string, target: string, seen = new Set<string>()): boolean {
  if (from === target) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  const i = v.get(from);
  if (!i) return false;
  return i.dependsOn.some((d) => reaches(v, d, target, seen)) || (!!i.parentId && reaches(v, i.parentId, target, seen));
}
