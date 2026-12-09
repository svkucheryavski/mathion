import { api } from '../lib/api';
import { ApiError } from '../lib/api';
import { fetchListSwallow403 } from '../lib/studentMiniProjects';
import type {
  BlockContent,
  ItemStateEntry,
  QuizSubmitResponse,
  StudentMiniProjectListItem,
  VersionContent,
  VersionState,
} from '../lib/types';

type CourseSnapshot = {
  slug: string;
  versionId: number;
  course: { id: number; slug: string; name: string };
  version: VersionContent['version'];
  blocks: BlockContent[];
  state: VersionState;
  // Populated by loadCourse from fetchListSwallow403. The detail page's F6
  // guard checks `item` presence before mutating, so an empty map (e.g.,
  // 403-swallow case) is safe.
  miniProjectsByBlockId: Record<string, StudentMiniProjectListItem>;
  // D80: the names of the teachers of the student's run (the course page's
  // Teachers card). Reference only: any failed load leaves [] (no card) and
  // never fails the course load.
  teachers: string[];
};

export const currentCourse = $state<{ value: CourseSnapshot | null }>({ value: null });

type InflightSlot = {
  slug: string;
  promise: Promise<void>;
  controller: AbortController;
};

let inflight: InflightSlot | null = null;

// Progress written here during a load is newer than the state that load read.
let writeSeq = 0;
const lastWrite = new Map<string, number>();
function wrote(key: string): void {
  lastWrite.set(key, ++writeSeq);
}

// Keeps the entries written since `since` into a fetched state, unless the server is ahead.
function keepLocalWrites(state: VersionState, slug: string, versionId: number, since: number): VersionState {
  const old = currentCourse.value;
  if (old === null || old.slug !== slug || old.versionId !== versionId) return state;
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

/**
 * Single-flight + abortable course load.
 *
 * - If an in-flight load for the same slug exists, reuse its promise.
 * - If an in-flight load for a different slug exists, abort it and start a
 *   new one (the new load assigns inflight before awaiting).
 * - Stale-write guard: when a load resolves, compare its captured
 *   `startedSlug` against `inflight?.slug` — if they no longer match, discard
 *   the result silently and do NOT touch `currentCourse.value` (a newer load
 *   is already in flight). Comparing against `currentCourse.value?.slug`
 *   would be wrong: the store may be `null` mid-load.
 */
export function loadCourse(slug: string): Promise<void> {
  if (inflight?.slug === slug) return inflight.promise;
  if (inflight !== null) inflight.controller.abort();

  const startedSlug = slug;
  const startSeq = writeSeq;
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const my = await api.get<{ course_slug: string; course_id: number; version_id: number; is_active: boolean }>(
        `/api/courses/${encodeURIComponent(startedSlug)}/my-version`,
        { signal: controller.signal },
      );
      const [content, state, miniProjectsByBlockId, teachers] = await Promise.all([
        api.get<VersionContent>(`/api/versions/${my.version_id}/content`, { signal: controller.signal }),
        api.get<VersionState>(`/api/versions/${my.version_id}/state`, { signal: controller.signal }),
        fetchListSwallow403(startedSlug, controller.signal),
        api.get<{ full_name: string }[]>(`/api/courses/${encodeURIComponent(startedSlug)}/my-teachers`, { signal: controller.signal })
          .then((rows) => rows.map((r) => r.full_name), () => [] as string[]),
      ]);
      // Stale-write guard.
      if (inflight?.slug !== startedSlug) return;
      currentCourse.value = {
        slug: startedSlug,
        versionId: my.version_id,
        course: { id: my.course_id, slug: content.course.slug, name: content.course.name },
        version: content.version,
        blocks: content.blocks,
        state: keepLocalWrites(state, startedSlug, my.version_id, startSeq),
        miniProjectsByBlockId,
        teachers,
      };
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (e instanceof ApiError) throw e;
      throw e;
    } finally {
      if (inflight?.slug === startedSlug) inflight = null;
    }
  })();

  inflight = { slug: startedSlug, promise, controller };
  return promise;
}

export function clearCourse(): void {
  if (inflight !== null) {
    inflight.controller.abort();
    inflight = null;
  }
  currentCourse.value = null;
  lastWrite.clear();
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
    // A 401 signed the student out: the sign-in page takes over.
    return e instanceof ApiError && e.status === 401 ? 'skipped' : 'failed';
  }
}

export function markItemCovered(itemId: number): void {
  if (currentCourse.value === null) return;
  const entry = currentCourse.value.state.items[String(itemId)];
  if (entry === undefined) return;
  entry.is_covered = true; // deep mutation: $state proxies make this reactive
  wrote(String(itemId));
}

// C13: a submit's attempt is written into the store, so a remounted quiz
// shows the right attempts left, or loads the reveal once they are used up.
// D89: the answers sent go in too, so it can show that result again, as the
// backend's own `last_answers` does after a reload.
// A never-visited quiz may have no entry yet (the state lists only items with
// a record, and the visit write may not have landed): create it, as a visit does.
export function recordQuizAttempt(
  res: QuizSubmitResponse,
  answers: Record<string, number[] | string>,
): void {
  if (currentCourse.value === null) return;
  const items = currentCourse.value.state.items;
  const key = String(res.item_id);
  // VR-B: a late answer to an older submit never overwrites a newer attempt.
  const had = items[key];
  if (had !== undefined && res.attempt_count < had.attempt_count) return;
  items[key] ??= {
    is_covered: true,
    time_spent: 0,
    last_visited_at: new Date().toISOString(),
    attempt_count: 0,
    max_attempts: res.max_attempts,
    last_score: null,
    last_answers: null,
  };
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
  items[key] ??= {
    is_covered: true,
    time_spent: 0,
    last_visited_at: new Date().toISOString(),
    attempt_count: 0,
    max_attempts: max,
    last_score: null,
    last_answers: null,
  };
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
    currentCourse.value.state.items[String(itemId)] = {
      is_covered: false,
      time_spent: 0,
      last_visited_at: new Date().toISOString(),
      attempt_count: 0,
      max_attempts: currentCourse.value.version.max_quiz_attempts,
      last_score: null,
      last_answers: null,
    };
  }
  wrote(String(itemId));
}

// Test seam — bypass loadCourse so unit tests can set fixture state directly.
export function __test__setSlots(snap: CourseSnapshot | null): void {
  currentCourse.value = snap;
}
