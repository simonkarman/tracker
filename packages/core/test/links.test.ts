import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appOf, chatLink, claudeProjectId, latestChat, startLinks } from '../src/index.ts';

const id = '01a14357-15c7-7683-89db-de8b95ee0f7b';
const claude = { id: 'claude', project: id };

test('Claude opens in the app on every device', () => {
  assert.equal(startLinks(claude, 'a b&c', 'desktop')!.open, 'claude://claude.ai/new?q=a%20b%26c');
  assert.equal(startLinks(claude, 'x', 'ios')!.project, `claude://claude.ai/project/${id}`);
  const a = startLinks(claude, 'x', 'android')!.open;
  assert.match(a, /^intent:\/\/claude\.ai\/new\?q=x#Intent;scheme=claude;package=com\.anthropic\.claude;/);
  assert.match(a, /browser_fallback_url=https%3A%2F%2Fclaude\.ai%2Fnew%3Fq%3Dx;end$/);
  assert.equal(startLinks({ id: 'claude' }, 'x', 'ios')!.project, undefined);
});

test('Codex fills in the prompt on a computer only', () => {
  assert.equal(startLinks({ id: 'codex', project: '/a b' }, 'x', 'desktop')!.open, 'codex://new?prompt=x&path=%2Fa%20b');
  assert.equal(startLinks({ id: 'codex' }, 'x', 'ios')!.fills, false);
});

test('chat links open in their app; unsafe ones never', () => {
  assert.equal(chatLink(`https://claude.ai/chat/${id}`, 'desktop')!.href, `claude://claude.ai/chat/${id}`);
  assert.equal(chatLink('codex://threads/1', 'desktop')!.href, 'codex://threads/1');
  assert.equal(chatLink('javascript://alert(1)', 'desktop'), undefined);
  assert.equal(chatLink('https://www.example.com/x', 'ios')!.label, 'example.com');
  const s = (url?: string) => ({ id: 'x', harness: 'claude', type: 'car', startedAt: '', url });
  assert.equal(latestChat([s('https://claude.ai/chat/1'), s('https://claude.ai/chat/2'), s()])!.url, 'https://claude.ai/chat/2');
});

test('a share link is not a chat to continue', () => {
  const s = (url: string) => ({ id: 'x', harness: 'claude', type: 'car', startedAt: '', url });
  assert.equal(latestChat([s('https://claude.ai/share/1')]), undefined);
  assert.equal(latestChat([s('https://claude.ai/chat/1'), s('https://claude.ai/share/2')])!.url, 'https://claude.ai/chat/1');
});

test('every guide a brief, tool or guide names exists', async () => {
  const fs = await import('node:fs');
  const { FRAMEWORK } = await import('../src/index.ts');
  const ids = FRAMEWORK.guides.map((g) => g.id);
  for (const f of ['../src/brief.ts', '../../backend/src/mcp/tools.ts', '../../web/src/app.ts']) {
    for (const m of fs.readFileSync(new URL(f, import.meta.url), 'utf8').matchAll(/read_guide(?:\(| )"([a-z-]+)"/g)) assert.ok(ids.includes(m[1]), `${m[1]} in ${f}`);
  }
});

test('apps and project ids', () => {
  assert.equal(appOf({ id: 'claude' }), 'claude');
  assert.equal(appOf({ id: 'claude-code' }), undefined);
  assert.equal(appOf({ id: 'c2', preset: 'codex' }), 'codex');
  assert.equal(claudeProjectId(`https://claude.ai/project/${id}?x=1`), id);
  assert.equal(claudeProjectId('KMR'), undefined);
});
