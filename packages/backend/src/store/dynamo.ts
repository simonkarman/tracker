import { DynamoDBClient, ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DeletedEntry, HarnessRecord, Item, Tracker, TrackerSettings, WeekCapacity } from '@tracker/core';
import { NotFound, VersionConflict, publicHarness, type Store } from './store.ts';

/**
 * Single-table layout (table "tracker-data"):
 *   pk = TRACKER#<trackerId>
 *   sk = SETTINGS | ITEM#<itemId> | WEEK#<yyyy-mm-dd> | HARNESS#<harnessId>
 *        | DELETED#<deletionId> (entry) | DELETED#<deletionId>#ITEM#<itemId> (copies of deleted items)
 *   expiresAt = epoch seconds; deleted records only. DynamoDB's TTL removes them after 48 hours.
 *   data = the record itself; version = item version (items only)
 *   gsi1pk = KEY#<sha256 of the harness key>, gsi1sk = HARNESS (harnesses only; index "tracker-key-index")
 */
export class DynamoStore implements Store {
  private readonly doc: DynamoDBDocumentClient;
  constructor(private readonly table: string, client = new DynamoDBClient({})) {
    this.doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }
  static fromEnv() {
    const table = process.env.TABLE_NAME;
    if (!table) throw new Error('TABLE_NAME is not set');
    return new DynamoStore(table);
  }

  async loadTracker(trackerId: string): Promise<Tracker> {
    const rows: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.doc.send(new QueryCommand({
        TableName: this.table, KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `TRACKER#${trackerId}` }, ExclusiveStartKey: start,
      }));
      rows.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    const settings = rows.find((r) => r.sk === 'SETTINGS')?.data as TrackerSettings | undefined;
    if (!settings) throw new NotFound(`Tracker ${trackerId} not found.`);
    const of = <T>(prefix: string) => rows.filter((r) => String(r.sk).startsWith(prefix)).map((r) => r.data as T);
    return {
      ...settings,
      weeks: of<WeekCapacity>('WEEK#'),
      harnesses: of<HarnessRecord>('HARNESS#').map(publicHarness),
      items: of<Item>('ITEM#'),
    };
  }

  async putSettings(settings: TrackerSettings) {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { pk: `TRACKER#${settings.id}`, sk: 'SETTINGS', data: settings } }));
  }

  async putItem(trackerId: string, item: Item, expectedVersion: number | undefined) {
    try {
      await this.doc.send(new PutCommand({
        TableName: this.table,
        Item: { pk: `TRACKER#${trackerId}`, sk: `ITEM#${item.id}`, version: item.version, data: item },
        ...(expectedVersion === undefined
          ? { ConditionExpression: 'attribute_not_exists(pk)' }
          : { ConditionExpression: 'version = :v', ExpressionAttributeValues: { ':v': expectedVersion } }),
      }));
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException) {
        const cur = await this.doc.send(new GetCommand({ TableName: this.table, Key: { pk: `TRACKER#${trackerId}`, sk: `ITEM#${item.id}` } }));
        throw new VersionConflict(item.id, cur.Item?.version as number | undefined);
      }
      throw e;
    }
  }

  async deleteItem(trackerId: string, itemId: string, expectedVersion: number | undefined) {
    const Key = { pk: `TRACKER#${trackerId}`, sk: `ITEM#${itemId}` };
    try {
      await this.doc.send(new DeleteCommand({
        TableName: this.table, Key,
        ...(expectedVersion === undefined
          ? { ConditionExpression: 'attribute_exists(pk)' }
          : { ConditionExpression: 'version = :v', ExpressionAttributeValues: { ':v': expectedVersion } }),
      }));
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException) {
        const cur = await this.doc.send(new GetCommand({ TableName: this.table, Key }));
        throw new VersionConflict(itemId, cur.Item?.version as number | undefined);
      }
      throw e;
    }
  }

  private async batchPut(items: Record<string, unknown>[]) {
    for (let i = 0; i < items.length; i += 25) {
      let pending = items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } }));
      for (let attempt = 0; pending.length; attempt++) {
        if (attempt > 8) throw new Error('DynamoDB kept items unprocessed.');
        const r = await this.doc.send(new BatchWriteCommand({ RequestItems: { [this.table]: pending } }));
        pending = (r.UnprocessedItems?.[this.table] ?? []) as typeof pending;
        if (pending.length) await new Promise((ok) => setTimeout(ok, 50 * 2 ** attempt));
      }
    }
  }

  async putDeleted(trackerId: string, entry: DeletedEntry, items: Item[]) {
    const pk = `TRACKER#${trackerId}`, expiresAt = Math.floor(Date.parse(entry.expiresAt) / 1000);
    // Item copies first, entry last: an entry is only listed once all its items are safe.
    await this.batchPut(items.map((data) => ({ pk, sk: `DELETED#${entry.id}#ITEM#${data.id}`, expiresAt, data })));
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { pk, sk: `DELETED#${entry.id}`, expiresAt, data: entry } }));
  }

  private async queryPrefix(trackerId: string, prefix: string) {
    const rows: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.doc.send(new QueryCommand({
        TableName: this.table, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': `TRACKER#${trackerId}`, ':p': prefix }, ExclusiveStartKey: start,
      }));
      rows.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    return rows;
  }

  async listDeleted(trackerId: string) {
    const now = new Date().toISOString();
    return (await this.queryPrefix(trackerId, 'DELETED#'))
      .filter((r) => !String(r.sk).includes('#ITEM#'))
      .map((r) => r.data as DeletedEntry)
      .filter((e) => e.expiresAt > now) // TTL removal can lag; hide expired entries straight away
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  async getDeleted(trackerId: string, deletionId: string) {
    const rows = await this.queryPrefix(trackerId, `DELETED#${deletionId}`);
    const entry = rows.find((r) => r.sk === `DELETED#${deletionId}`)?.data as DeletedEntry | undefined;
    if (!entry) return undefined;
    return { entry, items: rows.filter((r) => String(r.sk).startsWith(`DELETED#${deletionId}#ITEM#`)).map((r) => r.data as Item) };
  }

  async removeDeleted(trackerId: string, deletionId: string) {
    const rows = await this.queryPrefix(trackerId, `DELETED#${deletionId}`);
    // Entry first, so a half-removed deletion is never listed.
    const order = [...rows].sort((a) => (a.sk === `DELETED#${deletionId}` ? -1 : 1));
    for (const r of order) await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { pk: r.pk, sk: r.sk } }));
  }

  async putWeek(trackerId: string, week: WeekCapacity) {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { pk: `TRACKER#${trackerId}`, sk: `WEEK#${week.week}`, data: week } }));
  }

  async listHarnesses(trackerId: string) {
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :h)',
      ExpressionAttributeValues: { ':pk': `TRACKER#${trackerId}`, ':h': 'HARNESS#' },
    }));
    return (r.Items ?? []).map((i) => i.data as HarnessRecord);
  }

  async putHarness(h: HarnessRecord) {
    await this.doc.send(new PutCommand({
      TableName: this.table,
      Item: { pk: `TRACKER#${h.trackerId}`, sk: `HARNESS#${h.id}`, gsi1pk: `KEY#${h.keyHash}`, gsi1sk: 'HARNESS', data: h },
    }));
  }

  async findHarnessByKeyHash(keyHash: string) {
    const r = await this.doc.send(new QueryCommand({
      TableName: this.table, IndexName: 'tracker-key-index', KeyConditionExpression: 'gsi1pk = :k',
      ExpressionAttributeValues: { ':k': `KEY#${keyHash}` }, Limit: 1,
    }));
    return r.Items?.[0]?.data as HarnessRecord | undefined;
  }

  async touchHarness(trackerId: string, harnessId: string, at: string) {
    await this.doc.send(new UpdateCommand({
      TableName: this.table, Key: { pk: `TRACKER#${trackerId}`, sk: `HARNESS#${harnessId}` },
      UpdateExpression: 'SET #d.lastSeen = :at', ExpressionAttributeNames: { '#d': 'data' }, ExpressionAttributeValues: { ':at': at },
    }));
  }
}
