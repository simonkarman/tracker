/**
 * Creates the KMR tracker's settings and its three harnesses, and prints each new key once.
 * Safe to run again: existing settings are kept and existing harnesses are skipped
 * (pass --rotate <harnessId> to give one a new key).
 *
 * Only for KMR: a new deployment needs no seed, as the first person to sign in gets a tracker with starter settings.
 *
 *   AWS_PROFILE=... AWS_REGION=eu-west-1 npm run seed
 */
import type { HarnessRecord, TrackerSettings } from '@tracker/core';
import { newKey } from '../keys.ts';
import { DynamoStore } from '../store/dynamo.ts';
import { NotFound } from '../store/store.ts';

const TRACKER_ID = 'kmr';
const store = new DynamoStore(process.env.TABLE_NAME ?? 'tracker-data');
const rotate = process.argv.includes('--rotate') ? process.argv[process.argv.indexOf('--rotate') + 1] : undefined;

const settings: TrackerSettings = {
  id: TRACKER_ID,
  name: 'KMR Tracker',
  owner: 'simon',
  description: 'Kimora (KMR) is Simon’s 269-card custom Magic: The Gathering cube for 4 players, with 10 two-colour archetypes.',
  context: 'Simon is the director and makes every decision. Don’t give lists or suggestions unless he asks; ask open questions and write down what he says. Options only when asked, then two or three. Check unclear wording with one short question. Before editing any doc or the tracker, say exactly what you will write and wait for his go.',
  sessionTypes: [
    { id: 'car', name: 'Car', minutes: 25, icon: 'car', note: 'Voice only', style: 'Voice, about 25 minutes. Ask one short question at a time and wait until Simon has finished talking. No tables, lists or code blocks; never read out ids or links.' },
    { id: 'desk', name: 'Desk', minutes: 120, icon: 'desk', note: 'At the computer', style: 'Text, about two hours. Put open questions together in one numbered list that Simon can answer at once. Tables and code blocks are fine.' },
  ],
  defaultCapacity: { car: 6, desk: 2 },
};

const harnesses: Omit<HarnessRecord, 'createdAt'>[] = [
  { trackerId: TRACKER_ID, id: 'claude', name: 'Claude', launch: { kind: 'url', template: 'https://claude.ai/new?q={prompt}' },
    destination: 'Claude project "KMR - Kimora Cube Design"', context: 'KMR docs are Claude Docs in this project. Read and edit them with the Claude Docs tools.' },
  { trackerId: TRACKER_ID, id: 'claude-code', name: 'Claude Code', launch: { kind: 'command', template: 'claude "{prompt}"' },
    context: 'Cards live in kindred-paths. Create, update and render them with its MCP server.' },
  { trackerId: TRACKER_ID, id: 'codex', name: 'Codex', launch: { kind: 'command', template: 'codex "{prompt}"' },
    destination: 'Folder: KMR - Kimora Cube Design - Magic_ The Gathering/art/', context: 'Save results in the art folder and link them in the outcome.' },
];

async function main() {
  try {
    await store.loadTracker(TRACKER_ID);
    console.log(`Tracker ${TRACKER_ID} exists; settings kept.`);
  } catch (e) {
    if (!(e instanceof NotFound)) throw e;
    await store.putSettings(settings);
    console.log(`Created tracker ${TRACKER_ID}.`);
  }
  const existing = await store.listHarnesses(TRACKER_ID);
  for (const h of harnesses) {
    const cur = existing.find((x) => x.id === h.id);
    if (cur && rotate !== h.id) { console.log(`Harness ${h.id} exists; skipped.`); continue; }
    const k = newKey();
    const today = new Date().toISOString().slice(0, 10);
    if (!cur) await store.putHarness({ ...h, createdAt: today });
    // A shared key; give people their own keys in the web app under Access.
    await store.putKey({ trackerId: TRACKER_ID, harnessId: h.id, id: `k-seed-${Date.now().toString(36)}`, keyHash: k.keyHash, keyHint: k.keyHint, createdAt: today });
    console.log(`${cur ? 'New key for' : 'Created'} harness ${h.id}. Key (shown once): ${k.key}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
