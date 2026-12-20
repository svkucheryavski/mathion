import { api } from '../lib/api';
import { ApiError } from '../lib/api';
import { currentRoute, navigate } from '../lib/router.svelte';
import { fetchListSwallow403 } from '../lib/studentMiniProjects';
import { draftKey, dropDraft } from './quizDrafts.svelte';
import { session } from './session.svelte';
import { pushToast } from './toasts.svelte';
import type {
  CourseTeacher,
  Answer,
  BlockContent,
  ItemStateEntry,
  MyVersion,
  QuizSubmitResponse,
  StudentMiniProjectListItem,
  VersionContent,
  VersionState,
} from '../lib/types';

type CourseSnapshot = {
  slug: string;
  versionId: number;
  runId: number | null;      // the run this progress belongs to; null for no run
  isActive: boolean;         // false for a student who has left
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
export type Place = { userId: number | null; slug: string; versionId: number; runId: number | null; moves: number };

export function currentPlace(): Place | null {
  const c = currentCourse.value;
  if (c === null) return null;
  return { userId: session.user?.id ?? null, slug: c.slug, versionId: c.versionId, runId: c.runId, moves: courseMoves.count };
}

/** Whether the open course is still the one the item was opened in; a late answer counts only then. */
export function stillIn(place: Place | null): boolean {
  const now = currentPlace();
  if (now === null || place === null) return now === place;
  return now.userId === place.userId && now.versionId === place.versionId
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

type Load = { slug: string; moved: boolean; controller: AbortController; promise: Promise<void> };
let inflight: Load | null = null;
// The newest load of this session; only it may store its result.
let latest: Load | null = null;

/** Loads the course; a second call for the same one shares the load in flight. */
export function loadCourse(slug: string): Promise<void> {
  if (inflight?.slug === slug) return inflight.promise;
  return startLoad(slug, false);
}

// An overtaken load settles with the newest one's result or error; after a sign-out it just ends.
function startLoad(slug: string, moved: boolean): Promise<void> {
  inflight?.controller.abort();
  const mine = { slug, moved, controller: new AbortController() } as Load;
  inflight = mine;
  latest = mine;
  mine.promise = read(mine)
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

type Fetched = Omit<CourseSnapshot, 'slug'>;

async function read(mine: Load): Promise<void> {
  const since = writeSeq;
  const got = await fetchCourse(mine) ?? await fetchCourse(mine);
  if (latest !== mine) return;
  if (got === null) throw new Error('The run changed twice during one load');
  store(mine, got, since);
}

// Null when the student was moved between the requests.
async function fetchCourse({ slug, controller: { signal } }: Load): Promise<Fetched | null> {
  const path = `/api/courses/${encodeURIComponent(slug)}`;
  const my = await api.get<MyVersion>(`${path}/my-version`, { signal });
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
    isActive: my.is_active,
    course: { id: my.course_id, slug: content.course.slug, name: content.course.name },
    version: content.version,
    blocks: content.blocks,
    state,
    miniProjectsByBlockId,
    teachers,
  };
}

function store({ slug, moved }: Load, got: Fetched, since: number): void {
  const open = currentCourse.value;
  const same = open !== null && open.slug === slug && open.versionId === got.versionId && open.runId === got.runId;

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

  currentCourse.value = { slug, ...got, state: same ? keepLocalWrites(got.state, since) : got.state };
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

let moving: { from: Place; promise: Promise<void> } | null = null;

/** A save named a run the student has left: show the new run, or the course list if there is none. */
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
  return path === base || path.startsWith(`${base}/seq/`) || path.startsWith(`${base}/blocks/`);
}

// Shows this course no more; another one may be loading by now.
function forgetCourse(slug: string): void {
  dropShownDrafts(slug);
  if (inflight?.slug === slug) clearCourse();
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
    if (my?.is_active) { await startLoad(slug, true); return; }
    void navigate('/courses', { replace: true, force: true });
    forgetCourse(slug);
    lastShown.delete(slug);
    pushToast(LEFT);
  } catch {
    if (stillIn(from) && onCoursePages(slug)) pushToast(`${MOVED} Reload the page.`, 'error');
  }
}

export type ReloadOutcome = 'done' | 'skipped' | 'failed';

/** Loads `slug` again with no loading screen, only while it is the open course; a failure keeps the page. */
export async function reloadCourse(slug: string | undefined): Promise<ReloadOutcome> {
  // Live preview builds its own snapshot; there is no course to load.
  if (slug === undefined || slug.startsWith('preview:') || currentCourse.value?.slug !== slug) return 'skipped';
  // A load in flight may have read the content before the change: let it land, then load again.
  while (inflight !== null && inflight.slug === slug) await inflight.promise.catch(() => {});
  // Another course is loading, or open: the student has left this one.
  if (inflight !== null || currentCourse.value?.slug !== slug) return 'skipped';
  try {
    const before = currentCourse.value;
    await loadCourse(slug);
    // A load cut short (sign-out, another course) stores no new snapshot.
    return currentCourse.value !== before && currentCourse.value?.slug === slug ? 'done' : 'skipped';
  } catch (e: unknown) {
    // Another course took over, and the error is its own.
    if (latest?.slug !== slug) return 'skipped';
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
  };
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
  entry.is_covered = true;
  wrote(key);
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
export function __test__setSlots(snap: CourseSnapshot | null): void {
  currentCourse.value = snap;
}

// Test seam: forget which run each course was last shown in.
export function __test__forgetCourses(): void {
  lastShown.clear();
}
