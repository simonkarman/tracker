import { TrackerView, todayIso, type Item, type Tracker } from '@tracker/core';
import { getToken, login, logout, type WebConfig } from './auth.ts';
import './style.css';

/**
 * First version of the web app: sign in, then the Continue and Ready lists from the real data.
 * The board, timeline and settings from the mock-up come next.
 */
const app = document.getElementById('app')!;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function main() {
  const cfg = await (await fetch('/config.json')).json() as WebConfig;
  const access = await getToken(cfg);
  if (!access) {
    app.innerHTML = `<section class="center"><h1>Tracker</h1><button class="primary" id="login">Sign in</button></section>`;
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
  app.innerHTML = `
    <header><h1>${esc(tracker.name)}</h1><button id="logout">Sign out</button></header>
    <p class="figs"><b>${ready.length}</b> ready <b>${doing.length}</b> in progress <b>${tracker.items.length}</b> items</p>
    <h2>Continue</h2><div class="cols">${groups(doing)}</div>
    <h2>Ready</h2><div class="cols">${groups(ready)}</div>`;
  document.getElementById('logout')!.onclick = () => logout(cfg);
}

main().catch((e) => { console.error(e); app.innerHTML = '<p class="error">Something went wrong.</p>'; });
