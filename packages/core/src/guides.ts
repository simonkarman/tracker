import type { Framework, Guide } from './model.ts';

/**
 * The framework guides. They ship with the software and are the same for every tracker.
 * Anything project-specific belongs in the tracker's settings or items, never here.
 */
const guides: Guide[] = [
  {
    id: 'how-it-works',
    name: 'How the tracker works',
    description: 'Levels, statuses, ready and waiting. Read once if the tracker is new to you.',
    body: `# How the tracker works

The tracker holds one project's work as a tree of items:

- **saga** (optional) > **epic** > **feature** > **task** > **subtask** (optional)
- The level only says how deep an item sits. An item that moves elsewhere takes the level that fits there.
- A **session** is one AI chat on an item, and every level can have them. In a session you and the owner
  **plan** (work out what goes under the item) or **do** (the work itself). The owner chooses.
- A **task** is usually one session, with **subtasks** as its steps. A **feature** is usually several tasks
  on one topic, done the same way (for example one task per community).
- An **epic** is a large area of work made of features.

## Status
Only three statuses are stored, and the owner sets them (or you, after their go): \`todo\`, \`in_progress\`, \`done\`.
A parent never takes its status from its children.

## Ready and waiting
These are worked out, never stored. A \`todo\` item is **waiting** when any of these is not done:
- an item it depends on (\`dependsOn\`, any level, any epic);
- an item one of its parents depends on;
- the sibling just before it, when its parent's children are \`ordered\`.
Otherwise it is **ready**. \`list_ready\` returns the ready units of work.

## Sessions and estimates
Estimates are counted in sessions per session type (for example car or desk). The tracker uses
estimates, dependencies and the owner's weekly capacity to forecast dates. You rarely need to touch this.
`,
  },
  {
    id: 'session-workflow',
    name: 'Session workflow',
    description: 'Each step of a session in full, with examples of every tool call.',
    body: `# Session workflow

A session works on exactly one item, at any level. The owner starts it and guides it.

1. **Start.** \`start_session(itemId, sessionType, url?)\` marks the item in progress, logs the session and
   returns the brief. If the owner opened the chat with a start prompt, call it first. Pass \`url\` if you
   know the link to this chat. If it isn't clear whether to plan or to do the work, ask. To plan, read \`plan-session\`.
2. **Expected outcome.** The description is the expected outcome. Check that it says exactly what should
   exist when the item is done, and where it goes. If not, ask. Save the agreed wording:
   \`update_item("t-abc123", { description: "Make: …\\nWhy: …\\nWhere: …" })\`
3. **Steps.** If the item has children, go through them with the owner and confirm or change them.
   If it has none and the work needs them, agree them first and add each one, one level down:
   \`create_item("t-abc123", "subtask", { title: "Retell the story" })\`
4. **Work.** One step at a time. When a step is done:
   \`update_item("s-def456", { status: "done" })\`
5. **Finish, only when the owner asks.** Read \`finish-session\` and follow it.

Rules for every write:
- Tell the owner exactly what you will write, and wait for their go.
- Pass \`expectedVersion\` from your last read, so you never overwrite a change made elsewhere.
  If the tracker answers with a version conflict, read the item again and redo your change.
`,
  },
  {
    id: 'start-session',
    name: 'Start a session',
    description: 'Agree the expected outcome and the steps with the owner before any work.',
    body: `# Start a session

Before doing any work:

1. Read the brief. It tells you the project, how the owner works, the harness, the session type,
   the parents' goals, what the tasks next to this one produced, and what to read first.
2. **Agree the expected outcome.** It lives in the description, which has three parts:
   - Make: what should exist when this is done.
   - Why: what it is for.
   - Where: where the result goes (a doc, a folder, a card).
   If any part is missing or vague, ask the owner. Save the answer with \`update_item\`.
3. **Agree the steps.** Confirm or change the existing subtasks, or work them out with the owner and
   add them with \`create_item(itemId, "subtask", { title })\`.
4. Then start on the first open step.

If you know the link to this chat, pass it as \`url\` to \`start_session\`, or save it later with
\`link_session(sessionId, url)\`. The owner uses it to jump back to this chat from the tracker.

Follow the session type's style: on a voice session ask one short question at a time; at a desk you
may put open questions together in one numbered list.
`,
  },
  {
    id: 'where-info-goes',
    name: 'Where information goes',
    description: 'Description, context, outcome, links and comments, with examples.',
    body: `# Where information goes

| Field | Holds | Example |
|---|---|---|
| \`title\` | Two or three words, shown in every overview | "Rework Aldous" |
| \`description\` | The expected outcome: what should happen. Make / Why / Where | "Make: Aldous's graves placed without enchantments. Why: he has no enchantment slot. Where: his section in the Story Elements doc." |
| \`context\` | Instructions for everything below this item, like a system prompt. Keep it to rules that stay true. | "Rarity means how often something happens in the world." |
| \`harnessSettings[h].context\` | The same, but only for one harness | "Use the Claude Docs tools for KMR docs." |
| \`outcome\` | The actual outcome: what actually happened, written at the end. Usually a link, sometimes a short note. | "Section added to Story Elements; two slots left open on purpose." |
| \`links\` | Where the work lives. Never copy the work into the tracker. | Story Elements doc, art folder, a card |
| \`comments\` | Discussion and open questions that are not instructions | "Maybe one pillar per session is too small." |
| \`labels\` | Plain tags, e.g. a community | "Aldous" |

The expected outcome always goes in \`description\`, never in \`outcome\`. If you find an expected outcome
in \`outcome\` on an item that isn't done, ask the owner whether to move it to the description.

Lessons learned in a session go into the **parent's context** (if they apply to similar tasks) or into
the **descriptions of the sibling tasks** (if they apply to specific ones). Ask the owner first.
`,
  },
  {
    id: 'context',
    name: 'How context is built',
    description: 'The order of the session brief and where each part comes from.',
    body: `# How context is built

The brief is built fresh for every session, in this order:

1. Intro and guides: from the framework, the same for every tracker.
2. Session workflow: from the framework.
3. This tracker: the project description and the owner's way of working (tracker settings).
4. Harness: the harness's default context, plus any \`harnessSettings\` context on the way down.
5. Session type: the style of the chosen session type (tracker settings).
6. Parents, top down: each parent's description and context. Under the direct parent, every sibling with
   its status, and the outcome of each done sibling.
7. Read first: the links of every parent and of the item itself.
8. The item: title, status, earlier sessions, description (the expected outcome), context, the actual
   outcome so far if any, what is under it, what needs it.
9. Earlier chats on the item that have a link, and its latest comments.

Context adds up from top to bottom. A destination is taken from the nearest level that sets one.
Use \`get_item\` for anything else, such as outcomes of other items or comments.
`,
  },
  {
    id: 'fields',
    name: 'Data model fields',
    description: 'What every field means and who sets it, and how deleting works.',
    body: `# Data model fields

- \`id\`: set by the tracker. Prefix shows the level it was created at (e for epic, f for feature, t for task, s for subtask, g for saga).
- \`level\`, \`parentId\`, \`position\`: place in the tree. Change only when the owner asks. Set \`parentId\` to move an item: it and everything under it take the level that fits the new place, and their ids stay the same.
- \`childOrder\`: \`ordered\` means each child waits for the one before it; \`unordered\` means any order.
- \`moreToCome\`: \`true\` when more children are expected later that nobody has written down yet. It keeps the item from looking finished. New sagas and epics get \`true\` unless you pass \`false\`; features and tasks get \`false\`; subtasks never have it. Set it to \`false\` once the owner says all children are known. It is cleared when the item is done.
- \`color\`: sagas and epics, their colour in the timeline. The tracker picks one when none is given; the owner usually changes it in the app.
- \`status\`: \`todo\`, \`in_progress\`, \`done\`. Set by the owner, or by you after their go.
- \`dependsOn\`: items that must be done first. Change with \`add_dependency\` / \`remove_dependency\`.
- \`harness\`: which harness does this work. Usually on an epic or feature; inherited below.
- \`harnessSettings\`: per-harness context and destination, on any level.
- \`sessionType\`: on tasks, which kind of session it needs.
- \`labels\`: plain tags.
- \`estimate\`: sessions per session type, e.g. \`{ "car": 2 }\`. Any level.
- \`planned\`: planned start and end. Epics need a planned start.
- \`actual\`: filled by the tracker when work starts and ends.
- \`description\`, \`context\`, \`outcome\`, \`links\`, \`comments\`: see \`where-info-goes\`.
- \`sessions\`: logged by \`start_session\` and \`end_session\`. Never edit directly. Each can hold a link back to its chat: pass \`url\` to \`start_session\`, or call \`link_session\` later.
- \`version\`: goes up on every write. Pass it as \`expectedVersion\`.

## Deleting
\`delete_item\` removes an item and everything under it, and drops any dependencies on them. For 48 hours
the deletion can be undone as a whole: \`list_deleted\` shows it and \`restore_deleted(deletionId)\` puts
everything back, including those dependencies. Only delete after the owner says yes, and tell them first how
many items will go. Finished work is marked \`done\`, never deleted.
`,
  },
  {
    id: 'new-item',
    name: 'Create an item',
    description: 'What to fill in for a new epic, feature, task or subtask.',
    body: `# Create an item

Always agree the item with the owner first, then call
\`create_item(parentId, level, { title, description, ... })\`. Use \`parentId: null\` only for epics and sagas.
New sagas and epics get \`moreToCome: true\` unless you pass \`false\`; features and tasks get \`false\`. Pass \`moreToCome: false\` when the owner says the list of children is complete, or \`true\` on a feature or task when more is expected under it.

## Epic
- title, description (the area of work and when it is finished), \`planned.start\` (required)
- harness, and context for everything inside it, if known

## Feature
- title, description (Make / Why / Where for the whole feature)
- \`childOrder\`: ordered if the tasks must happen in sequence
- context: how every task in it should be done (the process, where results go)
- estimate, if the owner has one

## Task
- title, description (Make / Why / Where), \`sessionType\`, estimate
- dependencies on anything outside its feature that must be done first

## Subtask
- title only, as one step in the session. Subtasks have no estimate.
`,
  },
  {
    id: 'plan-session',
    name: 'Plan an item',
    description: 'Work out what goes under an item, without doing the work. Read when the owner wants to plan.',
    body: `# Plan an item

When the owner wants to plan, you decide together what goes under the item. Nobody does the work yet.

## How it goes
1. Ask the owner what they want to look at first. They may want to talk the idea through, review what is
   there, or go straight to new items. Follow their lead.
2. Work out with the owner, one item at a time:
   - title (two or three words) and expected outcome in \`description\` (Make / Why / Where);
   - order (\`childOrder\`), dependencies, estimates and session types for tasks;
   - whether more is still to come (\`moreToCome\`).
3. Write each change after the owner's go:
   \`create_item("e-abc123", "feature", { title: "Aldous graves", description: "Make: …" })\`
   \`add_dependency("f-def456", "f-abc789")\`
   \`update_item("f-def456", { moreToCome: false })\` once nothing more is expected.
4. Don't start on the work unless the owner asks. They can also start a session on one of the new items.

## Finish, only when the owner asks
1. Summarise what changed in the tracker.
2. Ask whether the item's own description or context should change, and write it after their go.
3. \`end_session(sessionId)\`.
`,
  },
  {
    id: 'finish-session',
    name: 'Finish a session',
    description: 'Actual outcome, new items, lessons, next session. Read when the owner asks to finish.',
    body: `# Finish a session

Only when the owner says to finish. Go through these one by one and wait for the owner's go on each write:

1. **Actual outcome.** Propose what the outcome should say, compared with the expected outcome in the description: usually a link to where the work lives, sometimes a
   short note. Then \`update_item(itemId, { outcome, links })\`.
2. **New work.** Ask whether this session created new tasks, features, epics or dependencies. Add them with
   \`create_item\` and \`add_dependency\`.
3. **Lessons.** Ask whether anything learned should go into the parent's context or into the descriptions
   of similar tasks. Write it with \`update_item\`.
4. **Status.** If the item is done: \`update_item(itemId, { status: "done" })\`. If not, add subtasks for what
   is left open. If more work is expected under it or its parent but isn't known yet, set \`moreToCome: true\`.
5. **Close.** \`end_session(sessionId)\`.
6. **Next.** Call \`list_ready\` and name a good next session.
`,
  },
];

export const FRAMEWORK: Framework = { version: '0.4.0', guides };
export const guideById = (id: string) => guides.find((g) => g.id === id);
