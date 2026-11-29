import type { DeletedEntry, HarnessRecord, Item, Tracker, TrackerSettings, WeekCapacity } from '@tracker/core';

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
  /** Deletes an item. expectedVersion undefined means "whatever version it is at". */
  deleteItem(trackerId: string, itemId: string, expectedVersion: number | undefined): Promise<void>;
  /** Keeps a copy of deleted items for 48 hours. Written before the items themselves are deleted. */
  putDeleted(trackerId: string, entry: DeletedEntry, items: Item[]): Promise<void>;
  /** Entries that have not expired yet, newest first. */
  listDeleted(trackerId: string): Promise<DeletedEntry[]>;
  getDeleted(trackerId: string, deletionId: string): Promise<{ entry: DeletedEntry; items: Item[] } | undefined>;
  removeDeleted(trackerId: string, deletionId: string): Promise<void>;
  putWeek(trackerId: string, week: WeekCapacity): Promise<void>;
  listHarnesses(trackerId: string): Promise<HarnessRecord[]>;
  putHarness(harness: HarnessRecord): Promise<void>;
  findHarnessByKeyHash(keyHash: string): Promise<HarnessRecord | undefined>;
  touchHarness(trackerId: string, harnessId: string, at: string): Promise<void>;
}

export const publicHarness = ({ keyHash: _k, trackerId: _t, ...h }: HarnessRecord) => h;
