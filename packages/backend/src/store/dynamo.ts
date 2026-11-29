import { DynamoDBClient, ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { HarnessRecord, Item, Tracker, TrackerSettings, WeekCapacity } from '@tracker/core';
import { NotFound, VersionConflict, publicHarness, type Store } from './store.ts';

/**
 * Single-table layout (table "tracker-data"):
 *   pk = TRACKER#<trackerId>
 *   sk = SETTINGS | ITEM#<itemId> | WEEK#<yyyy-mm-dd> | HARNESS#<harnessId>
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
