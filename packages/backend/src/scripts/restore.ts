/**
 * Restores a nightly backup into a DynamoDB table. Items with the same keys are overwritten;
 * items that are not in the backup are left alone.
 *
 *   AWS_REGION=eu-west-1 npm run restore -- 2026-11-29            # shows what it would do
 *   AWS_REGION=eu-west-1 npm run restore -- 2026-11-29 --yes      # writes into tracker-data
 *   ... --table tracker-data-restored                             # into another (existing) table
 */
import { gunzipSync } from 'node:zlib';
import { BatchWriteItemCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { BackupFile } from '../backup/handler.ts';

const args = process.argv.slice(2);
const date = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const table = flag('--table') ?? 'tracker-data';
const bucket = flag('--bucket') ?? 'tracker-backups-343891447419';
const yes = args.includes('--yes');

async function main() {
  if (!date) throw new Error('Pass the backup date, e.g. 2026-11-29.');
  const s3 = new S3Client({});
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `tracker-data/${date}.json.gz` }));
  const raw = Buffer.from(await obj.Body!.transformToByteArray());
  const text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  const file = JSON.parse(text) as BackupFile;
  console.log(`Backup from ${file.exportedAt}: ${file.count} records from ${file.table}.`);
  if (!yes) { console.log(`Dry run. Add --yes to write them into ${table}.`); return; }
  const dynamo = new DynamoDBClient({});
  for (let i = 0; i < file.items.length; i += 25) {
    let pending = file.items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } }));
    while (pending.length) {
      const r = await dynamo.send(new BatchWriteItemCommand({ RequestItems: { [table]: pending } }));
      pending = (r.UnprocessedItems?.[table] ?? []) as typeof pending;
      if (pending.length) await new Promise((ok) => setTimeout(ok, 500));
    }
  }
  console.log(`Restored ${file.count} records into ${table}.`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
