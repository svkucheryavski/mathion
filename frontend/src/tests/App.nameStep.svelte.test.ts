import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import App from '../App.svelte';
import { session } from '../stores/session.svelte';
import { currentRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { __setPreviewDocumentForTests } from '../lib/preview/previewDocument';
import { settle } from './support/settle';

// Spec §4 "When": a signed-in person without a name goes to /welcome first; the page they asked for never mounts.
const originalFetch = globalThis.fetch;
let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let urls: string[];

const NAMELESS = {
  id: 5, email: 'n@x', full_name: '', is_superuser: false, is_disabled: false, photo: null,
  has_course_admin: false, has_main_admin: false, has_run_teacher: false,
};

function go(path: string) {
  history.replaceState(null, '', path);
  currentRoute.path = location.pathname;
  currentRoute.search = location.search;
  currentRoute.hash = location.hash;
}

beforeEach(() => {
  __resetGuardsForTests();
  urls = [];
  globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/api/auth/me')) return Promise.resolve(new Response(JSON.stringify(NAMELESS), { status: 200 }));
    if (url.endsWith('/api/auth/config')) {
      return Promise.resolve(new Response(JSON.stringify({ send_pin_enabled: true, longest_sign_in_days: 30 }), { status: 200 }));
    }
    return new Promise(() => {});
  }) as unknown as typeof fetch;
  target = document.createElement('div');
  document.body.appendChild(target);
  session.loading = false;
  session.user = { ...NAMELESS } as typeof session.user;
});
afterEach(() => {
  vi.restoreAllMocks();
  if (component) { unmount(component); component = null; }
  target.remove();
  globalThis.fetch = originalFetch;
  session.user = null;
  __setPreviewDocumentForTests(false);
});

describe('the name step guard', () => {
  it('sends a nameless person from a course to /welcome, replacing the address; the course page never starts', async () => {
    go('/courses/alg');
    const push = vi.spyOn(history, 'pushState');
    component = mount(App, { target });
    await settle();
    expect(location.pathname + location.search).toBe('/welcome?next=%2Fcourses%2Falg');
    expect(push).not.toHaveBeenCalled();
    expect(urls.filter((u) => u.includes('/api/courses'))).toEqual([]);
    expect(target.querySelector('header')).toBeNull();
    expect(target.textContent).toContain('Enter your name as your teachers should see it.');
  });

  it('keeps the query and fragment in next', async () => {
    go('/courses/alg?tab=a#b');
    component = mount(App, { target });
    await settle();
    expect(new URLSearchParams(location.search).get('next')).toBe('/courses/alg?tab=a#b');
  });

  it('a name of only spaces counts as no name', async () => {
    session.user = { ...NAMELESS, full_name: '   ' } as typeof session.user;
    go('/courses/alg');
    component = mount(App, { target });
    await settle();
    expect(location.pathname + location.search).toBe('/welcome?next=%2Fcourses%2Falg');
  });

  it('a person with a name is left alone', async () => {
    session.user = { ...NAMELESS, full_name: 'Nina' } as typeof session.user;
    go('/courses');
    component = mount(App, { target });
    await settle();
    expect(location.pathname).toBe('/courses');
  });

  it.each([
    ['the sign-in page', '/login'],
    ['the superuser panel', '/superuser/tok'],
    ['a path with no page', '/no/such/page/here/at/all'],
  ])('does not apply on %s', async (_what, path) => {
    go(path);
    component = mount(App, { target });
    await settle();
    expect(location.pathname).toBe(path);
  });

  it('does not apply in a live preview tab', async () => {
    __setPreviewDocumentForTests(true);
    go('/preview/v/3');
    component = mount(App, { target });
    await settle();
    expect(location.pathname).toBe('/preview/v/3');
  });

  it('a preview address opened in an ordinary tab still gets the step', async () => {
    go('/preview/v/3');
    component = mount(App, { target });
    await settle();
    expect(location.pathname + location.search).toBe('/welcome?next=%2Fpreview%2Fv%2F3');
  });

  it('on /welcome itself the page shows without the header, with the footer', async () => {
    go('/welcome?next=%2Fcourses');
    component = mount(App, { target });
    await settle();
    expect(location.pathname).toBe('/welcome');
    expect(target.querySelector('header')).toBeNull();
    expect(target.querySelector('footer')).not.toBeNull();
    expect(target.querySelector('h1')?.textContent).toMatch(/^Welcome to /);
  });

  it('/welcome/ with a trailing slash is the welcome page too: no second redirect, no header', async () => {
    go('/welcome/?next=%2Fcourses%2Falg');
    component = mount(App, { target });
    await settle();
    expect(location.pathname + location.search).toBe('/welcome/?next=%2Fcourses%2Falg');
    expect(target.querySelector('header')).toBeNull();
    expect(target.querySelector('h1')?.textContent).toMatch(/^Welcome to /);
  });
});
