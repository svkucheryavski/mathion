// Overwrite protection: the number a write sends, and the sentences that name another person's change.
import { ApiError, type RequestOpts } from './api';
import { lastActiveText } from './relativeTime';
import type { ChangeMark } from './types';

export const BASE_HEADER = 'X-Mathion-Base';
export const SETTINGS_BASE_HEADER = 'X-Mathion-Settings-Base';

/** The request options that carry the number the person was shown. */
export function withBase(no: number): RequestOpts {
  return { headers: { [BASE_HEADER]: String(no) } };
}

export type ChangeUnit = 'item' | 'block' | 'sequence' | 'settings' | 'version';

/** A "changed elsewhere" answer: who changed the unit, when, and its number now. */
export interface Changed { unit: ChangeUnit; by: string | null; at: string; no: number }

const UNIT_WORDS: Record<ChangeUnit, string> = {
  item: 'this item', block: 'this block', sequence: 'this sequence',
  settings: 'the version settings', version: 'this version',
};

/** The 412 "changed elsewhere" answer, else null. */
export function changedElsewhere(e: unknown): Changed | null {
  if (!(e instanceof ApiError) || e.status !== 412 || e.errorCode !== 'changed_elsewhere') return null;
  const b = (e.body ?? {}) as { unit?: ChangeUnit; by?: string | null; at?: string | null; no?: number };
  return { unit: b.unit ?? 'item', by: b.by ?? null, at: b.at ?? '', no: b.no ?? 0 };
}

const who = (by: string | null) => by || 'Someone';
const when = (at: string, now: Date) => (at ? ` ${lastActiveText(at, now)}` : '');

/** "Lars Holm changed this item 5 minutes ago." */
export function changedSentence(c: Changed, now: Date): string {
  return `${who(c.by)} changed ${UNIT_WORDS[c.unit]}${when(c.at, now)}.`;
}

/** A confirm's text with the last other writer's sentence after it, when there is one. */
export function withLastChange(text: string, m: ChangeMark | null | undefined, meId: number | null): string {
  const s = m ? lastChangeSentence(m, meId, new Date()) : null;
  return s ? `${text} ${s}` : text;
}

/** A confirm's "Lars Holm changed it 1 hour ago.", or null when nobody else changed it. */
export function lastChangeSentence(m: ChangeMark, meId: number | null, now: Date): string | null {
  if (m.at === null || (m.by_id !== null && m.by_id === meId)) return null;
  return `${who(m.by)} changed it ${lastActiveText(m.at, now)}.`;
}
