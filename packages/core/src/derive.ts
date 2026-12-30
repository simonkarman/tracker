import type { HarnessId, Item, ItemId, DateRange, Level, Sessions, SessionType, Status, Tracker, WeekCapacity } from './model.ts';
import { addDays, mondayOf, maxDate, minDate } from './dates.ts';
import { NEXT_LEVEL } from './ids.ts';

export type DateSource = 'actual' | 'planned' | 'forecast';
export type BlockReason = 'depends on' | 'parent depends on' | 'comes after';
export interface Blocker { id: ItemId; reason: BlockReason }

/**
 * Read-only view over one tracker's items with everything the tool works out:
 * tree navigation, ready and waiting, estimates, warnings and the forecast.
 * Nothing in here is stored.
 */
export class TrackerView {
  readonly byId = new Map<ItemId, Item>();
  private readonly kids = new Map<ItemId | null, Item[]>();
  private forecastCache?: Map<ItemId, { s: number; e: number }>;
  private capacityCache?: Map<number, { avail: Sessions; used: Sessions }>;

  /** The tracker, with the status of every saga and epic worked out. */
  readonly tracker: Tracker;

  constructor(tracker: Tracker, readonly today: string) {
    const items = tracker.items.map((i) => (rollsUp(i.level) ? { ...i } : i));
    this.tracker = { ...tracker, items };
    for (const i of items) this.byId.set(i.id, i);
    for (const i of items) {
      const list = this.kids.get(i.parentId) ?? [];
      list.push(i);
      this.kids.set(i.parentId, list);
    }
    for (const list of this.kids.values()) list.sort((a, b) => a.position - b.position);
    // Epics first: a saga's status follows from theirs.
    for (const level of ['epic', 'saga'] as const) for (const i of items) if (i.level === level) i.status = this.rolledUpStatus(i);
  }
  /** Done when all children are and no more are to come, to do when none has started, else in progress. */
  private rolledUpStatus(i: Item): Status {
    const kids = this.children(i.id);
    if (kids.every((c) => c.status === 'todo')) return 'todo';
    return !i.moreToCome && kids.every((c) => c.status === 'done') ? 'done' : 'in_progress';
  }

  get(id: ItemId): Item | undefined { return this.byId.get(id); }
  children(id: ItemId | null): Item[] { return this.kids.get(id) ?? []; }
  /** Children that are real work (everything but subtasks). */
  work(id: ItemId | null): Item[] { return this.children(id).filter((c) => c.level !== 'subtask'); }
  subtasks(id: ItemId): Item[] { return this.children(id).filter((c) => c.level === 'subtask'); }
  ancestors(i: Item): Item[] {
    const out: Item[] = [];
    let p = i.parentId ? this.byId.get(i.parentId) : undefined;
    while (p) { out.push(p); p = p.parentId ? this.byId.get(p.parentId) : undefined; }
    return out; // nearest parent first
  }
  root(i: Item): Item { const a = this.ancestors(i); return a.length ? a[a.length - 1] : i; }
  /** The colour of an item: its root's own colour, or one from the palette by the root's place. */
  colorOf(i: Item): string {
    const r = this.root(i);
    return r.color ?? EPIC_COLORS[Math.max(0, this.children(null).indexOf(r)) % EPIC_COLORS.length];
  }
  /** A colour for a new root item: the first palette colour no other root uses yet. */
  nextColor(): string {
    const used = new Set(this.children(null).map((r) => this.colorOf(r).toLowerCase()));
    return EPIC_COLORS.find((c) => !used.has(c)) ?? EPIC_COLORS[this.children(null).length % EPIC_COLORS.length];
  }
  /** A unit of work: no children apart from subtasks. Forecasts are built from units. */
  isUnit(i: Item): boolean { return i.level !== 'subtask' && this.work(i.id).length === 0; }
  /**
   * How much of an item is done, counted in units of work (tasks, or items without work under them).
   * A unit counts its subtasks instead. An item marked moreToCome counts one extra unit that is never
   * done, at its own level and at every item that has it below. Returns total 0 when there is nothing to count.
   */
  progress(i: Item): { done: number; total: number } {
    if (this.isUnit(i)) {
      const st = this.subtasks(i.id);
      return { done: st.filter((x) => x.status === 'done').length, total: st.length + (i.moreToCome ? 1 : 0) };
    }
    let done = 0, total = i.moreToCome ? 1 : 0;
    const walk = (id: ItemId) => {
      for (const c of this.work(id)) {
        if (this.isUnit(c)) { total++; if (c.status === 'done') done++; } else { if (c.moreToCome && c.status !== 'done') total++; walk(c.id); }
      }
    };
    walk(i.id);
    return { done, total };
  }
  /** Does `from` (or anything it or its parents wait on) already wait on `target`? Then `target` can't depend on `from`. */
  reaches(from: ItemId, target: ItemId, seen = new Set<ItemId>()): boolean {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    const i = this.get(from);
    if (!i) return false;
    return i.dependsOn.some((d) => this.reaches(d, target, seen)) || (!!i.parentId && this.reaches(i.parentId, target, seen));
  }
  dependents(id: ItemId): Item[] { return this.tracker.items.filter((x) => x.dependsOn.includes(id)); }

  harnessOf(i: Item): { id: HarnessId; from?: Item } | undefined {
    if (i.harness) return { id: i.harness };
    for (const a of this.ancestors(i)) if (a.harness) return { id: a.harness, from: a };
    return undefined;
  }

  /** Where Start opens a session: the nearest level that sets one, else the harness default. */
  destinationOf(i: Item, harnessId: HarnessId): string | undefined {
    for (const x of [i, ...this.ancestors(i)]) {
      const d = x.harnessSettings?.[harnessId]?.destination;
      if (d) return d;
    }
    return this.tracker.harnesses.find((h) => h.id === harnessId)?.destination;
  }

  /** Everything still open that this item waits on: own dependencies, parents' dependencies, and the sibling before it when ordered. */
  blockers(i: Item): Blocker[] {
    const out: Blocker[] = [];
    let n: Item | undefined = i;
    while (n) {
      for (const d of n.dependsOn) {
        const x = this.byId.get(d);
        if (x && x.status !== 'done') out.push({ id: d, reason: n === i ? 'depends on' : 'parent depends on' });
      }
      const p: Item | undefined = n.parentId ? this.byId.get(n.parentId) : undefined;
      if (p && p.childOrder === 'ordered' && n.level !== 'subtask') {
        const cur = n;
        const prev = this.work(p.id).filter((s) => s.position < cur.position).pop();
        if (prev && prev.status !== 'done') out.push({ id: prev.id, reason: 'comes after' });
      }
      n = p;
    }
    return out;
  }
  isReady(i: Item): boolean { return i.status === 'todo' && this.blockers(i).length === 0; }
  statusWord(i: Item): 'done' | 'in progress' | 'ready' | 'waiting' {
    return i.status === 'done' ? 'done' : i.status === 'in_progress' ? 'in progress' : this.isReady(i) ? 'ready' : 'waiting';
  }

  /** The estimate of a unit; a task without one counts as one session of its type. */
  estimateOf(i: Item): Sessions | undefined {
    return i.estimate ?? (i.sessionType ? { [i.sessionType]: 1 } : undefined);
  }
  childEstimate(i: Item): Sessions | undefined {
    const w = this.work(i.id);
    if (!w.length) return undefined;
    const sum: Sessions = {};
    for (const c of w) addInto(sum, c.estimate ?? this.childEstimate(c) ?? this.estimateOf(c) ?? {});
    return total(sum) ? sum : undefined;
  }
  estimateWarning(i: Item): boolean {
    const c = this.childEstimate(i);
    if (!i.estimate || !c) return false;
    return Object.keys(c).some((k) => (c[k] ?? 0) > (i.estimate?.[k] ?? 0));
  }

  // ---------- forecast ----------

  weekStart(index: number): string { return addDays(mondayOf(this.today), index * 7); }
  weekIndex(date: string): number {
    const ms = Date.parse(mondayOf(date) + 'T00:00:00Z') - Date.parse(mondayOf(this.today) + 'T00:00:00Z');
    return Math.round(ms / (7 * 864e5));
  }
  capacity(index: number): { avail: Sessions; used: Sessions } {
    this.ensureForecast();
    return this.capacityFor(index);
  }
  private capacityFor(index: number) {
    const cache = (this.capacityCache ??= new Map());
    let c = cache.get(index);
    if (!c) {
      const week: WeekCapacity | undefined = this.tracker.weeks.find((w) => w.week === this.weekStart(index));
      c = { avail: { ...this.tracker.defaultCapacity, ...(week?.sessions ?? {}) }, used: {} };
      cache.set(index, c);
    }
    return c;
  }

  /** Fill weekly capacity in tree order, waiting for blockers and planned starts. */
  private ensureForecast() {
    if (this.forecastCache) return;
    const fc = new Map<ItemId, { s: number; e: number }>();
    this.forecastCache = fc;
    const busy = new Set<ItemId>();
    const endWeek = (id: ItemId): number => {
      const i = this.byId.get(id);
      if (!i || i.status === 'done') return -1;
      if (this.isUnit(i)) { schedule(i); return fc.get(id)?.e ?? -1; }
      let m = -1;
      for (const c of this.work(id)) m = Math.max(m, endWeek(c.id));
      return m;
    };
    const schedule = (i: Item) => {
      if (fc.has(i.id) || busy.has(i.id) || i.status === 'done') return;
      busy.add(i.id);
      let w = 0;
      for (const a of [i, ...this.ancestors(i)]) if (a.planned.start) w = Math.max(w, this.weekIndex(a.planned.start));
      for (const b of this.blockers(i)) w = Math.max(w, endWeek(b.id));
      const rem: Sessions = { ...(this.estimateOf(i) ?? {}) };
      if (i.status === 'in_progress') for (const s of i.sessions) if (rem[s.type]) rem[s.type] = (rem[s.type] ?? 0) - 1;
      if (!total(rem)) { fc.set(i.id, { s: w, e: w }); return; }
      let first = -1;
      while (w < 600) {
        const k = this.capacityFor(w);
        let took = 0;
        for (const t of Object.keys(rem)) {
          const n = Math.min(rem[t] ?? 0, Math.max(0, (k.avail[t] ?? 0) - (k.used[t] ?? 0)));
          if (n > 0) { k.used[t] = (k.used[t] ?? 0) + n; rem[t] = (rem[t] ?? 0) - n; took += n; }
        }
        if (took && first < 0) first = w;
        if (!total(rem)) break;
        w++;
      }
      fc.set(i.id, { s: first < 0 ? w : first, e: w });
    };
    const walk = (id: ItemId | null) => {
      for (const c of this.children(id)) {
        if (this.isUnit(c) && c.status !== 'done') schedule(c);
        walk(c.id);
      }
    };
    walk(null);
  }

  /** Forecast dates for an item, from its open units. */
  forecast(i: Item): { start: string; end: string } | undefined {
    this.ensureForecast();
    let s = Infinity, e = -1;
    const walk = (n: Item) => {
      if (n.status === 'done') return;
      if (this.isUnit(n)) {
        const f = this.forecastCache!.get(n.id);
        if (f && f.s >= 0) { s = Math.min(s, f.s); e = Math.max(e, f.e); }
      } else this.work(n.id).forEach(walk);
    };
    walk(i);
    if (e < 0) return undefined;
    return { start: maxDate(this.weekStart(s), this.today), end: addDays(this.weekStart(e), 6) };
  }
  /** When an item actually ran. For a saga or epic, what isn't set by hand follows from its children. */
  actualOf(i: Item): DateRange {
    if (!rollsUp(i.level)) return i.actual;
    const kids = this.children(i.id).map((c) => this.actualOf(c));
    const starts = kids.flatMap((d) => d.start ?? []), ends = kids.flatMap((d) => d.end ?? []);
    return {
      start: i.actual.start ?? (starts.length ? starts.reduce(minDate) : undefined),
      end: i.actual.end ?? (i.status === 'done' && ends.length ? ends.reduce(maxDate) : undefined),
    };
  }
  /**
   * When an item runs, for the timeline. The start and the end are picked separately: the actual date, else
   * the planned one, else what follows from the work under it and the forecast.
   */
  dates(i: Item): { start: string; end: string; startFrom: DateSource; endFrom: DateSource } | undefined {
    const actual = this.actualOf(i);
    const pick = (k: 'start' | 'end'): [string, DateSource] | undefined =>
      actual[k] ? [actual[k]!, 'actual'] : i.planned[k] ? [i.planned[k]!, 'planned'] : undefined;
    let s = pick('start'), e = pick('end');
    if (!s || !e) {
      const under = this.work(i.id).map((c) => this.dates(c)).filter((d) => d !== undefined);
      const f = this.forecast(i);
      const starts = [...under.map((d) => d.start), ...(f ? [f.start] : [])], ends = [...under.map((d) => d.end), ...(f ? [f.end] : [])];
      if (!s && starts.length) s = [starts.reduce(minDate), 'forecast'];
      if (!e && ends.length) e = [ends.reduce(maxDate), 'forecast'];
    }
    // One of the two is still unknown: started work runs until today at least, anything else is a moment.
    if (s && !e) e = [i.status === 'in_progress' ? maxDate(s[0], this.today) : s[0], 'forecast'];
    if (e && !s) s = [e[0], 'forecast'];
    if (!s || !e) return undefined;
    // The two can come from different places and cross; then the one that was set wins.
    if (s[0] > e[0]) { if (s[1] === 'forecast') s = [e[0], s[1]]; else e = [s[0], e[1]]; }
    return { start: s[0], end: e[0], startFrom: s[1], endFrom: e[1] };
  }
  runsPastPlannedEnd(i: Item): boolean {
    if (i.status === 'done' || !i.planned.end) return false;
    const f = this.forecast(i);
    return !!f && f.end > i.planned.end;
  }

  sessionType(id: string | undefined): SessionType | undefined {
    return this.tracker.sessionTypes.find((t) => t.id === id) ?? this.tracker.sessionTypes[0];
  }
}

/** Colours for epics and sagas in the timeline. */
export const EPIC_COLORS = ['#14a08b', '#8a6fcb', '#3f86c7', '#d4588c', '#cf7a34', '#6aa232', '#3a94ad', '#c98f2e', '#6b7d8c', '#a4865e'];

/** Whether the status follows from the children instead of being set: sagas and epics. */
export const rollsUp = (level: Level): boolean => level === 'saga' || level === 'epic';

/** Whether a new item expects more children by default: only sagas and epics. */
export const moreToComeDefault = (level: Item['level']): boolean => level === 'saga' || level === 'epic';

/**
 * The levels an item and everything under it get when it moves under another parent (null: the top).
 * A level follows from the place in the tree. Returns the reason when the move isn't possible.
 */
export function levelsAfterMove(v: TrackerView, item: Item, parentId: ItemId | null): Map<ItemId, Level> | string {
  const parent = parentId ? v.get(parentId) : undefined;
  if (parentId && !parent) return `No item with id ${parentId}.`;
  if (item.level === 'saga') return parent ? 'A saga stays at the top.' : new Map(levelsUnder(v, item, 'saga')!);
  if (parent && [parent, ...v.ancestors(parent)].some((a) => a.id === item.id)) return 'An item can\'t move inside itself.';
  const level = parent ? NEXT_LEVEL[parent.level] : 'epic';
  const levels = level && levelsUnder(v, item, level);
  return levels ?? `${item.title} doesn't fit there: something would end up deeper than a subtask.`;
}
function levelsUnder(v: TrackerView, item: Item, level: Level): Map<ItemId, Level> | undefined {
  const out = new Map<ItemId, Level>([[item.id, level]]);
  for (const c of v.children(item.id)) {
    const next = NEXT_LEVEL[level], sub = next && levelsUnder(v, c, next);
    if (!sub) return undefined;
    for (const [k, l] of sub) out.set(k, l);
  }
  return out;
}

export function addInto(target: Sessions, add: Sessions): Sessions {
  for (const k of Object.keys(add)) target[k] = (target[k] ?? 0) + (add[k] ?? 0);
  return target;
}
export function total(s: Sessions | undefined): number {
  return Object.values(s ?? {}).reduce<number>((a, b) => a + (b ?? 0), 0);
}
