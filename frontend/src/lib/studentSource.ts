// Where the student pages load from and send to; a preview registers its own.
import { loadCourse } from '../stores/currentCourse.svelte';
import { api } from './api';
import type { PostTrack } from './coverage.svelte';
import type { QuizSubmitResponse, QuizRevealResponse } from './types';

export type StudentSource = {
  load(slug: string): Promise<void>;
  track: PostTrack;
  submit(itemId: number, answers: Record<string, number[] | string>): Promise<QuizSubmitResponse>;
  reveal(itemId: number): Promise<QuizRevealResponse>;
  courseBase(slug: string): string;
  showBackToCourses: boolean;
};

export const defaultSource: StudentSource = {
  load: (slug) => loadCourse(slug),
  // Dynamic import kept from coverage, so posts keep their old timing.
  track: async (itemId, payload) => {
    const { api: dynApi } = await import('./api');
    await dynApi.post(`/api/items/${itemId}/track`, payload);
  },
  submit: (itemId, answers) => api.post<QuizSubmitResponse>(`/api/items/${itemId}/submit`, { answers }),
  reveal: (itemId) => api.get<QuizRevealResponse>(`/api/items/${itemId}/reveal`),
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
