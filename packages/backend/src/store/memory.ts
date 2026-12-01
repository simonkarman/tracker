import type { DeletedEntry, HarnessKeyRecord, HarnessRecord, Item, LegacyHarnessRecord, Tracker, TrackerSettings, WeekCapacity } from '@tracker/core';
import { NotFound, VersionConflict, isLegacy, legacyKey, publicHarnesses, type Store } from './store.ts';

/** In-memory store with the same rules as DynamoStore, for tests and local runs. */
export class MemoryStore implements Store {
  settings = new Map<string, TrackerSettings>();
  items = new Map<string, Map<string, Item>>();
  weeks = new Map<string, Map<string, WeekCapacity>>();
  harnesses = new Map<string, HarnessRecord | LegacyHarnessRecord>(); // key: trackerId/harnessId
  keys = new Map<string, HarnessKeyRecord>(); // key: trackerId/harnessId/keyId
  deleted = new Map<string, { entry: DeletedEntry; items: Item[] }>(); // key: trackerId/deletionId

  async loadTracker(trackerId: string): Promise<Tracker> {
    const s = this.settings.get(trackerId);
    if (!s) throw new NotFound(`Tracker ${trackerId} not found.`);
    return structuredClone({
      ...s,
      weeks: [...(this.weeks.get(trackerId)?.values() ?? [])],
      harnesses: publicHarnesses(await this.listHarnesses(trackerId), await this.listKeys(trackerId)),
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
  async deleteHarness(trackerId: string, harnessId: string) { this.harnesses.delete(`${trackerId}/${harnessId}`); }
  async listKeys(trackerId: string) { return [...this.keys.values()].filter((k) => k.trackerId === trackerId).map((k) => structuredClone(k)); }
  async putKey(k: HarnessKeyRecord) { this.keys.set(`${k.trackerId}/${k.harnessId}/${k.id}`, structuredClone(k)); }
  async deleteKey(trackerId: string, harnessId: string, keyId: string) { this.keys.delete(`${trackerId}/${harnessId}/${keyId}`); }
  async findKeyByHash(keyHash: string) {
    const k = [...this.keys.values()].find((x) => x.keyHash === keyHash);
    if (k) return structuredClone(k);
    const h = [...this.harnesses.values()].find((x) => isLegacy(x) && x.keyHash === keyHash);
    return h && isLegacy(h) ? legacyKey(h) : undefined;
  }
  async touchKey(key: HarnessKeyRecord, at: string) {
    const k = this.keys.get(`${key.trackerId}/${key.harnessId}/${key.id}`);
    if (k) { k.lastSeen = at; return; }
    const h = this.harnesses.get(`${key.trackerId}/${key.harnessId}`);
    if (h && isLegacy(h)) h.lastSeen = at;
  }
}
