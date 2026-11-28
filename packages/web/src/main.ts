import { TrackerView, todayIso, type Item, type Tracker } from '@tracker/core';
import { getToken, login, logout, type WebConfig } from './auth.ts';
import './style.css';

/**
 * First version of the web app: sign in, then the Continue and Ready lists from the real data.
 * The board, timeline and settings from the mock-up come next.
 */
const app = document.getElementById('app')!;
const top = document.getElementById('top')!;

const SUN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/></svg>';
const MOON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z"/></svg>';
const currentTheme = () => (document.documentElement.dataset.theme as 'light' | 'dark' | undefined)
  ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

/** Header with the status dot, the theme switch and (when signed in) sign out. */
function header(title: string, onLogout?: () => void) {
  const t = currentTheme();
  top.innerHTML = `<span class="dot" aria-hidden="true"></span><h1>${esc(title)}</h1><span class="sp"></span>
    <button class="icon-btn" id="theme" aria-label="Switch to ${t === 'dark' ? 'light' : 'dark'} theme" title="Switch to ${t === 'dark' ? 'light' : 'dark'} theme">${t === 'dark' ? SUN : MOON}</button>
    ${onLogout ? '<button id="logout">Sign out</button>' : ''}`;
  document.getElementById('theme')!.onclick = () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch { /* storage unavailable */ }
    header(title, onLogout);
  };
  if (onLogout) document.getElementById('logout')!.onclick = onLogout;
}
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function main() {
  const cfg = await (await fetch('/config.json')).json() as WebConfig;
  header('Tracker');
  const access = await getToken(cfg);
  if (!access) {
    header('Tracker');
    app.innerHTML = `<section class="center"><button class="primary" id="login">Sign in</button></section>`;
    document.getElementById('login')!.onclick = () => login(cfg);
    return;
  }
  const r = await fetch(`${cfg.apiBase}/api/tracker`, { headers: { authorization: `Bearer ${access}` } });
  if (r.status === 401) { await login(cfg); return; }
  if (!r.ok) { app.innerHTML = `<p class="error">The tracker could not be loaded (${r.status}).</p>`; return; }
  const { tracker } = await r.json() as { tracker: Tracker };
  const v = new TrackerView(tracker, todayIso());
  const units = tracker.items.filter((i) => v.isUnit(i) && i.level !== 'saga');
  const doing = units.filter((i) => i.status === 'in_progress');
  const ready = units.filter((i) => v.isReady(i));
  const row = (i: Item) => {
    const p = i.parentId ? v.get(i.parentId) : undefined;
    const est = v.estimateOf(i);
    return `<li><span class="t">${p && p.level !== 'epic' ? `<span class="pf">${esc(p.title)} / </span>` : ''}${esc(i.title)}</span>
      <span class="est">${Object.entries(est ?? {}).filter(([, n]) => n).map(([k, n]) => `${esc(k)} ${n}`).join(' · ')}</span></li>`;
  };
  const groups = (list: Item[]) => {
    const by = new Map<Item, Item[]>();
    for (const i of list) { const e = v.root(i); by.set(e, [...(by.get(e) ?? []), i]); }
    return [...by].map(([e, l]) => `<section class="grp"><h3>${esc(e.title)}</h3><ul>${l.map(row).join('')}</ul></section>`).join('') || '<p class="sub">Nothing here.</p>';
  };
  header(tracker.name, () => logout(cfg));
  app.innerHTML = `
    <p class="figs"><b>${ready.length}</b> ready <b>${doing.length}</b> in progress <b>${tracker.items.length}</b> items</p>
    <h2>Continue</h2><div class="cols">${groups(doing)}</div>
    <h2>Ready</h2><div class="cols">${groups(ready)}</div>`;
}

main().catch((e) => { console.error(e); app.innerHTML = '<p class="error">Something went wrong.</p>'; });
