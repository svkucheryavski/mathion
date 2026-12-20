// Where the student pages load from and send to; a preview registers its own.
import { loadCourse } from '../stores/currentCourse.svelte';
import { session } from '../stores/session.svelte';
import { api, ApiError } from './api';
import type { PostTrack } from './coverage.svelte';
import { sessionNumber } from './events';
import { switchAccount } from './profile';
import type { Answer, QuizSubmitResponse, QuizRevealResponse } from './types';

export type StudentSource = {
  load(slug: string): Promise<void>;
  track: PostTrack;
  /** `runId`: the run the page was opened for, also in `track`. */
  submit(itemId: number, answers: Record<string, Answer>, runId: number | null): Promise<QuizSubmitResponse>;
  reveal(itemId: number): Promise<QuizRevealResponse>;
  courseBase(slug: string): string;
  showBackToCourses: boolean;
};

export function isOtherAccount(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && e.errorCode === 'other_account';
}

// The request says whose page it is; if someone else has signed in since, the app reloads.
async function own<T>(send: (userId: number | null) => Promise<T>): Promise<T> {
  const startNo = sessionNumber();
  try {
    return await send(session.user?.id ?? null);
  } catch (e: unknown) {
    if (isOtherAccount(e) && startNo === sessionNumber()) void switchAccount();
    throw e;
  }
}

export const defaultSource: StudentSource = {
  load: (slug) => loadCourse(slug),
  // Dynamic import kept from coverage, so posts keep their old timing.
  track: (itemId, payload, runId) => own(async (userId) => {
    // An item closing after a sign-out: someone else may be signed in by now.
    if (userId === null) throw new Error('Nobody is signed in');
    const { api: dynApi } = await import('./api');
    await dynApi.post(`/api/items/${itemId}/track`, { ...payload, run_id: runId, user_id: userId });
  }),
  submit: (itemId, answers, runId) =>
    own((userId) => api.post<QuizSubmitResponse>(`/api/items/${itemId}/submit`, { answers, run_id: runId, user_id: userId })),
  reveal: (itemId) => own((userId) => api.get<QuizRevealResponse>(`/api/items/${itemId}/reveal${userId === null ? '' : `?user_id=${userId}`}`)),
  courseBase: (slug) => `/courses/${slug}`,
  showBackToCourses: true,
};

let registered: StudentSource | null = null;

export function studentSource(): StudentSource {
  return registered ?? defaultSource;
}

export function registerStudentSource(s: StudentSource): void {
  if (registered) throw new Error('A student source is already registered');
  registered = s;
}

export function __resetStudentSourceForTests(): void {
  registered = null;
}
