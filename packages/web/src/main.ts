import { currentUser, getToken, login, type WebConfig } from './auth.ts';
import { startApp } from './app.ts';
import { IC } from './icons.ts';
import './style.css';

const $ = (id: string) => document.getElementById(id)!;

/* Theme: follows the system until the owner picks one; the choice is remembered. */
const theme = () => (document.documentElement.dataset.theme as 'light' | 'dark' | undefined)
  ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function paintTheme() {
  const next = theme() === 'dark' ? 'light' : 'dark';
  $('themeitem').innerHTML = `${next === 'dark' ? IC.moon : IC.sun}<span>${next === 'dark' ? 'Dark' : 'Light'} theme</span>`;
  $('menubtn').innerHTML = IC.menu;
}
$('repolink').innerHTML = `${IC.code}<span>GitHub</span><span class="sp"></span>${IC.ext}`;
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('[data-theme-toggle]')) return;
  const next = theme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* storage unavailable */ }
  paintTheme();
});
paintTheme();

/** The page before sign-in: what the tracker is, with a small picture of it at work. */
function landing(onSignIn: () => void) {
  const rows: [keyof typeof IC, string, string][] = [
    ['done', 'Requirements', 'done'],
    ['doing', 'Mock-up', 'in progress'],
    ['ready', 'Build', 'ready'],
    ['wait', 'Deploy', 'waits on Build'],
  ];
  const bars = [[0, 22, 'done'], [18, 30, 'doing'], [44, 26, 'plan'], [66, 30, 'plan']] as const;
  $('main').innerHTML = `
    <section class="landing">
      <div class="pitch">
        <h2>Plan the work. Pick up where the last session stopped.</h2>
        <p>Epics, features and tasks, each task one AI session. The tracker shows what is ready,
          forecasts when things land, and gives Claude, Claude Code and Codex the context to start.</p>
        <button class="go primary big" id="login">Sign in</button>
      </div>
      <div class="sample" aria-hidden="true">
        <div class="sample-head"><span class="dot"></span><b>Tracker</b><span class="sub">Board</span></div>
        ${rows.map(([k, t, note], n) => `<div class="srow" style="--i:${n}"><span class="st ${k}">${IC[k]}</span><span class="num">${n + 1}</span><span class="t">${t}</span><span class="sub">${note}</span></div>`).join('')}
        <div class="stl">${bars.map(([x, w, k], n) => `<i class="${k}" style="left:${x}%;width:${w}%;top:${n * 14}px"></i>`).join('')}<span class="now" style="left:40%"></span></div>
      </div>
    </section>`;
  $('login').onclick = onSignIn;
}

async function main() {
  const cfg = await (await fetch('/config.json')).json() as WebConfig;
  const access = await getToken(cfg);
  if (!access) {
    landing(() => login(cfg));
    return;
  }
  $('who').textContent = $('menuwho').textContent = currentUser() ?? '';
  await startApp(cfg);
}

main().catch((e) => { console.error(e); $('main').innerHTML = '<p class="empty">Something went wrong loading the tracker.</p>'; });
