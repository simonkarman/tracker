import {
  FRAMEWORK, HARNESS_APPS, NEXT_LEVEL, TrackerView, addDays, appOf, buildBrief, chatLink, latestChat, levelsAfterMove, maxDate, minDate, rollsUp, startLinks, todayIso, toDate,
  type DeletedEntry, type Device, type Harness, type Item, type Level, type Sessions, type Tracker,
} from '@tracker/core';
import { marked } from 'marked';
import { Api, ApiError } from './api.ts';
import { currentEmail, logout, type WebConfig } from './auth.ts';
import { IC } from './icons.ts';

/* ---------- state ---------- */
type View = 'ready' | 'board' | 'timeline' | 'general' | 'access' | 'guides' | 'backups';
type Person = { email: string; status: 'invited' | 'active' | 'other'; createdAt?: string };
const VIEWS: View[] = ['ready', 'board', 'timeline', 'general', 'access', 'guides', 'backups'];
/** Pages under the menu, shown with their own bar so it is clear you are in the settings. */
const SETTINGS: View[] = ['general', 'access', 'guides', 'backups'];
type BackupInfo = { name: string; kind: 'nightly' | 'manual' | 'before-restore'; createdAt: string; size: number };
const KIND = { done: 'Done', doing: 'In progress', ready: 'Ready', wait: 'Waiting' } as const;
const STATUS = { todo: 'To do', in_progress: 'In progress', done: 'Done' } as const;
type Kind = keyof typeof KIND;

let api: Api;
let cfg: WebConfig;
let tracker: Tracker;
let v: TrackerView;
let view: View = 'board';
let filter = 'all';
let tlLevel: 'epic' | 'feature' | 'task' = 'epic';
/** The levels whose done items the board hides; the choice is remembered in this browser. */
const LEVELS: Level[] = ['saga', 'epic', 'feature', 'task', 'subtask'];
const hideDone = new Set<Level>(['saga', 'epic', 'feature']);
try {
  const saved: unknown = JSON.parse(localStorage.getItem('hideDone') ?? 'null');
  if (Array.isArray(saved)) { hideDone.clear(); for (const l of LEVELS) if (saved.includes(l)) hideDone.add(l); }
} catch { /* storage unavailable: the default */ }
let hideMenu = false;
let focusId: string | null = null;
let showSettings = false;
let drawerId: string | null = null;
let inline: string | null = null; // the drawer field being edited in place
let start: { id: string; type: string; harness?: string } | null = null;
let briefOpen = false;
let flashId: string | null = null; // a board row to scroll to and highlight once
let boardQuery = '';
const open = new Set<string>();
const today = () => todayIso();
/** Which kind of device this is; an iPad says it is a Mac, but a Mac has no touch screen. */
const DEVICE: Device = /Android/i.test(navigator.userAgent) ? 'android'
  : /iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1) ? 'ios' : 'desktop';
/** An app link opens in place; a web address in its own tab. */
const linkAttrs = (href: string) => `href="${esc(href)}"${/^https?:/i.test(href) ? ' target="_blank" rel="noopener"' : ''}`;

const $ = (id: string) => document.getElementById(id)!;
const esc = (x: unknown) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (s?: string, y = true) => s ? toDate(s).toLocaleDateString('en-GB', y ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const when = (iso: string) => {
  const d = new Date(iso), sameDay = iso.slice(0, 10) === new Date().toISOString().slice(0, 10);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const year = d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {};
  return sameDay ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...year })} ${time}`;
};

/* ---------- loading ---------- */
export async function startApp(config: WebConfig) {
  cfg = config;
  api = new Api(cfg);
  bindEvents();
  await reload();
  defaultOpen();
  $('tabs').classList.remove('hidden');
  $('stabs').classList.remove('hidden');
  $('settabicon').innerHTML = IC.gear;
  $('menusettings').innerHTML = `${IC.gear}<span>Settings</span>`;
  for (const el of document.querySelectorAll('.app-only')) el.classList.remove('hidden');
  route();
}

async function reload() {
  const r = await api.tracker();
  v = new TrackerView(r.tracker, today());
  tracker = v.tracker;
  $('title').textContent = tracker.name;
  document.title = tracker.name;
  paintIcon(tracker.icon);
  header();
}

/** The emoji before the title, and as the browser tab's icon; the green dot when none is set. */
const defaultIcons = new Map<HTMLLinkElement, string>();
function paintIcon(icon?: string) {
  const el = $('hicon');
  el.className = icon ? 'hemoji' : 'dot';
  el.textContent = icon ?? '';
  const svg = icon && `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text x="50" y=".9em" font-size="88" text-anchor="middle">${esc(icon)}</text></svg>`)}`;
  for (const l of document.querySelectorAll<HTMLLinkElement>('link[rel=icon]')) {
    if (!defaultIcons.has(l)) defaultIcons.set(l, l.getAttribute('href')!);
    l.href = svg || defaultIcons.get(l)!;
  }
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
/** The level of an item as an icon, with its name for screen readers and on hover. */
const lvIcon = (level: Item['level']) => `<span class="lv" title="${cap(level)}" aria-label="${cap(level)}">${IC[`lv_${level}`]}</span>`;
const hName = (id?: string) => tracker.harnesses.find((x) => x.id === id)?.name ?? ({ claude: 'Claude', 'claude-code': 'Claude Code', codex: 'Codex' } as Record<string, string>)[id ?? ''] ?? id ?? '';
/** The harnesses that can start a chat. Older ones, such as Claude Code, only keep their name on old sessions. */
const startable = () => tracker.harnesses.filter((h) => appOf(h));
/** Who made a change, in words. Authors are 'simon' (older records), an email (the web app),
 *  '<harness>:<email>' (a harness with that person's key) or a harness id (a shared key). */
function authorName(a: string): string {
  if (a === tracker.owner) return cap(a);
  const c = a.indexOf(':');
  if (c > 0) return `${hName(a.slice(0, c))} (${nameOf(a.slice(c + 1))})`;
  return a.includes('@') ? nameOf(a) : hName(a);
}
const isMine = (a: string) => a === currentEmail() || a === tracker.owner;
/** The signed-in person's active key on a harness, if any. */
const myKey = (h: Harness) => h.keys.find((k) => !k.revokedAt && k.user === currentEmail()) ?? h.keys.find((k) => !k.revokedAt && !k.user);
const colorOf = (i: Item) => v.colorOf(i);
type Bar = { s: string; e: string; k: 'done' | 'doing' | 'plan' };
function bar(i: Item): Bar | null {
  const d = v.dates(i);
  return d ? { s: d.start, e: d.end, k: i.status === 'done' ? 'done' : i.status === 'in_progress' ? 'doing' : 'plan' } : null;
}
/** The dates of an item together with those of everything drawn under it. */
function span(i: Item, deep: boolean): Bar | null {
  let r = bar(i);
  for (const c of v.work(i.id)) { const q = deep ? span(c, deep) : bar(c); if (q) r = r ? { ...r, s: minDate(r.s, q.s), e: maxDate(r.e, q.e) } : { ...q }; }
  return r;
}

/* ---------- header ---------- */
function header() {
  $('asof').textContent = fmt(today());
  const me = currentEmail();
  if (me && tracker.nicknames?.[me]) $('who').textContent = $('menuwho').textContent = tracker.nicknames[me];
}

/* ---------- ready ---------- */
/** Where an item sits, as a short path: "Story › Aldous graves". */
/** An item's name. Epics are written in their own colour wherever they show up, so they stand out as epics. */
const nameHtml = (i: Item, html = esc(i.title)) => (i.level === 'epic' ? `<span class="ep" style="--c:${esc(v.colorOf(i))}">${html}</span>` : html);
const pathOf = (i: Item) => v.ancestors(i).reverse().map((a) => nameHtml(a)).join('<span class="psep">›</span>');
function rrow(i: Item) {
  return `<li class="rr" style="--c:${colorOf(i)}"><button class="rmain" data-open="${esc(i.id)}">${stIcon(i)}
      <span class="rtext"><span class="t">${lvIcon(i.level)}${esc(i.title)}</span><span class="path">${pathOf(i)}</span>${v.work(i.id).length ? `<span class="path">Every ${NEXT_LEVEL[i.level]} is done. Mark it done, or plan more.</span>` : ''}</span>
      <span class="est">${estMini(v.estimateOf(i))}</span></button>
    ${chatButton(i, 'go')}</li>`;
}
/** The main button of an item: continue its newest chat, or start one. */
function chatButton(i: Item, cls: string) {
  const chat = latestChat(i.sessions), link = chat && chatLink(chat.url!, DEVICE);
  return link ? `<a class="${cls}" ${linkAttrs(link.href)} aria-label="Continue the chat on ${esc(i.title)}">${IC.play}${cls === 'go' ? 'Continue' : 'Continue chat'}</a>`
    : `<button class="${cls}" data-start="${esc(i.id)}" aria-label="Start a chat on ${esc(i.title)}">${IC.play}${cls === 'go' ? 'Start' : 'Start chat'}</button>`;
}
/** Shows with a small example board which items the Ready page lists, and why the others are not there. */
function readyHelp() {
  const row = (d: number, level: Level, k: Kind, title: string, why: string, shows = false) => `<li class="${shows ? 'shows' : ''}" style="--d:${d}">
    ${rollsUp(level) ? '' : `<span class="st ${k}" title="${KIND[k]}">${IC[k]}</span>`}${lvIcon(level)}<span class="t">${title}</span><span class="why">${shows ? `<b>${IC.check}Shows</b>` : ''}${why}</span></li>`;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1"><h2>What is ready to start?</h2><p class="sub" style="margin:0">Work you can pick up now: nothing it waits on is still open. An example board:</p></div><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <ul class="readyex">
      ${row(0, 'epic', 'ready', 'Treasure map', 'epics never show')}
      ${row(1, 'feature', 'ready', 'Write the legend', 'has no tasks yet', true)}
      ${row(1, 'feature', 'ready', 'Draw the island', 'its open tasks show instead')}
      ${row(2, 'task', 'done', 'Sketch', 'done')}
      ${row(2, 'task', 'ready', 'Draw the coast', 'nothing in its way', true)}
      ${row(3, 'subtask', 'ready', 'North side', 'a step of its task')}
      ${row(2, 'task', 'wait', 'Colour it in', 'waits on Draw the coast')}
      ${row(2, 'task', 'doing', 'Name the bays', 'listed under In progress')}
      ${row(1, 'feature', 'ready', 'Choose the paper', 'every task is done: finish it or plan more', true)}
      ${row(2, 'task', 'done', 'Compare samples', 'done')}
    </ul>`;
  $('dlg').classList.add('on', 'wide');
  $('dlgscrim').classList.add('on');
}
function vReady() {
  if (!tracker.items.length) return `<p class="empty">The tracker is empty. Add an epic on the Board, or ask a harness to create items.</p>`;
  // Features and tasks without open work under them. When there is some, that shows instead, never both.
  const units = tracker.items.filter((i) => (i.level === 'feature' || i.level === 'task') && v.work(i.id).every((c) => c.status === 'done'));
  // The same order as on the board, from top to bottom: that order says what to pick up first.
  const place = new Map<string, number>();
  const walk = (pid: string | null) => { for (const c of v.children(pid)) { place.set(c.id, place.size); walk(c.id); } };
  walk(null);
  const byBoard = (a: Item, b: Item) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0);
  const doing = units.filter((i) => i.status === 'in_progress').sort(byBoard);
  const ready = units.filter((i) => v.isReady(i)).filter((i) => filter === 'all' || (v.estimateOf(i)?.[filter] ?? 0) > 0 || i.sessionType === filter).sort(byBoard);
  return `<div class="ready">
    ${doing.length ? `<section class="rsec doing"><h2>${IC.doing}In progress</h2><ul class="rlist">${doing.map(rrow).join('')}</ul></section>` : ''}
    <section class="rsec"><div class="bar-top"><h2 style="margin:0">Ready to start</h2><button class="help" data-readyhelp aria-label="What shows up here?" title="What shows up here?">?</button><span class="sp"></span><button class="pill" data-filter="all" aria-pressed="${filter === 'all'}">All</button>${tracker.sessionTypes.map((t) => `<button class="pill" data-filter="${esc(t.id)}" aria-pressed="${filter === t.id}">${typeIcon(t.id)}${esc(t.name)}</button>`).join('')}</div>
    ${ready.length ? `<ul class="rlist">${ready.map(rrow).join('')}</ul>` : '<p class="sub">Nothing ready for this kind of session.</p>'}</section></div>`;
}

/* ---------- board ---------- */
/** Items that show although done items are hidden: what is open or just searched for, and its parents. */
function keptIds(): Set<string> {
  const out = new Set<string>();
  for (const id of [flashId, drawerId, focusId]) {
    const i = id && v.get(id);
    if (i) for (const x of [i, ...v.ancestors(i)]) out.add(x.id);
  }
  return out;
}
const hiddenRow = (i: Item, kept: Set<string>) => hideDone.has(i.level) && i.status === 'done' && !kept.has(i.id);
const hasKids = (i: Item) => { const kept = keptIds(); return v.children(i.id).some((c) => !hiddenRow(c, kept)); };
/** Adds a child, and names its level: in words with a mouse, as its icon on a touch screen. */
function addButton(p: Item) {
  const nx = NEXT_LEVEL[p.level]!;
  return `<button class="addkid" data-add="${esc(p.id)}" aria-label="Add a ${nx} to ${esc(p.title)}" title="Add a ${nx} to ${esc(p.title)}">${IC.plus}${lvIcon(nx)}<span class="w">${cap(nx)}</span></button>`;
}
/** The placeholder child of an item that expects more children later. */
function moreRow(p: Item, d: number) {
  const nx = NEXT_LEVEL[p.level] ?? 'item';
  return `<div class="tr more ${esc(nx)}" data-moreof="${esc(p.id)}" style="--d:${d};--c:${colorOf(p)}" role="treeitem" aria-level="${d + 1}">
    <span class="chev none" aria-hidden="true">${IC.chev}</span><span class="st more">${IC.more}</span>
    <span class="tn">More ${esc(nx)}s to come</span>
    <button class="add" data-nomore="${esc(p.id)}" aria-label="Nothing more to come in ${esc(p.title)}" title="Nothing more to come">${IC.x}</button>
    ${addButton(p)}</div>`;
}
/** The board's starting view: every item in progress is visible, the rest folded. */
function defaultOpen() {
  open.clear();
  for (const i of tracker.items) if (i.status === 'in_progress') for (const a of v.ancestors(i)) open.add(a.id);
}
/** A title with the search words marked. */
function marked2(title: string, q: string) {
  if (!q) return esc(title);
  const i = title.toLowerCase().indexOf(q);
  return i < 0 ? esc(title) : `${esc(title.slice(0, i))}<mark>${esc(title.slice(i, i + q.length))}</mark>${esc(title.slice(i + q.length))}`;
}
function trow(i: Item, d: number, rel: { dep: Set<string>; need: Set<string> } | null, q = '', context = false) {
  const has = q ? v.children(i.id).length > 0 : hasKids(i);
  const p = i.parentId ? v.get(i.parentId) : undefined;
  const num = p && p.childOrder === 'ordered' && i.level !== 'subtask' ? v.work(p.id).indexOf(i) + 1 : null;
  const openD = i.dependsOn.some((x) => v.get(x) && v.get(x)!.status !== 'done');
  // Once everything it waits on is done, the row no longer shows that it waited.
  const nd = openD ? i.dependsOn.length : 0, nn = v.dependents(i.id).length;
  const cls = ['tr', i.level, drawerId === i.id ? 'sel' : '', i.status === 'done' ? 'done' : '', rel?.dep.has(i.id) ? 'isdep' : '', rel?.need.has(i.id) ? 'isneed' : '', focusId === i.id ? 'focus' : '', context ? 'ctxrow' : '', flashId === i.id ? 'flash' : ''].join(' ');
  const nx = NEXT_LEVEL[i.level], ex = q ? true : open.has(i.id);
  const pg = has && !ex && i.status !== 'done' ? v.progress(i) : undefined;
  const pct = pg && pg.done > 0 && pg.done < pg.total ? Math.min(99, Math.max(1, Math.round((pg.done / pg.total) * 100))) : null;
  return `<div class="${cls}" id="row-${esc(i.id)}" style="--d:${d};--c:${colorOf(i)}" role="treeitem" aria-level="${d + 1}"${has ? ` aria-expanded="${ex}"` : ''}>
    <button class="chev${has && !q ? '' : ' none'}" data-fold="${esc(i.id)}" aria-expanded="${ex}" aria-label="${ex ? 'Fold' : 'Unfold'} ${esc(i.title)}"${has && !q ? '' : ' tabindex="-1"'}>${IC.chev}</button>
    ${rollsUp(i.level) ? '' : stIcon(i)}${num ? `<span class="num">${num}</span>` : ''}
    <button class="tn" ${q ? `data-sfocus="${esc(i.id)}"` : `data-open="${esc(i.id)}"`}>${marked2(i.title, context ? '' : q)}</button>
    <span class="tm">${rel?.dep.has(i.id) ? '<span class="reltag first">comes first</span>' : rel?.need.has(i.id) ? '<span class="reltag after">waits for it</span>' : ''}${i.childOrder === 'ordered' && has ? `<span class="st" title="Ordered" style="color:var(--mute)">${IC.ordered}</span>` : ''}${pct !== null ? `<span class="pct" title="${pg!.done} of ${pg!.total} done"><i style="--p:${pct}%"></i>${pct}%</span>` : ''}<span class="est">${i.level === 'subtask' ? '' : estMini(v.estimateOf(i))}</span>
      ${nd || nn ? `<button class="dep${openD ? ' open' : ''}" data-focus="${esc(i.id)}" aria-label="Dependencies of ${esc(i.title)}">${nd ? IC.in + nd : ''}${nn ? IC.out + nn : ''}</button>` : ''}</span>
    ${nx && !q ? addButton(i) : '<span class="addkid" aria-hidden="true"></span>'}</div>`;
}
function treeRows(pid: string | null, d: number, out: string[], rel: { dep: Set<string>; need: Set<string> } | null) {
  const kept = keptIds();
  for (const c of v.children(pid)) {
    if (hiddenRow(c, kept)) continue;
    out.push(trow(c, d, rel));
    if (open.has(c.id) && hasKids(c)) { treeRows(c.id, d + 1, out, rel); if (c.moreToCome && c.status !== 'done') out.push(moreRow(c, d + 1)); }
  }
}
/** Search results: matching items with their parents (greyed) so you see where each one sits. */
function searchRows(q: string): string[] {
  const hit = new Set(tracker.items.filter((i) => i.title.toLowerCase().includes(q)).map((i) => i.id));
  const keep = new Set<string>();
  for (const id of hit) { keep.add(id); for (const a of v.ancestors(v.get(id)!)) keep.add(a.id); }
  const out: string[] = [];
  const walk = (pid: string | null, d: number) => {
    for (const c of v.children(pid)) {
      if (!keep.has(c.id)) continue;
      out.push(trow(c, d, null, q, !hit.has(c.id)));
      walk(c.id, d + 1);
    }
  };
  walk(null, 0);
  return out;
}
function treeHtml() {
  const q = boardQuery.trim().toLowerCase();
  if (q) { const rows = searchRows(q); return rows.join('') || '<p class="empty">No titles match.</p>'; }
  let rel: { dep: Set<string>; need: Set<string> } | null = null;
  const f = focusId ? v.get(focusId) : undefined;
  if (f) {
    rel = { dep: new Set(f.dependsOn.filter((x) => v.get(x))), need: new Set(v.dependents(f.id).map((x) => x.id)) };
    for (const id of [f.id, ...rel.dep, ...rel.need]) for (const a of v.ancestors(v.get(id)!)) open.add(a.id);
  }
  const rows: string[] = [];
  treeRows(null, 0, rows, rel);
  return rows.join('') || '<p class="empty">No items yet. Add an epic to start.</p>';
}
function closeHideMenu() {
  hideMenu = false;
  document.querySelector('.hidemenu')?.remove();
  document.querySelector('[data-hidedone]')?.setAttribute('aria-expanded', 'false');
}
/** On a phone the filter and fold buttons sit behind one button, so the tree starts right below the search. */
let boardTools = false;
function vBoard() {
  const f = focusId ? v.get(focusId) : undefined;
  return `<div class="bar-top boardbar${boardTools ? ' tools' : ''}">
      <label class="search">${IC.search}<input id="boardsearch" type="search" placeholder="Search titles" autocomplete="off" value="${esc(boardQuery)}" aria-label="Search titles"><kbd>${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'}F</kbd></label>
      <span class="sp"></span>
      <button class="pill toolsbtn${hideDone.size ? ' filtered' : ''}" data-boardtools aria-expanded="${boardTools}" aria-label="Filter and fold">${IC.dots}</button>
      <span class="boardtools">
        <span class="hidewrap"><button class="pill" data-hidedone aria-haspopup="true" aria-expanded="${hideMenu}">${hideDone.size ? 'Hide done' : 'Done shown'}${hideDone.size ? `<span class="cnt">${hideDone.size === LEVELS.length ? 'all' : hideDone.size}</span>` : ''}${IC.down}</button>
          ${hideMenu ? `<div class="hidemenu" role="menu" aria-label="Hide done items"><p class="sub">Hide when done</p>${LEVELS.map((l) => `<button role="menuitemcheckbox" aria-checked="${hideDone.has(l)}" data-hidelevel="${l}"><span class="box">${IC.check}</span>${lvIcon(l)}${cap(l)}s</button>`).join('')}
            <div class="hideall"><button class="btn sm" data-hideall="all">Hide all</button><button class="btn sm" data-hideall="none">Show all</button></div></div>` : ''}</span>
        <span class="pillgroup" role="group" aria-label="Fold"><button class="pill" data-expand="all" title="Unfold everything">Expand</button><button class="pill" data-expand="none" title="Fold everything">Collapse</button><button class="pill" data-expand="reset" title="Show what is in progress, fold the rest">Reset</button></span>
      </span>
      <button class="pill addepic" data-addroot aria-label="Add an epic">${IC.plus}<span>Epic</span></button></div>
    ${f ? `<div class="focusbar"><b>${nameHtml(f)}</b><span class="sub">${[f.dependsOn.filter((x) => v.get(x)).length && `waits on ${f.dependsOn.filter((x) => v.get(x)).length}`, v.dependents(f.id).length && `needed by ${v.dependents(f.id).length}`].filter(Boolean).join(' · ')}</span><span class="sp"></span><button class="btn" data-unfocus>Clear</button></div>` : ''}
    <div class="tree${f ? ' rel' : ''}" id="tree" role="tree">${treeHtml()}</div>
    <div class="legend">${(['done', 'doing', 'ready', 'wait'] as Kind[]).map((k) => `<span><span class="st ${k}">${IC[k]}</span>${KIND[k]}</span>`).join('')}<span>${IC.in}waits on</span><span>${IC.out}needed by</span><span>${IC.ordered}ordered</span></div>`;
}
/** Leaves search, shows the item with its parents and its direct children, and highlights it. */
function focusOnBoard(id: string) {
  const i = v.get(id);
  if (!i) return;
  boardQuery = '';
  open.clear();
  for (const a of v.ancestors(i)) open.add(a.id);
  open.add(i.id);
  flashId = id;
  if (view !== 'board') { location.hash = 'board'; return; }
  render();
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
  const levels = [['epic', 'Epics'], ['feature', 'Features'], ['task', 'Tasks']] as const;
  return `<div class="bar-top"><span class="pillgroup" role="group" aria-label="Detail">${levels.map(([k, t]) => `<button class="pill" data-tl="${k}" aria-pressed="${tlLevel === k}">${lvIcon(k)}${t}</button>`).join('')}</span><span class="sp"></span>
    <button class="pill" data-addline>${IC.plus}Line</button>
    <button class="pill" data-settings aria-pressed="${showSettings}">${IC.gear}Forecast</button></div>
    <div class="tl" id="tl"></div>
    <div class="legend lg"><span><i style="background:#14a08b;opacity:.6"></i>Done</span><span><i style="background:linear-gradient(90deg,#14a08b 0 50%,transparent 50%);box-shadow:inset 0 0 0 1.5px #14a08b"></i>In progress, filled as far as it is done</span><span><i style="box-shadow:inset 0 0 0 1.5px #14a08b"></i>Still to do</span><span><i style="outline:1.5px dashed #14a08b;outline-offset:-1.5px"></i>Waiting</span></div>
    ${showSettings ? `<div id="fsettings" class="fsettings">${settingsPanel()}</div>` : ''}`;
}
/** How much of an item is done, 0-100, when that can be counted. */
function pctOf(i: Item): number | null {
  if (i.status === 'done') return 100;
  const p = v.progress(i);
  return p.total ? Math.round((p.done / p.total) * 100) : null;
}
/** Where the timeline was scrolled to, in days since 1970, so redrawing doesn't jump. */
let tlSpot: { level: string; day: number; top: number } | null = null;
function drawTimeline() {
  const el = document.getElementById('tl');
  if (!el) return;
  const epics = v.work(null).filter((e) => e.level === 'epic' || e.level === 'saga');
  const ppd = tlLevel === 'task' ? 4 : tlLevel === 'feature' ? 2.5 : 1.25;
  let s0 = '9999', e0 = '0000';
  for (const e of epics) { const r = tlLevel === 'epic' ? bar(e) : span(e, tlLevel === 'task'); if (r) { s0 = minDate(s0, r.s); e0 = maxDate(e0, r.e); } }
  for (const l of tracker.lines ?? []) { s0 = minDate(s0, l.date); e0 = maxDate(e0, l.date); }
  if (s0 === '9999') { el.innerHTML = '<p class="empty" style="padding:20px">Nothing to show yet.</p>'; return; }
  s0 = minDate(s0, today()); e0 = maxDate(e0, today());
  const T0 = s0.slice(0, 8) + '01';
  const X = (s: string) => Math.round((toDate(s).getTime() - toDate(T0).getTime()) / 864e5 * ppd);
  // Run the months on to the right edge, so the future is never blank.
  let T1 = addDays(e0, 40);
  while (X(T1) < el.clientWidth) T1 = addDays(T1, 30);
  const W = X(T1), out: string[] = [];
  let y = 40, focusY: number | null = null;
  const put = (i: Item, b: Bar, yy: number, h: number, label: boolean) => {
    const x = X(b.s), w = Math.max(X(b.e) - x, 6), pc = pctOf(i);
    const p = pc ?? Math.max(0, Math.min(100, Math.round((X(today()) - x) / w * 100)));
    const d = v.dates(i)!, from = d.startFrom === d.endFrom ? d.startFrom : `${d.startFrom} start, ${d.endFrom} end`;
    const late = v.runsPastPlannedEnd(i) ? `\nForecast until ${fmt(v.forecast(i)!.end)}, past its planned end` : '';
    const tip = `${i.title}${pc !== null && pc < 100 ? ` · ${pc}% done` : ''}\n${fmt(d.start)} – ${fmt(d.end)} (${from})${late}`;
    out.push(`<button class="bar ${b.k}${i.status === 'todo' && !v.isReady(i) ? ' waits' : ''}${pc !== null && b.k !== 'done' ? ' prog' : ''}" style="left:${x}px;top:${yy}px;width:${w}px;height:${h}px;--p:${p}%;--c:${colorOf(i)}" data-open="${esc(i.id)}" title="${esc(tip)}" aria-label="${esc(tip)}"></button>`);
    if (label) {
      const pcs = pc !== null && pc > 0 && pc < 100 ? `<span class="bpc">${pc}%</span>` : '';
      const inside = w > i.title.length * 7 + 50;
      out.push(`<span class="blab${inside ? ' in' : ''}" style="left:${inside ? x + 6 : x + w + 6}px;top:${yy}px;height:${h}px">${esc(i.title)}${pcs}</span>`);
    }
  };
  for (const ep of epics) {
    const sp = tlLevel === 'epic' ? bar(ep) : span(ep, tlLevel === 'task');
    if (!sp) continue;
    if (tlLevel === 'epic') { put(ep, sp, y, 20, true); y += 30; continue; }
    const top = y; y += 30;
    if (focusY === null && sp.e >= today()) focusY = top;
    for (const c of v.work(ep.id)) {
      const cs = bar(c);
      if (!cs) continue;
      if (tlLevel === 'feature') { put(c, cs, y, 14, true); y += 22; continue; }
      put(c, cs, y, 12, true); y += 20;
      for (const t of v.work(c.id)) { const tb = bar(t); if (tb) { put(t, tb, y, 9, true); y += 15; } }
      y += 4;
    }
    // The box holds the epic's own dates and everything drawn in it, also work from before its start.
    const bx = X(sp.s), bw = Math.max(X(sp.e) - bx, 40);
    out.unshift(`<div class="ebox" style="left:${bx - 6}px;top:${top}px;width:${bw + 12}px;height:${y - top + 4}px;--c:${colorOf(ep)}"></div>`);
    const epc = pctOf(ep);
    out.push(`<button class="elab" style="left:${bx}px;top:${top + 6}px;--c:${colorOf(ep)}" data-open="${esc(ep.id)}">${nameHtml(ep)}${epc !== null && epc > 0 && epc < 100 ? `<span class="bpc">${epc}%</span>` : ''}${v.runsPastPlannedEnd(ep) ? '<span class="w" title="Runs past planned end"></span>' : ''}</button>`);
    y += 14;
  }
  const H = Math.max(y + 10, 160), months: string[] = [];
  for (let m = T0; X(m) < W; m = addDays(m, 32).slice(0, 8) + '01') {
    const d = toDate(m), mo = d.getUTCMonth();
    if (tlLevel !== 'epic' || mo % 3 === 0) months.push(`<div class="mon${mo === 0 ? ' yr' : ''}" style="left:${X(m)}px"><span>${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}${mo === 0 ? ' ' + d.getUTCFullYear() : ''}</span></div>`);
  }
  const lines = (tracker.lines ?? []).map((l) => `<div class="tline" style="left:${X(l.date)}px;height:${H}px"></div>
    <button class="tlbadge" style="left:${X(l.date)}px" data-line="${esc(l.id)}" title="${esc(`${l.name} · ${fmt(l.date)}${l.note ? `\n${l.note}` : ''}`)}" aria-label="${esc(`${l.name}, ${fmt(l.date)}`)}">${esc(l.emoji || '📍')}</button>`).join('');
  el.innerHTML = `<div class="canvas" style="width:${W}px;height:${H}px">${months.join('')}${lines}<div class="today" style="left:${X(today())}px;height:${H}px"></div>${out.join('')}</div>`;
  // Start around today; after that, stay where the reader left it, also when the first month changes.
  const day0 = toDate(T0).getTime() / 864e5;
  if (tlSpot?.level === tlLevel) { el.scrollLeft = (tlSpot.day - day0) * ppd; el.scrollTop = tlSpot.top; }
  else {
    el.scrollLeft = Math.max(0, X(today()) - el.clientWidth * (tlLevel === 'epic' ? 0.7 : 0.4));
    el.scrollTop = focusY ? focusY - 30 : 0;
  }
  const level = tlLevel;
  el.onscroll = () => { tlSpot = { level, day: day0 + el.scrollLeft / ppd, top: el.scrollTop }; };
}
function lineDialog(id?: string) {
  const l = (tracker.lines ?? []).find((x) => x.id === id);
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${l ? 'Line on the timeline' : 'Add a line'}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <form class="form" id="lineform" data-id="${esc(l?.id ?? '')}">
      <div class="row2"><label>Emoji<input name="emoji" maxlength="8" value="${esc(l?.emoji ?? '')}" placeholder="🎉" style="font-size:20px"></label>
      <label>Date<input name="date" type="date" required value="${esc(l?.date ?? today())}"></label></div>
      <label>Name<input name="name" required maxlength="60" value="${esc(l?.name ?? '')}" placeholder="Release"></label>
      <label>Shown on hover<textarea name="note" rows="2">${esc(l?.note ?? '')}</textarea></label>
      <div class="acts2">${l ? '<button class="btn danger" type="button" data-delline>Delete</button>' : ''}<span class="sp"></span><button class="go primary" type="submit">Save</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  (document.querySelector('#lineform input[name=name]') as HTMLInputElement).focus();
}
async function saveLines(lines: NonNullable<Tracker['lines']>, msg: string) {
  closeDialog();
  await write(() => api.call('PUT', '/settings', { lines }), msg);
}

/* ---------- access ---------- */
let people: Person[] | null = null;
async function loadPeople() {
  try { people = await api.call<Person[]>('GET', '/users'); } catch (e) { people = []; toast(e instanceof Error ? e.message : 'Could not load people.'); }
  if (view === 'access') render();
}
/* ---------- first visit ---------- */
const momentRow = (m: { emoji?: string; name?: string; date?: string } = {}) => `<div class="mrow">
    <input name="emoji" maxlength="8" value="${esc(m.emoji ?? '📍')}" aria-label="Emoji">
    <input name="mname" maxlength="60" value="${esc(m.name ?? '')}" placeholder="Name" aria-label="Name">
    <input name="mdate" type="date" value="${esc(m.date ?? '')}" aria-label="Date">
    <button class="x" type="button" data-rmmoment aria-label="Remove this moment">${IC.x}</button></div>`;
/** A new tracker asks its first visitor for a title and, if they like, the dates that matter. */
function vSetup() {
  return `<section class="setup-page">
    <h2>Welcome to your new tracker</h2>
    <p class="sub lead">Give it a name, and if you like, the dates that matter. You can change both later: the title in Settings, the moments on the timeline.</p>
    <form class="form" id="setupform">
      <div class="iconrow"><label>Emoji<input name="icon" maxlength="8" autocomplete="off" placeholder="●"></label>
      <label>Title<input name="name" required maxlength="60" autocomplete="off" placeholder="My project"></label></div>
      <fieldset><legend>Moments on the timeline <span class="sub">(optional)</span></legend>
        <p class="sub" style="margin:0">Each shows as a line on the timeline, such as the release you are working towards.</p>
        <div id="moments">${momentRow({ emoji: '🚀', name: 'Release' })}</div>
        <button class="btn sm" type="button" data-addmoment>${IC.plus}Moment</button>
      </fieldset>
      <div class="acts2"><span class="sp"></span><button class="go primary" type="submit">Start</button></div>
    </form></section>`;
}

/** General settings: for now only the title of this tracker. */
function vGeneral() {
  return `<div class="access general"><section>
      <h2>General</h2>
      <p class="sub lead">Everyone who can sign in can change these.</p>
      <form class="form" id="generalform">
        <div class="iconrow"><label>Emoji<input name="icon" maxlength="8" autocomplete="off" value="${esc(tracker.icon ?? '')}" placeholder="●"></label>
        <label>Title<input name="name" required maxlength="60" autocomplete="off" value="${esc(tracker.name)}"></label></div>
        <p class="sub hint">The title is shown at the top of every page, in the browser tab, and at the start of every brief a harness reads.
          The emoji goes before it and on the browser tab; leave it empty for the green dot.</p>
        <div class="acts2"><button class="go primary" type="submit">Save</button></div>
      </form>
    </section></div>`;
}
const seen = (iso?: string) => iso ? fmt(iso.slice(0, 10), iso.slice(0, 4) !== today().slice(0, 4)) : 'Never used';
function vAccess() {
  if (!people) void loadPeople();
  const me = currentEmail();
  const keyRow = (h: Harness, k: Harness['keys'][number]) => `<li class="krow${k.revokedAt ? ' revoked' : ''}">
      <span class="avatar sm" aria-hidden="true">${esc(k.user ? nameOf(k.user)[0].toUpperCase() : '∗')}</span>
      <span class="kmain"><b>${esc(k.user ? (k.user === me ? `${nameOf(k.user)} (you)` : nameOf(k.user)) : 'Shared key')}</b>
        <span class="sub"><code>••${esc(k.keyHint)}</code> · ${k.revokedAt ? 'revoked' : k.lastSeen ? `used ${esc(seen(k.lastSeen))}` : 'never used'}</span></span>
      ${k.revokedAt ? `<button class="btn sm" data-rmkey="${esc(h.id)}/${esc(k.id)}">Remove</button>` : `<button class="btn sm" data-kinfo="${esc(h.id)}/${esc(k.id)}">${IC.info}Connect</button>`}</li>`;
  const harness = (h: Harness) => `<li class="hcard">
      <div class="hc-top"><b>${esc(h.name)}</b><span class="sub hc-how">${appOf(h) ? `${IC.ext}${h.project ? 'Opens your project' : 'Opens the app'}` : 'No longer starts chats'}</span><span class="sp"></span><button class="btn sm" data-editharness="${esc(h.id)}">${IC.edit}Edit</button></div>
      ${h.keys.length ? `<ul class="keys">${[...h.keys].sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt)).map((k) => keyRow(h, k)).join('')}</ul>` : '<p class="sub" style="margin:8px 0">No keys yet.</p>'}
      <button class="btn sm addkey" data-addkey="${esc(h.id)}">${IC.plus}Key for a person</button>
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
      <div class="bar-top"><h2 style="margin:0">Harnesses</h2><span class="sp"></span>${missingApps().length ? `<button class="pill" data-addharness>${IC.plus}Harness</button>` : ''}</div>
      <p class="sub lead">A harness is an AI app that works in the tracker. Each person gets their own key for it, so the tracker knows who did what.</p>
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
let backupList: BackupInfo[] | null = null;
const KINDS = { nightly: 'Nightly', manual: 'Made by hand', 'before-restore': 'Before a restore' } as const;
const kb = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
const stampOf = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function vBackups() {
  if (!deletedList) void loadDeleted();
  if (!backupList) void loadBackups();
  const del = !deletedList ? '<p class="empty">Loading…</p>' : !deletedList.length ? '<p class="sub">Nothing was deleted in the last 48 hours.</p>' : deletedList.map((d) => {
    const items = deletedItems.get(d.id);
    const parent = d.parentId ? v.get(d.parentId) : undefined;
    return `<div class="del"><div class="head"><span class="t"><b>${esc(d.rootTitle)}</b> <span class="sub">${esc(d.rootLevel)}${parent ? ` in ${esc(parent.title)}` : d.parentId ? ' (its parent is deleted too)' : ''}</span><br>
      <span class="sub" style="font-size:13px">${d.itemCount} item${d.itemCount > 1 ? 's' : ''} · deleted ${esc(stampOf(d.deletedAt))} by ${esc(authorName(d.deletedBy))} · ${hoursLeft(d.expiresAt)}h left</span></span>
      ${d.itemCount > 1 ? `<button class="btn sm" data-showdel="${esc(d.id)}">${items ? 'Hide' : 'Show'} items</button>` : ''}
      <button class="btn sm danger" data-forget="${esc(d.id)}">Delete for good</button>
      <button class="go primary sm" data-restore="${esc(d.id)}">${IC.restore}Restore</button></div>${items ? deletedTree(d, items) : ''}</div>`;
  }).join('');
  const bk = !backupList ? '<p class="empty">Loading…</p>' : !backupList.length ? '<p class="sub">No backups yet. One is made every night, or make one now.</p>' : `<ul class="blist">${backupList.map((b) => `<li class="brow">
      <span class="bmain"><b>${esc(stampOf(b.createdAt))}</b><span class="sub">${KINDS[b.kind]} · ${kb(b.size)}</span></span>
      <span class="bacts"><button class="btn sm" data-dlbackup="${esc(b.name)}">${IC.down}Download</button><button class="btn sm" data-rsbackup="${esc(b.name)}">${IC.restore}Restore</button><button class="btn sm danger" data-rmbackup="${esc(b.name)}" aria-label="Delete the backup of ${esc(stampOf(b.createdAt))}">${IC.x}</button></span></li>`).join('')}</ul>`;
  return `<div class="backups">
    <section>
      <div class="bar-top"><h2 style="margin:0">Backups</h2><span class="sp"></span>
        <label class="pill filepick">${IC.restore}Restore from a file<input type="file" id="restorefile" accept=".json,.gz,application/json,application/gzip"></label>
        <button class="pill" data-backupnow>${IC.plus}Back up now</button></div>
      <p class="sub lead">A copy of the whole tracker is kept every night for a year. Restoring puts the items, weeks and settings back as they were; harnesses and keys stay as they are now. A backup of the current state is always made first, so a restore can be undone.</p>
      ${bk}
    </section>
    <section>
      <h2>Recently deleted</h2>
      <p class="sub lead">A deleted item can be restored as a whole, with everything under it, for 48 hours.</p>
      ${del}
    </section></div>`;
}
async function loadDeleted() {
  try { deletedList = await api.call<DeletedEntry[]>('GET', '/deleted'); } catch (e) { toast(e instanceof Error ? e.message : 'Could not load.'); deletedList = []; }
  if (view === 'backups') render();
}
async function loadBackups() {
  try { backupList = await api.call<BackupInfo[]>('GET', '/backups'); } catch (e) { toast(e instanceof Error ? e.message : 'Could not load backups.'); backupList = []; }
  if (view === 'backups') render();
}
/** Restores the whole tracker, then offers to undo with the safety backup. */
async function restoreBackup(how: () => Promise<{ restored: number; removed: number; safety: string }>) {
  toast('Restoring…');
  try {
    const r = await how();
    backupList = null; deletedList = null;
    await reload(); defaultOpen(); render();
    toast(`Restored ${r.restored} records.`, { label: 'Undo', run: () => void restoreBackup(() => api.call('POST', `/backups/${encodeURIComponent(r.safety)}/restore`)) });
  } catch (e) { toast(e instanceof Error ? e.message : 'Could not restore.'); }
}
async function readBackupFile(f: File): Promise<{ exportedAt?: string; count?: number; items: unknown[] }> {
  const raw = new Uint8Array(await f.arrayBuffer());
  const gz = raw[0] === 0x1f && raw[1] === 0x8b;
  const text = gz ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(raw);
  return JSON.parse(text);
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
/** The settings page you were on last, so the Settings tab takes you back to it. */
let lastSettings: View = 'general';
function settingsNav() {
  const set = SETTINGS.includes(view);
  if (set) lastSettings = view;
  $('tabs').hidden = set;
  $('stabs').hidden = !set;
  document.body.classList.toggle('insettings', set);
}

/* ---------- item detail ---------- */
/** A period in words. The year is left out only when all of it is this year, and named once when both ends share it. */
const dr = ({ start: a, end: b }: { start?: string; end?: string }) => {
  if (!a) return '';
  const other = a.slice(0, 4) !== today().slice(0, 4);
  if (!b || b === a) return esc(fmt(a, other));
  const across = a.slice(0, 4) !== b.slice(0, 4);
  return `${esc(fmt(a, across))} – ${esc(fmt(b, across || other))}`;
};
/** The editor for one field of the drawer, edited in place. */
function inlineEditor(i: Item, field: string) {
  const btns = '<div class="inlacts"><button class="btn sm" type="button" data-inlcancel>Cancel</button><button class="go primary sm" type="submit">Save</button></div>';
  const form = (inner: string) => `<form class="inlform" id="inlform" data-field="${field}">${inner}${btns}</form>`;
  const area = (val?: string, ph = '') => form(`<textarea name="v" rows="5" placeholder="${esc(ph)}">${esc(val ?? '')}</textarea>`);
  switch (field) {
    case 'title': return form(`<input name="v" required maxlength="80" value="${esc(i.title)}" aria-label="Title">`);
    case 'description': return area(i.description, 'Make: … Why: … Where: …');
    case 'outcome': return area(i.outcome, 'Where the work lives, or a short note on what came out of it.');
    case 'context': return area(i.context, 'Instructions for every session on this and everything under it.');
    case 'labels': return form(`<input name="v" value="${esc(i.labels.join(', '))}" placeholder="comma, separated" aria-label="Labels">`);
    case 'planned': case 'actual': {
      const r = field === 'planned' ? i.planned : i.actual;
      return form(`<div class="row2"><label>Start<input name="s" type="date" value="${esc(r.start ?? '')}"></label><label>End<input name="e" type="date" value="${esc(r.end ?? '')}"></label></div>`);
    }
    case 'estimate': return form(`<div class="row2">${tracker.sessionTypes.map((t) => `<label>${typeIcon(t.id)} ${esc(t.name)}<input name="est-${esc(t.id)}" type="number" min="0" step="0.25" value="${i.estimate?.[t.id] ?? ''}"></label>`).join('')}</div>`);
  }
  return '';
}
/** What the inline editor's form means as a change to the item. null clears a field. */
function inlinePatch(i: Item, field: string, f: FormData): Record<string, unknown> {
  const val = String(f.get('v') ?? '');
  switch (field) {
    case 'title': return { title: val.trim() };
    case 'description': return { description: val.trim() };
    case 'outcome': case 'context': return { [field]: val.trim() || null };
    case 'labels': return { labels: val.split(',').map((x) => x.trim()).filter(Boolean) };
    case 'planned': case 'actual': return { [field]: { start: String(f.get('s') || '') || undefined, end: String(f.get('e') || '') || undefined } };
    case 'estimate': {
      const est: Sessions = {};
      for (const t of tracker.sessionTypes) { const n = Number(f.get(`est-${t.id}`)); if (n > 0) est[t.id] = n; }
      return { estimate: Object.keys(est).length ? est : null };
    }
  }
  void i;
  return {};
}
/** What is directly under an item, in the item panel. Done children are always listed here. */
function childrenSection(i: Item) {
  const next = NEXT_LEVEL[i.level], kids = v.children(i.id);
  if (!next || (!kids.length && !i.moreToCome)) return '';
  const row = (c: Item, n: number) => {
    const under = v.children(c.id), done = under.filter((x) => x.status === 'done').length;
    return `<li${c.status === 'done' ? ' class="isdone"' : ''}>${stIcon(c)}${i.childOrder === 'ordered' ? `<span class="num">${n + 1}</span>` : ''}<button class="lb" data-open="${esc(c.id)}">${nameHtml(c)}</button>${under.length ? `<span class="sub" title="${done} of ${under.length} ${NEXT_LEVEL[c.level]}s done">${done}/${under.length}</span>` : ''}</li>`;
  };
  return `<div class="sec"><div class="sech"><h3>${cap(next)}s${kids.length ? ` <span class="kidcount">${kids.filter((c) => c.status === 'done').length} of ${kids.length} done</span>` : ''}</h3></div>
    <ul class="list kids">${kids.map(row).join('')}${i.moreToCome ? `<li class="moreli"><span class="st more">${IC.more}</span>More ${next}s to come</li>` : ''}</ul></div>`;
}
/** Whether the item panel shows every setting; remembered in this browser. */
let detailsOpen = false, aiOpen = false;
try { detailsOpen = localStorage.getItem('details') === '1'; } catch { /* storage unavailable */ }
function drawer(id: string) {
  const i = v.get(id);
  if (!i) return;
  if (drawerId !== id) { inline = null; aiOpen = false; }
  else aiOpen = !!document.querySelector<HTMLDetailsElement>('.aibox')?.open;
  drawerId = id;
  const b = v.blockers(i), anc = v.ancestors(i).reverse(), fr = v.forecast(i), ce = v.childEstimate(i);
  const need = v.dependents(id), inh = anc.filter((a) => a.context);
  const li = (x: Item, rm?: string) => `<li>${stIcon(x)}${lvIcon(x.level)}<button class="lb" data-open="${esc(x.id)}">${nameHtml(x)}</button>${v.root(x) === x ? '' : `<span class="sub">${nameHtml(v.ancestors(x).find((a) => a.level === 'epic') ?? v.root(x))}</span>`}${rm ? `<button class="lb x2" data-undep="${esc(rm)}" aria-label="Remove dependency">${IC.x}</button>` : ''}</li>`;
  const opt = (val: string, label: string, cur?: string) => `<option value="${esc(val)}"${(cur ?? '') === val ? ' selected' : ''}>${esc(label)}</option>`;
  const ed = (field: string, shown: string, label: string) => inline === field ? inlineEditor(i, field)
    : `<button class="inl" data-inl="${field}" aria-label="Edit ${esc(label)}">${shown}<span class="pen">${IC.edit}</span></button>`;
  const prop = (label: string, html: string) => `<div class="prop${html.includes('id="inlform"') ? ' wide' : ''}"><span class="pk">${label}</span><span class="pv">${html}</span></div>`;
  const inherited = i.parentId ? v.harnessOf(v.get(i.parentId)!) : undefined;
  const ready = i.status === 'todo' ? `<span class="sub">${v.isReady(i) ? 'ready' : 'waiting'}</span>` : '', actual = v.actualOf(i);
  // A saga's or epic's status follows from its children: shown in the details, not something to set.
  const status = rollsUp(i.level) ? '' : `<button class="btn sm stbtn" data-status="${esc(i.id)}" aria-label="Change status, now ${esc(STATUS[i.status])}">${stIcon(i)}${esc(STATUS[i.status])}${IC.down}</button>${ready}`;
  const props: string[] = [];
  if (rollsUp(i.level)) props.push(prop('Status', `<span class="rollst" title="Follows from what is under it">${stIcon(i)}${esc(STATUS[i.status])}${ready}</span>`));
  if (i.level === 'task') props.push(prop('Session', `<select class="inlsel" data-fset="sessionType" aria-label="Session type">${opt('', '—', i.sessionType)}${tracker.sessionTypes.map((t) => opt(t.id, t.name, i.sessionType)).join('')}</select>`));
  if (i.level !== 'subtask') {
    props.push(prop('Harness', `<select class="inlsel" data-fset="harness" aria-label="Harness">${opt('', inherited ? `${hName(inherited.id)} (from ${v.get(inherited.from?.id ?? '')?.title ?? 'above'})` : 'None', i.harness)}${tracker.harnesses.filter((h) => appOf(h) || h.id === i.harness).map((h) => opt(h.id, h.name, i.harness)).join('')}</select>`));
    props.push(prop('Estimate', ed('estimate', estMini(i.estimate) || `<span class="sub">${v.estimateOf(i) && !i.estimate ? `${estMini(v.estimateOf(i))} by default` : 'None'}</span>`, 'estimate')));
    props.push(prop('Planned', ed('planned', dr(i.planned) || '<span class="sub">Not set</span>', 'planned dates')));
    props.push(prop('Actual', ed('actual', dr(i.actual) || (dr(actual) && `<span class="sub">${dr(actual)}</span>`) || '<span class="sub">Not started</span>', 'actual dates')));
  }
  if (NEXT_LEVEL[i.level] && (v.children(i.id).length || i.level !== 'task')) props.push(prop('Children', `<select class="inlsel" data-fset="childOrder" aria-label="Order of the children">${opt('unordered', 'Any order', i.childOrder)}${opt('ordered', 'In order', i.childOrder)}</select>`));
  if (NEXT_LEVEL[i.level] && (i.status !== 'done' || rollsUp(i.level))) props.push(prop('More to come', `<label class="tog"><input type="checkbox" data-fset="moreToCome"${i.moreToCome ? ' checked' : ''}><span>More ${esc(NEXT_LEVEL[i.level]!)}s expected</span></label>`));
  if (!i.parentId) props.push(prop('Colour', `<input class="inlcolor" type="color" data-fset="color" value="${esc(v.colorOf(i))}" aria-label="Colour">`));
  props.push(prop('Labels', ed('labels', i.labels.length ? i.labels.map((l) => `<span class="chip off">${esc(l)}</span>`).join(' ') : '<span class="sub">None</span>', 'labels')));
  const text = (field: string, title: string, val: string | undefined, empty: string) => `<div class="sec"><h3>${title}</h3>${inline === field ? inlineEditor(i, field)
    : `<button class="inl txt" data-inl="${field}" aria-label="Edit ${esc(title.toLowerCase())}">${val ? esc(val) : `<span class="sub">${empty}</span>`}<span class="pen">${IC.edit}</span></button>`}</div>`;
  // The facts that matter at a glance; everything that can be set is behind Details.
  const fact = (label: string, html: string) => `<span class="fact"><span class="sub">${label}</span> ${html}</span>`;
  const facts = [
    i.status === 'done' ? (actual.start ? fact('Done', dr(actual)) : '') : '',
    i.status === 'in_progress' && actual.start ? fact(rollsUp(i.level) ? 'Started' : 'Since', dr({ start: actual.start })) : '',
    i.status !== 'done' && fr && i.level !== 'subtask' ? (i.status === 'in_progress' ? fact('Forecast until', dr({ start: fr.end })) : fact('Forecast', dr(fr))) : '',
    i.status !== 'done' && i.planned.start ? fact('Planned', dr(i.planned)) : '',
    i.status !== 'done' && i.level !== 'subtask' && v.estimateOf(i) ? `<span class="fact" title="Estimate">${estMini(v.estimateOf(i))}</span>` : '',
    ...i.labels.map((l) => `<span class="chip off">${esc(l)}</span>`),
  ].join('');
  const showDetails = detailsOpen || ['estimate', 'planned', 'actual', 'labels'].includes(inline ?? '');
  const next = NEXT_LEVEL[i.level];
  const waits = b.length || i.dependsOn.length;
  const body = `
    <div class="pacts">${chatButton(i, 'go primary')}${latestChat(i.sessions) ? `<button class="btn" data-start="${esc(i.id)}">New chat</button>` : ''}${next ? `<button class="btn" data-add="${esc(i.id)}">${IC.plus}${esc(cap(next))}</button>` : ''}<span class="sp"></span>
      <details class="pop"><summary class="btn" aria-label="More actions" title="More actions">${IC.dots}</summary><div class="popmenu">
        ${i.level !== 'saga' ? `<button data-move="${esc(i.id)}">${IC.out}Move to…</button>` : ''}
        <button data-deps="${esc(i.id)}">${IC.in}Set what it waits on…</button>
        <button data-addchat="${esc(i.id)}">${IC.ext}Add a chat link…</button>
        <button class="danger" data-delete="${esc(i.id)}">${IC.x}Delete this ${esc(i.level)}…</button></div></details></div>
    <div class="glance">${status}${facts}<span class="sp"></span><button class="linkbtn dtoggle" data-details aria-expanded="${showDetails}">Details${IC.down}</button></div>
    ${showDetails ? `<div class="props">${props.join('')}</div>` : ''}
    ${v.estimateWarning(i) ? `<div class="warn">${IC.warn}Children add up to ${esc(estWords(ce))}, over the estimate.</div>` : ''}
    ${v.runsPastPlannedEnd(i) ? `<div class="warn">${IC.warn}Runs past the planned end of ${esc(fmt(i.planned.end))}.</div>` : ''}
    ${text('description', 'Expected outcome', i.description, 'Not written yet. Click to write what this should deliver.')}
    ${i.outcome || i.status === 'done' || inline === 'outcome' ? text('outcome', 'Actual outcome', i.outcome, 'Nothing written. Click to add what came out of it.') : ''}
    ${childrenSection(i)}
    ${waits || need.length ? `<div class="cols2">
      ${waits ? `<div class="sec"><div class="sech"><h3>Waits on</h3><button class="btn sm" data-deps="${esc(i.id)}">Change</button></div>
        ${b.length ? `<ul class="list">${b.map((x) => li(v.get(x.id)!, x.reason === 'depends on' ? x.id : undefined)).join('')}</ul>` : '<p class="sub" style="margin:0">All of it is done.</p>'}</div>` : ''}
      ${need.length ? `<div class="sec"><div class="sech"><h3>Needed by</h3></div><ul class="list">${need.map((x) => li(x)).join('')}</ul></div>` : ''}</div>` : ''}
    ${i.links.length ? `<div class="sec"><h3>Links</h3><ul class="list">${i.links.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a></li>`).join('')}</ul></div>` : ''}
    ${i.sessions.length ? `<div class="sec"><div class="sech"><h3>Chats</h3></div><ul class="list sessions">${[...i.sessions].reverse().map(sessionRow).join('')}</ul></div>` : ''}
    <div class="sec"><h3>Comments</h3>
      ${i.comments.length ? `<ol class="chat">${i.comments.map((c) => {
        const mine = isMine(c.author);
        return `<li class="msg${mine ? ' mine' : ''}"><span class="who2">${esc(authorName(c.author))} · ${esc(when(c.at))}<button class="cdel" data-delcomment="${esc(c.id)}" aria-label="Delete this comment" title="Delete">${IC.x}</button></span><div class="bubble">${esc(c.body)}</div></li>`;
      }).join('')}</ol>` : ''}
      <form class="composer" id="commentform"><textarea id="commentin" rows="1" placeholder="Write a comment…" aria-label="Comment"></textarea><button class="send" type="submit" aria-label="Send">${IC.send}</button></form></div>
    <details class="aibox"${inline === 'context' || aiOpen ? ' open' : ''}><summary>What the AI gets${i.context ? '<span class="sub">has its own context</span>' : ''}</summary>
      ${i.level !== 'subtask' ? text('context', 'Context for this and everything below', i.context, 'None. Click to add instructions for every chat on this and below.') : ''}
      ${inh.length ? `<div class="sec"><h3>Context from above</h3>${inh.map((a) => `<p class="ctx"><b>${nameHtml(a)}</b> ${esc(a.context)}</p>`).join('')}</div>` : ''}
      <div class="sec"><div class="sech"><h3>Full session brief</h3><button class="btn sm" data-copy="brief-text">${IC.copy}Copy</button></div><pre class="brief" id="brief-text">${esc(buildBrief(v, i))}</pre></div></details>
    <div class="dfoot"><span class="sub">Version ${i.version} · changed ${esc(fmt(i.updatedAt.slice(0, 10), false))} by ${esc(authorName(i.updatedBy))}</span></div>`;
  $('drawer').innerHTML = `
    <div class="dh"><div style="flex:1;min-width:0"><nav class="crumbs" aria-label="Part of">${anc.map((a) => `<button data-open="${esc(a.id)}">${lvIcon(a.level)}<span>${nameHtml(a)}</span></button><span class="sep" aria-hidden="true">›</span>`).join('')}<span>${lvIcon(i.level)}${cap(i.level)}</span><button class="idchip" data-copyid="${esc(i.id)}" title="Copy the id" aria-label="Copy the id ${esc(i.id)}">${esc(i.id)}${IC.copy}</button></nav>
      ${inline === 'title' ? inlineEditor(i, 'title') : `<h2><button class="inl ttl" data-inl="title" aria-label="Edit title">${nameHtml(i)}<span class="pen">${IC.edit}</span></button></h2>`}</div><button class="x" data-close aria-label="Close">${IC.x}</button></div>
    <div class="db">${body}</div>`;
  document.body.classList.add('open');
  followOnBoard(id);
  if (inline) queueMicrotask(() => { const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('#inlform input:not([type=date]),#inlform textarea,#inlform input'); el?.focus(); if (el && 'select' in el && el.tagName === 'INPUT') el.select(); });
}
/**
 * On the board the item panel sits beside the tree (on wide screens): the open item is
 * highlighted, and the tree unfolds to it when you go to another item from the panel.
 */
function followOnBoard(id: string) {
  document.body.classList.toggle('split', view === 'board');
  if (view !== 'board' || !document.getElementById('tree') || boardQuery) return;
  const i = v.get(id);
  if (!i) return;
  for (const a of v.ancestors(i)) open.add(a.id);
  $('tree').innerHTML = treeHtml();
  document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
/** The header's height, so the panel beside the board starts under it. */
function measureHeader() {
  document.documentElement.style.setProperty('--hh', `${document.querySelector('header')!.getBoundingClientRect().height}px`);
}
async function saveFields(id: string, fields: Record<string, unknown>, msg?: string) {
  const i = v.get(id);
  if (!i) return;
  inline = null;
  await write(() => api.call('PATCH', `/items/${encodeURIComponent(id)}`, { fields, expectedVersion: i.version }), msg);
}

/* ---------- start dialog ---------- */
/**
 * The first message of a chat. It carries enough to title the chat and to start without the tracker:
 * what the item is, where it sits, what it should deliver, its steps, earlier work and comments.
 * The MCP brief adds the rest.
 */
function startPrompt(i: Item, type: string): string {
  const next = NEXT_LEVEL[i.level];
  const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
  const named = (x: Item) => `${x.title} (${v.statusWord(x)})`;
  const bullets = (xs: Item[], max = 8) => [...xs.slice(0, max).map((x) => `- ${named(x)}`), ...(xs.length > max ? [`- and ${xs.length - max} more`] : [])];
  const L: string[] = [`${cap(i.level)}: ${i.title}`, `${location.origin}/#item-${i.id}`];

  // Where it sits
  const p = i.parentId ? v.get(i.parentId) : undefined;
  const g = p?.parentId ? v.get(p.parentId) : undefined;
  L.push('', 'WHERE IT SITS');
  if (!p) L.push(`${i.level === 'epic' ? 'An' : 'A'} ${i.level} at the top of the tracker.`);
  else {
    L.push(`Part of the ${p.level} "${p.title}"${g ? `, in the ${g.level} "${g.title}"` : ''}.`);
    const sib = i.level === 'subtask' ? v.subtasks(p.id) : v.work(p.id), others = sib.filter((x) => x !== i);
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

  // What is under it
  if (next) {
    const kids = v.children(i.id);
    L.push('', `WHAT IS UNDER IT${kids.length ? ` (${kids.filter((x) => x.status === 'done').length} of ${kids.length} done)` : ''}`);
    if (kids.length) L.push(...bullets(kids, 12)); else L.push(`No ${next}s yet.`);
    if (i.moreToCome) L.push(`More ${next}s are expected.`);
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
  L.push('HOW TO START', `1. Call start_session("${i.id}", "${type}") on the tracker MCP server, and do what its "Start here" says.`,
    next ? `2. If I haven't said so, ask me whether to plan the ${next}s under this ${i.level} or to do the work.` : '2. This is one step of the work.',
    `3. Before you go on, read the guide for it: ${next ? 'read_guide("plan") or read_guide("work")' : 'read_guide("work")'}.`);
  return L.join('\n');
}
function openStart(id: string, keep = false) {
  const i = v.get(id)!;
  const apps = startable();
  if (!keep || !start) {
    const ownId = v.harnessOf(i)?.id;
    const pick = apps.find((h) => h.id === ownId) ?? apps.find((h) => myKey(h)) ?? apps[0];
    start = { id, type: i.sessionType ?? typeIds()[0], harness: pick?.id };
  }
  const h = apps.find((x) => x.id === start!.harness);
  const prompt = startPrompt(i, start.type);
  const dest = h ? v.destinationOf(i, h.id) : undefined;
  const links = h && startLinks(h, prompt, DEVICE);
  const noKey = h && !myKey(h);
  $('dlg').innerHTML = `
    <div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1"><div class="crumbs">${v.ancestors(i).reverse().map((a) => `<span>${lvIcon(a.level)}${nameHtml(a)}</span>`).join('<span class="sep" aria-hidden="true">›</span>')}</div><h2>${lvIcon(i.level)} ${nameHtml(i)}</h2></div><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <div class="facts"><span class="ink">${esc(h ? h.name : 'No harness')}</span>${dest ? `<span>${esc(dest)}</span>` : ''}<span class="est">${estMini(v.estimateOf(i))}</span></div>
    ${noKey ? `<div class="warn">${IC.warn}You have no ${esc(h!.name)} key yet. Add one under Access, then connect ${esc(h!.name)} to the tracker.</div>` : ''}
    ${apps.length > 1 ? `<div class="pills" style="margin:12px 0 0" aria-label="Harness">${apps.map((x) => `<button class="pill" data-sharness="${esc(x.id)}" aria-pressed="${x.id === h?.id}">${esc(x.name)}</button>`).join('')}</div>` : ''}
    <div class="pills" style="margin:8px 0 0" aria-label="Session type">${tracker.sessionTypes.map((t) => `<button class="pill" data-stype="${esc(t.id)}" aria-pressed="${start!.type === t.id}">${typeIcon(t.id)}${esc(t.name)}</button>`).join('')}</div>
    <div class="prompt" id="launch-text">${esc(prompt)}</div>
    <div class="acts">${links ? `<a class="go primary" ${linkAttrs(links.open)} data-launchcopy="launch-text">${IC.play}Open ${esc(h!.name)}</a>${links.project ? `<a class="btn" ${linkAttrs(links.project)} data-launchcopy="launch-text">${IC.ext}Open in the project</a>` : ''}` : ''}<button class="btn" data-copy="launch-text">${IC.copy}Copy prompt</button></div>
    <p class="sub hint">${!links ? 'Add Claude or Codex under Settings, Access to open it from here.'
      : `${links.fills ? 'The prompt is filled in.' : 'The prompt is copied; paste it in the app.'}${links.project ? ' “Open in the project” opens your project with the prompt copied, so paste it there.' : ''} <a href="${esc(links.web)}" target="_blank" rel="noopener" data-launchcopy="launch-text">Use the browser instead</a>`}</p>
    <form class="form chatform" id="chatform" data-id="${esc(i.id)}"><label>Chat link. Claude adds it by itself when it can; otherwise paste it here<span class="linkrow"><input name="url" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://claude.ai/chat/…"><button class="btn" type="submit">Save</button></span></label></form>
    <details${briefOpen ? ' open' : ''} id="briefdet"><summary>What the agent gets</summary><pre class="brief">${esc(buildBrief(v, i, { sessionType: start.type, harnessId: h?.id }))}</pre></details>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
/* ---------- move and reorder ---------- */
type Spot = { parentId: string | null; beforeId: string | null };
/** The item that comes right after this one under the same parent. */
const nextSibling = (i: Item) => { const s = v.children(i.parentId); return s[s.indexOf(i) + 1]?.id ?? null; };
const placeName = (parentId: string | null) => (parentId ? v.get(parentId)!.title : 'the top');
async function place(id: string, to: Spot, undo = true) {
  const i = v.get(id)!, from: Spot = { parentId: i.parentId, beforeId: nextSibling(i) }, was = i.level;
  try {
    await api.call('PUT', `/items/${encodeURIComponent(id)}/place`, { ...to, expectedVersion: i.version });
    if (to.parentId) open.add(to.parentId);
    await reload();
    const now = v.get(id)!;
    toast(!undo ? 'Put back.' : to.parentId === from.parentId ? `Moved ${now.title}.` : `Moved ${now.title} to ${placeName(to.parentId)}${now.level !== was ? `. It is now ${now.level === 'epic' ? 'an' : 'a'} ${now.level}` : ''}.`,
      undo ? { label: 'Undo', run: () => void place(id, from, false) } : undefined);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    toast(e instanceof ApiError && e.status === 409 ? 'Changed elsewhere. Reloaded; try again.' : e instanceof Error ? e.message : 'Could not move.');
    await reload();
  }
  render();
  if (drawerId && v.get(drawerId)) drawer(drawerId);
}

let moveFor: string | null = null;
function moveDialog(id: string) {
  const i = v.get(id);
  if (!i) return;
  moveFor = id;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Move ${esc(i.title)}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0">Pick where it goes. It takes the level that fits there, and so does everything under it.</p>
    <label class="search depsearch">${IC.search}<input id="movesearch" type="search" placeholder="Search titles" autocomplete="off" aria-label="Search titles"></label>
    <div class="deptree" id="movelist"></div>`;
  $('dlg').classList.add('on', 'wide');
  $('dlgscrim').classList.add('on');
  drawMoves('');
}
function drawMoves(q: string) {
  const i = v.get(moveFor!)!;
  const rows: string[] = [];
  const row = (pid: string | null, d: number, title: string, icon: string) => {
    const l = levelsAfterMove(v, i, pid);
    if (typeof l === 'string' || pid === i.parentId || !title.toLowerCase().includes(q)) return;
    const to = l.get(i.id)!;
    rows.push(`<button class="mv" style="--d:${q ? 0 : d}" data-moveto="${esc(pid ?? '')}">${icon}<span class="dt">${pid ? nameHtml(v.get(pid)!) : esc(title)}</span>${q && pid && v.get(pid)!.parentId ? `<span class="sub">${nameHtml(v.get(v.get(pid)!.parentId!)!)}</span>` : ''}${to !== i.level ? `<span class="sub">becomes ${to === 'epic' ? 'an' : 'a'} ${to}</span>` : ''}</button>`);
  };
  row(null, 0, 'Top of the tracker', '');
  const walk = (pid: string | null, d: number) => { for (const c of v.children(pid)) { row(c.id, d, c.title, lvIcon(c.level)); walk(c.id, d + 1); } };
  walk(null, 0);
  $('movelist').innerHTML = rows.join('') || '<p class="empty" style="padding:14px">Nowhere it fits.</p>';
}

/** Dragging a board row: at once with a mouse, after holding it for a moment on a touch screen. */
let drag: { id: string; x: number; y: number; touch: boolean; on: boolean; timer?: number; spot?: Spot; ghost?: HTMLElement; scroll?: number } | null = null;
let dragged = false; // swallows the click that ends a drag
function dropSpot(x: number, y: number): { row: HTMLElement; cls: string; spot: Spot } | undefined {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('#tree .tr');
  const i = v.get(drag!.id);
  if (!row || !i) return undefined;
  const fits = (s: Spot) => typeof levelsAfterMove(v, i, s.parentId) !== 'string';
  const after = (s: Spot): Spot => (s.beforeId === i.id ? { ...s, beforeId: nextSibling(i) } : s);
  const more = row.dataset.moreof;
  if (more) { const s = { parentId: more, beforeId: null }; return fits(s) ? { row, cls: 'dropbefore', spot: s } : undefined; }
  const t = v.get(row.id.slice(4));
  if (!t || t === i) return undefined;
  const b = row.getBoundingClientRect(), f = (y - b.top) / b.height;
  const into: Spot = { parentId: t.id, beforeId: null };
  if (f > 0.28 && f < 0.72 && fits(into)) return { row, cls: 'dropinto', spot: into };
  if (f < 0.5) { const s = after({ parentId: t.parentId, beforeId: t.id }); return fits(s) ? { row, cls: 'dropbefore', spot: s } : undefined; }
  // Below an unfolded item is the place of its first child.
  const s = after(open.has(t.id) && hasKids(t) ? { parentId: t.id, beforeId: v.children(t.id)[0].id } : { parentId: t.parentId, beforeId: nextSibling(t) });
  return fits(s) ? { row, cls: 'dropafter', spot: s } : undefined;
}
function dragMove(x: number, y: number) {
  const d = drag!, i = v.get(d.id)!;
  d.x = x; d.y = y;
  for (const el of document.querySelectorAll('.dropbefore,.dropafter,.dropinto')) el.classList.remove('dropbefore', 'dropafter', 'dropinto');
  const hit = dropSpot(x, y);
  const same = hit && hit.spot.parentId === i.parentId && hit.spot.beforeId === nextSibling(i) && hit.cls !== 'dropinto';
  d.spot = hit && !same ? hit.spot : undefined;
  if (d.spot) hit!.row.classList.add(hit!.cls);
  const l = d.spot && levelsAfterMove(v, i, d.spot.parentId), to = l && typeof l !== 'string' ? l.get(i.id)! : i.level;
  d.ghost!.innerHTML = `<b>${esc(i.title)}</b>${d.spot && d.spot.parentId !== i.parentId ? `<span>to ${esc(placeName(d.spot.parentId))}${to !== i.level ? `, becomes ${to === 'epic' ? 'an' : 'a'} ${to}` : ''}</span>` : ''}`;
  d.ghost!.style.transform = `translate(${Math.min(x + 14, innerWidth - d.ghost!.offsetWidth - 8)}px,${y + 14}px)`;
}
function dragStart() {
  const d = drag!;
  d.on = true;
  d.ghost = document.createElement('div');
  d.ghost.className = 'ghost';
  document.body.append(d.ghost);
  document.body.classList.add('dragging');
  document.getElementById(`row-${d.id}`)?.classList.add('lifted');
  if (d.touch) navigator.vibrate?.(15);
  // Near the edges the page scrolls along.
  d.scroll = window.setInterval(() => {
    const by = d.y < 90 ? -12 : d.y > innerHeight - 70 ? 12 : 0;
    if (by) { window.scrollBy(0, by); dragMove(d.x, d.y); }
  }, 16);
  dragMove(d.x, d.y);
}
function dragEnd(drop: boolean) {
  const d = drag;
  drag = null;
  if (!d) return;
  clearTimeout(d.timer);
  if (!d.on) return;
  clearInterval(d.scroll);
  d.ghost?.remove();
  document.body.classList.remove('dragging');
  for (const el of document.querySelectorAll('.dropbefore,.dropafter,.dropinto,.lifted')) el.classList.remove('dropbefore', 'dropafter', 'dropinto', 'lifted');
  dragged = true;
  setTimeout(() => { dragged = false; }, 0);
  if (drop && d.spot) void place(d.id, d.spot);
}
function bindDrag() {
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement, row = t.closest<HTMLElement>('#tree .tr[id]');
    if (!row || drag || e.button !== 0 || !e.isPrimary || view !== 'board' || boardQuery || t.closest('.chev,.add,.addkid,.dep')) return;
    drag = { id: row.id.slice(4), x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch', on: false };
    if (drag.touch) drag.timer = window.setTimeout(() => { if (drag) dragStart(); }, 400);
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag || !e.isPrimary) return;
    if (drag.on) { dragMove(e.clientX, e.clientY); return; }
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
    if (drag.touch) dragEnd(false); else dragStart();
  });
  document.addEventListener('pointerup', (e) => { if (e.isPrimary) dragEnd(true); });
  document.addEventListener('pointercancel', () => dragEnd(false));
  document.addEventListener('touchmove', (e) => { if (drag?.on) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (e) => { if (drag?.touch) e.preventDefault(); });
  document.addEventListener('keydown', (e) => { if (drag?.on && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); dragEnd(false); } }, true);
  document.addEventListener('click', (e) => { if (dragged) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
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
        <label><input type="checkbox" data-deppick="${esc(x.id)}"${on ? ' checked' : ''}${why ? ' disabled' : ''}>${stIcon(x)}${lvIcon(x.level)}<span class="dt">${nameHtml(x)}</span>${why ? `<span class="sub">${esc(why)}</span>` : ''}</label></div>`);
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
      <div class="acts2"><button class="go primary" type="submit">${IC.check}Mark done</button></div>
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
function closeDialog() { dlgLock = false; $('dlg').classList.remove('on', 'wide'); $('dlgscrim').classList.remove('on'); start = null; statusFor = null; depFor = null; moveFor = null; }
function confirmDialog(title: string, text: string, action: string, onYes: () => void) {
  $('dlg').innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="acts"><button class="go primary" id="yes">${esc(action)}</button><button class="btn" data-closedlg>Cancel</button></div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  $('yes').onclick = () => { closeDialog(); onYes(); };
}
/** People to pick for a key; those who already have an active key on the harness are left out. */
function personOptions(h: Harness | undefined, sel?: string, noneLabel?: string) {
  const me = currentEmail();
  const taken = new Set(h?.keys.filter((k) => !k.revokedAt && k.user).map((k) => k.user!) ?? []);
  const emails = [...new Set([...(me ? [me] : []), ...(people ?? []).map((p) => p.email)])].filter((e) => !taken.has(e));
  return `${noneLabel ? `<option value="-">${esc(noneLabel)}</option>` : ''}${emails.map((e) => `<option value="${esc(e)}"${e === sel ? ' selected' : ''}>${esc(e === me ? `${nameOf(e)} (you)` : `${nameOf(e)} · ${e}`)}</option>`).join('')}<option value="">A shared key</option>`;
}
/** What an app opens, and the instructions for its chats. */
function harnessFields(app: string | undefined, h?: Harness) {
  return `${app === 'claude' ? `<label>Claude project<input name="project" value="${esc(h?.project ?? '')}" autocomplete="off" spellcheck="false" placeholder="https://claude.ai/project/…"></label><p class="sub hint">Paste the project's link. The start dialog then gets a button that opens it.</p>` : ''}
    ${app === 'codex' ? `<label>Folder<input name="project" value="${esc(h?.project ?? '')}" autocomplete="off" spellcheck="false" placeholder="/Users/you/project"></label><p class="sub hint">New Codex chats open in this folder on your computer.</p>` : ''}
    <label>Default context<textarea name="context" placeholder="Instructions for every chat in this app">${esc(h?.context ?? '')}</textarea></label>`;
}
const missingApps = () => HARNESS_APPS.filter((a) => !tracker.harnesses.some((h) => appOf(h) === a.id));
const refreshPeople = (sel: string, h?: Harness, none?: string) => { if (!people) void loadPeople().then(() => { const el = document.querySelector<HTMLSelectElement>(sel); if (el) el.innerHTML = personOptions(h, el.value || currentEmail(), none); }); };
function harnessDialog() {
  refreshPeople('#harnessform select[name=user]', undefined, 'No key yet');
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Add a harness</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <form class="form" id="harnessform">
      <fieldset class="presets"><legend>Which app</legend>
        ${missingApps().map((p, n) => `<label class="preset"><input type="radio" name="preset" value="${esc(p.id)}"${n === 0 ? ' checked' : ''}><b>${esc(p.name)}</b><span class="sub">Opens the app</span></label>`).join('')}
      </fieldset>
      <label>Make a key for<select name="user">${personOptions(undefined, currentEmail(), 'No key yet')}</select></label>
      <div class="acts2"><button class="go primary" type="submit">Add</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
function editHarnessDialog(id: string) {
  const h = tracker.harnesses.find((x) => x.id === id);
  if (!h) return;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(h.name)}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <form class="form" id="editharnessform" data-id="${esc(h.id)}">
      ${appOf(h) ? harnessFields(appOf(h), h) : `<p class="sub">The tracker no longer starts chats in ${esc(h.name)}. Its keys still work, and old sessions keep the name after you delete it.</p>`}
      <div class="acts2"><button class="btn danger" type="button" data-delharness="${esc(h.id)}">Delete harness</button><span class="sp"></span>${appOf(h) ? '<button class="go primary" type="submit">Save</button>' : ''}</div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
function addKeyDialog(hid: string) {
  const h = tracker.harnesses.find((x) => x.id === hid);
  if (!h) return;
  refreshPeople('#keyform select[name=user]', h);
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Key for ${esc(h.name)}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 12px">With their key, a person's ${esc(h.name)} can work in the tracker. What it does is recorded under their name.</p>
    <form class="form" id="keyform" data-id="${esc(h.id)}">
      <label>For<select name="user">${personOptions(h, currentEmail())}</select></label>
      <div class="acts2"><button class="go primary" type="submit">Make key</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
async function makeKey(h: Harness, user: string | undefined) {
  try {
    const r = await api.call<{ key: string }>('POST', `/harnesses/${encodeURIComponent(h.id)}/keys`, { user });
    await reload(); render();
    showKey(`${h.name} key${user ? ` for ${nameOf(user)}` : ''}`, r.key, h, user);
  } catch (err) { toast(err instanceof Error ? err.message : 'Could not make a key.'); }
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
function showKey(title: string, key: string, h?: Harness, user?: string) {
  dlgLock = true;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(title)}</h2></div>
    <p style="margin:0 0 8px">This key is shown only once.${user && user !== currentEmail() ? ` Send it to ${esc(nameOf(user))} privately.` : ''}</p>
    <div class="endpoint"><span class="key" id="newkey">${esc(key)}</span><button class="go primary" type="button" data-copy="newkey">${IC.copy}Copy key</button></div>
    ${connectHelp(h, key)}
    <label class="check ack"><input type="checkbox" id="keyack">I've copied the key somewhere safe</label>
    <div class="acts"><button class="go primary" id="keydone" data-closedlg disabled>Done</button></div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
function keyInfo(hid: string, kid: string) {
  const h = tracker.harnesses.find((x) => x.id === hid), k = h?.keys.find((x) => x.id === kid);
  if (!h || !k) return;
  const who = k.user ? nameOf(k.user) : 'everyone';
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">${esc(h.name)} · ${esc(k.user ? nameOf(k.user) : 'shared key')}</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 10px">Key ending in <code>${esc(k.keyHint)}</code> · ${k.lastSeen ? `last used ${esc(seen(k.lastSeen))}` : 'never used yet'}. This is how it is connected:</p>
    ${connectHelp(h)}
    <h3 style="margin:18px 0 4px">Lost the key?</h3>
    <p class="sub" style="margin:0 0 10px">The key can't be shown again. Make a new one and connect the app again with it; the old key stops working straight away. Revoke only stops the key, for example when ${esc(who)} shouldn't use it anymore.</p>
    <div class="acts"><button class="go primary" data-newkey="${esc(h.id)}/${esc(k.user ?? '')}">Make a new key</button><button class="btn danger" data-revokekey="${esc(h.id)}/${esc(k.id)}">Revoke</button></div>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
}
/* ---------- routing ---------- */
let shownView: View | null = null; // redrawing the same page keeps its scroll position
function render() {
  const fns: Record<View, () => string> = { ready: vReady, board: vBoard, timeline: vTimeline, general: vGeneral, access: vAccess, guides: vGuides, backups: vBackups };
  const y = window.scrollY, same = view === shownView;
  shownView = view;
  $('main').innerHTML = fns[view]();
  for (const b of document.querySelectorAll<HTMLElement>('#tabs button,#stabs button')) b.setAttribute('aria-current', String(b.dataset.view === view));
  settingsNav();
  measureHeader();
  if (view === 'timeline') drawTimeline();
  if (same) window.scrollTo(0, y);
  if (view === 'board' && flashId) {
    const id = flashId;
    document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => { if (flashId === id) flashId = null; }, 2500);
  }
}
function route() {
  document.body.classList.toggle('setup', tracker.setup === 'pending');
  if (tracker.setup === 'pending') { $('main').innerHTML = vSetup(); (document.querySelector('#setupform input[name=name]') as HTMLInputElement).focus(); return; }
  const h = location.hash.slice(1);
  if (h.startsWith('item-') && v.get(h.slice(5))) {
    if (!$('main').innerHTML) render();
    drawer(h.slice(5));
    return;
  }
  document.body.classList.remove('open', 'split');
  drawerId = null;
  inline = null;
  if (h === 'model') { location.replace('#guides'); return; }
  if (h === 'deleted') { location.replace('#backups'); return; }
  if (h.startsWith('guides/')) { view = 'guides'; guideId = h.slice(7); window.scrollTo(0, 0); }
  else if ((VIEWS as string[]).includes(h)) { view = h as View; guideId = null; }
  if (view === 'access') people = null;
  if (view === 'backups') { deletedList = null; backupList = null; }
  render();
}
const closeDrawer = () => { location.hash = view; };

/** Asks for a new item's title first; nothing is saved when you cancel. */
function addDialog(pid: string | null) {
  const p = pid ? v.get(pid) : undefined;
  const level: Level = p ? NEXT_LEVEL[p.level]! : 'epic';
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1">${p ? `<div class="crumbs">${[...v.ancestors(p).reverse(), p].map((a) => `<span>${lvIcon(a.level)}${nameHtml(a)}</span>`).join('<span class="sep" aria-hidden="true">›</span>')}</div>` : ''}<h2>${lvIcon(level)} New ${esc(level)}</h2></div><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <form class="form" id="addform" data-parent="${esc(pid ?? '')}" data-level="${esc(level)}">
      <label>Title<input name="title" required maxlength="80" autocomplete="off" placeholder="Two or three words"></label>
      <label>Expected outcome <span class="sub">(optional)</span><textarea name="description" rows="3" placeholder="Make: … Why: … Where: …"></textarea></label>
      ${level === 'task' ? `<label>Session<select name="sessionType">${tracker.sessionTypes.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>` : ''}
      <div class="acts2"><button class="btn" type="button" data-closedlg>Cancel</button><span class="sp"></span><button class="go primary" type="submit">Add ${esc(level)}</button></div>
    </form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  (document.querySelector('#addform input') as HTMLInputElement).focus();
}
async function createItem(pid: string | null, level: Level, fields: Partial<Item> & { title: string }) {
  try {
    const item = await api.call<Item>('POST', '/items', { parentId: pid, level, fields });
    closeDialog();
    if (pid) open.add(pid);
    await reload();
    flashId = item.id;
    if (drawerId && v.get(drawerId)) drawer(drawerId);
    if (view === 'board') render();
    toast(`Added ${item.title}.`, { label: 'Open', run: () => { location.hash = `item-${item.id}`; } });
  } catch (e) { toast(e instanceof Error ? e.message : 'Could not add.'); }
}

function sessionRow(s: Item['sessions'][number]) {
  const l = s.url ? chatLink(s.url, DEVICE) : undefined;
  return `<li class="srow"><span class="est">${typeIcon(s.type)}</span><span class="smain" title="${s.endedAt ? `Ended ${esc(when(s.endedAt))}` : 'Still open'}"><span>${s.kind === 'plan' ? 'Planning · ' : ''}${esc(hName(s.harness))}${s.user && s.user !== currentEmail() ? ` (${esc(nameOf(s.user))})` : ''} · ${esc(when(s.startedAt))}</span></span>
    <span class="slinks">${l ? `<a class="btn sm" ${linkAttrs(l.href)}>${IC.ext}${esc(l.label)}</a>${l.web ? `<a class="btn sm" href="${esc(l.web)}" target="_blank" rel="noopener">Browser</a>` : ''}` : ''}<button class="btn sm" data-slink="${esc(s.id)}"${l ? ' aria-label="Change link"' : ''}>${l ? IC.edit : 'Add link'}</button></span></li>`;
}
/** Adds a chat's link to an item, whether or not an AI ever started a session on it. */
function chatDialog(id: string) {
  const i = v.get(id);
  if (!i) return;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Add a chat</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 12px">Paste the address of a chat about ${esc(i.title)}: a claude.ai/chat link, or a Codex link like codex://threads/…. A share link doesn't work. Easier: ask Claude in that chat to link itself to ${esc(id)}.</p>
    <form class="form" id="chatform" data-id="${esc(id)}"><label>Link<input name="url" type="text" inputmode="url" autocomplete="off" spellcheck="false" required placeholder="https://claude.ai/chat/…"></label>
      <div class="acts2"><button class="go primary" type="submit">Save</button></div></form>`;
  $('dlg').classList.add('on');
  $('dlgscrim').classList.add('on');
  (document.querySelector('#chatform input') as HTMLInputElement).focus();
}
function linkDialog(sid: string) {
  const id = sid.split('~')[0], i = v.get(id), s = i?.sessions.find((x) => x.id === sid);
  if (!i || !s) return;
  $('dlg').innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start"><h2 style="flex:1">Link to the chat</h2><button class="x" data-closedlg aria-label="Close">${IC.x}</button></div>
    <p class="sub" style="margin:0 0 12px">Paste the address of the chat for ${esc(i.title)}: a claude.ai chat, or a Codex link like codex://threads/…</p>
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
  bindDrag();
  const setMenu = (on: boolean) => { $('menu').classList.toggle('on', on); $('menubtn').setAttribute('aria-expanded', String(on)); };
  document.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-menu]')) { setMenu(!$('menu').classList.contains('on')); return; }
    setMenu(false);
    for (const d of document.querySelectorAll<HTMLDetailsElement>('.pop[open]')) if (!target.closest('.pop summary')) d.open = false;
    if (hideMenu && !target.closest('.hidewrap')) closeHideMenu();
    const t = target.closest<HTMLElement>('[data-open],[data-view],[data-filter],[data-tl],[data-fold],[data-add],[data-addroot],[data-focus],[data-unfocus],[data-hidedone],[data-hidelevel],[data-details],[data-readyhelp],[data-hideall],[data-expand],[data-close],[data-copy],[data-start],[data-stype],[data-closedlg],[data-settings],[data-addtype],[data-addharness],[data-undep],[data-delete],[data-showdel],[data-restore],[data-logout],[data-invite],[data-resend],[data-status],[data-setstatus],[data-deps],[data-depfold],[data-savedeps],[data-slink],[data-addchat],[data-move],[data-moveto],[data-unlink],[data-copyid],[data-nomore],[data-sharness],[data-editharness],[data-nick],[data-sfocus],[data-inl],[data-inlcancel],[data-delcomment],[data-addkey],[data-kinfo],[data-rmkey],[data-newkey],[data-revokekey],[data-delharness],[data-addline],[data-line],[data-delline],[data-forget],[data-backupnow],[data-settingstab],[data-boardtools],[data-launchcopy],[data-addmoment],[data-rmmoment],[data-dlbackup],[data-rsbackup],[data-rmbackup],#scrim,#dlgscrim');
    if (!t || !tracker) return;
    const ds = t.dataset;
    if (ds.copy) { await copyFrom(t, ds.copy); return; }
    if ('boardtools' in ds) { boardTools = !boardTools; t.closest('.boardbar')?.classList.toggle('tools', boardTools); t.setAttribute('aria-expanded', String(boardTools)); return; }
    // The link opens the harness; the prompt also goes on the clipboard, for when the app opens without it.
    if (ds.launchcopy) { const txt = document.getElementById(ds.launchcopy)?.textContent ?? ''; navigator.clipboard?.writeText(txt).catch(() => {}); return; }
    if (ds.start) { briefOpen = false; openStart(ds.start); return; }
    if (ds.sharness && start) { start.harness = ds.sharness; briefOpen = !!(document.getElementById('briefdet') as HTMLDetailsElement | null)?.open; openStart(start.id, true); return; }
    if (ds.editharness) { editHarnessDialog(ds.editharness); return; }
    if (ds.nick) { nickDialog(ds.nick); return; }
    if (ds.sfocus) { focusOnBoard(ds.sfocus); return; }
    if (ds.inl && drawerId) { inline = ds.inl; drawer(drawerId); return; }
    if ('inlcancel' in ds && drawerId) { inline = null; drawer(drawerId); return; }
    if (ds.addkey) { addKeyDialog(ds.addkey); return; }
    if (ds.kinfo) { const [h, k] = ds.kinfo.split('/'); keyInfo(h, k); return; }
    if (ds.newkey) {
      const [hid, user] = ds.newkey.split('/'), h = tracker.harnesses.find((x) => x.id === hid);
      if (h) confirmDialog(`New ${h.name} key${user ? ` for ${nameOf(user)}` : ''}?`, 'The old key stops working straight away.', 'Make new key', () => void makeKey(h, user || undefined));
      return;
    }
    if (ds.revokekey) {
      const [hid, kid] = ds.revokekey.split('/');
      confirmDialog('Revoke this key?', 'Chats using it stop working until a new key is made.', 'Revoke', () => void write(() => api.call('POST', `/harnesses/${encodeURIComponent(hid)}/keys/${encodeURIComponent(kid)}/revoke`), 'Key revoked.'));
      return;
    }
    if (ds.rmkey) { const [hid, kid] = ds.rmkey.split('/'); await write(() => api.call('DELETE', `/harnesses/${encodeURIComponent(hid)}/keys/${encodeURIComponent(kid)}`), 'Key removed.'); return; }
    if (ds.delharness) {
      const h = tracker.harnesses.find((x) => x.id === ds.delharness);
      if (h) confirmDialog(`Delete ${h.name}?`, `Its ${h.keys.filter((k) => !k.revokedAt).length} active key(s) stop working. Items that name it keep the name until you pick another harness.`, 'Delete', () => void write(() => api.call('DELETE', `/harnesses/${encodeURIComponent(h.id)}`), 'Harness deleted.'));
      return;
    }
    if (ds.delcomment && drawerId) {
      const id = drawerId, cid = ds.delcomment;
      confirmDialog('Delete this comment?', 'It is removed for everyone, harnesses included.', 'Delete', () => void write(() => api.call('DELETE', `/items/${encodeURIComponent(id)}/comments/${encodeURIComponent(cid)}`), 'Comment deleted.'));
      return;
    }
    if (ds.forget) {
      const d = deletedList?.find((x) => x.id === ds.forget);
      confirmDialog(`Delete ${d ? `“${d.rootTitle}”` : 'this'} for good?`, `${d && d.itemCount > 1 ? `Its ${d.itemCount} items can` : 'It can'} no longer be restored. Backups made before the deletion still hold it.`, 'Delete for good', async () => {
        await write(() => api.call('DELETE', `/deleted/${encodeURIComponent(ds.forget!)}`), 'Deleted for good.');
        deletedList = null; render();
      });
      return;
    }
    if ('addmoment' in ds) { $('moments').insertAdjacentHTML('beforeend', momentRow()); ($('moments').lastElementChild!.querySelector('input[name=mname]') as HTMLInputElement).focus(); return; }
    if ('rmmoment' in ds) { t.closest('.mrow')?.remove(); return; }
    if ('settingstab' in ds) { location.hash = lastSettings; return; }
    if ('backupnow' in ds) {
      toast('Making a backup…');
      try { await api.call('POST', '/backups'); toast('Backup made.'); } catch (err) { toast(err instanceof Error ? err.message : 'Could not back up.'); }
      backupList = null; render();
      return;
    }
    if (ds.dlbackup) {
      const name = ds.dlbackup;
      try {
        const file = await api.call<unknown>('GET', `/backups/${encodeURIComponent(name)}`);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
        a.download = `tracker-backup-${name.replace(/\.json\.gz$/, '')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      } catch (err) { toast(err instanceof Error ? err.message : 'Could not download.'); }
      return;
    }
    if (ds.rsbackup) {
      const b = backupList?.find((x) => x.name === ds.rsbackup), name = ds.rsbackup;
      confirmDialog(`Restore the backup of ${b ? stampOf(b.createdAt) : name}?`, 'Items, weeks and settings go back to how they were then; everything changed since is replaced. Harnesses and keys stay as they are. A backup of the current state is made first, so you can undo this.', 'Restore',
        () => void restoreBackup(() => api.call('POST', `/backups/${encodeURIComponent(name)}/restore`)));
      return;
    }
    if (ds.rmbackup) {
      const b = backupList?.find((x) => x.name === ds.rmbackup), name = ds.rmbackup;
      confirmDialog(`Delete the backup of ${b ? stampOf(b.createdAt) : name}?`, 'It is removed from S3 and can not be restored anymore.', 'Delete backup', async () => {
        await write(() => api.call('DELETE', `/backups/${encodeURIComponent(name)}`), 'Backup deleted.');
        backupList = null; render();
      });
      return;
    }
    if ('addline' in ds) { lineDialog(); return; }
    if (ds.line) { lineDialog(ds.line); return; }
    if ('delline' in ds) { const id = ($('lineform') as HTMLFormElement).dataset.id; await saveLines((tracker.lines ?? []).filter((l) => l.id !== id), 'Line deleted.'); return; }
    if (ds.stype && start) { start.type = ds.stype; briefOpen = !!(document.getElementById('briefdet') as HTMLDetailsElement | null)?.open; openStart(start.id, true); return; }
    if ('closedlg' in ds || t.id === 'dlgscrim') {
      if (dlgLock) { toast('Copy the key first, then tick the box.'); return; }
      closeDialog(); return;
    }
    if ('logout' in ds) { logout(cfg); return; }
    if (ds.open) { location.hash = `item-${ds.open}`; return; }
    if (ds.view) { location.hash = ds.view; return; }
    if (ds.filter) { filter = ds.filter; render(); return; }
    if (ds.tl) { tlLevel = ds.tl as typeof tlLevel; render(); return; }
    if (ds.fold) { if (open.has(ds.fold)) open.delete(ds.fold); else open.add(ds.fold); render(); return; }
    if (ds.add) { addDialog(ds.add); return; }
    if ('addroot' in ds) { addDialog(null); return; }
    if (ds.focus) { focusId = focusId === ds.focus ? null : ds.focus; render(); return; }
    if ('unfocus' in ds) { focusId = null; render(); return; }
    if ('readyhelp' in ds) { readyHelp(); return; }
    if ('details' in ds && drawerId) {
      detailsOpen = !detailsOpen;
      try { localStorage.setItem('details', detailsOpen ? '1' : '0'); } catch { /* storage unavailable */ }
      drawer(drawerId); return;
    }
    if ('hidedone' in ds) { hideMenu = !hideMenu; render(); return; }
    if (ds.hidelevel || ds.hideall) {
      const l = ds.hidelevel as Level | undefined;
      if (l) { if (!hideDone.delete(l)) hideDone.add(l); }
      else { hideDone.clear(); if (ds.hideall === 'all') for (const x of LEVELS) hideDone.add(x); }
      try { localStorage.setItem('hideDone', JSON.stringify([...hideDone])); } catch { /* storage unavailable */ }
      render();
      if (l) document.querySelector<HTMLElement>(`[data-hidelevel=${l}]`)?.focus();
      return;
    }
    if (ds.expand) {
      if (ds.expand === 'reset') defaultOpen();
      else { open.clear(); if (ds.expand === 'all') for (const i of tracker.items) if (hasKids(i)) open.add(i.id); }
      render(); return;
    }
    if ('settings' in ds) { showSettings = !showSettings; render(); if (showSettings) document.getElementById('fsettings')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if ('close' in ds || t.id === 'scrim') { closeDrawer(); return; }
    if (ds.deps) { depDialog(ds.deps); return; }
    if (ds.slink) { linkDialog(ds.slink); return; }
    if (ds.addchat) { chatDialog(ds.addchat); return; }
    if (ds.move) { moveDialog(ds.move); return; }
    if (ds.moveto !== undefined && moveFor) { const id = moveFor; closeDialog(); await place(id, { parentId: ds.moveto || null, beforeId: null }); return; }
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
  });
  document.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement;
    e.preventDefault();
    if (form.id === 'inlform' && drawerId) {
      const i = v.get(drawerId)!;
      await saveFields(i.id, inlinePatch(i, form.dataset.field!, new FormData(form)));
      return;
    }
    if (form.id === 'addform') {
      const f = new FormData(form), level = form.dataset.level as Level;
      const fields: Partial<Item> & { title: string } = { title: String(f.get('title') ?? '').trim(), description: String(f.get('description') ?? '').trim() };
      if (f.has('sessionType')) fields.sessionType = String(f.get('sessionType'));
      await createItem(form.dataset.parent || null, level, fields);
      return;
    }
    if (form.id === 'keyform') {
      const h = tracker.harnesses.find((x) => x.id === form.dataset.id);
      const user = String(new FormData(form).get('user') ?? '');
      if (h) await makeKey(h, user || undefined);
      return;
    }
    if (form.id === 'lineform') {
      const f = new FormData(form), id = form.dataset.id || `l-${Date.now().toString(36)}`;
      const line = { id, date: String(f.get('date')), name: String(f.get('name') ?? '').trim(), emoji: String(f.get('emoji') ?? '').trim() || undefined, note: String(f.get('note') ?? '').trim() || undefined };
      await saveLines([...(tracker.lines ?? []).filter((l) => l.id !== id), line].sort((a, b) => a.date.localeCompare(b.date)), 'Line saved.');
      return;
    }
    if (form.id === 'chatform') {
      const url = String(new FormData(form).get('url') ?? '').trim();
      if (!url) return;
      const body = { url, harness: start?.harness, sessionType: start?.type };
      try { await api.call('POST', `/items/${encodeURIComponent(form.dataset.id!)}/chat`, body); }
      catch (err) { toast(err instanceof Error ? err.message : 'Could not save the link.'); return; }
      closeDialog();
      await write(async () => undefined, 'Chat linked.');
      return;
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
      const body = { preset: String(f.get('preset')) };
      const user = String(f.get('user') ?? '-');
      try {
        const h = await api.call<Harness>('POST', '/harnesses', body);
        if (user === '-') { closeDialog(); await reload(); render(); toast(`Added ${h.name}. Edit it to choose what it opens.`); }
        else await makeKey(h, user || undefined);
      } catch (err) { toast(err instanceof Error ? err.message : 'Could not add.'); }
    }
    if (form.id === 'setupform') {
      const f = new FormData(form), names = f.getAll('mname'), dates = f.getAll('mdate'), emojis = f.getAll('emoji');
      const name = String(f.get('name') ?? '').trim();
      if (!name) return;
      const lines = names.map((nm, i) => ({ id: `l-${Date.now().toString(36)}${i}`, name: String(nm).trim(), date: String(dates[i] ?? ''), emoji: String(emojis[i] ?? '').trim() || undefined }))
        .filter((l) => l.name && /^\d{4}-\d{2}-\d{2}$/.test(l.date)).sort((a, b) => a.date.localeCompare(b.date));
      const icon = String(f.get('icon') ?? '').trim() || null;
      await write(() => api.call('PUT', '/settings', { name, icon, lines: [...(tracker.lines ?? []), ...lines], setup: null }), 'Your tracker is ready.');
      location.hash = 'board';
      route();
      return;
    }
    if (form.id === 'generalform') {
      const f = new FormData(form), name = String(f.get('name') ?? '').trim(), icon = String(f.get('icon') ?? '').trim();
      if (!name || (name === tracker.name && icon === (tracker.icon ?? ''))) return;
      await write(() => api.call('PUT', '/settings', { name, icon: icon || null }), 'Saved.');
      return;
    }
    if (form.id === 'nickform') {
      const email = form.dataset.email!, nickname = String(new FormData(form).get('nickname') ?? '').trim();
      closeDialog();
      await write(() => api.call('PUT', `/users/${encodeURIComponent(email)}/nickname`, { nickname }), 'Name saved.');
      return;
    }
    if (form.id === 'editharnessform') {
      const f = new FormData(form);
      const body = { project: String(f.get('project') ?? ''), context: String(f.get('context') ?? '') };
      closeDialog();
      await write(() => api.call('PUT', `/harnesses/${encodeURIComponent(form.dataset.id!)}`, body), 'Harness saved.');
    }
  });
  document.addEventListener('change', async (e) => {
    const t = e.target as HTMLInputElement, ds = t.dataset;
    if (t.id === 'restorefile' && t.files?.[0]) {
      const f = t.files[0];
      t.value = '';
      try {
        const file = await readBackupFile(f);
        if (!Array.isArray(file.items)) throw new Error('This file is not a tracker backup.');
        confirmDialog(`Restore from ${f.name}?`, `This backup${file.exportedAt ? ` from ${stampOf(file.exportedAt)}` : ''} holds ${file.items.length} records. Items, weeks and settings go back to how they were; harnesses and keys stay as they are. A backup of the current state is made first, so you can undo this.`, 'Restore',
          () => void restoreBackup(() => api.call('POST', '/restore', { file })));
      } catch (err) { toast(err instanceof Error ? err.message : 'Could not read the file.'); }
      return;
    }
    if (ds.fset && drawerId) {
      const k = ds.fset, val = t.type === 'checkbox' ? t.checked : t.value;
      await saveFields(drawerId, { [k]: val === '' ? null : val });
      return;
    }
    if (t.id === 'keyack') { dlgLock = !t.checked; ($('keydone') as HTMLButtonElement).disabled = !t.checked; return; }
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
    if (t.id === 'boardsearch') { boardQuery = (t as HTMLInputElement).value; $('tree').innerHTML = treeHtml(); return; }
    if (t.id === 'movesearch' && moveFor) drawMoves((t as HTMLInputElement).value.trim().toLowerCase());
    if (t.id === 'depsearch' && depFor) { depQuery = (t as HTMLInputElement).value; drawDeps(); }
    if (t.id === 'commentin') { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 200)}px`; }
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'commentin' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ($('commentform') as HTMLFormElement).requestSubmit(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && tracker) {
      e.preventDefault();
      if (view !== 'board' || drawerId) { location.hash = 'board'; setTimeout(() => ($('boardsearch') as HTMLInputElement | null)?.focus(), 50); }
      else ($('boardsearch') as HTMLInputElement).focus();
      return;
    }
    if (t.closest('#inlform')) {
      if (e.key === 'Escape') { e.preventDefault(); inline = null; if (drawerId) drawer(drawerId); return; }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); ($('inlform') as HTMLFormElement).requestSubmit(); return; }
    }
    if (t.id === 'boardsearch' && e.key === 'Escape') { boardQuery = ''; (t as HTMLInputElement).value = ''; $('tree').innerHTML = treeHtml(); return; }
    if (e.key !== 'Escape') return;
    const pop = document.querySelector<HTMLDetailsElement>('.pop[open]');
    if (pop) { pop.open = false; pop.querySelector('summary')!.focus(); return; }
    if (hideMenu) { closeHideMenu(); document.querySelector<HTMLElement>('[data-hidedone]')?.focus(); return; }
    if ($('dlg').classList.contains('on')) { if (!dlgLock) closeDialog(); return; }
    if (document.body.classList.contains('open')) closeDrawer();
  });
  window.addEventListener('hashchange', () => { if (tracker) route(); });
  let rz: number | undefined;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = window.setTimeout(() => { measureHeader(); if (view === 'timeline') drawTimeline(); }, 150); });
}
