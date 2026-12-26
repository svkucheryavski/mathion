import { sameAnswer } from '../lib/quiz/sameAnswer';
import { session } from './session.svelte';
import type { Answer } from '../lib/types';

// D83: a student's unsubmitted quiz answers, kept per quiz while they move
// around the course. QuizItem keeps its own `answers`; this is its mirror.
export type Draft = Record<string, Answer>;

/** A quiz's draft belongs to the run it was typed in. Every `key` below is this. */
export function draftKey(runId: number | null, itemId: number): string {
  return `${runId ?? 'none'}:${itemId}`;
}

/** A retry's draft: the attempt it started from and the questions the student changed. */
export type Retry = { base: number; edited: string[] };

// C14: each draft records who typed it. A 401 → sign-in round trip keeps the
// drafts; an explicit sign-out or a different user signing in drops them.
// `parked`: kept for Try again after a refused submit, not shown before it.
type Entry = { owner: number; answers: Draft; retry?: Retry; parked?: boolean };
const drafts = $state<Record<string, Entry>>({});

/** The same test as QuizItem's `allAnswered`: a non-empty array, a non-blank string, or a placement. */
export function holdsAnswers(a: Answer | undefined): boolean {
  if (Array.isArray(a)) return a.length > 0;
  if (typeof a === 'string') return a.trim().length > 0;
  return typeof a === 'object' && a !== null && Object.keys(a).length > 0;
}

export function getDraft(key: string): Draft | undefined {
  const d = drafts[key];
  return d === undefined ? undefined : $state.snapshot(d.answers);
}

/** `retry`: the draft of a retry; kept while it has edits, even edits that emptied an answer. */
export function setDraft(key: string, answers: Draft, retry?: Retry): void {
  const user = session.user;
  if (user === null) return;
  listenForUnload();
  const edits = retry !== undefined && retry.edited.length > 0;
  if (!edits && !Object.values(answers).some(holdsAnswers)) {
    delete drafts[key];
    return;
  }
  drafts[key] = { owner: user.id, answers: $state.snapshot(answers), ...(retry && { retry: $state.snapshot(retry) }) };
}

export function getRetry(key: string): Retry | undefined {
  const r = drafts[key]?.retry;
  return r === undefined ? undefined : $state.snapshot(r);
}

/** Whether the draft waits for Try again. */
export function isParked(key: string): boolean {
  return drafts[key]?.parked === true;
}

export function unpark(key: string): void {
  const d = drafts[key];
  if (d !== undefined) delete d.parked;
}

// Quizzes being finished, shared by every mount of the quiz: who began each, and which request.
const finishes = $state<Record<string, { user: number | null; token: number }>>({});
let finishTokens = 0;

export function isFinishing(key: string): boolean {
  const f = finishes[key];
  return f !== undefined && f.user === (session.user?.id ?? null);
}

/** The request's token, or null when a finish of this quiz is already on its way. */
export function beginFinish(key: string): number | null {
  if (isFinishing(key)) return null;
  finishTokens += 1;
  finishes[key] = { user: session.user?.id ?? null, token: finishTokens };
  // Newer than any submit still out: their refusals no longer report.
  lastTaken[key] = 0;
  return finishTokens;
}

/** Whether this request's finish still stands (no sign-in of someone else dropped it). */
export function holdsFinish(key: string, token: number): boolean {
  return finishes[key]?.token === token;
}

/** Only the request that began it ends it. */
export function endFinish(key: string, token: number): void {
  if (finishes[key]?.token === token) delete finishes[key];
}

/** The draft waits for Try again. */
export function park(key: string): void {
  const d = drafts[key];
  if (d !== undefined) d.parked = true;
}

/** A newer attempt landed: unedited questions take its answers; edits equal to it stop being edits. */
export function rebaseDraft(key: string, attempt: number, answers: Record<string, Answer>): void {
  const d = drafts[key];
  if (d === undefined || d.retry === undefined || d.retry.base >= attempt) return;
  const edited = new Set(d.retry.edited);
  const next: Draft = {};
  for (const q of new Set([...Object.keys(d.answers), ...Object.keys(answers)])) {
    const a = edited.has(q) ? d.answers[q] : answers[q];
    if (a !== undefined) next[q] = $state.snapshot(a);
  }
  const still = [...edited].filter((q) => !sameAnswer(next[q], answers[q]));
  if (still.length === 0) {
    delete drafts[key];
    return;
  }
  drafts[key] = { ...$state.snapshot(d), answers: next, retry: { base: attempt, edited: still } };
}

export function clearDraft(key: string): void {
  delete drafts[key];
}

/** What a submit holds while in flight: its draft as stored (owner kept, if
 *  there was one), which send it was, who sent it, and the sign-out count
 *  when it left. */
export type HeldDraft = {
  key: string;
  draft: Entry | undefined;
  send: number;
  userId: number | null;
  signOuts: number;
};

// Plain bookkeeping, not state: the latest send per quiz, how many explicit
// sign-outs (clearAllDrafts) there have been, and the sends whose answers are
// not safe yet (the unload warning counts them).
const sends: Record<string, number> = {};
// The send each quiz last took a draft for; dropDraft leaves it.
const lastTaken: Record<string, number> = {};
let signOuts = 0;
const inFlight = new Set<HeldDraft>();

/** VR-B: a submit takes its draft out of the store when it sends the answers.
 *  Until endSend, the page still warns before closing. */
export function takeDraft(key: string): HeldDraft {
  const d = drafts[key];
  // Every send counts as the newest, with or without a draft: its answers are
  // the latest the student sent.
  const send = (sends[key] ?? 0) + 1;
  sends[key] = send;
  lastTaken[key] = send;
  const held: HeldDraft = {
    key,
    draft: d === undefined ? undefined : $state.snapshot(d),
    send,
    userId: session.user?.id ?? null,
    signOuts,
  };
  if (held.draft !== undefined) inFlight.add(held);
  delete drafts[key];
  return held;
}

/** Whether no newer send of this quiz started since; a dropped draft does not count. */
export function isNewestSend(key: string, held: HeldDraft): boolean {
  return held.send === lastTaken[key];
}

/** Whether no newer send of this quiz started since. */
export function isLatestSend(key: string, held: HeldDraft): boolean {
  return held.send === sends[key];
}

// Counts the server's answers per quiz, in the order they land.
let answerCount = 0;
const answered: Record<string, number> = {};

/** The server answered a send of this quiz: it exists. */
export function markAnswered(key: string): void {
  answerCount += 1;
  answered[key] = answerCount;
}

/** Changes whenever the server answers a send of this quiz. */
export function answerMark(key: string): number {
  return answered[key] ?? 0;
}

/** The send settled (answered or failed): its answers no longer need the warning. */
export function endSend(held: HeldDraft): void {
  inFlight.delete(held);
}

/** VR-B: whether a late answer still belongs in this tab: nobody signed out
 *  since (C14: an explicit sign-out drops everything) and nobody else is
 *  signed in. A 401 has already signed the student out (no user) when the
 *  catch runs; C14 keeps their work through that sign-in round trip, and
 *  dropDraftsNotOwnedBy decides at sign-in. A send made with nobody signed in
 *  (none today: a quiz needs a session) is owned only while nobody is. */
export function sendStillOwned(held: Pick<HeldDraft, 'userId' | 'signOuts'>): boolean {
  const user = session.user;
  return held.signOuts === signOuts && (user === null || user.id === held.userId);
}

/** Who sends now, for a request that holds no draft (Finish quiz); sendStillOwned checks it later. */
export function ownerNow(): Pick<HeldDraft, 'userId' | 'signOuts'> {
  return { userId: session.user?.id ?? null, signOuts };
}

/** VR-B: a failed submit puts its draft back, but only if the send is still
 *  owned (above), it is the latest send of that quiz (an older send holds
 *  older answers) and no draft was typed since. `parked`: kept for Try again. */
export function restoreDraft(key: string, held: HeldDraft, opts: { parked?: boolean } = {}): void {
  const d = held.draft;
  if (d === undefined || held.send !== sends[key] || !sendStillOwned(held)) return;
  if (drafts[key] !== undefined) return;
  listenForUnload();
  drafts[key] = { ...d, parked: opts.parked === true };
}

/** Drops the draft for good: a send still on its way brings nothing back and no longer warns. */
export function dropDraft(key: string): void {
  delete drafts[key];
  if (sends[key] !== undefined) sends[key] += 1;
  for (const h of inFlight) if (h.key === key) inFlight.delete(h);
}

export function clearAllDrafts(): void {
  signOuts += 1;
  inFlight.clear();
  for (const key of Object.keys(finishes)) delete finishes[key];
  for (const key of Object.keys(drafts)) delete drafts[key];
}

export function dropDraftsNotOwnedBy(userId: number): void {
  for (const [key, d] of Object.entries(drafts)) {
    if (d.owner !== userId) delete drafts[key];
  }
  for (const h of inFlight) if (h.userId !== userId) inFlight.delete(h);
  for (const [key, f] of Object.entries(finishes)) if (f.user !== userId) delete finishes[key];
}

/** A draft is stored only while it holds answers, so any entry counts; so
 *  does a send still carrying a draft's answers. */
export function hasUnsavedDrafts(): boolean {
  return Object.keys(drafts).length > 0 || inFlight.size > 0;
}

// P119: one listener, added on the first write and kept; it warns only while
// a draft holds answers or a send still carries one (the mechanism DirtyGuard
// uses).
let listening = false;
function listenForUnload(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('beforeunload', (e) => {
    if (!hasUnsavedDrafts()) return;
    e.preventDefault();
    e.returnValue = '';
  });
}
