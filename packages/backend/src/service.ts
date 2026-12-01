import {
  NEXT_LEVEL, TrackerView, isPlanLevel, moreToComeDefault, newDeletionId, newItemId, sessionId as makeSessionId, parseSessionId, todayIso,
  type Author, type DeletedEntry, type Item, type Level,
} from '@tracker/core';
import { VersionConflict, type Store } from './store/store.ts';

export class UserError extends Error {}

/** How long a deletion can be undone. */
export const RESTORE_HOURS = 48;

/** Fields that can be changed with update_item / PATCH. Everything else is managed by the tracker. */
export const EDITABLE = [
  'title', 'description', 'context', 'outcome', 'status', 'labels', 'estimate', 'planned', 'sessionType',
  'harness', 'harnessSettings', 'childOrder', 'moreToCome', 'links', 'color', 'parentId', 'position', 'actual',
] as const;
export type ItemPatch = Partial<Pick<Item, (typeof EDITABLE)[number]>>;

const nowIso = () => new Date().toISOString();

/** Write logic shared by the MCP server and the web API, so both follow the same rules. */
export class TrackerService {
  constructor(readonly store: Store, readonly trackerId: string, readonly author: Author, readonly today = todayIso()) {}
  /** The harness making changes, when the author is one ('claude' or 'claude:lisa@x.nl'). */
  get harnessId(): string | undefined { return this.author.includes('@') && !this.author.includes(':') ? undefined : this.author.split(':')[0]; }
  /** The person whose key the harness uses. */
  get user(): string | undefined { return this.author.includes(':') ? this.author.slice(this.author.indexOf(':') + 1) : undefined; }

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
    const moreToCome = fields.moreToCome ?? ((moreToComeDefault(level) && fields.status !== 'done') || undefined);
    applyPatch(item, { ...fields, moreToCome, parentId, position: fields.position ?? item.position }, this.today);
    if ((level === 'epic' || level === 'saga') && !item.planned.start) item.planned = { ...item.planned, start: this.today };
    if (!parentId && !item.color) item.color = v.nextColor();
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
    if (v.reaches(dep.id, id)) throw new UserError(`That would make a loop: ${dep.title} already waits on ${cur.title}.`);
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
    const n = Math.max(0, ...cur.comments.map((c) => Number(c.id.slice(1)) || 0)) + 1;
    next.comments.push({ id: `c${n}`, author: this.author, at: nowIso(), body: body.trim() });
    next.version = cur.version + 1;
    return this.save(next, cur.version);
  }

  async deleteComment(id: string, commentId: string): Promise<Item> {
    const v = await this.view();
    const cur = this.must(v, id);
    if (!cur.comments.some((c) => c.id === commentId)) throw new UserError(`No comment ${commentId} on ${cur.title}.`);
    const next = structuredClone(cur);
    next.comments = next.comments.filter((c) => c.id !== commentId);
    next.version = cur.version + 1;
    return this.save(next, cur.version);
  }

  /**
   * Deletes an item and everything under it. They stay restorable as a whole for 48 hours
   * (see restoreDeleted); other items that depended on any of them lose that dependency.
   */
  async deleteItem(id: string, expectedVersion?: number): Promise<{ deletionId: string; deleted: string[]; dependenciesRemoved: string[]; restorableUntil: string }> {
    const v = await this.view();
    const cur = this.must(v, id);
    if (expectedVersion !== undefined && cur.version !== expectedVersion) throw new VersionConflict(id, cur.version);
    const gone: Item[] = [];
    const walk = (i: Item) => { gone.push(i); v.children(i.id).forEach(walk); };
    walk(cur);
    const ids = new Set(gone.map((g) => g.id));
    const removed: DeletedEntry['dependenciesRemoved'] = [];
    for (const other of v.tracker.items) {
      if (ids.has(other.id)) continue;
      for (const d of other.dependsOn) if (ids.has(d)) removed.push({ itemId: other.id, dependsOnId: d });
    }
    const now = new Date();
    const entry: DeletedEntry = {
      id: newDeletionId(), rootId: cur.id, rootTitle: cur.title, rootLevel: cur.level, parentId: cur.parentId,
      itemCount: gone.length, deletedAt: now.toISOString(), deletedBy: this.author,
      expiresAt: new Date(now.getTime() + RESTORE_HOURS * 3600_000).toISOString(), dependenciesRemoved: removed,
    };
    // Keep the copy first, so nothing is lost if a later step fails.
    await this.store.putDeleted(this.trackerId, entry, gone);
    for (const otherId of new Set(removed.map((r) => r.itemId))) {
      const other = v.get(otherId)!;
      const next = { ...structuredClone(other), dependsOn: other.dependsOn.filter((d) => !ids.has(d)), version: other.version + 1 };
      await this.save(next, other.version);
    }
    // Children first, the item itself last, so a failure never leaves items without a parent.
    for (const g of gone.slice(1).reverse()) await this.store.deleteItem(this.trackerId, g.id, undefined);
    await this.store.deleteItem(this.trackerId, cur.id, cur.version);
    return { deletionId: entry.id, deleted: gone.map((g) => g.id), dependenciesRemoved: [...new Set(removed.map((r) => r.itemId))], restorableUntil: entry.expiresAt };
  }

  listDeleted(): Promise<DeletedEntry[]> { return this.store.listDeleted(this.trackerId); }

  async getDeleted(deletionId: string) {
    const d = await this.store.getDeleted(this.trackerId, deletionId);
    if (!d || d.entry.expiresAt <= new Date().toISOString()) throw new UserError(`No deletion ${deletionId}, or it is older than ${RESTORE_HOURS} hours.`);
    return d;
  }

  /** Puts a deleted item and everything under it back, with the dependencies others had on them. */
  async restoreDeleted(deletionId: string): Promise<{ restored: string[]; dependenciesRestored: string[] }> {
    const { entry, items } = await this.getDeleted(deletionId);
    const v = await this.view();
    if (entry.parentId && !v.get(entry.parentId)) {
      const parentDeletion = (await this.listDeleted()).find((d) => d.rootId === entry.parentId);
      throw new UserError(`The parent of ${entry.rootTitle} no longer exists.` +
        (parentDeletion ? ` Restore "${parentDeletion.rootTitle}" (${parentDeletion.id}) first.` : ''));
    }
    const clash = items.find((i) => v.get(i.id));
    if (clash) throw new UserError(`An item with id ${clash.id} exists again, so this can't be restored.`);
    // Parents before children.
    const depth = (i: Item) => { let d = 0, p = i.parentId; while (p && items.some((x) => x.id === p)) { d++; p = items.find((x) => x.id === p)!.parentId; } return d; };
    for (const i of [...items].sort((a, b) => depth(a) - depth(b))) await this.save({ ...i, version: i.version + 1 }, undefined);
    const after = await this.view();
    const back: string[] = [];
    for (const r of entry.dependenciesRemoved) {
      const other = after.get(r.itemId);
      if (!other || other.dependsOn.includes(r.dependsOnId)) continue;
      await this.save({ ...structuredClone(other), dependsOn: [...other.dependsOn, r.dependsOnId], version: other.version + 1 }, other.version);
      back.push(other.id);
    }
    await this.store.removeDeleted(this.trackerId, deletionId);
    return { restored: items.map((i) => i.id), dependenciesRestored: [...new Set(back)] };
  }

  async startSession(id: string, sessionType?: string, url?: string): Promise<{ item: Item; sessionId: string; view: TrackerView }> {
    const link = url ? checkLink(url) : undefined;
    const v = await this.view();
    const cur = this.must(v, id);
    const plan = isPlanLevel(cur.level);
    if (cur.status === 'done' && !plan) throw new UserError(`${cur.title} is already done. Set it back to todo first if there is more to do.`);
    if (cur.level === 'subtask') throw new UserError('A subtask is a step inside its task\'s session. Start a session on the task instead.');
    const type = sessionType ?? cur.sessionType ?? v.tracker.sessionTypes[0]?.id;
    if (!type || !v.tracker.sessionTypes.some((t) => t.id === type)) throw new UserError(`Unknown session type ${sessionType}.`);
    const next = structuredClone(cur);
    const sid = makeSessionId(id, cur.sessions.length + 1);
    next.sessions.push({ id: sid, harness: this.harnessId ?? this.author, ...(this.user ? { user: this.user } : {}), type, startedAt: nowIso(), ...(link ? { url: link } : {}), ...(plan ? { kind: 'plan' as const } : {}) });
    // A planning chat leaves the status alone; working on a task puts it in progress.
    if (!plan && next.status === 'todo') { next.status = 'in_progress'; next.actual = { ...next.actual, start: next.actual.start ?? this.today }; }
    next.version = cur.version + 1;
    await this.save(next, cur.version);
    return { item: next, sessionId: sid, view: await this.view() };
  }

  /** Sets or clears the link to a session's chat. */
  async linkSession(sid: string, url: string | undefined): Promise<Item> {
    const link = url?.trim() ? checkLink(url) : undefined;
    const parsed = parseSessionId(sid);
    if (!parsed) throw new UserError(`Not a session id: ${sid}.`);
    const v = await this.view();
    const cur = this.must(v, parsed.itemId);
    const next = structuredClone(cur);
    const s = next.sessions.find((x) => x.id === sid);
    if (!s) throw new UserError(`No session ${sid}.`);
    if (link) s.url = link; else delete s.url;
    next.version = cur.version + 1;
    return this.save(next, cur.version);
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

/** A link to a chat: a web address or an app link like claude:// or codex://. Never script or data links. */
export function checkLink(raw: string): string {
  const url = raw.trim();
  const m = /^([a-z][a-z0-9+.-]*):\/\/\S+$/i.exec(url);
  if (!m || ['javascript', 'data', 'vbscript', 'file', 'blob'].includes(m[1].toLowerCase())) {
    throw new UserError('A session link must be a web address or an app link, like https://claude.ai/chat/… or codex://threads/….');
  }
  if (url.length > 2000) throw new UserError('That link is too long.');
  return url;
}

function applyPatch(item: Item, patch: ItemPatch, today: string) {
  const before = item.status;
  Object.assign(item, patch);
  // null clears a field, e.g. { harness: null } to inherit the harness again.
  for (const [k, val] of Object.entries(patch)) if (val === null && k !== 'parentId') delete (item as unknown as Record<string, unknown>)[k];
  if (item.moreToCome && item.level === 'subtask') throw new UserError('A subtask has no children, so nothing more can come.');
  // Done means nothing more is coming.
  if (!item.moreToCome || (patch.status === 'done' && patch.moreToCome === undefined)) delete item.moreToCome;
  if (patch.status && patch.status !== before && patch.actual === undefined) {
    if (patch.status === 'in_progress') item.actual = { ...item.actual, start: item.actual.start ?? today };
    if (patch.status === 'done') item.actual = { start: item.actual.start ?? today, end: today };
    if (patch.status === 'todo') item.actual = { ...item.actual, end: undefined };
  }
}

