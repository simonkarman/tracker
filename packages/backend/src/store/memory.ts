import type { DeletedEntry, HarnessRecord, Item, Tracker, TrackerSettings, WeekCapacity } from '@tracker/core';
import { NotFound, VersionConflict, publicHarness, type Store } from './store.ts';

/** In-memory store with the same rules as DynamoStore, for tests and local runs. */
export class MemoryStore implements Store {
  settings = new Map<string, TrackerSettings>();
  items = new Map<string, Map<string, Item>>();
  weeks = new Map<string, Map<string, WeekCapacity>>();
  harnesses = new Map<string, HarnessRecord>(); // key: trackerId/harnessId
  deleted = new Map<string, { entry: DeletedEntry; items: Item[] }>(); // key: trackerId/deletionId

  async loadTracker(trackerId: string): Promise<Tracker> {
    const s = this.settings.get(trackerId);
    if (!s) throw new NotFound(`Tracker ${trackerId} not found.`);
    return structuredClone({
      ...s,
      weeks: [...(this.weeks.get(trackerId)?.values() ?? [])],
      harnesses: (await this.listHarnesses(trackerId)).map(publicHarness),
      items: [...(this.items.get(trackerId)?.values() ?? [])],
    });
  }
  async putSettings(settings: TrackerSettings) { this.settings.set(settings.id, structuredClone(settings)); }
  async putItem(trackerId: string, item: Item, expectedVersion: number | undefined) {
    const m = this.items.get(trackerId) ?? new Map<string, Item>();
    this.items.set(trackerId, m);
    const cur = m.get(item.id);
    if (expectedVersion === undefined ? !!cur : cur?.version !== expectedVersion) throw new VersionConflict(item.id, cur?.version);
    m.set(item.id, structuredClone(item));
  }
  async deleteItem(trackerId: string, itemId: string, expectedVersion: number | undefined) {
    const m = this.items.get(trackerId);
    const cur = m?.get(itemId);
    if (!cur || (expectedVersion !== undefined && cur.version !== expectedVersion)) throw new VersionConflict(itemId, cur?.version);
    m!.delete(itemId);
  }
  async putDeleted(trackerId: string, entry: DeletedEntry, items: Item[]) { this.deleted.set(`${trackerId}/${entry.id}`, structuredClone({ entry, items })); }
  async listDeleted(trackerId: string) {
    const now = new Date().toISOString();
    return [...this.deleted.entries()].filter(([k, d]) => k.startsWith(`${trackerId}/`) && d.entry.expiresAt > now)
      .map(([, d]) => structuredClone(d.entry)).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }
  async getDeleted(trackerId: string, deletionId: string) { const d = this.deleted.get(`${trackerId}/${deletionId}`); return d && structuredClone(d); }
  async removeDeleted(trackerId: string, deletionId: string) { this.deleted.delete(`${trackerId}/${deletionId}`); }
  async putWeek(trackerId: string, week: WeekCapacity) {
    const m = this.weeks.get(trackerId) ?? new Map<string, WeekCapacity>();
    m.set(week.week, structuredClone(week));
    this.weeks.set(trackerId, m);
  }
  async listHarnesses(trackerId: string) { return [...this.harnesses.values()].filter((h) => h.trackerId === trackerId).map((h) => structuredClone(h)); }
  async putHarness(h: HarnessRecord) { this.harnesses.set(`${h.trackerId}/${h.id}`, structuredClone(h)); }
  async findHarnessByKeyHash(keyHash: string) { return [...this.harnesses.values()].find((h) => h.keyHash === keyHash); }
  async touchHarness(trackerId: string, harnessId: string, at: string) {
    const h = this.harnesses.get(`${trackerId}/${harnessId}`);
    if (h) h.lastSeen = at;
  }
}
