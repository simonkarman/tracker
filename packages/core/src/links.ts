import type { Harness, Session } from './model.ts';

/**
 * Links that open a chat in the app itself: Claude Desktop or the Claude app, Codex or ChatGPT.
 *
 * What the apps support (checked December 2026):
 * - claude://claude.ai/new?q=, /chat/<id> and /project/<id> are documented for Claude Desktop. The phone
 *   apps answer to claude:// too, but only its Code links are documented there.
 * - No link both opens a Claude project and fills in the prompt. /project/<id> opens the project, so the
 *   prompt goes on the clipboard instead.
 * - codex://new?prompt=&path= and codex://threads/<id> are documented for the desktop app only.
 *   On a phone Codex lives in the ChatGPT app, which has no documented link with a prompt.
 */
export type Device = 'desktop' | 'android' | 'ios';
export type HarnessApp = 'claude' | 'codex';
export const HARNESS_APPS: { id: HarnessApp; name: string }[] = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }];

/** Which app a harness is. Undefined for older ones that can't start chats anymore, such as Claude Code. */
export function appOf(h: Pick<Harness, 'id' | 'preset'>): HarnessApp | undefined {
  const p = h.preset ?? h.id;
  return HARNESS_APPS.find((a) => a.id === p)?.id;
}

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
/** The id in a Claude project link, or the id itself. */
export const claudeProjectId = (s: string): string | undefined => UUID.exec(s)?.[0].toLowerCase();

/** A claude:// link; on Android as an intent, so the browser is used when the app isn't there. */
function claudeHref(path: string, device: Device): string {
  if (device !== 'android') return `claude://claude.ai${path}`;
  return `intent://claude.ai${path}#Intent;scheme=claude;package=com.anthropic.claude;S.browser_fallback_url=${encodeURIComponent(`https://claude.ai${path}`)};end`;
}

export interface StartLinks {
  /** Opens the app with a new chat. */
  open: string;
  /** The prompt is filled in; otherwise it has to be pasted. */
  fills: boolean;
  /** Opens the harness's project; the prompt has to be pasted there. */
  project?: string;
  /** The same new chat in the browser. */
  web: string;
}
export function startLinks(h: Pick<Harness, 'id' | 'preset' | 'project'>, prompt: string, device: Device): StartLinks | undefined {
  const app = appOf(h), q = encodeURIComponent(prompt);
  if (app === 'claude') {
    return {
      open: claudeHref(`/new?q=${q}`, device), fills: true, web: `https://claude.ai/new?q=${q}`,
      ...(h.project ? { project: claudeHref(`/project/${h.project}`, device) } : {}),
    };
  }
  if (app === 'codex') {
    const web = 'https://chatgpt.com/codex';
    return device === 'desktop'
      ? { open: `codex://new?prompt=${q}${h.project ? `&path=${encodeURIComponent(h.project)}` : ''}`, fills: true, web }
      : { open: web, fills: false, web };
  }
  return undefined;
}

/** A share link is a copy to read, under an id of its own, so it never leads back to the chat. */
export const isShareLink = (url: string): boolean => /^(?:https|claude):\/\/(?:claude\.ai|chatgpt\.com|chat\.openai\.com)\/share\//i.test(url.trim());

/** How to open an existing chat: in its app, and in the browser when that is somewhere else. */
export function chatLink(url: string, device: Device): { label: string; href: string; web?: string } | undefined {
  const chat = /^(?:https|claude):\/\/claude\.ai\/chat\/([\w-]+)/i.exec(url);
  if (chat) return { label: 'Claude', href: claudeHref(`/chat/${chat[1]}`, device), web: `https://claude.ai/chat/${chat[1]}` };
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(url);
  if (!m || ['javascript', 'data', 'vbscript', 'file', 'blob', 'intent'].includes(m[1].toLowerCase())) return undefined;
  if (/^https:\/\/claude\.ai\/code\//i.test(url)) return { label: 'Claude Code', href: url };
  if (/^codex:/i.test(url)) return { label: 'Codex', href: device === 'desktop' ? url : 'https://chatgpt.com/codex' };
  return { label: /^https?$/i.test(m[1]) ? m[2].replace(/^www\./, '') : m[1], href: url };
}

/** The app a chat link belongs to. */
export function appOfUrl(url: string): HarnessApp | undefined {
  if (/^(?:https|claude):\/\/(?:claude\.ai|code)\b/i.test(url)) return 'claude';
  if (/^codex:|^https:\/\/(?:chatgpt\.com|chat\.openai\.com)\//i.test(url)) return 'codex';
  return undefined;
}

/** The newest chat of an item that can be opened again. */
export const latestChat = (sessions: Session[]): Session | undefined => [...sessions].reverse().find((s) => s.url && !isShareLink(s.url) && chatLink(s.url, 'desktop'));
