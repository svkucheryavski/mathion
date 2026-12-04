// Mounting the whole app on a preview address, with the preview's server mocked.
import { vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import App from '../../App.svelte';
import { api, ApiError } from '../../lib/api';
import { session } from '../../stores/session.svelte';
import { currentCourse } from '../../stores/currentCourse.svelte';
import { currentRoute, __resetGuardsForTests } from '../../lib/router.svelte';
import { __resetStudentSourceForTests } from '../../lib/studentSource';
import { previewMeta, stopSaving } from '../../lib/preview/previewState.svelte';
import { __setPreviewDocumentForTests } from '../../lib/preview/previewDocument';
import { __uninstallPreviewLinksForTests } from '../../lib/preview/previewLinks';
import { __resetPreviewFrameForTests } from '../../components/preview/PreviewFrame.svelte';
import { content, fakeStorage, useStorage } from '../previewFixture';
import { settle } from './settle';
import type { PreviewContent } from '../../lib/types';

export const ADMIN = {
  id: 1, email: 'a@x', full_name: 'A', is_superuser: false, is_disabled: false, photo_url: null,
  has_course_admin: true, has_main_admin: true, has_run_teacher: false,
};

// The fixture plus a second sequence (a page and a quiz with no questions) and an empty one.
export function course(): PreviewContent {
  const c = content();
  c.blocks[0]!.sequences.push(
    { id: 3, title: 'S2', slug: 's2', order: 1, items: [
      { id: 14, sequence_id: 3, title: 'P2', slug: 'p2', order: 0, type: 'static_page', content_md: '', content_html: '<p>Two</p>' },
      { id: 15, sequence_id: 3, title: 'Empty quiz', slug: 'eq', order: 1, type: 'quiz', questions: [] },
    ] },
    { id: 4, title: 'Draft', slug: 'draft', order: 2, items: [] },
  );
  return c;
}

export const REVEAL = {
  item_id: 12,
  questions: [
    { id: 101, type: 'single_choice', text_html: 'a', explanation_html: null, correct_option_ids: [1002], correct_numeric: null, correct_text: null, student_answer: null },
    { id: 102, type: 'numeric_answer', text_html: 'b', explanation_html: null, correct_option_ids: [], correct_numeric: 4, correct_text: null, student_answer: null },
  ],
};

// Serves the preview endpoints; anything else stays pending, so a stray request shows up in the calls.
export function serve(c: PreviewContent = course()): void {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/api/preview/versions/5/content') return structuredClone(c);
    if (url === '/api/preview/items/12/reveal') return structuredClone(REVEAL);
    return new Promise(() => {});
  });
  vi.mocked(api.post).mockImplementation(async (url: string) => {
    if (url === '/api/preview/items/12/check') return { item_id: 12, score_correct: 1, score_total: 2 };
    return new Promise(() => {});
  });
}

export function fail(e: unknown): void {
  vi.mocked(api.get).mockImplementation(async () => { throw e; });
}

export const STUDENT_URL = /\/my-version|\/my-teachers|mini-project|\/api\/versions\/\d+\/(content|state)|\/track$|\/submit$|\/api\/items\/\d+\/reveal/;

export function calls(): string[] {
  return [...vi.mocked(api.get).mock.calls, ...vi.mocked(api.post).mock.calls].map((c) => String(c[0]));
}

let target: HTMLDivElement | null = null;
let app: ReturnType<typeof mount> | null = null;

export function go(path: string): void {
  history.replaceState(null, '', path);
  currentRoute.path = location.pathname;
  currentRoute.search = location.search;
  currentRoute.hash = location.hash;
}

export async function open(path: string, opts: { previewDocument?: boolean } = {}): Promise<HTMLDivElement> {
  __setPreviewDocumentForTests(opts.previewDocument ?? true);
  session.user = ADMIN;
  session.loading = false;
  go(path);
  target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(App, { target });
  await settle();
  flushSync();
  return target;
}

export function resetPreviewApp(): void {
  if (app) unmount(app);
  app = null;
  target?.remove();
  target = null;
  stopSaving();
  __uninstallPreviewLinksForTests();
  __resetStudentSourceForTests();
  __resetPreviewFrameForTests();
  __setPreviewDocumentForTests(false);
  __resetGuardsForTests();
  currentCourse.value = null;
  previewMeta.value = null;
  session.user = null;
  useStorage(fakeStorage());
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
}

export { ApiError };
