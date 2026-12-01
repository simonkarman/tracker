import {
  FRAMEWORK, NEXT_LEVEL, TrackerView, isPlanLevel, addDays, buildBrief, maxDate, minDate, todayIso, toDate,
  type DeletedEntry, type Harness, type Item, type Level, type Sessions, type Tracker,
} from '@tracker/core';
import { marked } from 'marked';
import { Api, ApiError } from './api.ts';
import { currentEmail, logout, type WebConfig } from './auth.ts';
import { IC } from './icons.ts';

/* ---------- state ---------- */
type View = 'ready' | 'board' | 'timeline' | 'access' | 'guides' | 'deleted';
type Person = { email: string; status: 'invited' | 'active' | 'other'; createdAt?: string };
const VIEWS: View[] = ['ready', 'board', 'timeline', 'access', 'guides', 'deleted'];
const KIND = { done: 'Done', doing: 'In progress', ready: 'Ready', wait: 'Waiting' } as const;
const STATUS = { todo: 'To do', in_progress: 'In progress', done: 'Done' } as const;
type Kind = keyof typeof KIND;

let api: Api;
let cfg: WebConfig;
let tracker: Tracker;
let v: TrackerView;
let view: View = 'board';
let filter = 'all';
let tlMode: 'epics' | 'detail' = 'epics';
let hideDone = false;
let focusId: string | null = null;
let showSettings = false;
let drawerId: string | null = null;
let editing = false;
let start: { id: string; type: string; harness?: string } | null = null;
let briefOpen = false;
let editNext: string | null = null;
const open = new Set<string>();
const today = () => todayIso();

const $ = (id: string) => document.getElementById(id)!;
const esc = (x: unknown) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (s?: string, y = true) => s ? toDate(s).toLocaleDateString('en-GB', y ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const when = (iso: string) => {
  const d = new Date(iso), sameDay = iso.slice(0, 10) === new Date().toISOString().slice(0, 10);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
};

/* ---------- loading ---------- */
export async function startApp(config: WebConfig) {
  cfg = config;
  api = new Api(cfg);
  bindEvents();
  await reload();
  for (const i of tracker.items) if ((i.level === 'epic' && i.status !== 'done') || (i.level !== 'epic' && i.status === 'in_progress')) open.add(i.id);
  $('tabs').classList.remove('hidden');
  for (const el of document.querySelectorAll('.app-only')) el.classList.remove('hidden');
  route();
}

async function reload() {
  const r = await api.tracker();
  tracker = r.tracker;
  v = new TrackerView(tracker, today());
  $('title').textContent = tracker.name;
  document.title = tracker.name;
  figs();
}

function toast(msg: string, action?: { label: string; run: () => void }) {
  const t = $('toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button id="toastact">${esc(action.label)}</button>` : ''}`;
  t.hidden = false;
  if (action) $('toastact').onclick = () => { t.hidden = true; action.run(); };
  clearTimeout((t as unknown as { _t?: number })._t);
  (t as unknown as { _t?: number })._t = window.setTimeout(() => { t.hidden = true; }, action ? 8000 : 3500);
}

/** Run a write, reload, and keep the current screen. */
async function write(fn: () => Promise<unknown>, done?: string) {
  try {
    await fn();
    if (done) toast(done);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    toast(e instanceof ApiError && e.status === 409 ? 'Changed elsewhere. Reloaded; try again.' : e instanceof Error ? e.message : 'Something went wrong.');
  }
  await reload();
  render();
  if (drawerId && v.get(drawerId)) drawer(drawerId);
}

/* ---------- derived helpers ---------- */
const stKind = (i: Item): Kind => i.status === 'done' ? 'done' : i.status === 'in_progress' ? 'doing' : v.isReady(i) ? 'ready' : 'wait';
const stIcon = (i: Item) => { const k = stKind(i); return `<span class="st ${k}" title="${KIND[k]}" role="img" aria-label="${KIND[k]}">${IC[k]}</span>`; };
const typeIcon = (id: string) => IC[tracker.sessionTypes.find((t) => t.id === id)?.icon ?? ''] ?? IC.clock;
const typeIds = () => tracker.sessionTypes.map((t) => t.id);
const estMini = (e?: Sessions) => e ? typeIds().filter((t) => e[t]).map((t) => `${typeIcon(t)}${e[t]}`).join(' ') : '';
const estWords = (e?: Sessions) => e ? typeIds().filter((t) => e[t]).map((t) => `${e[t]} ${tracker.sessionTypes.find((x) => x.id === t)?.name.toLowerCase()}`).join(', ') : '';
/** First name from an email: lisa.k@x.com -> Lisa. */
const firstName = (email: string) => cap(email.split('@')[0].split(/[._+-]/)[0] || email);
/** The name the app shows for a person: their nickname, or the first part of their email. */
const nameOf = (email: string) => tracker.nicknames?.[email.toLowerCase()] ?? firstName(email);
const ownerSuffix = (h: Harness) => h.owner && h.owner !== currentEmail() ? ` (${nameOf(h.owner)})` : '';
/** The level of an item as an icon, with its name for screen readers and on hover. */
const lvIcon = (level: Item['level']) => `<span class="lv" title="${cap(level)}" aria-label="${cap(level)}">${IC[`lv_${level}`]}</span>`;
const hName = (id?: string) => { const h = tracker.harnesses.find((x) => x.id === id); return h ? h.name + ownerSuffix(h) : id ?? ''; };
/** Harnesses the signed-in person can start chats in: their own, and ones that belong to nobody. */
const myHarnesses = () => tracker.harnesses.filter((h) => !h.revokedAt && (!h.owner || h.owner === currentEmail()));
const colorOf = (i: Item) => v.colorOf(i);
type Bar = { s: string; e: string; k: 'done' | 'doing' | 'plan' };
function bar(i: Item): Bar | null {
  if (i.status === 'done') { const s = i.actual.start ?? i.planned.start; return s ? { s, e: i.actual.end ?? i.planned.end ?? s, k: 'done' } : null; }
  const f = v.forecast(i);
  if (i.status === 'in_progress') return { s: i.actual.start ?? today(), e: f ? maxDate(f.end, today()) : today(), k: 'doing' };
  if (f) return { s: f.start, e: f.end, k: 'plan' };
  return i.planned.start ? { s: i.planned.start, e: i.planned.end ?? i.planned.start, k: 'plan' } : null;
}
function own(i: Item): { s: string; e: string } | null {
  const s = i.actual.start ?? i.planned.start;
  if (!s) return bar(i);
  if (i.status === 'done') return { s, e: i.actual.end ?? s };
  const f = v.forecast(i);
  return { s, e: i.planned.end ?? (f ? f.end : today()) };
}
function span(i: Item): Bar | null {
  let r = bar(i);
  for (const c of v.work(i.id)) { const q = span(c); if (q) r = r ? { s: minDate(r.s, q.s), e: maxDate(r.e, q.e), k: r.k } : { ...q }; }
  return r;
}
const warnings = () => tracker.items.filter((i) => v.estimateWarning(i) || v.runsPastPlannedEnd(i)).length;

/* ---------- header ---------- */
function figs() {
  const tasks = tracker.items.filter((i) => i.level === 'task');
  $('figs').innerHTML = `<div><b>${tasks.filter((i) => v.isReady(i)).length}</b>ready</div><div><b>${tasks.filter((i) => i.status === 'in_progress').length}</b>in progress</div>
    <div><b>${tasks.filter((i) => stKind(i) === 'wait').length}</b>waiting</div><div class="w"><b>${warnings()}</b>warnings</div>`;
  $('asof').textContent = fmt(today());
  const me = currentEmail();
  if (me && tracker.nicknames?.[me]) $('who').textContent = $('menuwho').textContent = tracker.nicknames[me];
}

/* ---------- ready ---------- */
function rrow(i: Item) {
  return `<div class="rr"><button class="rrow" data-open="${esc(i.id)}">${stIcon(i)}${i.level !== 'task' ? lvIcon(i.level) : ''}<span class="t">${esc(i.title)}</span><span class="est">${estMini(v.estimateOf(i))}</span></button>
    <button class="go" data-start="${esc(i.id)}" aria-label="${isPlanLevel(i.level) ? 'Plan' : 'Start a session on'} ${esc(i.title)}">${IC.play}${isPlanLevel(i.level) ? 'Plan' : i.status === 'in_progress' ? 'Resume' : 'Start'}</button></div>`;
}
function groups(list: Item[]) {
  const byRoot = new Map<Item, Map<Item | null, Item[]>>();
  for (const i of list) {
    const r = v.root(i), p = i.parentId ? v.get(i.parentId)! : null;
    const sub = p && p !== r ? p : null;
    const m = byRoot.get(r) ?? new Map<Item | null, Item[]>();
    m.set(sub, [...(m.get(sub) ?? []), i]);
    byRoot.set(r, m);
  }
  return `<div class="cols">${[...byRoot].map(([r, m]) => `<section class="grp" style="--c:${colorOf(r)}"><h3>${lvIcon(r.level)}${esc(r.title)}</h3>
    ${[...m].map(([f, l]) => `${f ? `<h4>${lvIcon(f.level)}<button class="lb" data-open="${esc(f.id)}">${esc(f.title)}</button></h4>` : ''}<div class="rlist${f ? ' sub' : ''}">${l.map(rrow).join('')}</div>`).join('')}</section>`).join('')}</div>`;
}
function vReady() {
  if (!tracker.items.length) return `<p class="empty">The tracker is empty. Add an epic on the Board, or ask a harness to create items.</p>`;
  const units = tracker.items.filter((i) => v.isUnit(i) && i.level !== 'saga' && i.level !== 'epic');
  const doing = units.filter((i) => i.status === 'in_progress');
  const ready = units.filter((i) => v.isReady(i)).filter((i) => filter === 'all' || (v.estimateOf(i)?.[filter] ?? 0) > 0 || i.sessionType === filter);
  return `${doing.length ? `<h2>Continue</h2>${groups(doing)}` : ''}
    <div class="bar-top"><h2 style="margin:0">Ready</h2><span class="sp"></span><button class="pill" data-filter="all" aria-pressed="${filter === 'all'}">All</button>${tracker.sessionTypes.map((t) => `<button class="pill" data-filter="${esc(t.id)}" aria-pressed="${filter === t.id}">${typeIcon(t.id)}${esc(t.name)}</button>`).join('')}</div>
    ${ready.length ? groups(ready) : '<p class="sub">Nothing ready for this kind of session.</p>'}`;
}

/* ---------- board ---------- */
const hasKids = (i: Item) => v.children(i.id).length > 0 || !!i.moreToCome;
/** The placeholder child of an item that expects more children later. */
function moreRow(p: Item, d: number) {
  const nx = NEXT_LEVEL[p.level] ?? 'item';
  return `<div class="tr more ${esc(nx)}" style="--d:${d}" role="treeitem" aria-level="${d + 1}">
    <span class="chev none" aria-hidden="true">${IC.chev}</span><span class="st more">${IC.more}</span>
    <span class="tn">More ${esc(nx)}s to come</span>
    <button class="add" data-nomore="${esc(p.id)}" aria-label="Nothing more to come in ${esc(p.title)}" title="Nothing more to come">${IC.x}</button>
    <button class="add" data-add="${esc(p.id)}" aria-label="Add ${esc(nx)}" title="Add ${esc(nx)}">${IC.plus}</button></div>`;
}
function trow(i: Item, d: number, rel: { dep: Set<string>; need: Set<string> } | null) {
  const has = hasKids(i);
  const p = i.parentId ? v.get(i.parentId) : undefined;
  const num = p && p.childOrder === 'ordered' && i.level !== 'subtask' ? v.work(p.id).indexOf(i) + 1 : null;
  const nd = i.dependsOn.length, nn = v.dependents(i.id).length;
  const openD = i.dependsOn.some((x) => v.get(x) && v.get(x)!.status !== 'done');
  const cls = ['tr', i.level, i.status === 'done' ? 'done' : '', rel?.dep.has(i.id) ? 'isdep' : '', rel?.need.has(i.id) ? 'isneed' : '', focusId === i.id ? 'focus' : ''].join(' ');
  const nx = NEXT_LEVEL[i.level], ex = open.has(i.id);
  const pg = has && !ex && i.status !== 'done' ? v.progress(i) : undefined;
  const pct = pg && pg.done > 0 && pg.done < pg.total ? Math.min(99, Math.max(1, Math.round((pg.done / pg.total) * 100))) : null;
  return `<div class="${cls}" style="--d:${d};--c:${colorOf(i)}" role="treeitem" aria-level="${d + 1}"${has ? ` aria-expanded="${ex}"` : ''}>
    <button class="chev${has ? '' : ' none'}" data-fold="${esc(i.id)}" aria-expanded="${ex}" aria-label="${ex ? 'Fold' : 'Unfold'} ${esc(i.title)}"${has ? '' : ' tabindex="-1"'}>${IC.chev}</button>
    ${stIcon(i)}${i.level === 'epic' ? '<span class="edot"></span>' : ''}${num ? `<span class="num">${num}</span>` : ''}
    <button class="tn" data-open="${esc(i.id)}">${esc(i.title)}</button>
    <span class="tm">${i.childOrder === 'ordered' && has ? `<span class="st" title="Ordered" style="color:var(--mute)">${IC.ordered}</span>` : ''}${pct !== null ? `<span class="pct" title="${pg!.done} of ${pg!.total} done"><i style="--p:${pct}%"></i>${pct}%</span>` : ''}<span class="est">${i.level === 'subtask' ? '' : estMini(v.estimateOf(i))}</span>
      ${nd || nn ? `<button class="dep${openD ? ' open' : ''}" data-focus="${esc(i.id)}" aria-label="Dependencies of ${esc(i.title)}">${nd ? IC.in + nd : ''}${nn ? IC.out + nn : ''}</button>` : ''}</span>
    <button class="add${nx ? '' : ' none'}" ${nx ? `data-add="${esc(i.id)}" aria-label="Add ${nx}" title="Add ${nx}"` : 'tabindex="-1" aria-hidden="true"'}>${IC.plus}</button></div>`;
}
function treeRows(pid: string | null, d: number, out: string[], rel: { dep: Set<string>; need: Set<string> } | null) {
  for (const c of v.children(pid)) {
    if (hideDone && c.status === 'done') continue;
    out.push(trow(c, d, rel));
    if (open.has(c.id)) { treeRows(c.id, d + 1, out, rel); if (c.moreToCome && c.status !== 'done') out.push(moreRow(c, d + 1)); }
  }
}
function vBoard() {
  let rel: { dep: Set<string>; need: Set<string> } | null = null;
  const f = focusId ? v.get(focusId) : undefined;
  if (f) {
    rel = { dep: new Set(f.dependsOn.filter((x) => v.get(x))), need: new Set(v.dependents(f.id).map((x) => x.id)) };
    for (const id of [f.id, ...rel.dep, ...rel.need]) for (const a of v.ancestors(v.get(id)!)) open.add(a.id);
  }
  const rows: string[] = [];
  treeRows(null, 0, rows, rel);
  return `<div class="bar-top"><button class="pill" data-addroot>${IC.plus}Epic</button><span class="sp"></span>
      <button class="pill" data-hidedone aria-pressed="${hideDone}">Hide done</button><button class="pill" data-expand="all">Expand</button><button class="pill" data-expand="none">Collapse</button></div>
    ${f ? `<div class="focusbar"><b>${esc(f.title)}</b><span><i class="sw d"></i>waits on<i class="sw n"></i>needed by</span><span class="sp"></span><button class="btn" data-unfocus>Clear</button></div>` : ''}
    <div class="tree" role="tree">${rows.join('') || '<p class="empty">No items yet. Add an epic to start.</p>'}</div>
    <div class="legend">${(['done', 'doing', 'ready', 'wait'] as Kind[]).map((k) => `<span><span class="st ${k}">${IC[k]}</span>${KIND[k]}</span>`).join('')}<span>${IC.in}waits on</span><span>${IC.out}needed by</span><span>${IC.ordered}ordered</span></div>`;
}

/* ---------- timeline ---------- */
function settingsPanel() {
  const rows: string[] = [];
  for (let w = 0; w < 12; w++) {
    const k = v.capacity(w), ws = v.weekStart(w), o = tracker.weeks.find((x) => x.week === ws);
    rows.push(`<tr><td>${esc(fmt(ws, false))}</td>${tracker.sessionTypes.map((t) => `<td class="n"><input class="num-in" type="number" min="0" inputmode="numeric" value="${k.avail[t.id] ?? 0}" data-cap="${esc(ws)}" data-type="${esc(t.id)}" aria-label="${esc(t.name)} sessions, week of ${esc(fmt(ws, false))}"><span class="used${(k.used[t.id] ?? 0) >= (k.avail[t.id] ?? 0) && k.avail[t.id] ? ' full' : ''}">${k.used[t.id] ?? 0} used</span></td>`).join('')}<td><input class="txt-in" value="${esc(o?.note ?? '')}" data-note="${esc(ws)}" aria-label="Note" placeholder="Note"></td></tr>`);
  }
  return `<div class="settings">
    <h3>Session types</h3>
    <div class="scroll"><table><thead><tr><th>Name</th><th>Minutes</th><th>Per week</th><th>Style</th></tr></thead><tbody>
    ${tracker.sessionTypes.map((t, n) => `<tr><td><span class="est" style="color:var(--ink)">${typeIcon(t.id)}<input class="txt-in" value="${esc(t.name)}" data-tname="${n}" aria-label="Session type name"></span></td><td><input class="num-in" type="number" min="5" step="5" value="${t.minutes}" data-tmin="${n}" aria-label="Minutes"></td><td><input class="num-in" type="number" min="0" value="${tracker.defaultCapacity[t.id] ?? 0}" data-tdef="${esc(t.id)}" aria-label="Default per week"></td><td><input class="txt-in" value="${esc(t.style)}" data-tstyle="${n}" aria-label="How to work in this session type"></td></tr>`).join('')}
    </tbody></table></div><p><button class="pill" data-addtype>${IC.plus}Session type</button></p>
    <h3>Next 12 weeks</h3>
    <div class="scroll"><table><thead><tr><th>Week</th>${tracker.sessionTypes.map((t) => `<th><span class="est">${typeIcon(t.id)}${esc(t.name)}</span></th>`).join('')}<th>Note</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></div>`;
}
function vTimeline() {
  return `<div class="bar-top">${([['epics', 'Epics'], ['detail', 'Detail']] as const).map(([k, t]) => `<button class="pill" data-tl="${k}" aria-pressed="${tlMode === k}">${t}</button>`).join('')}<span class="sp"></span>
    <button class="pill" data-settings aria-pressed="${showSettings}">${IC.gear}Forecast</button></div>
    <div class="tl" id="tl"></div>
    <div class="legend lg"><span><i style="background:#14a08b;opacity:.6"></i>Done</span><span><i style="box-shadow:inset 0 0 0 1.5px #14a08b"></i>Forecast</span><span><i style="outline:1.5px dashed #14a08b;outline-offset:-1.5px"></i>Waiting</span></div>
    ${showSettings ? `<div id="fsettings" class="fsettings">${settingsPanel()}</div>` : ''}`;
}
function drawTimeline() {
  const el = document.getElementById('tl');
  if (!el) return;
  const epics = v.work(null).filter((e) => e.level === 'epic' || e.level === 'saga');
  const ppd = tlMode === 'detail' ? 4 : 1.25;
  let s0 = '9999', e0 = '0000';
  for (const e of epics) { const r = span(e); if (r) { s0 = minDate(s0, r.s); e0 = maxDate(e0, r.e); } }
  if (s0 === '9999') { el.innerHTML = '<p class="empty" style="padding:20px">Nothing to show yet.</p>'; return; }
  s0 = minDate(s0, today()); e0 = maxDate(e0, today());
  const T0 = s0.slice(0, 8) + '01', T1 = addDays(e0, 40);
  const X = (s: string) => Math.round((toDate(s).getTime() - toDate(T0).getTime()) / 864e5 * ppd);
  const W = X(T1), out: string[] = [];
  let y = 36, focusY: number | null = null;
  const put = (i: Item, b: Bar, yy: number, h: number, label: boolean) => {
    const x = X(b.s), w = Math.max(X(b.e) - x, 6), t = esc(i.title);
    const pc = Math.max(0, Math.min(100, Math.round((X(today()) - x) / w * 100)));
    out.push(`<button class="bar ${b.k}${i.status === 'todo' && !v.isReady(i) ? ' waits' : ''}" style="left:${x}px;top:${yy}px;width:${w}px;height:${h}px;--p:${pc}%;--c:${colorOf(i)}" data-open="${esc(i.id)}" title="${t}" aria-label="${t}"></button>`);
    if (label) { const inside = w > i.title.length * 7 + 16; out.push(`<span class="blab" style="left:${inside ? x + 6 : x + w + 6}px;top:${yy}px;height:${h}px;${inside ? 'font-weight:600' : ''}">${t}</span>`); }
  };
  for (const ep of epics) {
    const sp = span(ep);
    if (!sp) continue;
    if (tlMode === 'epics') { put(ep, { ...sp, k: (bar(ep) ?? sp).k }, y, 20, true); y += 30; continue; }
    const top = y; y += 28;
    if (focusY === null && sp.e >= today()) focusY = top;
    for (const c of v.work(ep.id)) {
      const cb = bar(c);
      if (cb) { put(c, cb, y, 10, true); y += 18; }
      const rows: number[] = [];
      const ts = v.work(c.id).map((t) => ({ t, b: bar(t) })).filter((o): o is { t: Item; b: Bar } => !!o.b).sort((a, b) => a.b.s.localeCompare(b.b.s));
      for (const o of ts) {
        const x = X(o.b.s), w = Math.max(X(o.b.e) - x, 6);
        let r = rows.findIndex((end) => end + 3 <= x);
        if (r < 0) { r = rows.length; rows.push(0); }
        rows[r] = x + w;
        put(o.t, o.b, y + r * 9, 6, false);
      }
      if (rows.length) y += rows.length * 9 + 6;
    }
    const ob = own(ep) ?? sp, bx = X(ob.s), bw = Math.max(X(ob.e) - bx, 40);
    out.unshift(`<div class="ebox" style="left:${bx - 6}px;top:${top}px;width:${bw + 12}px;height:${y - top + 4}px;--c:${colorOf(ep)}"></div>`);
    out.push(`<button class="elab" style="left:${bx}px;top:${top + 6}px;--c:${colorOf(ep)}" data-open="${esc(ep.id)}"><span class="edot"></span>${esc(ep.title)}${v.runsPastPlannedEnd(ep) ? '<span class="w" title="Runs past planned end"></span>' : ''}</button>`);
    y += 14;
  }
  const H = y + 10, months: string[] = [];
  for (let m = T0; m < T1; m = addDays(m, 32).slice(0, 8) + '01') {
    const d = toDate(m), mo = d.getUTCMonth();
    if (tlMode === 'detail' || mo % 3 === 0) months.push(`<div class="mon" style="left:${X(m)}px"><span>${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}${mo === 0 ? ' ' + d.getUTCFullYear() : ''}</span></div>`);
  }
  el.innerHTML = `<div class="canvas" style="width:${W}px;height:${H}px">${months.join('')}<div class="today" style="left:${X(today())}px;height:${H}px"></div>${out.join('')}</div>`;
  el.scrollLeft = Math.max(0, X(today()) - el.clientWidth * (tlMode === 'detail' ? 0.4 : 0.7));
  el.scrollTop = focusY ? focusY - 30 : 0;
}

/* ---------- access ---------- */
let people: Person[] | null = null;
async function loadPeople() {
  try { people = await api.call<Person[]>('GET', '/users'); } catch (e) { people = []; toast(e instanceof Error ? e.message : 'Could not load people.'); }
  if (view === 'access') render();
}
const seen = (iso?: string) => iso ? fmt(iso.slice(0, 10), iso.slice(0, 4) !== today().slice(0, 4)) : 'Never used';
function vAccess() {
  if (!people) void loadPeople();
  const me = currentEmail();
  const harness = (h: Harness) => `<li class="hcard${h.revokedAt ? ' revoked' : ''}">
      <div class="hc-top"><b>${esc(h.name)}</b><span class="chip ${h.revokedAt ? 'off' : 'on'}">${h.revokedAt ? 'Revoked' : 'Active'}</span></div>
      <div class="hc-owner">${h.owner ? `<span class="avatar sm" aria-hidden="true">${esc(nameOf(h.owner)[0].toUpperCase())}</span>${esc(h.owner === me ? `${nameOf(h.owner)} (you)` : nameOf(h.owner))}` : '<span class="sub">Anyone</span>'}</div>
      <div class="key">trk_••••${esc(h.keyHint)}</div>
      <div class="hc-meta"><span>${IC[h.launch.kind === 'url' ? 'ext' : 'code']}${h.launch.kind === 'url' ? 'Opens a link' : 'Copies a command'}</span><span>${IC.clock}${esc(seen(h.lastSeen))}</span></div>
      <div class="hc-acts"><button class="btn" data-hinfo="${esc(h.id)}">${IC.info}How it connects</button><button class="btn" data-editharness="${esc(h.id)}">Edit</button></div>
    </li>`;
  const person = (p: Person) => `<li class="prow"><span class="avatar" aria-hidden="true">${esc(nameOf(p.email)[0]?.toUpperCase() ?? '?')}</span>
      <span class="pmain"><span class="pmail"><b>${esc(nameOf(p.email))}</b>${p.email === me ? ' <span class="sub">(you)</span>' : ''} <span class="sub">${esc(p.email)}</span></span>
      <span class="sub">${p.status === 'invited' ? 'Invited, has not signed in yet' : p.status === 'active' ? `Can sign in${p.createdAt ? ` · since ${esc(fmt(p.createdAt.slice(0, 10)))}` : ''}` : 'Needs attention in Cognito'}</span></span>
      <button class="btn sm" data-nick="${esc(p.email)}" aria-label="Change the name shown for ${esc(p.email)}">${IC.edit}Name</button>${p.status === 'invited' ? `<button class="btn sm" data-resend="${esc(p.email)}">Resend</button>` : ''}</li>`;
  return `<div class="access">
    <section>
      <div class="bar-top"><h2 style="margin:0">People</h2><span class="sp"></span><button class="pill" data-invite>${IC.plus}Person</button></div>
      <p class="sub lead">Everyone here can sign in and works in this same tracker.</p>
      ${people ? `<ul class="people">${people.map(person).join('')}</ul>` : '<p class="empty">Loading…</p>'}
    </section>
    <section>
      <div class="bar-top"><h2 style="margin:0">Harnesses</h2><span class="sp"></span><button class="pill" data-addharness>${IC.plus}Harness</button></div>
      <p class="sub lead">Each harness is an AI app with its own key, so the tracker knows who did what.</p>
      ${tracker.harnesses.length ? `<ul class="hcards">${tracker.harnesses.map(harness).join('')}</ul>` : '<p class="empty">No harness yet. Add one to get a key.</p>'}
    </section></div>`;
}
function nickDialog(email: string) {
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Name for ${esc(email)}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 12px">The app shows this name instead of the email, for example in the header and on harnesses.</p>
    <form class="form" id="nickform" data-email="${esc(email)}">
      <label>Name<input name="nickname" maxlength="40" autocomplete="off" value="${esc(tracker.nicknames?.[email] ?? '')}" placeholder="${esc(firstName(email))}"></label>
      <div class="acts2"><button class="go primary" type="submit">Save</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  (document.querySelector('#nickform input') as HTMLInputElement).select();
}
function inviteDialog() {
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Add a person</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 12px">They get an email with a link and a temporary password. On their first sign-in they choose their own.</p>
    <form class="form" id="inviteform">
      <label>Email<input name="email" type="email" required autocomplete="off" placeholder="name@example.com"></label>
      <div class="acts2"><button class="go primary" type="submit">Send invite</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  (document.querySelector('#inviteform input') as HTMLInputElement).focus();
}

/* ---------- guides ---------- */
let guideId: string | null = null;
function vGuides() {
  const gs = FRAMEWORK.guides;
  const g = gs.find((x) => x.id === guideId);
  const list = `<ul class="glist">${gs.map((x) => `<li><a href="#guides/${esc(x.id)}"${x.id === guideId ? ' aria-current="page"' : ''}><b>${esc(x.name)}</b><span class="sub">${esc(x.description)}</span></a></li>`).join('')}</ul>`;
  if (!g) return `<div class="guides-home"><h2>Guides</h2><p class="sub lead">What every harness reads to work with the tracker. They ship with the tracker, version ${esc(FRAMEWORK.version)}.</p>${list}</div>`;
  return `<div class="guides has-guide"><nav class="gside" aria-label="Guides">${list}</nav>
    <article class="gread"><a class="back" href="#guides">${IC.in}All guides</a><p class="gid">${esc(g.id)}</p><div class="md">${marked.parse(g.body, { async: false, gfm: true })}</div></article></div>`;
}

/* ---------- recently deleted ---------- */
let deletedList: DeletedEntry[] | null = null;
const deletedItems = new Map<string, Item[]>();
const hoursLeft = (iso: string) => Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 3600_000));
function deletedTree(d: DeletedEntry, items: Item[]) {
  const order: { item: Item; depth: number }[] = [];
  const walk = (pid: string | null, depth: number) => items.filter((x) => x.parentId === pid).sort((a, b) => a.position - b.position)
    .forEach((x) => { order.push({ item: x, depth }); walk(x.id, depth + 1); });
  walk(d.parentId, 0);
  return `<ul>${order.map(({ item, depth }) => `<li style="--d:${depth}">${esc(cap(item.level))}: ${esc(item.title)}</li>`).join('')}</ul>`;
}
function vDeleted() {
  if (!deletedList) { void loadDeleted(); return '<p class="empty">Loading…</p>'; }
  if (!deletedList.length) return '<h2>Recently deleted</h2><p class="empty">Nothing was deleted in the last 48 hours.</p>';
  return `<h2>Recently deleted</h2><p class="sub" style="margin:0 0 8px">A deleted item can be restored as a whole, with everything under it, for 48 hours.</p>
    ${deletedList.map((d) => {
      const items = deletedItems.get(d.id);
      const parent = d.parentId ? v.get(d.parentId) : undefined;
      const when = new Date(d.deletedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const who = d.deletedBy === tracker.owner ? cap(d.deletedBy) : hName(d.deletedBy);
      return `<div class="del"><div class="head"><span class="t"><b>${esc(d.rootTitle)}</b> <span class="sub">${esc(d.rootLevel)}${parent ? ` in ${esc(parent.title)}` : d.parentId ? ' (its parent is deleted too)' : ''}</span><br>
        <span class="sub" style="font-size:13px">${d.itemCount} item${d.itemCount > 1 ? 's' : ''} · deleted ${esc(when)} by ${esc(who)} · ${hoursLeft(d.expiresAt)}h left</span></span>
        ${d.itemCount > 1 ? `<button class="btn" data-showdel="${esc(d.id)}">${items ? 'Hide' : 'Show'} items</button>` : ''}
        <button class="go primary" data-restore="${esc(d.id)}">${IC.restore}Restore</button></div>${items ? deletedTree(d, items) : ''}</div>`;
    }).join('')}`;
}
async function loadDeleted() {
  try { deletedList = await api.call<DeletedEntry[]>('GET', '/deleted'); } catch (e) { toast(e instanceof Error ? e.message : 'Could not load.'); deletedList = []; }
  if (view === 'deleted') render();
}
async function restore(deletionId: string) {
  try {
    const r = await api.call<{ restored: string[] }>('POST', `/deleted/${encodeURIComponent(deletionId)}/restore`);
    toast(`Restored ${r.restored.length} item${r.restored.length > 1 ? 's' : ''}.`);
  } catch (e) { toast(e instanceof Error ? e.message : 'Could not restore.'); }
  deletedList = null;
  await reload();
  render();
}

/* ---------- item detail ---------- */
function drawer(id: string) {
  const i = v.get(id);
  if (!i) return;
  drawerId = id;
  queueMicrotask(() => (document.querySelector('#editform input[name=title]') as HTMLInputElement | null)?.select());
  const b = v.blockers(i), anc = v.ancestors(i).reverse(), h = v.harnessOf(i), fr = v.forecast(i), ce = v.childEstimate(i);
  const need = v.dependents(id), st = v.subtasks(id), inh = anc.filter((a) => a.context);
  const k = stKind(i);
  const dr = (r: { start?: string; end?: string }) => esc(fmt(r.start, false)) + (r.end && r.end !== r.start ? '–' + esc(fmt(r.end, false)) : '');
  const date = i.status === 'done' && i.actual.start ? dr(i.actual) : fr ? `${esc(fmt(fr.start, false))}–${esc(fmt(fr.end, false))} (forecast)` : i.planned.start ? dr(i.planned) : '';
  const li = (x: Item, rm?: string) => `<li>${stIcon(x)}${lvIcon(x.level)}<button class="lb" data-open="${esc(x.id)}">${esc(x.title)}</button><span class="sub">${esc(v.root(x).title)}</span>${rm ? `<button class="lb x2" data-undep="${esc(rm)}" aria-label="Remove dependency">${IC.x}</button>` : ''}</li>`;
  const plan = isPlanLevel(i.level);
  const canStart = plan || (v.isUnit(i) && i.level !== 'subtask' && i.status !== 'done');
  const body = editing ? editForm(i) : `
    <div class="facts"><span class="ink">${stIcon(i)}${KIND[k]}</span>${v.estimateOf(i) ? `<span class="est">${estMini(v.estimateOf(i))}</span>` : ''}${h ? `<span>${esc(hName(h.id))}</span>` : ''}${date ? `<span>${date}</span>` : ''}${i.labels.length ? `<span>${esc(i.labels.join(', '))}</span>` : ''}</div>
    <div class="acts2" style="margin:12px 0">${canStart ? `<button class="go primary" data-start="${esc(i.id)}">${IC.play}${plan ? 'Plan in a chat' : i.status === 'in_progress' ? 'Resume session' : 'Start session'}</button>` : ''}<button class="btn stbtn" data-status="${esc(i.id)}" aria-label="Change status, now ${esc(STATUS[i.status])}">${stIcon(i)}${esc(STATUS[i.status])}${IC.down}</button><button class="btn" data-edit>Edit</button>${NEXT_LEVEL[i.level] ? `<button class="btn" data-add="${esc(i.id)}">${IC.plus}${lvIcon(NEXT_LEVEL[i.level]!)}${esc(cap(NEXT_LEVEL[i.level]!))}</button>` : ''}<button class="btn danger" data-delete="${esc(i.id)}">Delete</button></div>
    ${v.estimateWarning(i) ? `<div class="warn">${IC.warn}Children add up to ${esc(estWords(ce))}, over the estimate.</div>` : ''}
    ${v.runsPastPlannedEnd(i) ? `<div class="warn">${IC.warn}Runs past the planned end of ${esc(fmt(i.planned.end))}.</div>` : ''}
    <div class="sec"><h3>Expected outcome</h3><p style="margin:0;white-space:pre-line">${esc(i.description) || '<span class="sub">Not written yet.</span>'}</p></div>
    ${i.outcome ? `<div class="sec"><h3>Actual outcome</h3><p style="margin:0;white-space:pre-line">${esc(i.outcome)}</p></div>` : ''}
    <div class="sec"><div class="sech"><h3>Waits on</h3><button class="btn sm" data-deps="${esc(i.id)}">${IC.in}${i.dependsOn.length ? 'Change' : 'Add'}</button></div>
      ${b.length ? `<ul class="list">${b.map((x) => li(v.get(x.id)!, x.reason === 'depends on' ? x.id : undefined)).join('')}</ul>` : '<p class="sub" style="margin:0">Nothing. Ready as soon as it is next.</p>'}</div>
    ${need.length ? `<div class="sec"><h3>Needed by</h3><ul class="list">${need.map((x) => li(x)).join('')}</ul></div>` : ''}
    ${st.length || i.moreToCome ? `<div class="sec"><h3>Subtasks</h3><ul class="list">${st.map((s) => `<li>${stIcon(s)}<button class="lb" data-open="${esc(s.id)}">${esc(s.title)}</button></li>`).join('')}${i.moreToCome && i.level === 'task' ? `<li class="moreli"><span class="st more">${IC.more}</span>More subtasks to come</li>` : ''}</ul></div>` : ''}
    ${i.links.length ? `<div class="sec"><h3>Links</h3><ul class="list">${i.links.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a></li>`).join('')}</ul></div>` : ''}
    ${i.sessions.length ? `<div class="sec"><h3>Sessions</h3><ul class="list sessions">${[...i.sessions].reverse().map(sessionRow).join('')}</ul></div>` : ''}
    <div class="sec"><h3>Comments</h3>
      ${i.comments.length ? `<ol class="chat">${i.comments.map((c) => {
        const mine = c.author === tracker.owner;
        return `<li class="msg${mine ? ' mine' : ''}"><span class="who2">${esc(mine ? cap(c.author) : hName(c.author))} · ${esc(when(c.at))}</span><div class="bubble">${esc(c.body)}</div></li>`;
      }).join('')}</ol>` : ''}
      <form class="composer" id="commentform"><textarea id="commentin" rows="1" placeholder="Write a comment…" aria-label="Comment"></textarea><button class="send" type="submit" aria-label="Send">${IC.send}</button></form></div>
    ${i.context ? `<details><summary>Context for everything below</summary><p class="ctx" style="white-space:pre-line">${esc(i.context)}</p></details>` : ''}
    ${inh.length ? `<details><summary>Inherited context</summary>${inh.map((a) => `<p class="ctx"><b>${esc(a.title)}</b> ${esc(a.context)}</p>`).join('')}</details>` : ''}
    <details><summary>Session brief</summary><p><button class="btn" data-copy="brief-text">Copy</button></p><pre class="brief" id="brief-text">${esc(buildBrief(v, i))}</pre></details>
    <p class="sub" style="margin-top:16px;font-size:13px">Version ${i.version} · changed ${esc(fmt(i.updatedAt.slice(0, 10), false))} by ${esc(i.updatedBy === tracker.owner ? cap(i.updatedBy) : hName(i.updatedBy))}</p>`;
  $('drawer').innerHTML = `
    <div class="dh"><div style="flex:1;min-width:0">${anc.length ? `<nav class="crumbs" aria-label="Part of">${anc.map((a) => `<button data-open="${esc(a.id)}">${lvIcon(a.level)}<span>${esc(a.title)}</span></button>`).join('<span class="sep" aria-hidden="true">›</span>')}</nav>` : ''}
      <div class="kindrow"><span class="kind">${lvIcon(i.level)}${cap(i.level)}</span><button class="idchip" data-copyid="${esc(i.id)}" title="Copy the id" aria-label="Copy the id ${esc(i.id)}">${esc(i.id)}${IC.copy}</button></div>
      <h2>${esc(i.title)}</h2></div><button class="x" data-close aria-label="Close">${IC.x}</button></div>
    <div class="db">${body}</div>`;
  document.body.classList.add('open');
}
function editForm(i: Item) {
  const opt = (val: string, label: string, cur?: string) => `<option value="${esc(val)}"${cur === val ? ' selected' : ''}>${esc(label)}</option>`;
  const kids = v.children(i.id).length > 0 || i.level === 'feature' || i.level === 'epic';
  return `<form class="form" id="editform">
    <label>Title<input name="title" value="${esc(i.title)}" required maxlength="80"></label>
    ${!i.parentId ? `<label class="colorpick">Colour<input name="color" type="color" value="${esc(v.colorOf(i))}"></label>` : ''}
    <div class="row2">
      ${i.level === 'task' ? `<label>Session type<select name="sessionType">${opt('', '—', i.sessionType ?? '')}${tracker.sessionTypes.map((t) => opt(t.id, t.name, i.sessionType)).join('')}</select></label>` : ''}
      ${kids ? `<label>Children<select name="childOrder">${opt('unordered', 'Any order', i.childOrder)}${opt('ordered', 'In order', i.childOrder)}</select></label>` : ''}
      ${i.level !== 'subtask' ? `<label>Harness<select name="harness">${opt('', 'Inherit', i.harness ?? '')}${tracker.harnesses.map((h: Harness) => opt(h.id, h.name, i.harness)).join('')}</select></label>` : ''}
    </div>
    ${i.level !== 'subtask' ? `<div class="row2">${tracker.sessionTypes.map((t) => `<label>Estimate: ${esc(t.name.toLowerCase())}<input name="est-${esc(t.id)}" type="number" min="0" value="${i.estimate?.[t.id] ?? ''}"></label>`).join('')}</div>
    <div class="row2"><label>Planned start<input name="pstart" type="date" value="${esc(i.planned.start ?? '')}"${i.level === 'epic' ? ' required' : ''}></label><label>Planned end<input name="pend" type="date" value="${esc(i.planned.end ?? '')}"></label></div>
    <div class="row2"><label>Actual start<input name="astart" type="date" value="${esc(i.actual.start ?? '')}"></label><label>Actual end<input name="aend" type="date" value="${esc(i.actual.end ?? '')}"></label></div>` : ''}
    <label>Expected outcome (Make / Why / Where)<textarea name="description">${esc(i.description)}</textarea></label>
    ${i.level !== 'subtask' ? `<label>Context for everything below<textarea name="context">${esc(i.context ?? '')}</textarea></label>` : ''}
    <label>Actual outcome (written when it's done)<textarea name="outcome">${esc(i.outcome ?? '')}</textarea></label>
    <label>Labels (comma separated)<input name="labels" value="${esc(i.labels.join(', '))}"></label>
    ${NEXT_LEVEL[i.level] && i.status !== 'done' ? `<label class="check"><input type="checkbox" name="moreToCome"${i.moreToCome ? ' checked' : ''}>More ${esc(NEXT_LEVEL[i.level]!)}s to come later</label>` : ''}
    <div class="acts2"><button class="go primary" type="submit">Save</button><button class="btn" type="button" data-cancel>Cancel</button></div>
  </form>`;
}
function readForm(i: Item): Partial<Item> {
  const f = new FormData($('editform') as HTMLFormElement);
  const s = (k: string) => (f.get(k) as string | null) ?? undefined;
  const out: Partial<Item> = { title: s('title')!.trim(), description: s('description') ?? '', outcome: s('outcome') || undefined,
    labels: (s('labels') ?? '').split(',').map((x) => x.trim()).filter(Boolean) };
  if (f.has('sessionType')) out.sessionType = s('sessionType') || undefined;
  if (f.has('childOrder')) out.childOrder = s('childOrder') as Item['childOrder'];
  if (f.has('color')) out.color = s('color');
  if (NEXT_LEVEL[i.level] && i.status !== 'done') out.moreToCome = f.get('moreToCome') === 'on';
  if (f.has('harness')) out.harness = s('harness') || undefined;
  if (f.has('context')) out.context = s('context') || undefined;
  if (f.has('pstart')) {
    out.planned = { start: s('pstart') || undefined, end: s('pend') || undefined };
    out.actual = { start: s('astart') || undefined, end: s('aend') || undefined };
    const est: Sessions = {};
    for (const t of tracker.sessionTypes) { const n = Number(s(`est-${t.id}`)); if (n > 0) est[t.id] = n; }
    out.estimate = Object.keys(est).length ? est : undefined;
  }
  void i;
  return out;
}

/* ---------- start dialog ---------- */
/**
 * The first message of a chat. It carries enough to title the chat and to start without the tracker:
 * what the item is, where it sits, what it should deliver, its steps, earlier work and comments.
 * The MCP brief adds the rest.
 */
function startPrompt(i: Item, type: string): string {
  const plan = isPlanLevel(i.level);
  const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
  const named = (x: Item) => `${x.title} (${v.statusWord(x)})`;
  const bullets = (xs: Item[], max = 8) => [...xs.slice(0, max).map((x) => `- ${named(x)}`), ...(xs.length > max ? [`- and ${xs.length - max} more`] : [])];
  const L: string[] = [plan ? `Plan the ${i.level}: ${i.title}` : `${cap(i.level)}: ${i.title}`, `${location.origin}/#item-${i.id}`];

  // Where it sits
  const p = i.parentId ? v.get(i.parentId) : undefined;
  const g = p?.parentId ? v.get(p.parentId) : undefined;
  L.push('', 'WHERE IT SITS');
  if (!p) L.push(`A ${i.level} at the top of the tracker.`);
  else {
    L.push(`Part of the ${p.level} "${p.title}"${g ? `, in the ${g.level} "${g.title}"` : ''}.`);
    const sib = v.work(p.id), others = sib.filter((x) => x !== i);
    const more = p.moreToCome ? ` More ${i.level}s will be added to it later.` : '';
    if (!others.length) L.push(`This is the only ${i.level} in the ${p.level} for now.${more}`);
    else if (p.childOrder === 'ordered') {
      const n = sib.indexOf(i), before = sib.slice(0, n), after = sib.slice(n + 1);
      L.push(`It is ${i.level} ${n + 1} of ${sib.length}, and they are done in order${n === 0 ? '; this is the first' : after.length ? '' : '; this is the last'}.${more}`);
      if (before.length) L.push('Before it:', ...bullets(before));
      if (after.length) L.push('After it:', ...bullets(after));
    } else {
      L.push(`One of ${sib.length} ${i.level}s in the ${p.level}, in any order.${more}`, 'The others:', ...bullets(others));
    }
  }

  // What it should deliver
  L.push('', 'WHAT IT SHOULD DELIVER');
  L.push(i.description.trim() ? short(i.description.trim(), 800) : 'Not written down yet. Ask me what this should deliver before anything else.');
  if (i.context?.trim()) L.push(`Context: ${short(i.context.trim(), 400)}`);
  if (i.outcome?.trim()) L.push(`Actual outcome so far: ${short(i.outcome.trim(), 300)}`);

  // Steps, or what is under it
  if (plan) {
    const kids = v.children(i.id);
    L.push('', `WHAT IS UNDER IT${kids.length ? ` (${kids.filter((x) => x.status === 'done').length} of ${kids.length} done)` : ''}`);
    if (kids.length) L.push(...bullets(kids, 12)); else L.push(`No ${NEXT_LEVEL[i.level]}s yet.`);
    if (i.moreToCome) L.push(`More ${NEXT_LEVEL[i.level]}s are expected.`);
  } else {
    const subs = v.subtasks(i.id);
    L.push('', `STEPS${subs.length ? ` (${subs.filter((x) => x.status === 'done').length} of ${subs.length} done)` : ''}`);
    if (subs.length) L.push(...bullets(subs, 12)); else L.push('No subtasks yet.');
    if (i.moreToCome) L.push('More subtasks are expected.');
  }

  // Dependencies
  const deps = i.dependsOn.map((d) => v.get(d)).filter(Boolean) as Item[], need = v.dependents(i.id);
  if (deps.length || need.length) {
    L.push('', 'DEPENDENCIES');
    if (deps.length) L.push(`Waits on: ${deps.map(named).join(', ')}`);
    if (need.length) L.push(`Needed by: ${need.map(named).join(', ')}`);
  }

  // Earlier work: chats and links
  const chats = i.sessions.filter((x) => x.url);
  if (chats.length || i.links.length) {
    L.push('', 'EARLIER WORK (look here first)');
    for (const x of chats.slice(-5)) L.push(`- ${x.kind === 'plan' ? 'Planning chat' : 'Chat'} with ${hName(x.harness)}, ${fmt(x.startedAt.slice(0, 10), false)}: ${x.url}`);
    for (const l of i.links) L.push(`- ${l.label}: ${l.url}`);
  }

  // Comments
  if (i.comments.length) {
    L.push('', 'COMMENTS');
    for (const c of i.comments.slice(-4)) L.push(`- ${c.author === tracker.owner ? cap(c.author) : hName(c.author)}, ${fmt(c.at.slice(0, 10), false)}: ${short(c.body.replace(/\s+/g, ' '), 240)}`);
  }

  L.push('');
  if (plan) L.push(`This is a planning chat about what goes under this ${i.level}, not the work itself.`);
  L.push(`Start with start_session("${i.id}", "${type}") on the tracker MCP server.`);
  return L.join('\n');
}
/** Puts the prompt into a harness's start link or command. */
function launchValue(h: Harness, prompt: string): string {
  if (h.launch.kind === 'url') return h.launch.template.replace('{prompt}', encodeURIComponent(prompt));
  return h.launch.template.replace('{prompt}', prompt.replace(/[\\"$`]/g, (c) => `\\${c}`));
}
function openStart(id: string, keep = false) {
  const i = v.get(id)!;
  const plan = isPlanLevel(i.level);
  if (!keep || !start) {
    const mine = myHarnesses(), ownId = v.harnessOf(i)?.id, own = tracker.harnesses.find((x) => x.id === ownId);
    const pick = mine.find((h) => h.id === own?.id) ?? mine.find((h) => own && ((h.preset && h.preset === own.preset) || h.name === own.name)) ?? mine[0] ?? own;
    start = { id, type: i.sessionType ?? typeIds()[0], harness: pick?.id };
  }
  const h = tracker.harnesses.find((x) => x.id === start!.harness);
  const prompt = startPrompt(i, start.type);
  const dest = h ? v.destinationOf(i, h.id) : undefined;
  const isUrl = h?.launch.kind === 'url';
  const value = h ? launchValue(h, prompt) : prompt;
  const choices = myHarnesses();
  $('dlg').innerHTML = `
    <div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1"><div class="crumbs">${v.ancestors(i).reverse().map((a) => `<span>${lvIcon(a.level)}${esc(a.title)}</span>`).join('<span class="sep" aria-hidden="true">›</span>')}</div><h2>${lvIcon(i.level)} ${plan ? 'Plan ' : ''}${esc(i.title)}</h2></div><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <div class="facts"><span class="ink">${esc(h ? hName(h.id) : 'No harness')}</span>${dest ? `<span>${esc(dest)}</span>` : ''}<span class="est">${plan ? '' : estMini(v.estimateOf(i))}</span></div>
    ${choices.length > 1 ? `<div class="pills" style="margin:12px 0 0" aria-label="Harness">${choices.map((x) => `<button class="pill" data-sharness="${esc(x.id)}" aria-pressed="${x.id === h?.id}">${esc(hName(x.id))}</button>`).join('')}</div>` : ''}
    <div class="pills" style="margin:8px 0 0" aria-label="Session type">${tracker.sessionTypes.map((t) => `<button class="pill" data-stype="${esc(t.id)}" aria-pressed="${start!.type === t.id}">${typeIcon(t.id)}${esc(t.name)}</button>`).join('')}</div>
    <div class="prompt" id="launch-text">${esc(isUrl ? prompt : value)}</div>
    <div class="acts">${h && isUrl ? `<a class="go primary" href="${esc(value)}" target="_blank" rel="noopener">${IC.play}Open ${esc(h.name)}</a><button class="btn" data-copy="launch-text">Copy prompt</button>` : `<button class="go primary" data-copy="launch-text">${IC.play}${h ? 'Copy command' : 'Copy prompt'}</button>`}</div>
    <p class="sub" style="font-size:13px;margin:10px 0 0">${plan ? `The chat is logged on this ${esc(i.level)} as a planning session. Its status stays as it is.` : 'The task is marked in progress when the agent calls start_session.'}</p>
    <details${briefOpen ? ' open' : ''} id="briefdet"><summary>What the agent gets</summary><pre class="brief">${esc(buildBrief(v, i, { sessionType: start.type, harnessId: h?.id }))}</pre></details>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
/* ---------- dependency picker ---------- */
let depFor: string | null = null;
let depSel = new Set<string>();
let depOpen = new Set<string>();
let depQuery = '';
function depDialog(id: string) {
  const i = v.get(id);
  if (!i) return;
  depFor = id;
  depSel = new Set(i.dependsOn.filter((d) => v.get(d)));
  depQuery = '';
  depOpen = new Set();
  for (const x of [i.id, ...depSel]) for (const a of v.ancestors(v.get(x)!)) depOpen.add(a.id);
  $('dlg').classList.add('wide');
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1"><h2>Waits on</h2><p class="sub" style="margin:0">Pick what ${esc(i.title)} waits on. It is ready when all of them are done.</p></div><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <input class="txt-in depsearch" id="depsearch" type="search" placeholder="Search…" autocomplete="off" aria-label="Search items">
    <div class="deptree" id="deptree" role="tree"></div>
    <div class="depfoot"><span class="sub" id="depcount"></span><span class="sp"></span><button class="btn" data-closedlg>Cancel</button><button class="go primary" data-savedeps>Save</button></div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  drawDeps();
}
/** Why an item can't be picked, or undefined when it can. */
function depBlock(i: Item, x: Item): string | undefined {
  if (x.id === i.id) return 'this item';
  if (v.ancestors(i).some((a) => a.id === x.id)) return 'contains it';
  if (v.ancestors(x).some((a) => a.id === i.id)) return 'part of it';
  if (!i.dependsOn.includes(x.id) && v.reaches(x.id, i.id)) return 'would loop';
  return undefined;
}
function drawDeps() {
  const i = v.get(depFor!)!;
  const q = depQuery.trim().toLowerCase();
  const match = (x: Item) => x.title.toLowerCase().includes(q);
  const keep = new Set<string>();
  if (q) for (const x of tracker.items) if (x.level !== 'subtask' && match(x)) { keep.add(x.id); for (const a of v.ancestors(x)) keep.add(a.id); }
  const rows: string[] = [];
  const walk = (pid: string | null, d: number) => {
    for (const x of v.work(pid)) {
      if (q && !keep.has(x.id)) continue;
      const has = v.work(x.id).length > 0, ex = q ? true : depOpen.has(x.id);
      const why = depBlock(i, x), on = depSel.has(x.id);
      rows.push(`<div class="dr${why ? ' off' : ''}${on ? ' on' : ''}" style="--d:${d}" role="treeitem" aria-level="${d + 1}"${has ? ` aria-expanded="${ex}"` : ''}>
        <button class="chev${has && !q ? '' : ' none'}" data-depfold="${esc(x.id)}" aria-expanded="${ex}" aria-label="${ex ? 'Fold' : 'Unfold'} ${esc(x.title)}"${has && !q ? '' : ' tabindex="-1"'}>${IC.chev}</button>
        <label><input type="checkbox" data-deppick="${esc(x.id)}"${on ? ' checked' : ''}${why ? ' disabled' : ''}>${stIcon(x)}${lvIcon(x.level)}<span class="dt">${esc(x.title)}</span>${why ? `<span class="sub">${esc(why)}</span>` : ''}</label></div>`);
      if (has && ex) walk(x.id, d + 1);
    }
  };
  walk(null, 0);
  $('deptree').innerHTML = rows.join('') || '<p class="empty">Nothing matches.</p>';
  const add = [...depSel].filter((x) => !i.dependsOn.includes(x)).length, rm = i.dependsOn.filter((x) => !depSel.has(x)).length;
  $('depcount').textContent = `${depSel.size} picked${add || rm ? ` · ${[add ? `${add} to add` : '', rm ? `${rm} to remove` : ''].filter(Boolean).join(', ')}` : ''}`;
}
async function saveDeps() {
  const i = v.get(depFor!)!;
  const add = [...depSel].filter((x) => !i.dependsOn.includes(x)), rm = i.dependsOn.filter((x) => !depSel.has(x));
  closeDialog();
  if (!add.length && !rm.length) return;
  const id = i.id;
  await write(async () => {
    for (const d of rm) await api.call('DELETE', `/items/${encodeURIComponent(id)}/dependencies/${encodeURIComponent(d)}`);
    for (const d of add) await api.call('POST', `/items/${encodeURIComponent(id)}/dependencies`, { dependsOnId: d });
  }, 'Dependencies saved.');
}

let statusFor: string | null = null;
function statusDialog(id: string, pickDone = false) {
  const i = v.get(id);
  if (!i) return;
  statusFor = id;
  const askOutcome = pickDone && i.level !== 'subtask';
  const opt = (st: Item['status'], k: Kind) => `<button class="stopt" data-setstatus="${st}" aria-pressed="${askOutcome ? st === 'done' : i.status === st}"><span class="st ${k}">${IC[k]}</span>${STATUS[st]}${i.status === st ? '<span class="sub">now</span>' : ''}</button>`;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(i.title)}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <div class="stopts" role="group" aria-label="Status">${opt('todo', v.isReady(i) ? 'ready' : 'wait')}${opt('in_progress', 'doing')}${opt('done', 'done')}</div>
    ${askOutcome ? `<form class="form" id="doneform">
      <label>Actual outcome<textarea name="outcome" rows="4" placeholder="Where the work lives, or a short note on what came out of it.">${esc(i.outcome ?? '')}</textarea></label>
      <div class="acts2"><button class="go primary" type="submit">${IC.done}Mark done</button></div>
    </form>` : ''}`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  if (askOutcome) queueMicrotask(() => (document.querySelector('#doneform textarea') as HTMLTextAreaElement | null)?.focus());
}
async function setStatus(id: string, status: Item['status'], outcome?: string) {
  const i = v.get(id);
  if (!i) return;
  const fields: Partial<Item> = { status };
  if (outcome !== undefined) fields.outcome = outcome.trim() || undefined;
  closeDialog();
  await write(() => api.call('PATCH', `/items/${encodeURIComponent(id)}`, { fields, expectedVersion: i.version }), `${i.title}: ${STATUS[status].toLowerCase()}.`);
}
let dlgLock = false;
function closeDialog() { dlgLock = false; $('dlg').classList.remove('on', 'wide'); $('dlgscrim').classList.remove('on'); start = null; statusFor = null; depFor = null; }
function confirmDialog(title: string, text: string, action: string, onYes: () => void) {
  $('dlg').innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="acts"><button class="go primary" id="yes">${esc(action)}</button><button class="btn" data-closedlg>Cancel</button></div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  $('yes').onclick = () => { closeDialog(); onYes(); };
}
/** Ready-made harnesses: pick one and only say whose it is. */
const PRESETS: { id: string; name: string; note: string; launch: Harness['launch'] }[] = [
  { id: 'claude', name: 'Claude', note: 'Opens a new chat in Claude', launch: { kind: 'url', template: 'https://claude.ai/new?q={prompt}' } },
  { id: 'claude-code', name: 'Claude Code', note: 'Copies a claude command for the terminal', launch: { kind: 'command', template: 'claude "{prompt}"' } },
  { id: 'codex', name: 'Codex', note: 'Copies a codex command for the terminal', launch: { kind: 'command', template: 'codex "{prompt}"' } },
];
function ownerOptions(cur?: string) {
  const me = currentEmail();
  const emails = [...new Set([...(people ?? []).map((p) => p.email), ...(me ? [me] : []), ...(cur ? [cur] : [])])];
  return `<option value=""${cur ? '' : ' selected'}>Anyone</option>${emails.map((e) => `<option value="${esc(e)}"${e === cur ? ' selected' : ''}>${esc(e === me ? `You (${e})` : e)}</option>`).join('')}`;
}
function customFields(h?: Harness) {
  return `<label>Name<input name="name" ${h ? '' : 'data-custom '}value="${esc(h?.name ?? '')}" placeholder="Cursor"></label>
    <div class="row2"><label>Start opens<select name="kind"><option value="url"${h?.launch.kind === 'url' ? ' selected' : ''}>A link</option><option value="command"${h?.launch.kind === 'command' ? ' selected' : ''}>A command</option></select></label>
    <label>Link or command<input name="template" value="${esc(h?.launch.template ?? '')}" placeholder="https://example.com/new?q={prompt}"></label></div>
    <p class="sub" style="margin:-4px 0 0;font-size:13px">{prompt} is replaced by the start message.</p>`;
}
function harnessDialog() {
  if (!people) void loadPeople().then(() => { const s = document.querySelector<HTMLSelectElement>('#harnessform select[name=owner]'); if (s) s.innerHTML = ownerOptions(s.value || currentEmail()); });
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Add a harness</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <form class="form" id="harnessform">
      <label>Whose is it<select name="owner">${ownerOptions(currentEmail())}</select></label>
      <fieldset class="presets"><legend>Which one</legend>
        ${PRESETS.map((p, n) => `<label class="preset"><input type="radio" name="preset" value="${esc(p.id)}"${n === 0 ? ' checked' : ''}><b>${esc(p.name)}</b><span class="sub">${esc(p.note)}</span></label>`).join('')}
        <label class="preset"><input type="radio" name="preset" value=""><b>Custom</b><span class="sub">Your own link or command</span></label>
      </fieldset>
      <div class="custom" hidden>${customFields()}</div>
      <details><summary>Default context</summary><label>Instructions for every chat in this harness<textarea name="context"></textarea></label></details>
      <p class="sub" style="font-size:13px;margin:0">Next you get a key. With it, the app connects to the tracker's MCP server at <code>${esc(location.origin)}/mcp</code>.</p>
      <div class="acts2"><button class="go primary" type="submit">Add and show key</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
function editHarnessDialog(id: string) {
  const h = tracker.harnesses.find((x) => x.id === id);
  if (!h) return;
  if (!people) void loadPeople().then(() => { const s = document.querySelector<HTMLSelectElement>('#editharnessform select[name=owner]'); if (s) s.innerHTML = ownerOptions(s.value || undefined); });
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(h.name)}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <form class="form" id="editharnessform" data-id="${esc(h.id)}">
      <label>Whose is it<select name="owner">${ownerOptions(h.owner)}</select></label>
      ${customFields(h)}
      <label>Default context<textarea name="context">${esc(h.context ?? '')}</textarea></label>
      <div class="acts2"><button class="go primary" type="submit">Save</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
/** How to connect a harness to the MCP server, with copy buttons. key is the real key when it was just made. */
function connectHelp(h: Harness | undefined, key?: string) {
  const url = `${location.origin}/mcp`, k = key ?? 'YOUR_KEY';
  const cc = `claude mcp add --transport http tracker ${url} --header "Authorization: Bearer ${k}"`;
  return `<div class="connect">
    <p class="sub">Add an MCP server to the app with this address:</p>
    <div class="endpoint"><span class="key" id="mcpurl">${esc(url)}</span><button class="btn sm" type="button" data-copy="mcpurl">${IC.copy}Copy</button></div>
    <p class="sub">and send the key in this header:</p>
    <div class="endpoint"><span class="key" id="mcphdr">Authorization: Bearer ${esc(k)}</span><button class="btn sm" type="button" data-copy="mcphdr">${IC.copy}Copy</button></div>
    ${h?.preset === 'claude-code' ? `<p class="sub">For Claude Code, run this in a terminal:</p><div class="endpoint"><span class="key" id="cccmd">${esc(cc)}</span><button class="btn sm" type="button" data-copy="cccmd">${IC.copy}Copy</button></div>` : ''}
  </div>`;
}
function showKey(title: string, key: string, h?: Harness) {
  dlgLock = true;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(title)}</h2></div>
    <p style="margin:0 0 8px">This key is shown only once.${h?.owner && h.owner !== currentEmail() ? ` Send it to ${esc(nameOf(h.owner))} privately.` : ''}</p>
    <div class="endpoint"><span class="key" id="newkey">${esc(key)}</span><button class="go primary" type="button" data-copy="newkey">${IC.copy}Copy key</button></div>
    ${connectHelp(h, key)}
    <label class="check ack"><input type="checkbox" id="keyack">I've copied the key somewhere safe</label>
    <div class="acts"><button class="go primary" id="keydone" data-closedlg disabled>Done</button></div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
function harnessInfo(id: string) {
  const h = tracker.harnesses.find((x) => x.id === id);
  if (!h) return;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(hName(h.id))}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 10px">Key ending in <code>${esc(h.keyHint)}</code> · ${h.revokedAt ? 'revoked' : h.lastSeen ? `last used ${esc(seen(h.lastSeen))}` : 'never used yet'}. This is how it was connected:</p>
    ${connectHelp(h)}
    <h3 style="margin:18px 0 4px">Lost the key?</h3>
    <p class="sub" style="margin:0 0 10px">The key can't be shown again. Make a new one and connect the app again with it; the old key stops working straight away. Revoke only stops the key, for example when someone shouldn't use it anymore.</p>
    <div class="acts"><button class="go primary" data-rotate="${esc(h.id)}">${h.revokedAt ? 'Make a new key' : 'Make a new key'}</button>${h.revokedAt ? '' : `<button class="btn danger" data-revoke="${esc(h.id)}">Revoke</button>`}</div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
/* ---------- routing ---------- */
function render() {
  const fns: Record<View, () => string> = { ready: vReady, board: vBoard, timeline: vTimeline, access: vAccess, guides: vGuides, deleted: vDeleted };
  $('main').innerHTML = fns[view]();
  for (const b of document.querySelectorAll<HTMLElement>('#tabs button,#menu button[data-view]')) b.setAttribute('aria-current', String(b.dataset.view === view));
  if (view === 'timeline') drawTimeline();
}
function route() {
  const h = location.hash.slice(1);
  if (h.startsWith('item-') && v.get(h.slice(5))) {
    if (!$('main').innerHTML) render();
    editing = editNext === h.slice(5);
    editNext = null;
    drawer(h.slice(5));
    return;
  }
  document.body.classList.remove('open');
  drawerId = null;
  editing = false;
  if (h === 'model') { location.replace('#guides'); return; }
  if (h.startsWith('guides/')) { view = 'guides'; guideId = h.slice(7); window.scrollTo(0, 0); }
  else if ((VIEWS as string[]).includes(h)) { view = h as View; guideId = null; }
  if (view === 'access') people = null;
  if (view === 'deleted') deletedList = null;
  render();
}
const closeDrawer = () => { location.hash = view; };

async function addChild(pid: string | null) {
  const p = pid ? v.get(pid) : undefined;
  const level: Level = p ? NEXT_LEVEL[p.level]! : 'epic';
  const fields: Partial<Item> & { title: string } = { title: `New ${level}` };
  if (level === 'task') { fields.sessionType = typeIds()[0]; }
  try {
    const item = await api.call<Item>('POST', '/items', { parentId: pid, level, fields });
    if (pid) open.add(pid);
    await reload();
    render();
    editNext = item.id;
    location.hash = `item-${item.id}`;
  } catch (e) { toast(e instanceof Error ? e.message : 'Could not add.'); }
}

/** Ways to open a session's chat: the link itself, plus the Claude Desktop form of a claude.ai chat. */
function sessionLinks(url: string): { label: string; href: string }[] {
  const chat = /^(?:https:\/\/|claude:\/\/)claude\.ai\/chat\/([\w-]+)/i.exec(url);
  if (chat) return [{ label: 'Claude', href: `https://claude.ai/chat/${chat[1]}` }, { label: 'Desktop', href: `claude://claude.ai/chat/${chat[1]}` }];
  if (/^https:\/\/claude\.ai\/code\//i.test(url)) return [{ label: 'Claude Code', href: url }];
  if (/^codex:\/\//i.test(url)) return [{ label: 'Codex', href: url }];
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(url);
  if (!m || ['javascript', 'data', 'vbscript', 'file', 'blob'].includes(m[1].toLowerCase())) return [];
  return [{ label: /^https?$/i.test(m[1]) ? m[2].replace(/^www\./, '') : m[1], href: url }];
}
function sessionRow(s: Item['sessions'][number]) {
  const links = s.url ? sessionLinks(s.url) : [];
  const a = (l: { label: string; href: string }, first: boolean) => `<a class="${first ? 'go primary' : 'btn'} sm" href="${esc(l.href)}"${/^https?:/i.test(l.href) ? ' target="_blank" rel="noopener"' : ''}>${first ? IC.ext : ''}${esc(l.label)}</a>`;
  return `<li class="srow"><span class="est">${typeIcon(s.type)}</span><span class="smain"><span>${s.kind === 'plan' ? 'Planning · ' : ''}${esc(hName(s.harness))} · ${esc(when(s.startedAt))}</span><span class="sub">${s.endedAt ? `ended ${esc(when(s.endedAt))}` : 'open'}</span></span>
    <span class="slinks">${links.map((l, n) => a(l, n === 0)).join('')}<button class="btn sm" data-slink="${esc(s.id)}"${links.length ? ` aria-label="Change link"` : ''}>${links.length ? IC.edit : 'Add link'}</button></span></li>`;
}
function linkDialog(sid: string) {
  const id = sid.split('~')[0], i = v.get(id), s = i?.sessions.find((x) => x.id === sid);
  if (!i || !s) return;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Link to the chat</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 12px">Paste the address of the chat for ${esc(i.title)}: a claude.ai chat or Claude Code link, or a Codex link like codex://threads/…</p>
    <form class="form" id="linkform" data-sid="${esc(sid)}">
      <label>Link<input name="url" type="text" inputmode="url" autocomplete="off" spellcheck="false" value="${esc(s.url ?? '')}" placeholder="https://claude.ai/chat/…"></label>
      <div class="acts2">${s.url ? '<button class="btn" type="button" data-unlink>Remove link</button>' : ''}<button class="go primary" type="submit">Save</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  (document.querySelector('#linkform input') as HTMLInputElement).focus();
}
async function saveLink(sid: string, url: string) {
  closeDialog();
  await write(() => api.call('PUT', `/sessions/${encodeURIComponent(sid)}/link`, { url }), url ? 'Session linked.' : 'Link removed.');
}

async function copyFrom(btn: HTMLElement, srcId: string) {
  const txt = $(srcId).textContent ?? '';
  const old = btn.innerHTML;
  try { await navigator.clipboard.writeText(txt); btn.textContent = 'Copied'; } catch { btn.textContent = 'Copy not allowed here'; }
  setTimeout(() => { btn.innerHTML = old; }, 1500);
}

function bindEvents() {
  const setMenu = (on: boolean) => { $('menu').classList.toggle('on', on); $('menubtn').setAttribute('aria-expanded', String(on)); };
  document.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-menu]')) { setMenu(!$('menu').classList.contains('on')); return; }
    setMenu(false);
    const t = target.closest<HTMLElement>('[data-open],[data-view],[data-filter],[data-tl],[data-fold],[data-add],[data-addroot],[data-focus],[data-unfocus],[data-hidedone],[data-expand],[data-close],[data-copy],[data-start],[data-stype],[data-closedlg],[data-settings],[data-addtype],[data-addharness],[data-rotate],[data-revoke],[data-edit],[data-cancel],[data-undep],[data-delete],[data-showdel],[data-restore],[data-logout],[data-invite],[data-resend],[data-status],[data-setstatus],[data-deps],[data-depfold],[data-savedeps],[data-slink],[data-unlink],[data-copyid],[data-nomore],[data-sharness],[data-editharness],[data-hinfo],[data-nick],#scrim,#dlgscrim');
    if (!t || !tracker) return;
    const ds = t.dataset;
    if (ds.copy) { await copyFrom(t, ds.copy); return; }
    if (ds.start) { briefOpen = false; openStart(ds.start); return; }
    if (ds.sharness && start) { start.harness = ds.sharness; briefOpen = !!(document.getElementById('briefdet') as HTMLDetailsElement | null)?.open; openStart(start.id, true); return; }
    if (ds.editharness) { editHarnessDialog(ds.editharness); return; }
    if (ds.hinfo) { harnessInfo(ds.hinfo); return; }
    if (ds.nick) { nickDialog(ds.nick); return; }
    if (ds.stype && start) { start.type = ds.stype; briefOpen = !!(document.getElementById('briefdet') as HTMLDetailsElement | null)?.open; openStart(start.id, true); return; }
    if ('closedlg' in ds || t.id === 'dlgscrim') {
      if (dlgLock) { toast('Copy the key first, then tick the box.'); return; }
      closeDialog(); return;
    }
    if ('logout' in ds) { logout(cfg); return; }
    if (ds.open) { location.hash = `item-${ds.open}`; return; }
    if (ds.view) { location.hash = ds.view; return; }
    if (ds.filter) { filter = ds.filter; render(); return; }
    if (ds.tl) { tlMode = ds.tl as typeof tlMode; render(); return; }
    if (ds.fold) { if (open.has(ds.fold)) open.delete(ds.fold); else open.add(ds.fold); render(); return; }
    if (ds.add) { await addChild(ds.add); return; }
    if ('addroot' in ds) { await addChild(null); return; }
    if (ds.focus) { focusId = focusId === ds.focus ? null : ds.focus; render(); return; }
    if ('unfocus' in ds) { focusId = null; render(); return; }
    if ('hidedone' in ds) { hideDone = !hideDone; render(); return; }
    if (ds.expand) { open.clear(); if (ds.expand === 'all') for (const i of tracker.items) if (hasKids(i)) open.add(i.id); render(); return; }
    if ('settings' in ds) { showSettings = !showSettings; render(); if (showSettings) document.getElementById('fsettings')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if ('edit' in ds && drawerId) { editing = true; drawer(drawerId); return; }
    if ('cancel' in ds && drawerId) { editing = false; drawer(drawerId); return; }
    if ('close' in ds || t.id === 'scrim') { closeDrawer(); return; }
    if (ds.deps) { depDialog(ds.deps); return; }
    if (ds.slink) { linkDialog(ds.slink); return; }
    if (ds.nomore) {
      const p = v.get(ds.nomore);
      if (p) await write(() => api.call('PATCH', `/items/${encodeURIComponent(p.id)}`, { fields: { moreToCome: false }, expectedVersion: p.version }), `Nothing more to come in ${p.title}.`);
      return;
    }
    if ('unlink' in ds) { const f = $('linkform') as HTMLFormElement; await saveLink(f.dataset.sid!, ''); return; }
    if (ds.copyid) {
      try { await navigator.clipboard.writeText(ds.copyid); toast(`Copied ${ds.copyid}.`); } catch { toast('Copy is not allowed here.'); }
      return;
    }
    if (ds.depfold && depFor) { if (depOpen.has(ds.depfold)) depOpen.delete(ds.depfold); else depOpen.add(ds.depfold); drawDeps(); return; }
    if ('savedeps' in ds && depFor) { await saveDeps(); return; }
    if (ds.undep && drawerId) { const id = drawerId, dep = ds.undep; await write(() => api.call('DELETE', `/items/${encodeURIComponent(id)}/dependencies/${encodeURIComponent(dep)}`), 'Dependency removed.'); return; }
    if ('addtype' in ds) {
      const n = tracker.sessionTypes.length + 1;
      const types = [...tracker.sessionTypes, { id: `type-${n}`, name: 'New type', minutes: 60, icon: 'clock', style: '' }];
      await write(() => api.call('PUT', '/settings', { sessionTypes: types, defaultCapacity: { ...tracker.defaultCapacity, [`type-${n}`]: 0 } }));
      return;
    }
    if ('addharness' in ds) { harnessDialog(); return; }
    if ('invite' in ds) { inviteDialog(); return; }
    if (ds.status) { statusDialog(ds.status); return; }
    if (ds.setstatus && statusFor) {
      const id = statusFor, st = ds.setstatus as Item['status'], i = v.get(id)!;
      if (st === 'done' && i.level !== 'subtask') { statusDialog(id, true); return; }
      if (st === i.status) { closeDialog(); return; }
      await setStatus(id, st);
      return;
    }
    if (ds.resend) {
      const email = ds.resend;
      try { await api.call('POST', `/users/${encodeURIComponent(email)}/resend`); toast(`Invite sent again to ${email}.`); }
      catch (err) { toast(err instanceof Error ? err.message : 'Could not resend.'); }
      return;
    }
    if (ds.showdel) {
      const id = ds.showdel;
      if (deletedItems.has(id)) { deletedItems.delete(id); render(); return; }
      try { const d = await api.call<{ items: Item[] }>('GET', `/deleted/${encodeURIComponent(id)}`); deletedItems.set(id, d.items); }
      catch (err) { toast(err instanceof Error ? err.message : 'Could not load.'); }
      render();
      return;
    }
    if (ds.restore) { await restore(ds.restore); return; }
    if (ds.delete) {
      const i = v.get(ds.delete);
      if (!i) return;
      let n = 0;
      const count = (x: Item) => { for (const c of v.children(x.id)) { n++; count(c); } };
      count(i);
      const needs = v.dependents(i.id).length;
      confirmDialog(`Delete “${i.title}”?`,
        `${n ? `This also deletes the ${n} item${n > 1 ? 's' : ''} under it. ` : ''}${needs ? `${needs} item${needs > 1 ? 's' : ''} that wait on it will stop waiting. ` : ''}You can restore it for 48 hours from Recently deleted in the menu.`,
        'Delete', async () => {
          try {
            const r = await api.call<{ deletionId: string }>('DELETE', `/items/${encodeURIComponent(i.id)}`, { expectedVersion: i.version });
            toast(`Deleted ${n + 1} item${n ? 's' : ''}.`, { label: 'Undo', run: () => void restore(r.deletionId) });
          } catch (e) { toast(e instanceof ApiError && e.status === 409 ? 'Changed elsewhere. Reloaded; try again.' : e instanceof Error ? e.message : 'Could not delete.'); }
          await reload();
          location.hash = view;
          render();
        });
      return;
    }
    if (ds.rotate) {
      const id = ds.rotate;
      confirmDialog(`New key for ${hName(id)}?`, 'The old key stops working straight away.', 'Make new key', async () => {
        try { const r = await api.call<{ key: string }>('POST', `/harnesses/${encodeURIComponent(id)}/rotate`); await reload(); render(); showKey(`New key for ${hName(id)}`, r.key, tracker.harnesses.find((x) => x.id === id)); }
        catch (err) { toast(err instanceof Error ? err.message : 'Could not rotate.'); }
      });
      return;
    }
    if (ds.revoke) {
      const id = ds.revoke;
      confirmDialog(`Revoke ${hName(id)}'s key?`, 'Sessions using it stop working until you make a new key.', 'Revoke', () => void write(() => api.call('POST', `/harnesses/${encodeURIComponent(id)}/revoke`), 'Key revoked.'));
      return;
    }
  });
  document.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement;
    e.preventDefault();
    if (form.id === 'editform' && drawerId) {
      const i = v.get(drawerId)!;
      const fields = readForm(i);
      editing = false;
      await write(() => api.call('PATCH', `/items/${encodeURIComponent(i.id)}`, { fields, expectedVersion: i.version }), 'Saved.');
    }
    if (form.id === 'linkform') {
      await saveLink(form.dataset.sid!, String(new FormData(form).get('url') ?? '').trim());
      return;
    }
    if (form.id === 'commentform' && drawerId) {
      const ta = $('commentin') as HTMLTextAreaElement;
      const body = ta.value.trim();
      if (!body) return;
      const id = drawerId;
      ta.disabled = true;
      await write(() => api.call('POST', `/items/${encodeURIComponent(id)}/comments`, { body }));
      queueMicrotask(() => { const n = document.getElementById('commentin') as HTMLTextAreaElement | null; n?.focus(); document.querySelector('.chat .msg:last-child')?.scrollIntoView({ block: 'nearest' }); });
      return;
    }
    if (form.id === 'doneform' && statusFor) {
      await setStatus(statusFor, 'done', String(new FormData(form).get('outcome') ?? ''));
      return;
    }
    if (form.id === 'inviteform') {
      const email = String(new FormData(form).get('email') ?? '').trim().toLowerCase();
      const btn = form.querySelector('button[type=submit]') as HTMLButtonElement;
      btn.disabled = true;
      try { await api.call('POST', '/users', { email }); closeDialog(); toast(`Invite sent to ${email}.`); people = null; render(); }
      catch (err) { btn.disabled = false; toast(err instanceof Error ? err.message : 'Could not invite.'); }
    }
    if (form.id === 'harnessform') {
      const f = new FormData(form);
      const preset = PRESETS.find((p) => p.id === f.get('preset'));
      const body = {
        owner: f.get('owner') || undefined, context: f.get('context') || undefined,
        ...(preset ? { name: preset.name, launch: preset.launch, preset: preset.id }
          : { name: String(f.get('name') ?? '').trim(), launch: { kind: f.get('kind'), template: String(f.get('template') ?? '').trim() } }),
      };
      try {
        const r = await api.call<{ key: string; harness: Harness }>('POST', '/harnesses', body);
        await reload(); render(); showKey(`Key for ${hName(r.harness.id)}`, r.key, r.harness);
      } catch (err) { toast(err instanceof Error ? err.message : 'Could not add.'); }
    }
    if (form.id === 'nickform') {
      const email = form.dataset.email!, nickname = String(new FormData(form).get('nickname') ?? '').trim();
      closeDialog();
      await write(() => api.call('PUT', `/users/${encodeURIComponent(email)}/nickname`, { nickname }), 'Name saved.');
      return;
    }
    if (form.id === 'editharnessform') {
      const f = new FormData(form);
      const body = { owner: String(f.get('owner') ?? ''), name: String(f.get('name') ?? '').trim(), context: String(f.get('context') ?? ''),
        launch: { kind: f.get('kind'), template: String(f.get('template') ?? '').trim() } };
      closeDialog();
      await write(() => api.call('PUT', `/harnesses/${encodeURIComponent(form.dataset.id!)}`, body), 'Harness saved.');
    }
  });
  document.addEventListener('change', async (e) => {
    const t = e.target as HTMLInputElement, ds = t.dataset;
    if (t.id === 'keyack') { dlgLock = !t.checked; ($('keydone') as HTMLButtonElement).disabled = !t.checked; return; }
    if (t.name === 'preset' && t.closest('#harnessform')) {
      const custom = !t.value, box = document.querySelector<HTMLElement>('#harnessform .custom')!;
      box.hidden = !custom;
      for (const el of box.querySelectorAll<HTMLInputElement>('[data-custom],input[name=template]')) el.required = custom;
      return;
    }
    if (ds.deppick && depFor) { if (t.checked) depSel.add(ds.deppick); else depSel.delete(ds.deppick); drawDeps(); return; }
    if (ds.cap !== undefined || ds.note !== undefined) {
      const week = ds.cap ?? ds.note!;
      const cur = tracker.weeks.find((w) => w.week === week);
      const sessions: Sessions = { ...(cur?.sessions ?? {}) };
      let note = cur?.note;
      if (ds.cap !== undefined) { const k = v.capacity(v.weekIndex(week)); for (const id of typeIds()) sessions[id] = sessions[id] ?? k.avail[id] ?? 0; sessions[ds.type!] = Math.max(0, Number(t.value) || 0); }
      else note = t.value || undefined;
      await write(() => api.call('PUT', `/weeks/${week}`, { sessions, note }));
      return;
    }
    const types = tracker.sessionTypes.map((x) => ({ ...x }));
    if (ds.tname !== undefined) types[Number(ds.tname)].name = t.value || 'Untitled';
    else if (ds.tmin !== undefined) types[Number(ds.tmin)].minutes = Math.max(5, Number(t.value) || 5);
    else if (ds.tstyle !== undefined) types[Number(ds.tstyle)].style = t.value;
    else if (ds.tdef !== undefined) { const id = ds.tdef; await write(() => api.call('PUT', '/settings', { defaultCapacity: { ...tracker.defaultCapacity, [id]: Math.max(0, Number(t.value) || 0) } })); return; }
    else return;
    await write(() => api.call('PUT', '/settings', { sessionTypes: types }));
  });
  document.addEventListener('input', (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'depsearch' && depFor) { depQuery = (t as HTMLInputElement).value; drawDeps(); }
    if (t.id === 'commentin') { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 200)}px`; }
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'commentin' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ($('commentform') as HTMLFormElement).requestSubmit(); return; }
    if (e.key !== 'Escape') return;
    if ($('dlg').classList.contains('on')) { if (!dlgLock) closeDialog(); return; }
    if (document.body.classList.contains('open')) closeDrawer();
  });
  window.addEventListener('hashchange', () => { if (tracker) route(); });
  let rz: number | undefined;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = window.setTimeout(() => { if (view === 'timeline') drawTimeline(); }, 150); });
}
