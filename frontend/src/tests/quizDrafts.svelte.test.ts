import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  draftKey,
  answerMark,
  markAnswered,
  holdsAnswers,
  getDraft,
  setDraft,
  clearDraft,
  dropDraft,
  clearAllDrafts,
  dropDraftsNotOwnedBy,
  hasUnsavedDrafts,
  takeDraft,
  restoreDraft,
  endSend,
} from '../stores/quizDrafts.svelte';
import { session } from '../stores/session.svelte';
import { api } from '../lib/api';
import { logout, verifyPin, bootstrapSession } from '../lib/auth.svelte';
import type { Answer, User } from '../lib/types';

function user(id: number): User {
  return {
    id, email: `u${id}@x.test`, full_name: null, is_superuser: false, is_disabled: false,
    photo: null, has_course_admin: false, has_main_admin: false, has_run_teacher: false,
  };
}

/** Fire a cancelable beforeunload and report whether a listener asked to warn. */
function unloadWarns(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

beforeEach(() => {
  session.user = user(7);
});
afterEach(() => {
  clearAllDrafts();
  session.user = null;
  vi.restoreAllMocks();
});

describe('answerMark', () => {
  it('moves on each answer of that quiz, in the order the answers land', () => {
    const before = answerMark(draftKey(null, 501));
    const other = answerMark(draftKey(null, 502));
    markAnswered(draftKey(null, 501));
    const after = answerMark(draftKey(null, 501));
    expect(after).not.toBe(before);
    markAnswered(draftKey(null, 501));
    expect(answerMark(draftKey(null, 501))).not.toBe(after);
    expect(answerMark(draftKey(null, 502))).toBe(other);
  });
});

describe('holdsAnswers (D83)', () => {
  it('counts a non-empty array or a non-blank string', () => {
    expect(holdsAnswers([2])).toBe(true);
    expect(holdsAnswers([])).toBe(false);
    expect(holdsAnswers(' x ')).toBe(true);
    expect(holdsAnswers('  ')).toBe(false);
    expect(holdsAnswers(undefined)).toBe(false);
  });

  it('an answer object holds answers once it has a placement', () => {
    expect(holdsAnswers({})).toBe(false);
    expect(holdsAnswers({ iaaaaaaaa: 'zaaaaaaaa' })).toBe(true);
    expect(holdsAnswers([])).toBe(false);
    expect(holdsAnswers(' ')).toBe(false);
    expect(holdsAnswers(null as unknown as Answer)).toBe(false);
  });
});

describe('quiz drafts (D83, C14)', () => {
  it('keeps a draft per item and returns a copy', () => {
    setDraft(draftKey(null, 5), { '11': [2] });
    const d = getDraft(draftKey(null, 5))!;
    expect(d).toEqual({ '11': [2] });
    (d['11'] as number[]).push(3);
    d['12'] = 'x';
    expect(getDraft(draftKey(null, 5))).toEqual({ '11': [2] });
    expect(getDraft(draftKey(null, 6))).toBeUndefined();
  });

  it('a draft belongs to its run', () => {
    setDraft(draftKey(1, 5), { '11': [2] });
    expect(getDraft(draftKey(2, 5))).toBeUndefined();
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
    expect(getDraft(draftKey(1, 5))).toEqual({ '11': [2] });
  });

  it('a dropped draft stays gone: its send brings nothing back and no longer warns', () => {
    setDraft(draftKey(1, 5), { '11': [1] });
    setDraft(draftKey(1, 6), { '21': [1] });
    const held = takeDraft(draftKey(1, 5));
    const other = takeDraft(draftKey(1, 6));
    dropDraft(draftKey(1, 5));
    endSend(other);
    expect(unloadWarns()).toBe(false);
    restoreDraft(draftKey(1, 5), held);
    expect(getDraft(draftKey(1, 5))).toBeUndefined();
    restoreDraft(draftKey(1, 6), other);
    expect(getDraft(draftKey(1, 6))).toEqual({ '21': [1] });
    dropDraft(draftKey(1, 6));
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('stores nothing while signed out', () => {
    session.user = null;
    setDraft(draftKey(null, 5), { '11': [2] });
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('drops the draft when text typed and erased leaves nothing', () => {
    setDraft(draftKey(null, 5), { '11': 'a' });
    expect(hasUnsavedDrafts()).toBe(true);
    setDraft(draftKey(null, 5), { '11': '' });
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('a draft holding only an empty board answer is dropped', () => {
    setDraft(draftKey(null, 7), { '1': {} });
    expect(getDraft(draftKey(null, 7))).toBeUndefined();
    setDraft(draftKey(null, 7), { '1': { iaaaaaaaa: 'zaaaaaaaa' } });
    expect(getDraft(draftKey(null, 7))).toEqual({ '1': { iaaaaaaaa: 'zaaaaaaaa' } });
  });

  it('a stored board answer is a copy of what the page holds', () => {
    const board: Record<string, string> = { iaaaaaaaa: 'zaaaaaaaa' };
    setDraft(draftKey(null, 7), { '1': board });
    board.ibbbbbbbb = 'zbbbbbbbb';
    expect(getDraft(draftKey(null, 7))).toEqual({ '1': { iaaaaaaaa: 'zaaaaaaaa' } });
  });

  it('an emptied multi-choice answer drops the draft and the unload warning', () => {
    setDraft(draftKey(null, 5), { '11': [1] });
    expect(unloadWarns()).toBe(true);
    setDraft(draftKey(null, 5), { '11': [] });
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
    expect(unloadWarns()).toBe(false);
  });

  it('warns on unload only while a draft holds answers', () => {
    expect(unloadWarns()).toBe(false);
    setDraft(draftKey(null, 5), { '11': [1] });
    expect(unloadWarns()).toBe(true);
    clearDraft(draftKey(null, 5));
    expect(unloadWarns()).toBe(false);
  });

  it('dropDraftsNotOwnedBy keeps the owner and drops the rest', () => {
    setDraft(draftKey(null, 5), { '11': [1] });
    session.user = user(8);
    setDraft(draftKey(null, 6), { '21': 'y' });
    dropDraftsNotOwnedBy(8);
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
    expect(getDraft(draftKey(null, 6))).toEqual({ '21': 'y' });
  });

  it('logout clears every draft', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({});
    setDraft(draftKey(null, 5), { '11': [1] });
    await logout();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
  });

  it('a sign-in as another user drops the drafts; the same user keeps them', async () => {
    setDraft(draftKey(null, 5), { '11': [1] });
    vi.spyOn(api, 'post').mockResolvedValue({ user: user(7) });
    await verifyPin('u7@x.test', '123456', 7);
    expect(getDraft(draftKey(null, 5))).toEqual({ '11': [1] });
    vi.spyOn(api, 'post').mockResolvedValue({ user: user(9) });
    await verifyPin('u9@x.test', '123456', 7);
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
  });

  it('a restored session for another user drops the drafts; the same user keeps them', async () => {
    setDraft(draftKey(null, 5), { '11': [1] });
    vi.spyOn(api, 'get').mockResolvedValue(user(7));
    await bootstrapSession();
    expect(getDraft(draftKey(null, 5))).toEqual({ '11': [1] });
    vi.spyOn(api, 'get').mockResolvedValue(user(9));
    await bootstrapSession();
    expect(getDraft(draftKey(null, 5))).toBeUndefined();
  });
});

// VR-B: a submit takes its draft at send and gives it back only when that is
// still right (review r2/r3).
describe('a held draft (VR-B)', () => {
  it('a failed latest send puts its draft back', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    const held = takeDraft(draftKey(null, 1));
    expect(getDraft(draftKey(null, 1))).toBeUndefined();
    restoreDraft(draftKey(null, 1), held);
    expect(getDraft(draftKey(null, 1))).toEqual({ q: [1] });
  });

  it('an older send gives nothing back once a newer one was sent', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    const older = takeDraft(draftKey(null, 1));
    setDraft(draftKey(null, 1), { q: [2] });
    const newer = takeDraft(draftKey(null, 1));
    restoreDraft(draftKey(null, 1), older);
    expect(getDraft(draftKey(null, 1))).toBeUndefined();
    restoreDraft(draftKey(null, 1), newer);
    expect(getDraft(draftKey(null, 1))).toEqual({ q: [2] });
  });

  it('a draft typed since wins', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    const held = takeDraft(draftKey(null, 1));
    setDraft(draftKey(null, 1), { q: [2] });
    restoreDraft(draftKey(null, 1), held);
    expect(getDraft(draftKey(null, 1))).toEqual({ q: [2] });
  });

  it('nothing comes back after a sign-out, or to another user', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    const a = takeDraft(draftKey(null, 1));
    clearAllDrafts();
    restoreDraft(draftKey(null, 1), a);
    expect(getDraft(draftKey(null, 1))).toBeUndefined();
    setDraft(draftKey(null, 2), { q: [1] });
    const b = takeDraft(draftKey(null, 2));
    session.user = user(8);
    restoreDraft(draftKey(null, 2), b);
    expect(getDraft(draftKey(null, 2))).toBeUndefined();
  });

  it('a 401 (nobody signed in) keeps the draft for the sign-in round trip', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    const held = takeDraft(draftKey(null, 1));
    session.user = null;
    restoreDraft(draftKey(null, 1), held);
    expect(getDraft(draftKey(null, 1))).toEqual({ q: [1] });
  });

  it('warns on unload while a send holds answers, until it ends', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    const held = takeDraft(draftKey(null, 1));
    expect(hasUnsavedDrafts()).toBe(true);
    expect(unloadWarns()).toBe(true);
    endSend(held);
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it("another user's sign-in ends the warning for a send in flight; the same user keeps it", () => {
    setDraft(draftKey(null, 1), { q: [1] });
    takeDraft(draftKey(null, 1));
    dropDraftsNotOwnedBy(7);
    expect(hasUnsavedDrafts()).toBe(true);
    dropDraftsNotOwnedBy(8);
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('a sign-out ends the warning for a send in flight', () => {
    setDraft(draftKey(null, 1), { q: [1] });
    takeDraft(draftKey(null, 1));
    clearAllDrafts();
    expect(hasUnsavedDrafts()).toBe(false);
  });
});
