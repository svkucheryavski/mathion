/** Why a student's maths answer cannot be read yet; null when it can, or for plain and chemistry answers. */
import type { TextQuestion } from '../types';
import { parseFormula } from './calc';
import { previewMessage } from './mathml';

/** Blank as the server reads it: grammar whitespace only. */
export function isBlank(text: string): boolean {
  return !/[^ \t\r\n]/.test(text);
}

export function formulaProblem(q: TextQuestion, text: string): string | null {
  if (q.text_kind !== 'math' || isBlank(text)) return null;
  return previewMessage(text, parseFormula(text, q.formula?.names ?? [], q.formula?.case_sensitive ?? false));
}
