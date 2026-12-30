import type { DeletedEntry, Harness, HarnessKeyRecord, HarnessRecord, Item, LegacyHarnessRecord, Tracker, TrackerSettings, WeekCapacity } from '@tracker/core';

export class VersionConflict extends Error {
  constructor(readonly itemId: string, readonly currentVersion: number | undefined) {
    super(currentVersion === undefined
      ? `Item ${itemId} already exists or was removed.`
      : `Version conflict on ${itemId}: it is now at version ${currentVersion}. Read it again and redo the change.`);
  }
}
export class NotFound extends Error {}

/** Everything the backend needs from storage. DynamoStore in AWS, MemoryStore in tests. */
export interface Store {
  /** Settings, weeks, harnesses (without key hashes) and all items of one tracker. */
  loadTracker(trackerId: string): Promise<Tracker>;
  putSettings(settings: TrackerSettings): Promise<void>;
  /** Writes an item. expectedVersion undefined means "must not exist yet". */
  putItem(trackerId: string, item: Item, expectedVersion: number | undefined): Promise<void>;
  /** Writes up to 100 existing items, all or nothing. Each must still be at the version before its own. */
  putItems(trackerId: string, items: Item[]): Promise<void>;
  /** Deletes an item. expectedVersion undefined means "whatever version it is at". */
  deleteItem(trackerId: string, itemId: string, expectedVersion: number | undefined): Promise<void>;
  /** Keeps a copy of deleted items for 48 hours. Written before the items themselves are deleted. */
  putDeleted(trackerId: string, entry: DeletedEntry, items: Item[]): Promise<void>;
  /** Entries that have not expired yet, newest first. */
  listDeleted(trackerId: string): Promise<DeletedEntry[]>;
  getDeleted(trackerId: string, deletionId: string): Promise<{ entry: DeletedEntry; items: Item[] } | undefined>;
  removeDeleted(trackerId: string, deletionId: string): Promise<void>;
  putWeek(trackerId: string, week: WeekCapacity): Promise<void>;
  /** Harness records; older ones may still carry a key of their own (see migrateHarnesses). */
  listHarnesses(trackerId: string): Promise<(HarnessRecord | LegacyHarnessRecord)[]>;
  putHarness(harness: HarnessRecord): Promise<void>;
  deleteHarness(trackerId: string, harnessId: string): Promise<void>;
  listKeys(trackerId: string): Promise<HarnessKeyRecord[]>;
  putKey(key: HarnessKeyRecord): Promise<void>;
  deleteKey(trackerId: string, harnessId: string, keyId: string): Promise<void>;
  /** The key with this hash. An older harness record with this key is returned as a key too. */
  findKeyByHash(keyHash: string): Promise<HarnessKeyRecord | undefined>;
  touchKey(key: HarnessKeyRecord, at: string): Promise<void>;
  /** Every stored record of one tracker, as table rows (for backups and restores). */
  listRows(trackerId: string): Promise<Row[]>;
  putRows(rows: Row[]): Promise<void>;
  deleteRows(keys: { pk: string; sk: string }[]): Promise<void>;
}

/** One record as it sits in the table: pk TRACKER#<id>, sk like ITEM#<id>, data the record. */
export interface Row { pk: string; sk: string; data: unknown; version?: number; expiresAt?: number; gsi1pk?: string; gsi1sk?: string }

export const isLegacy = (h: HarnessRecord | LegacyHarnessRecord): h is LegacyHarnessRecord => typeof (h as LegacyHarnessRecord).keyHash === 'string';
/** The key that an older harness record holds, seen as a key of that harness. */
export const legacyKey = (h: LegacyHarnessRecord): HarnessKeyRecord => ({
  trackerId: h.trackerId, harnessId: h.id, id: `k-${h.id}`, keyHash: h.keyHash, keyHint: h.keyHint, createdAt: h.createdAt,
  ...(h.owner ? { user: h.owner } : {}), ...(h.lastSeen ? { lastSeen: h.lastSeen } : {}), ...(h.revokedAt ? { revokedAt: h.revokedAt } : {}),
});
/** A harness without its key fields. */
export const harnessOnly = (h: HarnessRecord | LegacyHarnessRecord): HarnessRecord => {
  // `launch` held a start link or command until the app's own links took over (links.ts in core).
  const { keyHash: _h, keyHint: _k, owner: _o, lastSeen: _l, revokedAt: _r, launch: _s, ...rest } = h as LegacyHarnessRecord & { launch?: unknown };
  return rest;
};
/** Harnesses with their keys, as the web app and the brief see them: no hashes. */
export function publicHarnesses(hs: (HarnessRecord | LegacyHarnessRecord)[], keys: HarnessKeyRecord[]): Harness[] {
  const all = [...keys, ...hs.filter(isLegacy).map(legacyKey)];
  return hs.map((h) => {
    const { trackerId: _t, ...app } = harnessOnly(h);
    return { ...app, keys: all.filter((k) => k.harnessId === h.id).map(({ keyHash: _k, trackerId: _tt, harnessId: _h, ...k }) => k) };
  });
}
