import type { Framework, Guide } from './model.ts';

/**
 * The framework guides: one per thing an agent does in the tracker, so it reads only what it needs now.
 * They ship with the software and are the same for every tracker. Anything project-specific belongs in
 * the tracker's settings or items, never here. What a session needs to know about its own item is in the
 * brief (brief.ts), not here.
 */
const guides: Guide[] = [
  {
    id: 'basics',
    name: 'How the tracker works',
    description: 'Items, levels, statuses, and what makes an item ready. Read when the tracker is new to you.',
    body: `# How the tracker works

The tracker holds one project's work as a tree: **saga** > **epic** > **feature** > **task** > **subtask**.
Sagas and subtasks are optional. The level only says how deep an item sits.

- An **epic** is a large area of work. A **feature** is one topic in it, a **task** a piece of that topic,
  and a **subtask** one step.
- A **session** is one AI chat on an item. Every level can have them. The owner starts and guides it.

## Status
\`todo\`, \`in_progress\` or \`done\`. You set it on features, tasks and subtasks; a feature or
task never takes it from its children. For a **saga** or **epic** the tracker works it out, and it can't be set:
- \`done\`: every child is done and \`moreToCome\` is off;
- \`todo\`: it has no children, or all of them are \`todo\`;
- \`in_progress\`: anything else.

\`start_session\` puts any other \`todo\` item in progress; every other change needs the owner's go.

## Ready or waiting
The tracker works this out. A \`todo\` item is **waiting** while one of these isn't done:
- an item it depends on, or one that a parent of it depends on;
- the sibling before it, when its parent's children are \`ordered\`.
Otherwise it is **ready**. \`list_ready\` shows what can be picked up now.

## Dates
The tracker forecasts dates from estimates (counted in sessions), dependencies and the owner's weekly
capacity. Nobody has to keep the forecast up to date.
`,
  },
  {
    id: 'plan',
    name: 'Plan an item',
    description: 'Work out what goes under an item. Read when the owner wants to plan.',
    body: `# Plan an item

You and the owner decide what goes under the item. Don't start on the work unless the owner asks.

1. Ask what they want to look at first: talk the idea through, review what is there, or go straight to new
   items. Follow their lead.
2. If the item itself has no expected outcome yet, agree that first.
3. Work out one new item at a time, and create it after the owner's go. Read \`write\` before the first one.
4. Ask whether the order matters. If each one waits for the one before it: \`childOrder: "ordered"\` on the
   parent. If one waits on something elsewhere: \`add_dependency\`.
5. Ask whether more will follow that isn't known yet, and set \`moreToCome\` on the parent to match.

## What to fill in
| Level | Besides the title |
|---|---|
| Epic | \`description\`: the area, and when it is finished. \`planned.start\`. |
| Feature | \`description\`: Make / Why / Where. \`context\`: how every task in it should be done, if they are alike. |
| Task | \`description\`: Make / Why / Where. \`sessionType\`, and an \`estimate\` if it is more than one session. |
| Subtask | Nothing: the title is the step. |

A good size for a task is one session. If it needs more than a few subtasks, it may be a feature.
`,
  },
  {
    id: 'work',
    name: 'Do the work',
    description: 'Go from expected outcome to result. Read when the owner wants to do the work itself.',
    body: `# Do the work

1. **Know the outcome.** The description says what to make, why, and where the result goes. If a part is
   missing or vague, ask, and save the answer in \`description\` before you start.
2. **Look before you make.** Open the links under "Read first" and the earlier chats in the brief. Outcomes
   of finished siblings show how similar work was done.
3. **Agree the steps**, if there is more than one. Use the children that are there, or add them after the
   owner's go: \`create_item(itemId, "subtask", { title })\`.
4. **Work on one step at a time.** Mark each one when it is done: \`update_item(id, { status: "done" })\`.
5. **Keep what comes up.** New work that isn't for now becomes an item of its own; an open question becomes a
   comment. Ask the owner which.

The work itself lives where the description says, never in the tracker. The tracker holds the link.
Don't close anything yourself: when the owner says to finish, read \`finish\`.
`,
  },
  {
    id: 'write',
    name: 'Write in the tracker',
    description: 'Which field holds what, and how to move and delete. Read before your first create, update or delete.',
    body: `# Write in the tracker

Two rules for every write:
- Tell the owner exactly what you will write, and wait for their go. One go can cover several writes.
- Pass \`expectedVersion\` from your last read. On a version conflict, read the item again and redo your change.

## Text
| Field | Holds | Example |
|---|---|---|
| \`title\` | Two or three words | "Rework Aldous" |
| \`description\` | The expected outcome | "Make: Aldous's graves without enchantments. Why: he has no slot for them. Where: his section in the Story Elements doc." |
| \`outcome\` | What actually came out, once there is something | "Section added; two slots left open on purpose." |
| \`context\` | Rules for everything under this item. Only what stays true. | "Rarity means how often something happens in the world." |
| \`links\` | Where the work lives: \`[{ label, url, kind }]\` | A doc, a folder, a card |
| comments | Discussion and open questions (\`add_comment\`) | "Maybe one pillar per session is too small." |

## Planning
- \`childOrder\`: \`ordered\` when each child waits for the one before it, else \`unordered\`.
- \`moreToCome\`: more children will follow that aren't known yet. On by default for sagas and epics only.
- \`estimate\`: sessions per type, like \`{ "car": 2 }\`. \`sessionType\`: the kind a task needs.
- \`planned\`: \`{ start, end }\`, as yyyy-mm-dd. \`actual\` is filled in for you; set it only for past work.
- \`harness\`: the app for this work; everything below inherits it. \`harnessSettings\`: context for one app only.
- \`labels\`: plain tags. \`null\` clears a field.

Lists such as \`links\` and \`labels\` are replaced as a whole, so send the ones to keep too.

## Move
Set \`parentId\` to move an item (\`null\` for the top) and \`position\` to order it among its siblings. The item
and everything under it take the level that fits the new place. Ids never change, so the letter an id starts
with can differ from the level.

## Delete
\`delete_item\` takes everything under the item with it. First tell the owner the title and how many items go.
It can be undone for 48 hours with \`list_deleted\` and \`restore_deleted\`. Finished work is \`done\`, not deleted.
`,
  },
  {
    id: 'finish',
    name: 'Finish a session',
    description: 'Record the outcome and what was learned, then close. Read when the owner says to finish.',
    body: `# Finish a session

Only when the owner says so. Put your proposals for these together, and write them after their go:

1. **Outcome.** What came out, compared with the expected outcome: usually a link and a short note, in
   \`outcome\` and \`links\`. After planning, sum up what changed in the tracker instead.
2. **Left open.** New items for work that came up. Has everything under the item been written down? Then
   \`moreToCome: false\`.
3. **Lessons.** Something that also holds for similar work goes in the parent's \`context\`; something for one
   other item goes in that item's \`description\`. Often there is nothing.
4. **Status.** \`done\` when the expected outcome is there. Otherwise it stays in progress.
   A saga's or epic's status follows from its children, so skip this there.

Then call \`end_session(sessionId)\`, and name one good next item from \`list_ready\`.
`,
  },
];

/** Names from before the guides were reorganised; chats that started earlier still ask for them. */
const OLD_IDS: Record<string, string> = {
  'how-it-works': 'basics', context: 'basics', 'session-workflow': 'work', 'start-session': 'work', 'where-info-goes': 'write',
  fields: 'write', 'new-item': 'plan', 'plan-session': 'plan', 'finish-session': 'finish',
};

export const FRAMEWORK: Framework = { version: '0.5.1', guides };
export const guideById = (id: string) => guides.find((g) => g.id === (OLD_IDS[id] ?? id));
