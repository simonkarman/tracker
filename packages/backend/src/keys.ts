import { createHash, randomBytes } from 'node:crypto';

/** A new harness key, e.g. "trk_6kQ…". Shown once; only its hash is stored. */
export function newKey(): { key: string; keyHash: string; keyHint: string } {
  const key = 'trk_' + randomBytes(24).toString('base64url');
  return { key, keyHash: hashKey(key), keyHint: key.slice(-4) };
}
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export function bearer(headers: Record<string, string | undefined> | undefined): string | undefined {
  const h = headers?.authorization ?? headers?.Authorization;
  const m = h && /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1] : undefined;
}
