import { api } from '../lib/api';
import { ApiError } from '../lib/api';
import { currentRoute, navigate } from '../lib/router.svelte';
import { fetchListSwallow403 } from '../lib/studentMiniProjects';
import { isAnswerMap } from '../lib/quiz/sameAnswer';
import { draftKey, dropDraft, rebaseDraft } from './quizDrafts.svelte';
import { session } from './session.svelte';
import { pushToast } from './toasts.svelte';
import type {
  CourseTeacher,
  Answer,
  BlockContent,
  ItemStateEntry,
  MyVersion,
  PastCourseRef,
  QuizFinishResponse,
  QuizSubmitResponse,
  StudentMiniProjectListItem,
  VersionContent,
  VersionState,
} from '../lib/types';

type CourseSnapshot = {
  key: string;               // which page's course this is: the slug for the current course
  slug: string;
  versionId: number;
  runId: number | null;      // the run this progress belongs to; null for no run
  course: { id: number; slug: string; name: string };
  version: VersionContent['version'];
  blocks: BlockContent[];
  state: VersionState;
  // Populated by loadCourse from fetchListSwallow403. The detail page's F6
  // guard checks `item` presence before mutating, so an empty map (e.g.,
  // 403-swallow case) is safe.
  miniProjectsByBlockId: Record<string, StudentMiniProjectListItem>;
  // D80: the teachers of the student's run (the course page's
  // Teachers card). Reference only: any failed load leaves [] (no card) and
  // never fails the course load.
  teachers: CourseTeacher[];
};

export const currentCourse = $state<{ value: CourseSnapshot | null }>({ value: null });

/** Goes up when the student was moved: the open item is built again, and older answers no longer count. */
export const courseMoves = $state({ count: 0 });

const MOVED = 'You have been moved to another run of this course.';
const LEFT = 'You are no longer enrolled in this course.';

/** Whose course, version and run an item was opened in. */
export type Place = { userId: number | null; key: string; slug: string; versionId: number; runId: number | null; moves: number };

export function currentPlace(): Place | null {
  const c = currentCourse.value;
  if (c === null) return null;
  return { userId: session.user?.id ?? null, key: c.key, slug: c.slug, versionId: c.versionId, runId: c.runId, moves: courseMoves.count };
}

/** Whether the open course is still the one the item was opened in; a late answer counts only then. */
export function stillIn(place: Place | null): boolean {
  const now = currentPlace();
  if (now === null || place === null) return now === place;
  return now.userId === place.userId && now.key === place.key && now.versionId === place.versionId
    && now.runId === place.runId && now.moves === place.moves;
}

// What this tab last showed of each course, to notice a move and drop the old run's drafts.
type Shown = { userId: number | null; runId: number | null; versionId: number; itemIds: number[] };
const lastShown = new Map<string, Shown>();

function dropShownDrafts(slug: string): void {
  const shown = lastShown.get(slug);
  for (const id of shown?.itemIds ?? []) dropDraft(draftKey(shown!.runId, id));
}

// Progress written here during a load is newer than the state that load read.
let writeSeq = 0;
const lastWrite = new Map<string, number>();
function wrote(key: string): void {
  lastWrite.set(key, ++writeSeq);
}

// Keeps the entries written since `since` into a fetched state, unless the server is ahead.
function keepLocalWrites(state: VersionState, since: number): VersionState {
  const old = currentCourse.value;
  if (old === null) return state;
  for (const [key, seq] of lastWrite) {
    const mine = seq > since ? old.state.items[key] : undefined;
    if (mine === undefined) continue;
    const got = state.items[key];
    if (got !== undefined && got.attempt_count > mine.attempt_count) continue;
    state.items[key] = {
      ...$state.snapshot(mine),
      time_spent: Math.max(mine.time_spent, got?.time_spent ?? 0),
      is_covered: mine.is_covered || (got?.is_covered ?? false),
    };
  }
  return state;
}

/** What a load reads: a course page without its address. */
export type CourseRead = Omit<CourseSnapshot, 'key' | 'slug'>;
// Null when the student was moved between the requests.
type ReadCourse = (slug: string, signal: AbortSignal) => Promise<CourseRead | null>;

// The student was taken off the course and may still read it at `past`.
class HasLeft extends Error {
  constructor(readonly past: PastCourseRef) { super('No longer enrolled'); }
}

type Load = { key: string; slug: string; read: ReadCourse; moved: boolean; controller: AbortController; promise: Promise<void> };
let inflight: Load | null = null;
// The newest load of this session; only it may store its result.
let latest: Load | null = null;

/** Loads the course; a second call for the same one shares the load in flight. */
export function loadCourse(slug: string): Promise<void> {
  if (inflight?.key === slug) return inflight.promise;
  return startLoad({ key: slug, slug, read: readCurrent }, false);
}

/** The same for a page that is not the current course: `key` names it, `read` gets it. */
export function loadCourseAs(key: string, slug: string, read: ReadCourse): Promise<void> {
  if (inflight?.key === key) return inflight.promise;
  return startLoad({ key, slug, read }, false);
}

// An overtaken load settles with the newest one's result or error; after a sign-out it just ends.
function startLoad(what: Pick<Load, 'key' | 'slug' | 'read'>, moved: boolean): Promise<void> {
  // A move cut short by another page: the old run is not shown again.
  if (inflight?.moved && inflight.key !== what.key) currentCourse.value = null;
  inflight?.controller.abort();
  const mine = { ...what, moved, controller: new AbortController() } as Load;
  inflight = mine;
  latest = mine;
  mine.promise = run(mine)
    .finally(() => { if (inflight === mine) inflight = null; })
    .then(
      () => (latest === mine ? undefined : latest?.promise),
      (e: unknown) => {
        if (latest !== mine) return latest?.promise;
        throw e;
      },
    );
  return mine.promise;
}

async function run(mine: Load): Promise<void> {
  const since = writeSeq;
  const { slug, controller: { signal } } = mine;
  let got: CourseRead | null;
  try {
    got = await mine.read(slug, signal) ?? await mine.read(slug, signal);
  } catch (e: unknown) {
    if (!(e instanceof HasLeft)) throw e;
    if (latest === mine) openPast(slug, e.past);
    return;
  }
  if (latest !== mine) return;
  if (got === null) throw new Error('The run changed twice during one load');
  store(mine, got, since);
}

function openPast(slug: string, { kind, id }: PastCourseRef): void {
  if (onCoursePages(slug)) void navigate(`/courses/${slug}/past/${kind}/${id}`, { replace: true, force: true });
  dropShownDrafts(slug);
  lastShown.delete(slug);
  if (currentCourse.value?.key === slug) currentCourse.value = null;
}

async function readCurrent(slug: string, signal: AbortSignal): Promise<CourseRead | null> {
  const path = `/api/courses/${encodeURIComponent(slug)}`;
  const my = await api.get<MyVersion>(`${path}/my-version`, { signal });
  if (my.past) throw new HasLeft(my.past);
  const [content, state, miniProjectsByBlockId, teachers] = await Promise.all([
    api.get<VersionContent>(`/api/versions/${my.version_id}/content`, { signal }),
    api.get<VersionState>(`/api/versions/${my.version_id}/state`, { signal }),
    fetchListSwallow403(slug, signal),
    api.get<CourseTeacher[]>(`${path}/my-teachers`, { signal }).catch(() => [] as CourseTeacher[]),
  ]);
  if (state.run_id !== my.run_id) return null;
  return {
    versionId: my.version_id,
    runId: my.run_id,
    course: { id: my.course_id, slug: content.course.slug, name: content.course.name },
    version: content.version,
    blocks: content.blocks,
    state,
    miniProjectsByBlockId,
    teachers,
  };
}

function store({ key, slug, read, moved }: Load, got: CourseRead, since: number): void {
  const open = currentCourse.value;
  const same = open !== null && open.key === key && open.versionId === got.versionId && open.runId === got.runId;
  const state = same ? keepLocalWrites(got.state, since) : got.state;
  // Moves and drafts are the current course's alone.
  if (read !== readCurrent) {
    currentCourse.value = { key, slug, ...got, state };
    return;
  }

  const userId = session.user?.id ?? null;
  const shown = lastShown.get(slug);
  const otherRun = shown !== undefined && shown.userId === userId && shown.runId !== got.runId;
  const sameShown = shown !== undefined && shown.userId === userId && !otherRun && shown.versionId === got.versionId;
  if (!sameShown) dropShownDrafts(slug);
  const itemIds = got.blocks.flatMap((b) => b.sequences.flatMap((s) => s.items.map((i) => i.id)));
  lastShown.set(slug, {
    userId, runId: got.runId, versionId: got.versionId,
    // Also the items gone since: their drafts must go with the run.
    itemIds: sameShown ? [...new Set([...shown.itemIds, ...itemIds])] : itemIds,
  });

  currentCourse.value = { key, slug, ...got, state };
  for (const [id, entry] of Object.entries(state.items)) followDraft(got.runId, Number(id), entry);
  if (moved || otherRun) {
    courseMoves.count += 1;
    pushToast(MOVED);
    leaveMissingSequence(slug, got.blocks);
  }
}

// The new run's version may not have the sequence that is open.
function leaveMissingSequence(slug: string, blocks: BlockContent[]): void {
  const base = `/courses/${slug}`;
  const open = currentRoute.path.startsWith(`${base}/seq/`) ? currentRoute.path.slice(`${base}/seq/`.length) : null;
  if (open === null || blocks.some((b) => b.sequences.some((s) => String(s.id) === open))) return;
  void navigate(base, { replace: true, force: true });
}

/** Ends the course's load and shows no course; the quiz drafts stay. */
export function clearCourse(): void {
  inflight?.controller.abort();
  inflight = null;
  latest = null;
  currentCourse.value = null;
  lastWrite.clear();
}

/** Ends a load still running for a page other than `key`: the student came back before it landed. */
export function endOtherLoad(key: string): void {
  if (inflight === null || inflight.key === key) return;
  inflight.controller.abort();
  inflight = null;
  latest = null;
}

let moving: { from: Place; promise: Promise<void> } | null = null;

/** A save named a run the student has left: show the new run, else the past course, else the course list. */
export function courseMoved(from: Place | null): Promise<void> {
  // Already loaded anew, or the student is elsewhere.
  if (from === null || !stillIn(from)) return Promise.resolve();
  if (moving !== null && stillIn(moving.from)) return moving.promise;
  const mine = { from, promise: move(from).finally(() => { if (moving === mine) moving = null; }) };
  moving = mine;
  return mine.promise;
}

// The student pages of a course, not its editor.
function onCoursePages(slug: string): boolean {
  const base = `/courses/${slug}`;
  const path = currentRoute.path;
  return path === base || path === `${base}/` || path.startsWith(`${base}/seq/`) || path.startsWith(`${base}/blocks/`);
}

// Shows this course no more; another one may be loading by now.
function forgetCourse(slug: string): void {
  dropShownDrafts(slug);
  if (inflight?.key === slug) clearCourse();
  else currentCourse.value = null;
}

async function move(from: Place): Promise<void> {
  const { slug } = from;
  // The next visit loads it anew.
  if (!onCoursePages(slug)) { forgetCourse(slug); return; }
  try {
    const my = await api.get<MyVersion>(`/api/courses/${encodeURIComponent(slug)}/my-version`)
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      });
    if (!stillIn(from)) return;
    if (!onCoursePages(slug)) { forgetCourse(slug); return; }
    if (my?.is_active) { await startLoad({ key: slug, slug, read: readCurrent }, true); return; }
    if (my?.past) openPast(slug, my.past);
    else void navigate('/courses', { replace: true, force: true });
    forgetCourse(slug);
    lastShown.delete(slug);
    pushToast(LEFT);
  } catch {
    if (stillIn(from) && onCoursePages(slug)) pushToast(`${MOVED} Reload the page.`, 'error');
  }
}

export type ReloadOutcome = 'done' | 'skipped' | 'failed';

/** Loads the page `key` again with no loading screen, only while it is open; a failure keeps the page. */
export async function reloadCourse(
  key: string | undefined, load: (slug: string) => Promise<void> = loadCourse,
): Promise<ReloadOutcome> {
  // Live preview builds its own snapshot; there is no course to load.
  if (key === undefined || key.startsWith('preview:') || currentCourse.value?.key !== key) return 'skipped';
  // A load in flight may have read the content before the change: let it land, then load again.
  while (inflight !== null && inflight.key === key) await inflight.promise.catch(() => {});
  // Another course is loading, or open: the student has left this one.
  const old = currentCourse.value;
  if (inflight !== null || old?.key !== key) return 'skipped';
  try {
    await load(old.slug);
    // A load cut short (sign-out, another course) stores no new snapshot.
    return currentCourse.value !== old && currentCourse.value?.key === key ? 'done' : 'skipped';
  } catch (e: unknown) {
    // Another course took over, and the error is its own.
    if (latest?.key !== key) return 'skipped';
    // A 401 signed the student out: the sign-in page takes over.
    return e instanceof ApiError && e.status === 401 ? 'skipped' : 'failed';
  }
}

export function markItemCovered(itemId: number): void {
  if (currentCourse.value === null) return;
  const items = currentCourse.value.state.items;
  const key = String(itemId);
  items[key] ??= blankEntry(currentCourse.value.version.max_quiz_attempts);
  items[key]!.is_covered = true; // deep mutation: $state proxies make this reactive
  wrote(key);
}

// An item opened just now, with no record of it yet.
function blankEntry(max: number): ItemStateEntry {
  return {
    is_covered: false,
    time_spent: 0,
    last_visited_at: new Date().toISOString(),
    attempt_count: 0,
    max_attempts: max,
    last_score: null,
    last_answers: null,
    last_marks: null,
  };
}

// A quiz's draft follows its newest attempt: gone once no attempt is left, else rebased.
function followDraft(runId: number | null, itemId: number, entry: ItemStateEntry): void {
  const key = draftKey(runId, itemId);
  if (entry.attempt_count >= entry.max_attempts) dropDraft(key);
  else if (isAnswerMap(entry.last_answers)) rebaseDraft(key, entry.attempt_count, $state.snapshot(entry.last_answers));
}

// C13: a submit's attempt is written into the store, so a remounted quiz
// shows the right attempts left, or loads the reveal once they are used up.
// D89: the answers sent go in too, so it can show that result again, as the
// backend's own `last_answers` does after a reload.
// A never-visited quiz may have no entry yet (the state lists only items with
// a record, and the visit write may not have landed): create it, as a visit does.
export function recordQuizAttempt(
  res: QuizSubmitResponse,
  answers: Record<string, Answer>,
): void {
  if (currentCourse.value === null) return;
  const items = currentCourse.value.state.items;
  const key = String(res.item_id);
  // VR-B: a late answer to an older submit never overwrites a newer attempt.
  const had = items[key];
  if (had !== undefined && res.attempt_count < had.attempt_count) return;
  items[key] ??= blankEntry(res.max_attempts);
  // Read it back: the assignment evaluates to the literal, not the proxy.
  const entry = items[key]!;
  entry.attempt_count = res.attempt_count;
  entry.max_attempts = res.max_attempts;
  entry.last_score = { correct: res.score_correct, total: res.score_total };
  entry.last_answers = answers;
  entry.last_marks = res.marks;
  entry.is_covered = true;
  wrote(key);
  followDraft(currentCourse.value.runId, res.item_id, entry);
}

// A finished quiz: its saved result, with the count at the maximum.
export function recordQuizResult(r: QuizFinishResponse): void {
  if (currentCourse.value === null) return;
  const items = currentCourse.value.state.items;
  const key = String(r.item_id);
  const had = items[key];
  if (had !== undefined && r.attempt_count < had.attempt_count) return;
  items[key] ??= blankEntry(r.max_attempts);
  const entry = items[key]!;
  entry.attempt_count = r.attempt_count;
  entry.max_attempts = r.max_attempts;
  entry.last_score = { correct: r.score_correct, total: r.score_total };
  entry.last_answers = r.last_answers;
  entry.last_marks = r.marks;
  entry.is_covered = true;
  wrote(key);
  followDraft(currentCourse.value.runId, r.item_id, entry);
}

// VR-B: a submit refused with 409 (the attempts were used up elsewhere) marks
// the quiz exhausted, so it loads the reveal instead of reopening the form,
// and counts it done, as a submit does (the server counts it: it has attempts).
// No course snapshot means no player around the quiz, so nothing to mark.
export function recordQuizExhausted(itemId: number): void {
  if (currentCourse.value === null) return;
  const max = currentCourse.value.version.max_quiz_attempts;
  const items = currentCourse.value.state.items;
  const key = String(itemId);
  items[key] ??= blankEntry(max);
  const entry = items[key]!;
  entry.attempt_count = Math.max(entry.attempt_count, max);
  entry.is_covered = true;
  wrote(key);
}

export function recordItemVisit(itemId: number): void {
  if (currentCourse.value === null) return;
  const entry: ItemStateEntry | undefined = currentCourse.value.state.items[String(itemId)];
  if (entry !== undefined) {
    entry.last_visited_at = new Date().toISOString();
  } else {
    // First visit — populate the slot so resume-here heuristic sees it.
    currentCourse.value.state.items[String(itemId)] = blankEntry(currentCourse.value.version.max_quiz_attempts);
  }
  wrote(String(itemId));
}

// Test seam — bypass loadCourse so unit tests can set fixture state directly.
export function __test__setSlots(snap: (Omit<CourseSnapshot, 'key'> & { key?: string }) | null): void {
  currentCourse.value = snap === null ? null : { ...snap, key: snap.key ?? snap.slug };
}

// Test seam: forget which run each course was last shown in.
export function __test__forgetCourses(): void {
  lastShown.clear();
}
