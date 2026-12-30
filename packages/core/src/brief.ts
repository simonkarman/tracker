import type { Item } from './model.ts';
import type { TrackerView } from './derive.ts';
import { FRAMEWORK } from './guides.ts';
import { NEXT_LEVEL } from './ids.ts';
import { appOf } from './links.ts';

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * The short intro a harness gets when it connects (MCP initialize instructions).
 * From the framework, filled in with the tracker's name.
 */
export function serverInstructions(trackerName: string): string {
  return [
    `This is ${trackerName}, a work tracker. The owner starts and guides every session.`,
    'To work on an item, call start_session(itemId, sessionType): it returns a brief with all context.',
    'Guides work like skills: list_guides shows them, read_guide(id) reads one. Read the one for what you are about to do.',
    'Before every write, tell the owner exactly what you will write and wait for their go.',
  ].join('\n');
}

/** The session brief: everything a session needs, in a fixed order. */
/**
 * opts.harnessId: the harness actually running the session (from its key). Falls back to the
 * item's own harness, e.g. when the web app shows a preview.
 */
export function buildBrief(v: TrackerView, item: Item, opts: { sessionType?: string; sessionId?: string; harnessId?: string } = {}): string {
  const t = v.tracker;
  const ty = v.sessionType(opts.sessionType ?? item.sessionType);
  const harnessId = opts.harnessId ?? v.harnessOf(item)?.id;
  const harness = t.harnesses.find((h) => h.id === harnessId);
  const anc = v.ancestors(item).reverse();
  const parent = item.parentId ? v.get(item.parentId) : undefined;
  const kids = v.children(item.id);
  const next = NEXT_LEVEL[item.level]; // undefined for a subtask: nothing goes under it
  const L: string[] = [];

  L.push(`# ${t.name}`);
  L.push(`You're in ${opts.sessionId ? `session ${opts.sessionId}` : 'a session'} on ${item.level} ${item.id} from ${t.name}.` +
    (ty ? ` This is a ${ty.name.toLowerCase()} session of about ${ty.minutes} minutes.` : '') + ' The owner started it and guides it.');
  const session = opts.sessionId ? item.sessions.find((x) => x.id === opts.sessionId) : undefined;
  const steps: string[] = [];
  if (session && !session.url) {
    steps.push(harness && appOf(harness) === 'claude'
      ? `Link this chat, so the owner can continue it from the tracker. If you have the tool read_conversation, call it with conversation_id "current" and max_turns 1: the url it returns is this chat. Then link_session("${session.id}", url). Do it without asking. If you can't find the url, skip this and don't guess.`
      : `If you know the link to this chat, save it with link_session("${session.id}", url), so the owner can continue it from the tracker.`);
  }
  if (next) steps.push(`Plan or do? Planning works out the ${next}s under this ${item.level}; doing is the work itself. If the owner hasn't said which, ask.`,
    'Read the guide for it before you go on, and follow it: read_guide("plan") or read_guide("work").');
  else steps.push('Read read_guide("work") before you go on, and follow it.');
  if (!item.description.trim() && item.level !== 'subtask') steps.push(`This ${item.level} has no expected outcome yet. Agree it with the owner first: what to make, why, and where it goes.`);
  steps.push('Finish only when the owner asks: read_guide("finish").');
  L.push('', '## Start here', ...steps.map((s, n) => `${n + 1}. ${s}`),
    `Before every${session && !session.url ? ' other' : ''} write, tell the owner exactly what you will write and wait for their go.`);

  L.push('', '## Guides', 'One per thing you do here. Read it with read_guide(id) at that moment, not all at once:');
  for (const g of FRAMEWORK.guides) L.push(`- ${g.id}: ${g.description}`);

  L.push('', `## This tracker: ${t.name}`, t.description);
  if (t.context) L.push(t.context);

  const harnessContexts = [harness?.context, ...anc.map((a) => harnessId && a.harnessSettings?.[harnessId]?.context),
    harnessId && item.harnessSettings?.[harnessId]?.context].filter(Boolean) as string[];
  if (harness && harnessContexts.length) L.push('', `## Harness: ${harness.name}`, ...harnessContexts);

  if (ty?.style) L.push('', `## Session type: ${ty.name}`, ty.style);

  for (const a of anc) {
    L.push('', `## ${cap(a.level)}: ${a.title} (${a.id})${a === parent && a.childOrder === 'ordered' ? ', ordered' : ''}`);
    if (a.description) L.push(a.description);
    if (a.context) L.push(a.context);
    if (a === parent) {
      (item.level === 'subtask' ? v.subtasks(a.id) : v.work(a.id)).forEach((s, n) => {
        const pre = a.childOrder === 'ordered' ? `${n + 1}. ` : '- ';
        L.push(pre + s.title + (s === item ? `: this ${item.level}` :
          ` (${s.id}, ${v.statusWord(s)})` + (s.status === 'done' && s.outcome ? `: ${s.outcome}` : '')));
      });
      if (a.moreToCome) L.push(`${a.childOrder === 'ordered' ? '…' : '-'} more to come, not written down yet`);
    }
  }

  const links = [...anc, item].flatMap((x) => x.links);
  if (links.length) { L.push('', '## Read first'); for (const l of links) L.push(`- ${l.label}: ${l.url}`); }

  const ns = item.sessions.length;
  L.push('', `## Your ${item.level}: ${item.title} (${v.statusWord(item)}${ns ? `, ${ns} session${ns > 1 ? 's' : ''} so far` : ''})`,
    item.description || '(no description yet)');
  if (item.context) L.push(item.context);
  if (item.outcome) L.push(`Actual outcome${item.status === 'done' ? '' : ' so far'}: ${item.outcome}`);
  if (next) {
    L.push(kids.length ? `Under this ${item.level}${item.childOrder === 'ordered' || next === 'subtask' ? ' (in order)' : ''}:` : `Nothing under this ${item.level} yet.`);
    for (const c of kids) {
      L.push(`- ${c.title} (${c.id}, ${c.level}, ${v.statusWord(c)})${c.dependsOn.length ? `, waits on ${c.dependsOn.map((d) => v.get(d)?.title ?? d).join(', ')}` : ''}`);
      for (const g of v.work(c.id)) L.push(`  - ${g.title} (${g.id}, ${v.statusWord(g)})`);
      if (c.moreToCome) L.push(`  - … more ${NEXT_LEVEL[c.level] ?? 'item'}s to come`);
    }
  }
  if (item.moreToCome) L.push(`More ${next}s are expected here later that aren't written down yet.`);
  const needed = v.dependents(item.id);
  if (needed.length) L.push('Needed by: ' + needed.map((d) => `${d.title} (${d.id})`).join(', ') + '.');
  const waits = v.blockers(item);
  if (waits.length) L.push('Note: this item still waits on ' + waits.map((b) => `${v.get(b.id)?.title} (${b.id}, ${b.reason})`).join(', ') + '.');

  const chats = item.sessions.filter((s) => s.id !== opts.sessionId && s.url);
  if (chats.length) {
    L.push('', '## Earlier chats on this item', 'Look here first if work may already have been done:');
    for (const s of chats) L.push(`- ${s.kind === 'plan' ? 'Planning, ' : ''}${s.startedAt.slice(0, 10)}${s.endedAt ? '' : ' (still open)'}: ${s.url}`);
  }
  if (item.comments.length) {
    L.push('', '## Comments');
    for (const c of item.comments.slice(-8)) L.push(`- ${c.at.slice(0, 10)}, ${c.author}: ${c.body}`);
  }
  return L.join('\n');
}
