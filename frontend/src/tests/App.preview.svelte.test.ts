import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';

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

import { api } from '../lib/api';
import { fullLoad } from '../lib/preview/pageNav';
import { currentCourse } from '../stores/currentCourse.svelte';
import { navigate } from '../lib/router.svelte';
import { settle } from './support/settle';
import { serve, calls, open, resetPreviewApp, STUDENT_URL } from './support/previewApp';

const originalFetch = globalThis.fetch;
let el: HTMLDivElement;
let now = 0;

beforeEach(() => {
  globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
  vi.mocked(fullLoad).mockClear();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  resetPreviewApp();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('App in a preview document', () => {
  it('header and footer hidden on preview paths', async () => {
    serve();
    for (const path of ['/preview/v/5', '/preview/v/5/seq/2']) {
      el = await open(path);
      expect(el.querySelector('header.app-header'), path).toBeNull();
      expect(el.querySelector('footer.powered'), path).toBeNull();
      expect(el.textContent, path).toContain('Preview of Algebra');
      resetPreviewApp();
      serve();
    }
  });

  it('leaving the preview sends no student request', async () => {
    serve();
    el = await open('/preview/v/5/seq/2');
    expect(el.textContent).toContain('Hi');
    now = 5000;
    await navigate('/courses');
    await settle();
    flushSync();
    expect(el.querySelector('h1')?.textContent).not.toBe('Your courses');
    expect(vi.mocked(fullLoad).mock.calls).toEqual([['/courses']]);
    // The torn-down page's flush went to the preview source, not /track.
    expect(currentCourse.value!.state.items['11']!.time_spent).toBe(5);
    expect(calls().filter((u) => STUDENT_URL.test(u))).toEqual([]);
    expect(api.post).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(el.querySelector('a[href="/courses"]')).not.toBeNull();
  });

  it('the leave link loads its address, even a lesson of the previewed course', async () => {
    serve();
    el = await open('/preview/v/5/seq/2#item=11');
    await navigate('/courses/alg/seq/2#item=11');
    await settle();
    flushSync();
    expect(vi.mocked(fullLoad).mock.calls).toEqual([['/courses/alg/seq/2#item=11']]);
    // The reader cancelled the leave prompt and follows the link instead.
    const a = el.querySelector<HTMLAnchorElement>('a[href="/courses/alg/seq/2#item=11"]')!;
    a.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(a.getAttribute('href')).toBe('/courses/alg/seq/2#item=11');
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    flushSync();
    expect(vi.mocked(fullLoad).mock.calls).toEqual([['/courses/alg/seq/2#item=11'], ['/courses/alg/seq/2#item=11']]);
    expect(location.pathname).toBe('/courses/alg/seq/2');
  });

  it('the sign-in page is the one in-app exit', async () => {
    serve();
    el = await open('/preview/v/5');
    await navigate('/login?next=%2Fpreview%2Fv%2F5', { force: true });
    await settle();
    flushSync();
    expect(el.textContent).toContain('Sign in');
    expect(fullLoad).not.toHaveBeenCalled();
  });

  it('an ordinary document is unaffected', async () => {
    vi.mocked(api.get).mockImplementation(() => new Promise(() => {}));
    el = await open('/courses', { previewDocument: false });
    expect(el.querySelector('header.app-header')).not.toBeNull();
    expect(fullLoad).not.toHaveBeenCalled();
    expect(el.textContent).not.toContain('Preview of');
  });
});
