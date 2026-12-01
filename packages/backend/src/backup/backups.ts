import { gunzipSync, gzipSync } from 'node:zlib';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import type { Row, Store } from '../store/store.ts';
import { UserError } from '../service.ts';
import { scanAll, type BackupFile } from './handler.ts';

export type BackupKind = 'nightly' | 'manual' | 'before-restore';
export interface BackupInfo { name: string; kind: BackupKind; createdAt: string; size: number }

/** Backups of the whole table, kept as files. S3 in AWS, memory in tests and local runs. */
export interface Backups {
  list(): Promise<BackupInfo[]>;
  create(kind: Exclude<BackupKind, 'nightly'>): Promise<BackupInfo>;
  read(name: string): Promise<BackupFile>;
  remove(name: string): Promise<void>;
}

const PREFIX = 'tracker-data/';
/** File names: "2026-11-29.json.gz" (nightly) or "2026-12-01T13-15-02Z-manual.json.gz". */
export function checkName(name: string): string {
  if (!/^[0-9TZ-]+(-(manual|before-restore))?\.json\.gz$/.test(name)) throw new UserError(`Not a backup: ${name}.`);
  return name;
}
const kindOf = (name: string): BackupKind => name.includes('-before-restore') ? 'before-restore' : name.includes('-manual') ? 'manual' : 'nightly';
const stamp = (d = new Date()) => d.toISOString().slice(0, 19).replace(/:/g, '-') + 'Z';

/** A backup's records as table rows. Accepts DynamoDB's own JSON (S3 backups) and plain rows. */
export function rowsOf(file: unknown): Row[] {
  const f = file as Partial<BackupFile>;
  if (!f || !Array.isArray(f.items)) throw new UserError('This is not a tracker backup: it has no items list.');
  return f.items.map((raw) => {
    const r = raw as Record<string, unknown>;
    const pk = r.pk as unknown;
    const row = (pk && typeof pk === 'object' && 'S' in (pk as object) ? unmarshall(raw as Record<string, AttributeValue>) : r) as Row;
    if (typeof row.pk !== 'string' || typeof row.sk !== 'string') throw new UserError('This backup has records without pk and sk.');
    return row;
  });
}

/**
 * Puts one tracker back as it was in a backup: its settings, items, weeks and recently deleted
 * items. Harnesses and keys stay as they are now, so nobody loses access and no revoked key returns.
 * Records of the tracker that are not in the backup are removed.
 */
export async function restoreTracker(store: Store, trackerId: string, rows: Row[]): Promise<{ restored: number; removed: number }> {
  const pk = `TRACKER#${trackerId}`;
  const ours = (r: { pk: string; sk: string }) => r.pk === pk && !r.sk.startsWith('HARNESS#') && !r.sk.startsWith('KEY#');
  const wanted = rows.filter(ours);
  if (!wanted.some((r) => r.sk === 'SETTINGS')) throw new UserError(`This backup has no tracker ${trackerId}.`);
  const keep = new Set(wanted.map((r) => r.sk));
  const gone = (await store.listRows(trackerId)).filter((r) => ours(r) && !keep.has(r.sk));
  await store.putRows(wanted);
  await store.deleteRows(gone.map(({ pk: p, sk }) => ({ pk: p, sk })));
  return { restored: wanted.length, removed: gone.length };
}

export class S3Backups implements Backups {
  constructor(private readonly bucket: string, private readonly table: string, private readonly s3 = new S3Client({})) {}
  static fromEnv() {
    const bucket = process.env.BACKUP_BUCKET, table = process.env.TABLE_NAME;
    if (!bucket || !table) throw new Error('BACKUP_BUCKET and TABLE_NAME must be set');
    return new S3Backups(bucket, table);
  }
  async list() {
    const out: BackupInfo[] = [];
    let token: string | undefined;
    do {
      const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: PREFIX, ContinuationToken: token }));
      for (const o of r.Contents ?? []) {
        const name = o.Key!.slice(PREFIX.length);
        if (!name.endsWith('.json.gz')) continue;
        out.push({ name, kind: kindOf(name), createdAt: o.LastModified?.toISOString() ?? '', size: o.Size ?? 0 });
      }
      token = r.NextContinuationToken;
    } while (token);
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async create(kind: Exclude<BackupKind, 'nightly'>) {
    const exportedAt = new Date().toISOString();
    const items = await scanAll(this.table);
    const body = gzipSync(JSON.stringify({ table: this.table, exportedAt, count: items.length, items } satisfies BackupFile));
    const name = `${stamp()}-${kind}.json.gz`;
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: PREFIX + name, Body: body, ContentType: 'application/json', ContentEncoding: 'gzip' }));
    return { name, kind, createdAt: exportedAt, size: body.length };
  }
  async read(name: string) {
    const obj = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: PREFIX + checkName(name) })).catch((e) => {
      if ((e as { name?: string }).name === 'NoSuchKey') throw new UserError(`No backup ${name}.`);
      throw e;
    });
    const raw = Buffer.from(await obj.Body!.transformToByteArray());
    return JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8')) as BackupFile;
  }
  async remove(name: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: PREFIX + checkName(name) }));
  }
}

/** Backups in memory, for tests and local runs. Files hold plain rows. */
export class MemoryBackups implements Backups {
  files = new Map<string, { info: BackupInfo; file: BackupFile }>();
  constructor(private readonly store: Store, private readonly trackerId: string) {}
  async list() { return [...this.files.values()].map((f) => f.info).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  async create(kind: Exclude<BackupKind, 'nightly'>) {
    const items = await this.store.listRows(this.trackerId);
    const exportedAt = new Date().toISOString();
    let name = `${stamp()}-${kind}.json.gz`;
    for (let n = 2; this.files.has(name); n++) name = `${stamp()}${n}-${kind}.json.gz`;
    const file = { table: 'memory', exportedAt, count: items.length, items: items as unknown as BackupFile['items'] };
    const info = { name, kind, createdAt: exportedAt, size: JSON.stringify(file).length };
    this.files.set(name, { info, file });
    return info;
  }
  async read(name: string) { const f = this.files.get(name); if (!f) throw new UserError(`No backup ${name}.`); return structuredClone(f.file); }
  async remove(name: string) { this.files.delete(name); }
}
