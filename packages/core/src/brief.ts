import type { Item } from './model.ts';
import { isPlanLevel, type TrackerView } from './derive.ts';
import { FRAMEWORK } from './guides.ts';
import { NEXT_LEVEL } from './ids.ts';

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * The short intro a harness gets when it connects (MCP initialize instructions).
 * From the framework, filled in with the tracker's name.
 */
export function serverInstructions(trackerName: string): string {
  return [
    `This is ${trackerName}, a work tracker. The owner starts and guides every session.`,
    'To work on an item, call start_session(itemId, sessionType): it returns a brief with all context.',
    'Guides work like skills: list_guides shows them, read_guide(id) reads one. Read how-it-works once if the tracker is new to you.',
    'Before every write, tell the owner exactly what you will write and wait for their go.',
  ].join('\n');
}

/** The session brief: everything a session needs, in a fixed order (see the "context" guide). */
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
  const subs = v.subtasks(item.id);
  const plan = isPlanLevel(item.level);
  const next = NEXT_LEVEL[item.level] ?? 'item';
  const L: string[] = [];

  L.push(`# ${t.name}`);
  L.push(`You're in ${opts.sessionId ? `${plan ? 'planning ' : ''}session ${opts.sessionId}` : `a ${plan ? 'planning ' : ''}session`} on ${item.level} ${item.id} from ${t.name}.` +
    (ty ? ` This is a ${ty.name.toLowerCase()} session of about ${ty.minutes} minutes.` : '') + ' The owner started it and guides it.');
  if (plan) L.push('', `**This is a planning chat about what goes under this ${item.level}, not the work itself.** You and the owner work out its ${next}s, their expected outcomes, order and dependencies. The work happens later, in each task's own session.`);
  const session = opts.sessionId ? item.sessions.find((x) => x.id === opts.sessionId) : undefined;
  if (session && !session.url) {
    L.push(`If you know the link to this chat, save it with link_session("${session.id}", url) so the owner can jump back to it.`);
  }

  L.push('', '## Guides', 'Guides work like skills. Read one with read_guide(id) when you need it:');
  for (const g of FRAMEWORK.guides) L.push(`- ${g.id}: ${g.description}`);

  if (plan) L.push('', '## Planning workflow',
    '1. Ask the owner what they want to look at first, and follow their lead.',
    `2. Work out together the ${next}s under this ${item.level}: title, expected outcome (Make / Why / Where), order, dependencies and estimates, and whether more is still to come.`,
    `3. Write each change after the owner's go: create_item, update_item, add_dependency. read_guide("plan-session") has examples.`,
    '4. Finish, only when the owner asks: read_guide("plan-session") and follow its last part.',
    'Before every write, tell the owner exactly what you will write and wait for their go.');
  else L.push('', '## Session workflow',
    `1. Expected outcome. The description is the expected outcome. If it doesn't say exactly what to make and where it goes, ask the owner. Save the answer with update_item("${item.id}", { description }).`,
    subs.length
      ? `2. Steps. Go through the subtasks with the owner and confirm or change them (update_item, or create_item("${item.id}", "subtask", { title })).`
      : `2. Steps. There are no subtasks yet. Agree the steps with the owner first, and add each with create_item("${item.id}", "subtask", { title }).`,
    '3. Work. One step at a time. When a step is done: update_item(subtaskId, { status: "done" }).',
    `4. Finish, only when the owner asks: read_guide("finish-session") and follow it.`,
    'Before every write, tell the owner exactly what you will write and wait for their go.');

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
      v.work(a.id).forEach((s, n) => {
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
  if (subs.length) { L.push('Subtasks:'); subs.forEach((s, n) => L.push(`${n + 1}. ${s.title} (${s.id}, ${v.statusWord(s)})`)); }
  if (plan) {
    const kids = v.children(item.id);
    L.push(kids.length ? `Under this ${item.level}${item.childOrder === 'ordered' ? ' (in order)' : ''}:` : `Nothing under this ${item.level} yet.`);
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
