import type { Item, TrackerSettings } from '@tracker/core';
import { NotFound, harnessOnly, isLegacy, legacyKey, type Store } from './store/store.ts';

/**
 * Harnesses used to hold one key each, with an owner. Now a harness is the app (Claude, Codex)
 * and holds a key per person. This moves every older key onto its harness, and merges older
 * harnesses of the same app (same preset, or else the same name) into one, e.g. "Claude" and
 * "Claude" for Lisa become one Claude harness with a key for Simon and one for Lisa.
 * Items that named a merged harness are pointed at the one that stays. Safe to run again.
 */
export async function migrateHarnesses(store: Store, trackerId: string): Promise<boolean> {
  const all = await store.listHarnesses(trackerId);
  const legacy = all.filter(isLegacy);
  if (!legacy.length) return false;

  const app = (h: { preset?: string; name: string }) => h.preset ?? h.name.trim().toLowerCase();
  const target = new Map<string, string>();
  for (const h of all.filter((x) => !isLegacy(x))) if (!target.has(app(h))) target.set(app(h), h.id);
  // Among older harnesses of one app, the one with the shortest id stays ("claude" over "claude-lisa").
  for (const h of [...legacy].sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id))) {
    if (!target.has(app(h))) target.set(app(h), h.id);
  }

  const moved = new Map<string, { to: string; user?: string }>();
  // Keys first, so a key is never without a record that finds it. Their ids are fixed, so a rerun rewrites the same ones.
  for (const h of legacy) {
    const to = target.get(app(h))!;
    await store.putKey({ ...legacyKey(h), harnessId: to });
    if (to !== h.id) moved.set(h.id, { to, user: h.owner });
  }
  if (moved.size) {
    const t = await store.loadTracker(trackerId);
    const who = (a: string) => { const m = moved.get(a); return m ? (m.user ? `${m.to}:${m.user}` : m.to) : a; };
    for (const it of t.items) {
      const next: Item = structuredClone(it);
      let changed = false;
      const set = <K extends keyof Item>(k: K, v: Item[K]) => { if (next[k] !== v) { next[k] = v; changed = true; } };
      if (next.harness && moved.has(next.harness)) set('harness', moved.get(next.harness)!.to);
      if (next.harnessSettings) {
        for (const [k, v] of Object.entries(next.harnessSettings)) {
          if (moved.has(k)) { const to = moved.get(k)!.to; next.harnessSettings[to] ??= v; delete next.harnessSettings[k]; changed = true; }
        }
      }
      for (const s of next.sessions) if (moved.has(s.harness)) { const m = moved.get(s.harness)!; s.harness = m.to; if (m.user) s.user = m.user; changed = true; }
      for (const c of next.comments) if (moved.has(c.author)) { c.author = who(c.author); changed = true; }
      if (moved.has(next.updatedBy)) set('updatedBy', who(next.updatedBy));
      if (changed) { next.version = it.version + 1; await store.putItem(trackerId, next, it.version); }
    }
  }
  // Harness records last: until here a rerun still knows which harnesses were merged.
  for (const h of legacy) {
    if (moved.has(h.id)) await store.deleteHarness(trackerId, h.id);
    else await store.putHarness(harnessOnly(h));
  }
  return true;
}

/** The settings a new deployment starts with; the title and the rest can be changed in the web app. */
export const starterSettings = (trackerId: string, owner: string): TrackerSettings => ({
  id: trackerId,
  name: 'Tracker',
  owner,
  setup: 'pending',
  description: '',
  sessionTypes: [{ id: 'desk', name: 'Desk', minutes: 120, icon: 'desk', note: 'At the computer', style: 'Text, about two hours.' }],
  defaultCapacity: { desk: 2 },
});

/** A new deployment has no tracker yet: the first person to sign in gets one with starter settings. */
export async function ensureTracker(store: Store, trackerId: string, owner: string) {
  try { await store.loadTracker(trackerId); return false; }
  catch (e) { if (!(e instanceof NotFound)) throw e; }
  await store.putSettings(starterSettings(trackerId, owner));
  return true;
}

const done = new WeakMap<Store, Set<string>>();
/** Creates the tracker if needed and runs the migration, once per store and tracker, so once per Lambda container. */
export async function ensureMigrated(store: Store, trackerId: string, owner?: string) {
  const set = done.get(store) ?? new Set<string>();
  if (set.has(trackerId)) return;
  if (owner) await ensureTracker(store, trackerId, owner);
  await migrateHarnesses(store, trackerId);
  set.add(trackerId);
  done.set(store, set);
}
