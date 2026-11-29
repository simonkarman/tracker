import { gzipSync } from 'node:zlib';
import { DynamoDBClient, ScanCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

/**
 * Nightly backup: the whole table as one gzipped JSON file in S3,
 *   s3://<BACKUP_BUCKET>/tracker-data/<yyyy-mm-dd>.json.gz
 * Items are kept in DynamoDB's own JSON format, so a restore can write them back as they are
 * (see src/scripts/restore.ts).
 */
export interface BackupFile {
  table: string;
  exportedAt: string;
  count: number;
  items: Record<string, AttributeValue>[];
}

const dynamo = new DynamoDBClient({});
const s3 = new S3Client({});

export async function scanAll(table: string, client = dynamo) {
  const items: Record<string, AttributeValue>[] = [];
  let start: Record<string, AttributeValue> | undefined;
  do {
    const r = await client.send(new ScanCommand({ TableName: table, ExclusiveStartKey: start, ConsistentRead: true }));
    items.push(...(r.Items ?? []));
    start = r.LastEvaluatedKey;
  } while (start);
  return items;
}

export const handler = async () => {
  const table = process.env.TABLE_NAME, bucket = process.env.BACKUP_BUCKET;
  if (!table || !bucket) throw new Error('TABLE_NAME and BACKUP_BUCKET must be set');
  const exportedAt = new Date().toISOString();
  const items = await scanAll(table);
  const file: BackupFile = { table, exportedAt, count: items.length, items };
  const key = `tracker-data/${exportedAt.slice(0, 10)}.json.gz`;
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: gzipSync(JSON.stringify(file)),
    ContentType: 'application/json', ContentEncoding: 'gzip',
  }));
  console.log(JSON.stringify({ backup: `s3://${bucket}/${key}`, count: items.length }));
  return { key, count: items.length };
};
