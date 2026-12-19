import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import App from '../App.svelte';
import { session } from '../stores/session.svelte';
import { onUnauthorized, setSessionBusy, sessionNumber } from '../lib/events';
import { verifyPin } from '../lib/auth.svelte';
import { pushToast } from '../stores/toasts.svelte';
import { api } from '../lib/api';
import { currentRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { settle } from './support/settle';

// One shared logout(): while it runs only the loading state shows; when the request settles the address is /login.
const originalFetch = globalThis.fetch;
let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let endLogout: { ok: () => void; fail: () => void };
let quizAnswers: ((r: Response) => void)[] = [];
const signedOut = vi.fn();

const USER = {
  id: 1, email: 'u@x', full_name: 'U', is_superuser: true, is_disabled: false, photo: null,
  has_course_admin: true, has_main_admin: true, has_run_teacher: false,
};

function go(path: string) {
  history.replaceState(null, '', path);
  currentRoute.path = location.pathname;
  currentRoute.search = location.search;
  currentRoute.hash = location.hash;
}

function fakeFetch(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  if (url.endsWith('/api/auth/logout')) {
    return new Promise((res, rej) => {
      endLogout = { ok: () => res(new Response(null, { status: 204 })), fail: () => rej(new TypeError('offline')) };
    });
  }
  if (url.endsWith('/submit')) return new Promise((res) => { quizAnswers.push(res); });
  if (url.endsWith('/api/auth/verify-pin')) {
    return Promise.resolve(new Response(JSON.stringify({ user: { ...USER, id: 2, email: 'next@x' } }), { status: 200 }));
  }
  if (url.endsWith('/api/auth/config')) {
    return Promise.resolve(new Response(JSON.stringify({ send_pin_enabled: true, longest_sign_in_days: 30 }), { status: 200 }));
  }
  return new Promise(() => {});
}

function button(text: string): HTMLButtonElement {
  const b = Array.from(target.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === text);
  expect(b, text).toBeDefined();
  return b as HTMLButtonElement;
}

function onlyLoading(): void {
  expect(target.querySelector('.loading')).not.toBeNull();
  expect(target.querySelector('header')).toBeNull();
  expect(target.querySelector('.superuser')).toBeNull();
  expect(target.querySelector('input')).toBeNull();
  expect(target.querySelector('footer')).toBeNull();
  expect(target.querySelector('.toaster')).toBeNull();
}

beforeEach(() => {
  __resetGuardsForTests();
  globalThis.fetch = vi.fn(fakeFetch) as unknown as typeof fetch;
  signedOut.mockReset();
  quizAnswers = [];
  onUnauthorized(signedOut);
  target = document.createElement('div');
  document.body.appendChild(target);
  session.loading = false;
  session.user = { ...USER } as typeof session.user;
});
afterEach(() => {
  vi.restoreAllMocks();
  if (component) { unmount(component); component = null; }
  target.remove();
  globalThis.fetch = originalFetch;
  session.user = null;
  session.loading = false;
  session.loggingOut = false;
  session.switching = false;
  setSessionBusy(false);
});

describe.each([
  ['the header', '/courses', 'Logout'],
  ['the panel', '/superuser/tok', 'Sign out'],
])('Log out from %s', (_where, path, label) => {
  it.each(['ok', 'fail'] as const)('blocks the app until the request settles (%s), then shows /login', async (how) => {
    go(path);
    component = mount(App, { target });
    await settle();
    const quiz = api.post('/api/items/1/submit', { answers: [] }).catch(() => {});
    pushToast('Saved');
    const before = sessionNumber();
    const replaced = vi.spyOn(history, 'replaceState');
    const pushed = vi.spyOn(history, 'pushState');
    button(label).click();
    await settle();
    expect(sessionNumber()).toBeGreaterThan(before);
    onlyLoading();
    expect(location.pathname).toBe(path);
    // One sent before Log out, one sent while it runs: neither 401 counts.
    const during = api.post('/api/items/2/submit', { answers: [] }).catch(() => {});
    await Promise.resolve();
    for (const answer of quizAnswers) answer(new Response('{}', { status: 401 }));
    await quiz;
    await during;
    await settle();
    expect(signedOut).not.toHaveBeenCalled();
    onlyLoading();
    expect(location.pathname).toBe(path);

    endLogout[how]();
    await settle();
    expect(location.pathname + location.search).toBe('/login');
    expect(session.user).toBeNull();
    expect(target.querySelector('input[type="email"]')).not.toBeNull();
    expect(signedOut).not.toHaveBeenCalled();
    // The old address is replaced, so Back never reaches it.
    expect(replaced).toHaveBeenCalledWith(null, '', '/login');
    expect(pushed).not.toHaveBeenCalled();
  });

  it('an answer from before Log out leaves the next sign-in alone; a new one still signs out', async () => {
    go(path);
    component = mount(App, { target });
    await settle();
    const old = api.post('/api/items/1/submit', { answers: [] }).catch(() => {});
    button(label).click();
    await settle();
    endLogout.ok();
    await settle();
    await verifyPin('next@x', '123456', 1);
    await settle();
    quizAnswers[0](new Response('{}', { status: 401 }));
    await old;
    await settle();
    expect(signedOut).not.toHaveBeenCalled();
    expect(session.user?.email).toBe('next@x');
    // Log out released its hold: the new session's own 401 counts.
    const fresh = api.post('/api/items/2/submit', { answers: [] }).catch(() => {});
    await Promise.resolve();
    quizAnswers[1](new Response('{}', { status: 401 }));
    await fresh;
    expect(signedOut).toHaveBeenCalledTimes(1);
  });
});

describe('an account switch', () => {
  it('shows only the loading state until the reload', async () => {
    const { switchAccount, pageReload } = await import('../lib/profile');
    let atReload = false;
    const reload = vi.spyOn(pageReload, 'reload').mockImplementation(() => {
      onlyLoading();
      atReload = true;
    });
    go('/courses');
    component = mount(App, { target });
    await settle();
    pushToast('Saved');
    await switchAccount();
    await settle();
    onlyLoading();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(atReload).toBe(true);
    expect(session.user).not.toBeNull();
  });
});
