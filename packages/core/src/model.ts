/**
 * Tracker data model
 *
 * One list of items in a tree: saga > epic > feature > task > subtask.
 * Everything Simon sets by hand is stored. Ready, blocked, forecasts and
 * warnings are worked out by the tool and never stored (see Derived).
 */

export type ItemId = string;
export type IsoDate = string;       // 'YYYY-MM-DD'
export type IsoDateTime = string;   // 'YYYY-MM-DDTHH:mm:ssZ'
export type HarnessId = string;     // 'claude', 'claude-code', 'codex', ...
export type SessionTypeId = string; // 'car', 'desk', or any type Simon adds
/**
 * Who made a change: 'simon' (the owner, older records), a person's email (the web app),
 * '<harnessId>:<email>' (a harness using that person's key), or a harness id (a shared key).
 */
export type Author = string;

/** Saga and subtask are optional extra levels; epic, feature and task are the core. */
export type Level = 'saga' | 'epic' | 'feature' | 'task' | 'subtask';

/**
 * Set by hand on features, tasks and subtasks. On sagas and epics TrackerView works it out from their
 * children; what is stored there is ignored.
 */
export type Status = 'todo' | 'in_progress' | 'done';

/** A kind of work session, configured by Simon. Car and desk are the first two. */
export interface SessionType {
  id: SessionTypeId;
  name: string;              // 'Car', 'Desk'
  minutes: number;           // size: car about 25, desk about 120
  icon?: string;             // icon name for the UI
  note?: string;             // e.g. 'Voice only'
  style: string;             // how to work in this kind of session, e.g. one question at a time on voice
}

/** A number of sessions per session type, e.g. { car: 2, desk: 1 }. */
export type Sessions = Partial<Record<SessionTypeId, number>>;

export interface DateRange {
  start?: IsoDate;
  end?: IsoDate;
}

export interface Link {
  label: string;
  url: string;
  kind: 'artifact' | 'drive' | 'kindred-paths' | 'folder' | 'chat' | 'other';
}

/** One AI session worked on an item. Its timestamps can fill in actual dates. */
export interface Session {
  id: string;
  harness: HarnessId;
  user?: string;             // email of the person whose key the harness used
  type: SessionTypeId;
  url?: string;              // link to the AI chat
  kind?: 'plan';             // older sessions only: a planning chat on a saga, epic or feature
  attached?: true;           // the owner pasted the chat's link; no AI has called start_session for it yet
  startedAt: IsoDateTime;
  endedAt?: IsoDateTime;
}

export interface Comment {
  id: string;
  author: Author;
  at: IsoDateTime;
  body: string;
}

export interface Item {
  id: ItemId;
  level: Level;
  title: string;             // short: two or three words, shown in every overview
  color?: string;            // epics: their colour in the timeline

  // Place in the tree
  parentId: ItemId | null;   // null for sagas, or epics without a saga
  position: number;          // place among its siblings
  childOrder: 'ordered' | 'unordered'; // ordered: each child waits for the one before it
  moreToCome?: boolean;      // more children are expected later; shown as a placeholder child, never done

  // Work state
  status: Status;
  dependsOn: ItemId[];       // any item, at any level, in any epic, must be done first
  harness?: HarnessId;       // usually set on an epic or feature; inherited below
  harnessSettings?: Partial<Record<HarnessId, { context?: string; destination?: string }>>;
                             // any level, optional: extra context and destination for one harness
  sessionType?: SessionTypeId; // on tasks: which kind of session it needs
  labels: string[];          // e.g. a community: 'Otto', 'Aldous'

  // Time
  estimate?: Sessions;       // allowed on any level
  planned: DateRange;        // planned.start is required on epics
  actual: DateRange;         // set when moved to in progress / done, or from session timestamps

  // Text
  description: string;       // the expected outcome: what to make, why, and where it goes
  context?: string;          // instructions inherited by everything below, like a system prompt
  outcome?: string;          // the actual outcome: what actually happened; the AI asks Simon before marking done

  links: Link[];             // where the work lives: artifacts, Drive, art folder, kindred-paths cards
  sessions: Session[];
  comments: Comment[];

  updatedAt: IsoDateTime;
  updatedBy: Author;         // shows which harness made a change
  version: number;           // goes up by one on every write; used to stop two writers overwriting each other
}

/**
 * A deletion that can still be undone. Deleting an item moves it and everything under it here;
 * it can be restored as a whole for 48 hours, after which DynamoDB removes it (TTL on expiresAt).
 */
export interface DeletedEntry {
  id: string;                // 'd-xxxxxx'
  rootId: ItemId;            // the item that was deleted
  rootTitle: string;
  rootLevel: Level;
  parentId: ItemId | null;   // restore puts it back here; the parent must still exist
  itemCount: number;         // the item plus everything under it
  deletedAt: IsoDateTime;
  deletedBy: Author;
  expiresAt: IsoDateTime;    // deletedAt + 48 hours
  /** Dependencies other items had on the deleted ones; put back on restore. */
  dependenciesRemoved: { itemId: ItemId; dependsOnId: ItemId }[];
}

/** Expected sessions in one week. Types not listed use Tracker.defaultCapacity. */
export interface WeekCapacity {
  week: IsoDate;             // the Monday of the week
  sessions: Sessions;
  note?: string;
}

/** A harness is an AI app, such as Claude or Codex. Items name the harness their work happens in. */
export interface Harness {
  id: HarnessId;
  name: string;
  createdAt: IsoDate;
  context?: string;          // default instructions for every session in this harness
  destination?: string;      // where new sessions open by default, in words
  project?: string;          // Claude: the id of the project to open; Codex: the absolute path of the folder
  preset?: string;           // which app it is: claude or codex (see appOf in links.ts); older ones may differ
  keys: HarnessKey[];        // at most one active key per person
}

/** A key lets a harness sign in for one person. Only the last characters are kept here. */
export interface HarnessKey {
  id: string;                // 'k-…'
  user?: string;             // email of the person; absent: a shared key
  keyHint: string;           // last four characters of the key
  createdAt: IsoDate;
  lastSeen?: IsoDateTime;
  revokedAt?: IsoDateTime;
}

/**
 * A guide teaches an agent how to work with the tracker. Guides work like skills:
 * the session brief lists each guide's name and description, and the agent reads
 * a full guide only when it needs it.
 */
export interface Guide {
  id: string;                // 'finish'
  name: string;              // 'Finish a session'
  description: string;       // one line: when to read it
  body: string;              // the full guide, in markdown
}

/**
 * The framework: ships with the tracker software and is the same for every tracker
 * (KMR, or any other project). It holds the opinionated way of working: the guides,
 * the session workflow and the MCP tools. A tracker never changes it; everything
 * project-specific lives in the Tracker's data instead.
 */
export interface Framework {
  version: string;
  guides: Guide[];
}

/**
 * MCP tools, in two groups. Guide tools teach; data tools read and change the tracker.
 *   Guides:   list_guides(), read_guide(id)
 *   Sessions: start_session(itemId, sessionType) -> brief + sessionId (any level; marks a todo feature, task or subtask in progress)
 *             link_session(sessionId, url)  -- link back to the chat
 *             end_session(sessionId)
 *   Items:    get_item(id), find_items(query), list_ready(sessionType?)
 *             create_item(parentId, level, fields), update_item(id, fields)
 *             add_dependency(itemId, dependsOnId), remove_dependency(itemId, dependsOnId)
 *             add_comment(itemId, body)
 */

/** One tracker: one project, such as KMR. */
/** A harness as stored, without its keys. */
export interface HarnessRecord extends Omit<Harness, 'keys'> {
  trackerId: string;
}
/** A key as stored: the key itself is never stored, only its SHA-256 hash. */
export interface HarnessKeyRecord extends HarnessKey {
  trackerId: string;
  harnessId: HarnessId;
  keyHash: string;
}
/** A harness record from before keys were per person: one key on the harness itself. */
export interface LegacyHarnessRecord extends HarnessRecord {
  keyHash: string;
  keyHint: string;
  owner?: string;
  lastSeen?: IsoDateTime;
  revokedAt?: IsoDateTime;
}

/** A named moment on the timeline, such as a release or a holiday. */
export interface TimelineLine {
  id: string;
  date: IsoDate;
  name: string;
  emoji?: string;
  note?: string;             // shown on hover
}

/** Tracker settings as stored, without its items, weeks and harnesses. */
export type TrackerSettings = Omit<Tracker, 'weeks' | 'harnesses' | 'items'>;

export interface Tracker {
  id: string;                // 'kmr'
  name: string;              // 'KMR Tracker'
  icon?: string;             // an emoji shown before the name; the green dot when not set
  description: string;       // what the project is, in one or two lines
  context?: string;          // how the owner wants to work in this project, in every harness
  owner: string;             // single user for now
  nicknames?: Record<string, string>; // email -> name shown in the app, e.g. { "mail@x.nl": "Simon" }
  lines?: TimelineLine[];    // named moments drawn on the timeline
  setup?: 'pending';         // a new tracker: the first visitor gives it a title and its first moments
  sessionTypes: SessionType[];
  defaultCapacity: Sessions; // e.g. { car: 6, desk: 2 } per week
  weeks: WeekCapacity[];
  harnesses: Harness[];
  items: Item[];
}

/**
 * Session brief: what start_session returns, always in this order. Each part has one source.
 *
 * 1. Intro                      framework  what the tracker is, this session's id and type
 * 2. Start here                 framework  link the chat, plan or do, which guide to read, what is missing
 * 3. Guides                     framework  name + description of every guide
 * 4. This tracker               tracker    Tracker.description and Tracker.context
 * 5. Harness                    harness    Harness.context, plus harnessSettings[harness].context on the way down
 * 6. Session type               tracker    SessionType.style of the type chosen at Start
 * 7. Parents, top down          items      description and context of each saga, epic, feature;
 *                                          under the direct parent: every sibling, its status, and outcomes of done ones
 * 8. Read first                 items      the links of every parent and of the item itself
 * 9. The item                   items      title, status, earlier sessions, description (expected outcome), context,
 *                                          actual outcome so far, subtasks
 *
 * Context adds up from top to bottom. A destination is taken from the nearest level that sets
 * one (item, then parents), else Harness.destination.
 */

/** Worked out by the tool, never stored. */
export interface Derived {
  ready: boolean;            // todo, and nothing it waits on is open
  blockedBy: { id: ItemId; reason: 'depends on' | 'parent depends on' | 'comes after' }[];
  effectiveHarness?: HarnessId;      // own, or the nearest ancestor's
  childEstimate?: Sessions;          // sum of the children's estimates
  estimateWarning: boolean;          // children add up to more than this item's estimate
  forecast?: DateRange;              // from estimates, dependencies and weekly capacity
  runsPastPlannedEnd: boolean;       // work sticks out past this item's planned end
  inheritedContext: { from: ItemId; text: string }[]; // root first, then down to the parent
  startPrompt: string;               // short prompt Start sends; the MCP server adds the brief
  destination?: string;              // where Start opens the session
}
