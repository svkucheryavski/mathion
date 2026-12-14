// Slice-5d: what the quiz body shares with its cards (setContext in QuizBody).
// The getters read the body's props, so they stay reactive.
import type { SvelteSet } from 'svelte/reactivity';
import type { QuizEdits } from './quizEdits.svelte';
import type { AuthoringQuestion } from './quizAuthoring';
import type { AssetContext } from './assetContext';
import type { Ask, InPlaceAsk } from './askInPlace.svelte';
import type { CheckedResult } from './changedElsewhere.svelte';

export const QUIZ_CTX = Symbol('quiz');

/** A checked quiz write (P4): a refusal asks in `ask`; Keep mine / Delete anyway resend with its number. */
export type QuizChecked<T> = {
  ask: InPlaceAsk;
  key?: Ask['key'];
  own?: Ask;                       // the site's confirm, busy while it sends
  kind?: 'save' | 'delete';
  align?: Ask['align'];
  send: (base: number) => Promise<T>;
  back: () => HTMLElement | null;  // focus after Cancel, Reload or a failed resend
  onAsk?: (q: Ask) => void;
  settle?: boolean;                // false: the site settles the question Keep mine answered
  still?: () => boolean;           // the site is still on screen (R49); else the refusal is reported
  refresh?: (calm: () => boolean) => Promise<void>;   // Cancel on a delete: show the latest, if still calm
};

export type QuizCtx = {
  readonly edits: QuizEdits;
  readonly itemId: number;
  readonly assetContext: AssetContext;
  readonly canText: boolean;      // text fields and the answer key (not archived)
  readonly canStruct: boolean;    // add, move, delete (an unpublished block)
  readonly published: boolean;    // a published block: answer-key changes confirm first
  readonly disabled: boolean;     // plain source, no rendered HTML (5b D6)
  readonly busyQuestions: SvelteSet<number>;  // the per-question lock
  readonly quizLock: boolean;     // the per-quiz lock (question add, move, delete)
  live(): boolean;                // still mounted and still on this version
  say(message: string): void;     // the polite live region
  // The message for a failed request. On 403/409 it also reloads the tree, so
  // permissions re-derive; if that removed the focused control, focus falls back
  // to question `qid`'s ✎, else "+ Add question", else × (R6). With `stale422` a 422 reloads it too.
  failed(e: unknown, qid?: number | null, stale422?: boolean): string;
  // Write echo fields back into the question list (only the fields a request carried).
  patch(qid: number, fields: Partial<AuthoringQuestion>): void;
  // A read's start, for patchRead.
  readMark(): number;
  // Fields from a read begun at `mark`: each kept unless a save or a list read began after it.
  patchRead(qid: number, fields: Partial<AuthoringQuestion>, mark: number): void;
  hasQuestion(qid: number): boolean;
  // Focus the card's ✎, else "+ Add question", else × (spec §Focus, Fallback).
  focusFallback(qid: number | null): void;
  // The same chain's first target, for a site's own chain (none: null).
  fallbackTarget(qid: number | null): HTMLElement | null;
  // P4: a write the server checks against `base`; see QuizChecked.
  checked<T>(o: QuizChecked<T>): Promise<CheckedResult<T>>;
  // P4: a plain question counts as open in the window while it asks (no rebuild under it).
  counted<T>(asking: Promise<T>): Promise<T>;
};
