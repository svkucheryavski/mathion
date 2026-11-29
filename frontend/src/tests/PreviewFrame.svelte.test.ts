import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('../lib/auth.svelte', () => ({
  logout: vi.fn(async () => {}),
  getAuthConfig: vi.fn(async () => ({ send_pin_enabled: true })),
  bootstrapSession: vi.fn(async () => {}),
  requestPin: vi.fn(async () => {}),
  verifyPin: vi.fn(async () => ({})),
}));
vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});
vi.mock('../lib/preview/pageNav', () => ({ fullLoad: vi.fn(), reloadHere: vi.fn() }));

import { api, ApiError } from '../lib/api';
import { fullLoad, reloadHere } from '../lib/preview/pageNav';
import { session } from '../stores/session.svelte';
import { currentCourse, clearCourse } from '../stores/currentCourse.svelte';
import { currentRoute, navigate } from '../lib/router.svelte';
import { studentSource, defaultSource } from '../lib/studentSource';
import { previewKey } from '../lib/preview/previewState.svelte';
import { __setPreviewDocumentForTests } from '../lib/preview/previewDocument';
import PreviewCourseView from '../pages/PreviewCourseView.svelte';
import { entry } from './previewFixture';
import type { StaticPageItem } from '../lib/types';
import { settle } from './support/settle';
import { ADMIN, course, serve, fail, calls, open, resetPreviewApp, STUDENT_URL } from './support/previewApp';

const originalFetch = globalThis.fetch;
let el: HTMLDivElement;
const text = () => el.textContent!.replace(/\s+/g, ' ');
const buttons = () => [...el.querySelectorAll('button')].map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim());
const press = async (name: string) => {
  const b = [...el.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') ?? x.textContent ?? '').trim() === name);
  if (!b) throw new Error(`no button ${name}: ${buttons().join(' | ')}`);
  b.click();
  await settle();
  flushSync();
};

beforeEach(() => {
  globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
  vi.mocked(fullLoad).mockClear();
  vi.mocked(reloadHere).mockClear();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});
afterEach(() => {
  resetPreviewApp();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('preview frame', () => {
  it('in an ordinary document the frame registers nothing and replaces the location', async () => {
    serve();
    el = await open('/preview/v/5', { previewDocument: false });
    expect(reloadHere).toHaveBeenCalledTimes(1);
    expect(api.get).not.toHaveBeenCalled();
    expect(studentSource()).toBe(defaultSource);
    expect(currentCourse.value).toBeNull();
  });

  it('a malformed preview address in an ordinary document loads as a page of its own too', async () => {
    el = await open('/preview/v/abc', { previewDocument: false });
    expect(reloadHere).toHaveBeenCalledTimes(1);
    expect(buttons()).toEqual(['Open the preview']);
    expect(text()).not.toContain('This preview is not available');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('a cancelled replace leaves only the Open the preview button', async () => {
    serve();
    el = await open('/preview/v/5', { previewDocument: false });
    expect(buttons()).toEqual(['Open the preview']);
    expect(text()).not.toContain('Preview of');
    await press('Open the preview');
    expect(reloadHere).toHaveBeenCalledTimes(2);
  });

  it('cold load success shows the bar and the course with no Back to courses', async () => {
    serve();
    el = await open('/preview/v/5');
    expect(text()).toContain('Preview of Algebra · L — nothing is saved');
    expect(text()).toContain('Reload this tab to see your latest saved edits. Close it to end the preview.');
    expect(buttons()).toContain('Start over');
    expect(buttons()).not.toContain('Back to courses');
    expect(el.querySelector('[title="Back to courses"]')).toBeNull();
    expect(el.querySelector('header.app-header')).toBeNull();
    expect(studentSource().courseBase('alg')).toBe('/preview/v/5');
    expect(currentCourse.value?.slug).toBe('preview:5');
  });

  it('disabled, unavailable and malformed addresses show their sentences and no app button', async () => {
    const cases: [string, unknown, string][] = [
      ['/preview/v/5', new ApiError(403, 'This version is disabled'), 'This version is disabled — enable it to preview it.'],
      ['/preview/v/5', new ApiError(403, 'Access denied'), 'This preview is not available. Close this tab.'],
      ['/preview/v/5', new ApiError(404, 'Version not found'), 'This preview is not available. Close this tab.'],
      ['/preview/v/abc', null, 'This preview is not available. Close this tab.'],
      ['/preview/v/0', null, 'This preview is not available. Close this tab.'],
      ['/preview/v/3000000000', null, 'This preview is not available. Close this tab.'],
    ];
    for (const [path, err, sentence] of cases) {
      fail(err);
      el = await open(path);
      expect(text(), path).toContain(sentence);
      expect(buttons(), path).toEqual([]);
      expect(el.querySelector('a'), path).toBeNull();
      if (err === null) expect(api.get).not.toHaveBeenCalled();
      resetPreviewApp();
    }
  });

  it('retry shows Try again and loads again', async () => {
    fail(new TypeError('Failed to fetch'));
    el = await open('/preview/v/5');
    expect(text()).toContain('The preview could not load. Try again.');
    expect(buttons()).toEqual(['Try again']);
    serve();
    await press('Try again');
    expect(text()).toContain('Preview of Algebra · L — nothing is saved');
  });

  it('the frame cold-loads again when the store was cleared by a 401', async () => {
    serve();
    el = await open('/preview/v/5');
    const source = studentSource();
    currentCourse.value!.state.items['11'] = entry({ time_spent: 4 });
    flushSync();
    // What main.ts does on a 401: sign out, clear the store, go to sign-in.
    session.user = null;
    clearCourse();
    await navigate('/login?next=%2Fpreview%2Fv%2F5', { force: true });
    await settle();
    flushSync();
    expect(text()).toContain('Sign in');
    session.user = ADMIN;
    await navigate('/preview/v/5');
    await settle();
    flushSync();
    expect(vi.mocked(api.get).mock.calls.filter((c) => c[0] === '/api/preview/versions/5/content')).toHaveLength(2);
    expect(currentCourse.value?.state.items['11']).toEqual(entry({ time_spent: 4 }));
    expect(studentSource()).toBe(source);
    expect(text()).toContain('Preview of Algebra');
  });

  it('a 401 during the cold load shows no retry sentence on the way to sign-in', async () => {
    vi.mocked(api.get).mockImplementation(async () => {
      session.user = null; // what main.ts does on a 401, before the error reaches the caller
      throw new ApiError(401, 'Not authenticated');
    });
    // The page alone: inside App the sign-in redirect would hide a flash.
    __setPreviewDocumentForTests(true);
    session.user = ADMIN;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const page = mount(PreviewCourseView, { target: host, props: { versionId: '5' } });
    await settle();
    flushSync();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('The preview could not load');
    expect(host.querySelector('button')).toBeNull();
    unmount(page);
    host.remove();
  });

  it('another version in the same page loads as a new page, with a button if the reader stays', async () => {
    serve();
    el = await open('/preview/v/5/seq/2#item=11');
    await navigate('/preview/v/6/seq/2#item=11');
    await settle();
    flushSync();
    // The address is already the new version's, so a reload loads it.
    expect(reloadHere).toHaveBeenCalledTimes(1);
    expect(fullLoad).not.toHaveBeenCalled();
    expect(calls()).not.toContain('/api/preview/versions/6/content');
    expect(buttons()).toEqual(['Open the preview']);
    expect(text()).not.toContain('Preview of');
    await press('Open the preview');
    expect(reloadHere).toHaveBeenCalledTimes(2);
  });

  it('a failure does not carry over to another version in the same frame', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/api/preview/versions/5/content') throw new ApiError(404, 'Version not found');
      return new Promise(() => {});
    });
    el = await open('/preview/v/5');
    expect(text()).toContain('This preview is not available. Close this tab.');
    await navigate('/preview/v/6');
    await settle();
    flushSync();
    expect(calls()).toContain('/api/preview/versions/6/content');
    expect(text()).not.toContain('This preview is not available');
  });

  it('a same-course link in page text stays in the preview after the browser rewrote it', async () => {
    const c = course();
    (c.blocks[0]!.sequences[0]!.items[0] as StaticPageItem).content_html =
      '<p><a id="far" href="/courses/alg/seq/3#item=14">far</a> <a id="near" href="/courses/alg/seq/2#item=13">near</a></p>';
    serve(c);
    el = await open('/preview/v/5/seq/2#item=11');
    vi.spyOn(window, 'scrollTo').mockClear();
    const follow = async (id: string) => {
      const a = el.querySelector<HTMLAnchorElement>(`#${id}`)!;
      a.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      // What a ⌘-click, a middle-click or the status bar would read.
      expect(a.getAttribute('href')).toMatch(/^\/preview\/v\/5\/seq\/[23]#item=1[34]$/);
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      await settle();
      flushSync();
    };
    await follow('near');
    // A same-page anchor: left to the browser, as on a student page (main.ts routes its hashchange).
    expect(location.pathname + location.hash).toBe('/preview/v/5/seq/2#item=13');
    await new Promise((r) => setTimeout(r, 0)); // jsdom fires hashchange as a task
    await settle();
    flushSync();
    expect(text()).toContain('Question 1 of 1');
    el.querySelectorAll<HTMLButtonElement>('nav.strip button')[0]!.click();
    await settle();
    flushSync();
    await follow('far');
    expect([currentRoute.path, currentRoute.hash]).toEqual(['/preview/v/5/seq/3', '#item=14']);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(fullLoad).not.toHaveBeenCalled();
  });

  it('Start over clears and reloads', async () => {
    serve();
    el = await open('/preview/v/5');
    currentCourse.value!.state.items['11'] = entry({ time_spent: 4 });
    flushSync();
    expect(sessionStorage.getItem(previewKey(1, 5))).not.toBeNull();
    await press('Start over');
    expect(currentCourse.value!.state.items).toEqual({});
    expect(sessionStorage.getItem(previewKey(1, 5))).toBeNull();
    expect(vi.mocked(fullLoad).mock.calls).toEqual([['/preview/v/5']]);
  });

  it('no student requests in a preview session', async () => {
    const one = course();
    one.version.max_quiz_attempts = 1;
    serve(one);
    el = await open('/preview/v/5');
    (el.querySelector('a[href="/preview/v/5/seq/2"]') as HTMLAnchorElement).click();
    await settle();
    flushSync();
    expect(currentRoute.path).toBe('/preview/v/5/seq/2');
    expect(text()).toContain('Hi');
    const strip = el.querySelectorAll<HTMLButtonElement>('nav.strip button');
    strip[1]!.click();
    await settle();
    flushSync();
    el.querySelectorAll<HTMLInputElement>('input[type="radio"]')[0]!.click();
    const numeric = el.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    numeric.value = '3';
    numeric.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await press('Submit answer');
    await press('Show correct answers');
    expect(calls()).toContain('/api/preview/items/12/check');
    expect(calls()).toContain('/api/preview/items/12/reveal');
    expect(calls().filter((u) => STUDENT_URL.test(u))).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(currentCourse.value!.state.items['12']).toMatchObject({ attempt_count: 1, last_score: { correct: 1, total: 2 } });
  });

  it('every base-path site stays in the preview', async () => {
    serve();
    el = await open('/preview/v/5');
    expect(el.querySelector('a[href="/preview/v/5/seq/2"]')).not.toBeNull();
    (el.querySelector('a[href="/preview/v/5/seq/2"]') as HTMLAnchorElement).click();
    await settle();
    flushSync();
    expect(el.querySelector('nav.crumbs a')!.getAttribute('href')).toBe('/preview/v/5');

    // Next across sequences: from the last item of S (quiz 13) into S2.
    el.querySelectorAll<HTMLButtonElement>('nav.strip button')[2]!.click();
    await settle();
    flushSync();
    expect(currentRoute.hash).toBe('#item=13');
    await press('Next: P2');
    expect(currentRoute.path).toBe('/preview/v/5/seq/3');

    // Previous across sequences: back into S.
    await press('Previous item');
    expect(currentRoute.path).toBe('/preview/v/5/seq/2');

    // Finish at the end of the course.
    await navigate('/preview/v/5/seq/3#item=15');
    await settle();
    flushSync();
    await press('Finish sequence');
    expect(currentRoute.path).toBe('/preview/v/5');

    // The crumb and "Back to course".
    await navigate('/preview/v/5/seq/2');
    await settle();
    flushSync();
    (el.querySelector('nav.crumbs a') as HTMLAnchorElement).click();
    await settle();
    expect(currentRoute.path).toBe('/preview/v/5');
    await navigate('/preview/v/5/seq/999');
    await settle();
    flushSync();
    expect(text()).toContain('Sequence not found');
    await press('Back to course');
    expect(currentRoute.path).toBe('/preview/v/5');
    expect(fullLoad).not.toHaveBeenCalled();
  });

  it('a draft sequence with no items and a draft quiz with no questions render', async () => {
    serve();
    el = await open('/preview/v/5/seq/4');
    expect(text()).toContain('This sequence has no items yet.');
    await navigate('/preview/v/5/seq/3#item=15');
    await settle();
    flushSync();
    expect(text()).toContain('Empty quiz');
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('run-only parts never show', async () => {
    serve();
    el = await open('/preview/v/5');
    const headings = [...el.querySelectorAll('h2')].map((h) => h.textContent!.trim());
    expect(headings).not.toContain('Coming deadlines');
    expect(headings).not.toContain('Teachers');
    expect(el.querySelector('a[href*="mini-project"]')).toBeNull();
    expect(el.querySelector('[aria-label^="Mini-project"]')).toBeNull();
  });
});
