// The preview's only course fetch: content, the tab's saved state re-marked, then the store.
import { api, ApiError } from '../api';
import { currentCourse } from '../../stores/currentCourse.svelte';
import { draftKey, dropDraft } from '../../stores/quizDrafts.svelte';
import { checkSettled, previewChecking, previewKey, previewMeta, readSaved } from './previewState.svelte';
import { answersStillFit, quizIn } from './previewSource';
import { sameAnswers } from '../quiz/sameAnswer';
import type { Answer, ItemStateEntry, PreviewCheckResponse, PreviewContent } from '../types';

export type ColdLoad = { ok: true } | { ok: false; kind: 'disabled' | 'unavailable' | 'retry' };

type Outcome = 'ok' | 'disabled' | 'unavailable' | 'retry';

function contentFailure(e: unknown): 'disabled' | 'unavailable' | 'retry' {
  if (!(e instanceof ApiError)) return 'retry';
  if (e.status === 403 && e.detail === 'This version is disabled') return 'disabled';
  return e.status === 403 || e.status === 404 || e.status === 422 ? 'unavailable' : 'retry';
}

// The tab's saved entries as they are now; a load runs while no preview is open.
function savedNow(versionId: number, userId: number): Record<string, ItemStateEntry> {
  return readSaved(previewKey(userId, versionId)) ?? {};
}

// After the load: the open preview's entries, else the saved ones.
function liveOrSaved(versionId: number, userId: number): { items: Record<string, ItemStateEntry>; save: () => void } {
  const snap = currentCourse.value;
  if (snap?.slug === `preview:${versionId}` && previewMeta.value?.userId === userId) return { items: snap.state.items, save: () => {} };
  const items = savedNow(versionId, userId);
  const save = () => {
    try {
      sessionStorage.setItem(previewKey(userId, versionId), JSON.stringify(items));
    } catch {
      // Blocked storage: nothing to keep it in.
    }
  };
  return { items, save };
}

// The same attempt as was read: same count, same answers.
function unchanged(now: ItemStateEntry | undefined, count: number, answers: Record<string, Answer>): boolean {
  return now !== undefined && now.attempt_count === count && now.last_answers != null && sameAnswers(now.last_answers, answers);
}

// One saved attempt a load re-checks; `later` collects those to grade again after the install.
type Remark = { versionId: number; userId: number; itemId: string; count: number; later: Remark[] };

async function remark(entry: ItemStateEntry, answers: Record<string, Answer>, at: Remark): Promise<Outcome | 'clear'> {
  let r: PreviewCheckResponse;
  try {
    r = await api.post<PreviewCheckResponse>(`/api/preview/items/${at.itemId}/check`, { answers });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 422)) return 'clear';
    return contentFailure(e);
  }
  const slot = `${at.userId}:${at.itemId}`;
  if (!previewChecking.has(slot) && unchanged(savedNow(at.versionId, at.userId)[at.itemId], at.count, answers)) {
    entry.last_score = { correct: r.score_correct, total: r.score_total };
    entry.last_marks = r.marks;
  } else {
    // A check ran or an attempt landed meanwhile: grade the installed entry again after the install.
    at.later.push(at);
  }
  return 'ok';
}

// Once, after a running check: the saved attempt against the current quiz, written only if still the same.
async function regrade(at: Remark, mine: Load): Promise<void> {
  // Only for the load that asked, and only while its admin's preview is the one open.
  const current = () => latest === mine && previewMeta.value?.userId === at.userId;
  const slot = `${at.userId}:${at.itemId}`;
  const later = () => void checkSettled(slot).then(() => regrade(at, mine));
  const snap = currentCourse.value;
  const now = liveOrSaved(at.versionId, at.userId).items[at.itemId];
  const answers = now?.last_answers;
  if (!current() || snap?.slug !== `preview:${at.versionId}` || !now || !answers) return;
  if (previewChecking.has(slot)) return later();
  const quiz = quizIn(snap.blocks, Number(at.itemId));
  if (!quiz || !answersStillFit(quiz, answers)) return;
  const count = now.attempt_count;
  let r: PreviewCheckResponse;
  try {
    r = await api.post<PreviewCheckResponse>(`/api/preview/items/${at.itemId}/check`, { answers });
  } catch {
    return;
  }
  const target = liveOrSaved(at.versionId, at.userId);
  const after = target.items[at.itemId];
  if (!current() || !unchanged(after, count, answers)) return;
  if (previewChecking.has(slot)) return later();
  after!.last_score = { correct: r.score_correct, total: r.score_total };
  after!.last_marks = r.marks;
  target.save();
}

// Under a new limit: a used-up quiz stays used up, an open one is clamped.
function underLimit(entry: ItemStateEntry, max: number): ItemStateEntry {
  const usedUp = entry.attempt_count > 0 && entry.attempt_count >= entry.max_attempts;
  return { ...entry, attempt_count: usedUp ? max : Math.min(entry.attempt_count, max), max_attempts: max };
}

type Load = { promise: Promise<ColdLoad> };
let latest: Load | null = null;
let inflight: { key: string; load: Load } | null = null;

// One load per user and version at a time; a load overtaken by a newer one never fills the store.
export function coldLoad(versionId: number, userId: number): Promise<ColdLoad> {
  const key = `${userId}:${versionId}`;
  if (inflight?.key === key) return inflight.load.promise;
  const mine = {} as Load;
  mine.promise = load(versionId, userId, mine).then((r) => (latest !== mine && latest ? latest.promise : r));
  latest = mine;
  const slot = { key, load: mine };
  inflight = slot;
  const done = () => { if (inflight === slot) inflight = null; };
  mine.promise.then(done, done);
  return mine.promise;
}

async function load(versionId: number, userId: number, mine: Load): Promise<ColdLoad> {
  let content: PreviewContent;
  try {
    content = await api.get<PreviewContent>(`/api/preview/versions/${versionId}/content`);
  } catch (e) {
    return { ok: false, kind: contentFailure(e) };
  }
  // Overtaken (another admin, or a newer load) before any answers are sent.
  if (latest !== mine && latest) return latest.promise;

  const known = new Set<string>();
  for (const b of content.blocks) for (const s of b.sequences) for (const i of s.items) known.add(String(i.id));
  const fits = (v: unknown): v is ItemStateEntry => v !== null && typeof v === 'object';
  const read = savedNow(versionId, userId);
  const readCounts = new Map(Object.entries(read).map(([k, v]) => [k, fits(v) ? v.attempt_count : 0]));
  const items: Record<string, ItemStateEntry> = {};
  for (const [k, v] of Object.entries(read)) {
    if (known.has(k) && fits(v)) items[k] = { ...v };
  }

  const later: Remark[] = [];
  const outcomes = await Promise.all(Object.entries(items).map(async ([k, entry]): Promise<Outcome> => {
    const quiz = quizIn(content.blocks, Number(k));
    const answers = entry.last_answers;
    if (!quiz || !answers) return 'ok';
    const at = { versionId, userId, itemId: k, count: entry.attempt_count, later };
    const result = answersStillFit(quiz, answers) ? await remark(entry, answers, at) : 'clear';
    if (result === 'clear') {
      delete items[k];
      return 'ok';
    }
    return result;
  }));
  if (outcomes.includes('disabled')) return { ok: false, kind: 'disabled' };
  if (outcomes.includes('unavailable')) return { ok: false, kind: 'unavailable' };
  if (outcomes.includes('retry')) return { ok: false, kind: 'retry' };
  if (latest !== mine && latest) return latest.promise;

  // A newer attempt saved while this load ran is kept; then every entry takes the current limit.
  const max = content.version.max_quiz_attempts;
  for (const [k, now] of Object.entries(savedNow(versionId, userId))) {
    if (!known.has(k) || !fits(now)) continue;
    const before = readCounts.get(k);
    // Not kept when past the new limit or no longer fitting the quiz: the server would refuse it.
    const quiz = quizIn(content.blocks, Number(k));
    const fitsQuiz = !quiz || !now.last_answers || answersStillFit(quiz, now.last_answers);
    if ((before === undefined || now.attempt_count > before) && now.attempt_count <= max && fitsQuiz) items[k] = { ...now };
  }
  for (const k of Object.keys(items)) items[k] = underLimit(items[k]!, max);

  currentCourse.value = {
    key: `preview:${versionId}`,
    slug: `preview:${versionId}`,
    versionId,
    runId: null,
    course: { id: 0, slug: content.course.slug, name: content.course.name },
    version: content.version,
    blocks: content.blocks,
    state: { version_id: versionId, run_id: null, items },
    miniProjectsByBlockId: {},
    teachers: [],
  };
  previewMeta.value = { versionId, userId, label: content.preview_label };
  for (const [k, e] of Object.entries(items)) if (e.attempt_count >= max) dropDraft(draftKey(null, Number(k)));
  for (const at of later) void checkSettled(`${userId}:${at.itemId}`).then(() => regrade(at, mine));
  return { ok: true };
}
