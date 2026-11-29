import type { Level } from './model.ts';

const PREFIX: Record<Level, string> = { saga: 'g', epic: 'e', feature: 'f', task: 't', subtask: 's' };
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** A short readable id such as "t-k3f9a2"; the prefix shows the level. */
export function newItemId(level: Level, random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[Math.floor(random() * ALPHABET.length)];
  return `${PREFIX[level]}-${s}`;
}

/** Id of a deletion that can be restored, e.g. "d-k3f9a2". */
export function newDeletionId(random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[Math.floor(random() * ALPHABET.length)];
  return `d-${s}`;
}

/** Session ids carry their item: "<itemId>~<n>". */
export const sessionId = (itemId: string, n: number) => `${itemId}~${n}`;
export function parseSessionId(id: string): { itemId: string; n: number } | undefined {
  const m = /^(.+)~(\d+)$/.exec(id);
  return m ? { itemId: m[1], n: Number(m[2]) } : undefined;
}

export const NEXT_LEVEL: Partial<Record<Level, Level>> = { saga: 'epic', epic: 'feature', feature: 'task', task: 'subtask' };
