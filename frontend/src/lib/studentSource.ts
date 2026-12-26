// Where the student pages load from and send to; a page may be given its own, and a preview registers one.
import { getContext, setContext } from 'svelte';
import { loadCourse } from '../stores/currentCourse.svelte';
import { session } from '../stores/session.svelte';
import { api, ApiError } from './api';
import type { PostTrack } from './coverage.svelte';
import { sessionNumber } from './events';
import { switchAccount } from './profile';
import { fetchDetail } from './studentMiniProjects';
import type { Answer, QuizFinishResponse, QuizSubmitResponse, QuizRevealResponse, StudentMiniProjectDetail } from './types';

export type StudentSource = {
  /** Names the page's course in the store. */
  key(slug: string): string;
  /** Nothing is recorded, answered or handed in. */
  readOnly: boolean;
  load(slug: string): Promise<void>;
  track: PostTrack;
  /** `runId`: the run the page was opened for, also in `track`; `attempt`: the attempt count the page showed. */
  submit(itemId: number, answers: Record<string, Answer>, runId: number | null, attempt: number): Promise<QuizSubmitResponse>;
  /** Ends the attempts after the one the page showed; the score stays. */
  finish(itemId: number, attempt: number, runId: number | null): Promise<QuizFinishResponse>;
  /** Whether an earlier answer of this quiz is still being checked (Live preview). */
  busy(itemId: number): boolean;
  reveal(itemId: number): Promise<QuizRevealResponse>;
  fetchDetail(slug: string, blockSlug: string): Promise<StudentMiniProjectDetail>;
  courseBase(slug: string): string;
  miniProjectHref(slug: string, blockSlug: string): string;
  showBackToCourses: boolean;
};

export function isOtherAccount(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && e.errorCode === 'other_account';
}

// The request says whose page it is; if someone else has signed in since, the app reloads.
export async function own<T>(send: (userId: number | null) => Promise<T>): Promise<T> {
  const startNo = sessionNumber();
  try {
    return await send(session.user?.id ?? null);
  } catch (e: unknown) {
    if (isOtherAccount(e) && startNo === sessionNumber()) void switchAccount();
    throw e;
  }
}

export const defaultSource: StudentSource = {
  key: (slug) => slug,
  readOnly: false,
  load: (slug) => loadCourse(slug),
  // Dynamic import kept from coverage, so posts keep their old timing.
  track: (itemId, payload, runId) => own(async (userId) => {
    // An item closing after a sign-out: someone else may be signed in by now.
    if (userId === null) throw new Error('Nobody is signed in');
    const { api: dynApi } = await import('./api');
    await dynApi.post(`/api/items/${itemId}/track`, { ...payload, run_id: runId, user_id: userId });
  }),
  submit: (itemId, answers, runId, attempt) =>
    own((userId) => api.post<QuizSubmitResponse>(`/api/items/${itemId}/submit`,
      { answers, run_id: runId, user_id: userId, attempt })),
  finish: (itemId, attempt, runId) =>
    own((userId) => api.post<QuizFinishResponse>(`/api/items/${itemId}/finish`, { attempt, run_id: runId, user_id: userId })),
  busy: () => false,
  reveal: (itemId) => own((userId) => api.get<QuizRevealResponse>(`/api/items/${itemId}/reveal${userId === null ? '' : `?user_id=${userId}`}`)),
  fetchDetail: (slug, blockSlug) => fetchDetail(slug, blockSlug),
  courseBase: (slug) => `/courses/${slug}`,
  miniProjectHref: (slug, blockSlug) =>
    `/courses/${encodeURIComponent(slug)}/blocks/${encodeURIComponent(blockSlug)}/mini-project`,
  showBackToCourses: true,
};

let registered: StudentSource | null = null;

export function studentSource(): StudentSource {
  return registered ?? defaultSource;
}

const SOURCE = Symbol('student source');

/** Gives a page and everything in it its own source. Call it while the page is set up. */
export function provideStudentSource(s: StudentSource): void {
  setContext(SOURCE, s);
}

/** The page's source, kept as long as the component lives. */
export function useStudentSource(): StudentSource {
  return getContext<StudentSource | undefined>(SOURCE) ?? studentSource();
}

export function registerStudentSource(s: StudentSource): void {
  if (registered) throw new Error('A student source is already registered');
  registered = s;
}

export function __resetStudentSourceForTests(): void {
  registered = null;
}
