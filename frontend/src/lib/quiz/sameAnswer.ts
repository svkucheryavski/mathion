// "Same as the last attempt": the server's rule (backend/mathion/quiz.py same_answers), for marks, Submit and drafts.
import type { Answer, Marks } from '../types';

// A list of one kind sorts; a mixed old list compares as sent, as on the server.
function sortable(v: unknown[]): boolean {
  return v.every((x) => typeof x === 'number') || v.every((x) => typeof x === 'string');
}

function samePicks(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const both = [...a, ...b];
  const order = (p: number, q: number) => (p < q ? -1 : p > q ? 1 : 0);
  const [x, y] = sortable(both) ? [[...a].sort(order), [...b].sort(order)] : [a, b];
  return x.every((v, i) => v === y[i]);
}

function samePlacements(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/** Choice picks as sets (a repeated pick never equals a clean one), text exactly, boards by placement. */
export function sameAnswer(a: Answer | undefined, b: Answer | undefined): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && samePicks(a, b);
  if (!isAnswerMap(a) || !isAnswerMap(b)) return a === b;       // text, or an odd old value
  return samePlacements(a, b);
}

/** Saved answers keyed by question; old rows hold a list or nothing. */
export function isAnswerMap(v: unknown): v is Record<string, Answer> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Every question's answer is the same; old non-dict answers never match. */
export function sameAnswers(a: Record<string, Answer>, b: Record<string, Answer>): boolean {
  if (!isAnswerMap(a) || !isAnswerMap(b)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => sameAnswer(a[k], b[k]));
}

/** The marks of the questions whose answer is still the one that was marked. */
export function shownMarks(
  marks: Marks | null, saved: Record<string, Answer> | null, current: Record<string, Answer>,
): Marks {
  if (!isAnswerMap(marks) || !isAnswerMap(saved)) return {};
  return Object.fromEntries(Object.entries(marks).filter(([q]) => sameAnswer(current[q], saved[q])));
}
