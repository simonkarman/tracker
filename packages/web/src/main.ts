import { getToken, login, type WebConfig } from './auth.ts';
import { startApp } from './app.ts';
import { IC } from './icons.ts';
import './style.css';

const $ = (id: string) => document.getElementById(id)!;

/* Theme: follows the system until the owner picks one; the choice is remembered. */
const theme = () => (document.documentElement.dataset.theme as 'light' | 'dark' | undefined)
  ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function paintTheme() {
  const next = theme() === 'dark' ? 'light' : 'dark';
  const b = $('themebtn');
  b.innerHTML = theme() === 'dark' ? IC.sun : IC.moon;
  b.setAttribute('aria-label', `Switch to ${next} theme`);
  b.title = `Switch to ${next} theme`;
  $('menubtn').innerHTML = IC.gear;
}
$('themebtn').addEventListener('click', () => {
  const next = theme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* storage unavailable */ }
  paintTheme();
});
paintTheme();

async function main() {
  const cfg = await (await fetch('/config.json')).json() as WebConfig;
  const access = await getToken(cfg);
  if (!access) {
    $('main').innerHTML = '<section class="center"><button class="go primary" id="login">Sign in</button></section>';
    $('login').onclick = () => login(cfg);
    return;
  }
  await startApp(cfg);
}

main().catch((e) => { console.error(e); $('main').innerHTML = '<p class="empty">Something went wrong loading the tracker.</p>'; });
