import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

vi.mock('../lib/photoPrep', async (orig) => ({
  ...(await orig<typeof import('../lib/photoPrep')>()),
  preparePhoto: vi.fn(),
}));

import Welcome from '../pages/Welcome.svelte';
import { preparePhoto, PhotoPrepError, PHOTO_TOO_BIG_FILE } from '../lib/photoPrep';
import { session } from '../stores/session.svelte';
import { currentRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { onUnauthorized, bumpSession, setSessionBusy } from '../lib/events';
import { pageReload } from '../lib/profile';
import { branding } from '../lib/branding.svelte';
import { settle } from './support/settle';

// Spec §4: the welcome page asks for a name (and optionally a photo) before anything else.
const originalFetch = globalThis.fetch;
let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let calls: { method: string; url: string; body: unknown }[];
type Reply = () => Promise<Response>;
let replies: Record<string, Reply[]>;
const signedOut = vi.fn();

const NAMELESS = {
  id: 5, email: 'n@x', full_name: '', is_superuser: false, is_disabled: false, photo: null,
  has_course_admin: false, has_main_admin: false, has_run_teacher: false,
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const named = (name: string, extra: Record<string, unknown> = {}) => ({ ...NAMELESS, full_name: name, ...extra });

/** Queue an answer for "METHOD /path" (query left out); unqueued requests wait for ever. */
function answer(key: string, reply: Reply) {
  (replies[key] ??= []).push(reply);
}
function held(key: string) {
  let release!: (r: Response) => void;
  answer(key, () => new Promise<Response>((res) => { release = res; }));
  return (r: Response) => release(r);
}

function go(path: string) {
  history.replaceState(null, '', path);
  currentRoute.path = location.pathname;
  currentRoute.search = location.search;
  currentRoute.hash = location.hash;
}

function show(path = '/welcome?next=%2Fcourses%2Falg') {
  go(path);
  component = mount(Welcome, { target });
}

const text = () => (target.textContent ?? '').replace(/\s+/g, ' ');
const nameInput = () => target.querySelector('input[name="full_name"]') as HTMLInputElement;
function type(v: string) {
  const i = nameInput();
  i.value = v;
  i.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
function button(label: string): HTMLButtonElement {
  const b = Array.from(target.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === label);
  expect(b, label).toBeDefined();
  return b as HTMLButtonElement;
}
const hasButton = (label: string) =>
  Array.from(target.querySelectorAll('button')).some((x) => (x.textContent ?? '').trim() === label);
async function pick() {
  const input = target.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'me.jpg', { type: 'image/jpeg' })], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}
const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url}`);
const here = () => location.pathname + location.search;

beforeEach(() => {
  __resetGuardsForTests();
  calls = [];
  replies = {};
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body });
    const key = `${method} ${url.split('?')[0]}`;
    const queued = replies[key]?.shift();
    if (queued) return queued();
    if (key === 'GET /api/auth/me') return json(200, session.user ?? NAMELESS);
    if (key === 'POST /api/auth/logout') return new Response(null, { status: 204 });
    if (key === 'GET /api/auth/config') return json(200, { send_pin_enabled: true, longest_sign_in_days: 30 });
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  signedOut.mockReset();
  onUnauthorized(signedOut);
  vi.spyOn(pageReload, 'reload').mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => 'blob:p');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(preparePhoto).mockReset();
  vi.mocked(preparePhoto).mockResolvedValue(new Blob(['j'], { type: 'image/jpeg' }));
  branding.name = 'Algebra School';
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
  session.loggingOut = false;
  session.switching = false;
  setSessionBusy(false);
  branding.name = 'Mathion';
});

describe('the welcome page', () => {
  it('asks for a name, offers a photo, Continue and Log out', async () => {
    show();
    await settle();
    expect(target.querySelector('h1')?.textContent).toBe('Welcome to Algebra School');
    expect(text()).toContain('Enter your name as your teachers should see it.');
    const label = target.querySelector(`label[for="${nameInput().id}"]`);
    expect(label?.textContent).toBe('Name');
    expect(nameInput().getAttribute('maxlength')).toBe('200');
    expect(nameInput().getAttribute('autocomplete')).toBe('name');
    expect(hasButton('Choose photo')).toBe(true);
    expect(hasButton('Continue')).toBe(true);
    expect(hasButton('Log out')).toBe(true);
    expect(hasButton('Skip photo')).toBe(false);
  });

  it('an empty name says "Enter your name" and sends nothing', async () => {
    show();
    await settle();
    type('   ');
    button('Continue').click();
    await settle();
    expect(target.querySelector('[role="alert"]')?.textContent).toBe('Enter your name');
    expect(writes()).toEqual([]);
  });

  it('Continue saves the name for this account, then goes to next, replacing the address', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    show();
    await settle();
    const push = vi.spyOn(history, 'pushState');
    type('  Nina ');
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5']);
    expect(JSON.parse(String(calls.find((c) => c.method === 'PATCH')!.body))).toEqual({ full_name: 'Nina' });
    expect(session.user?.full_name).toBe('Nina');
    expect(here()).toBe('/courses/alg');
    expect(push).not.toHaveBeenCalled();
  });

  it('a refused name shows the server\'s sentence and stays', async () => {
    answer('PATCH /api/auth/me', async () => json(422, { detail: [{ msg: 'Value error, Use at least one letter or digit' }] }));
    show();
    await settle();
    type('!!!');
    button('Continue').click();
    await settle();
    expect(target.querySelector('[role="alert"]')?.textContent).toBe('Use at least one letter or digit');
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
  });

  it('Continue saves the name, then the photo, then goes on', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=ab' })));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5']);
    expect(calls[calls.length - 1].body).toBeInstanceOf(Blob);
    expect(session.user?.photo).toBe('/api/users/5/photo?v=ab');
    expect(here()).toBe('/courses/alg');
  });

  it('a failed photo keeps the person on the step; Continue retries only the photo; Skip photo goes on', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
    expect(session.user?.full_name).toBe('Nina');
    expect(target.querySelector('[role="alert"]')?.textContent).toBe('This photo is too large.');
    expect(hasButton('Skip photo')).toBe(true);
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5', 'POST /api/auth/me/photo?for=5']);
    button('Skip photo').click();
    await settle();
    expect(writes()).toHaveLength(3);
    expect(here()).toBe('/courses/alg');
  });

  it('Continue waits for a picture still being prepared', async () => {
    let finish!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((res) => { finish = res; }));
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual([]);
    finish(new Blob(['j'], { type: 'image/jpeg' }));
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5']);
  });

  it('a refused picture stops Continue once; the next Continue goes on without it', async () => {
    vi.mocked(preparePhoto).mockRejectedValueOnce(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual([]);
    expect(text()).toContain(PHOTO_TOO_BIG_FILE);
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5']);
    expect(here()).toBe('/courses/alg');
  });

  it('after a good picture and a refused one, Remove lets Continue go on', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    await pick();
    vi.mocked(preparePhoto).mockRejectedValueOnce(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    await pick();
    button('Remove').click();
    await settle();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5']);
    expect(here()).toBe('/courses/alg');
  });

  it('a saved photo can be removed on the step', async () => {
    session.user = { ...NAMELESS, photo: '/api/users/5/photo?v=ab' } as typeof session.user;
    answer('PATCH /api/auth/me', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=ab' })));
    answer('DELETE /api/auth/me/photo', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    button('Remove').click();
    await settle();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'DELETE /api/auth/me/photo?for=5']);
    expect(session.user?.photo).toBeNull();
  });

  it('409 other_account on a save switches accounts', async () => {
    answer('PATCH /api/auth/me', async () => json(409, { detail: 'You are signed in as someone else now.', error_code: 'other_account' }));
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['POST', 'a new photo'],
    ['DELETE', 'a removed photo'],
  ])('a live 401 on the %s for %s goes to sign-in; a live 409 switches accounts', async (method) => {
    for (const [status, body] of [[401, { detail: 'x' }], [409, { detail: 'x', error_code: 'other_account' }]] as const) {
      session.user = { ...NAMELESS, photo: method === 'DELETE' ? '/api/users/5/photo?v=ab' : null } as typeof session.user;
      answer('PATCH /api/auth/me', async () => json(200, named('Nina', { photo: session.user?.photo ?? null })));
      answer(`${method} /api/auth/me/photo`, async () => json(status, body));
      show();
      await settle();
      type('Nina');
      if (method === 'POST') await pick(); else button('Remove').click();
      await settle();
      button('Continue').click();
      await settle();
      if (status === 401) expect(signedOut).toHaveBeenCalledTimes(1);
      else await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
      expect(target.querySelector('[role="alert"]')).toBeNull();
      unmount(component!);
      component = null;
      session.switching = false;
      setSessionBusy(false);
    }
  });

  it('a 401 on a save goes to sign-in', async () => {
    answer('PATCH /api/auth/me', async () => json(401, { detail: 'x' }));
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    expect(signedOut).toHaveBeenCalledTimes(1);
  });
});

describe('after a failed photo', () => {
  it('Continue uploads the good picture after a later one was refused (Task 6 carry)', async () => {
    const a = new Blob(['A'], { type: 'image/jpeg' });
    vi.mocked(preparePhoto).mockResolvedValueOnce(a).mockRejectedValueOnce(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=aa' })));
    show();
    await settle();
    type('Nina');
    await pick();
    await pick();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual([]);
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5']);
    expect(calls[calls.length - 1].body).toBe(a);
    expect(here()).toBe('/courses/alg');
  });

  it('a removal still to be saved keeps the photo out of the preview when the name save brings it back', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => { throw new TypeError('Failed to fetch'); });
    answer('PATCH /api/auth/me', async () => json(200, named('Mina', { photo: '/api/users/5/photo?v=b' })));
    answer('DELETE /api/auth/me/photo', async () => json(500, { detail: 'x' }));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    button('Remove').click();
    type('Mina');
    button('Continue').click();
    await settle();
    expect(writes().at(-1)).toBe('DELETE /api/auth/me/photo?for=5');
    expect(session.user).toMatchObject({ full_name: 'Mina', photo: '/api/users/5/photo?v=b' });
    expect(target.querySelector('.photo-preview img')).toBeNull();
  });

  it('a name edited after the photo failed is saved by Skip photo', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    answer('PATCH /api/auth/me', async () => json(200, named('Mina')));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    type('Mina');
    button('Skip photo').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5', 'PATCH /api/auth/me?for=5']);
    expect(JSON.parse(String(calls[calls.length - 1].body))).toEqual({ full_name: 'Mina' });
    expect(session.user?.full_name).toBe('Mina');
    expect(here()).toBe('/courses/alg');
  });

  it('a refused name on Skip photo shows the sentence and stays', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    answer('PATCH /api/auth/me', async () => json(422, { detail: [{ msg: 'Value error, Use at least one letter or digit' }] }));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    type('!!!');
    button('Skip photo').click();
    await settle();
    expect(target.querySelector('[role="alert"]')?.textContent).toBe('Use at least one letter or digit');
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
  });

  it('a name change whose answer was lost is sent again even when changed back', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    answer('PATCH /api/auth/me', async () => { throw new TypeError('Failed to fetch'); });
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    type('Mina');
    button('Skip photo').click();
    await settle();
    type('Nina');
    button('Skip photo').click();
    await settle();
    expect(writes().filter((w) => w.startsWith('PATCH'))).toHaveLength(3);
    expect(JSON.parse(String(calls.filter((c) => c.method === 'PATCH')[2].body))).toEqual({ full_name: 'Nina' });
    expect(here()).toBe('/courses/alg');
  });
});

describe('late answers', () => {
  it('Remove after an upload whose answer was lost still deletes the photo', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => { throw new TypeError('Failed to fetch'); });
    answer('DELETE /api/auth/me/photo', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    button('Remove').click();
    await settle();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5', 'DELETE /api/auth/me/photo?for=5']);
    expect(here()).toBe('/courses/alg');
  });

  // Owner ruling: after an upload whose outcome is unknown, Skip photo deletes nothing and shows what is stored.
  it.each([
    ['a lost answer', async () => { throw new TypeError('Failed to fetch'); }],
    ['a server error', async () => json(502, { detail: 'Bad gateway' })],
  ])('Skip photo after %s deletes nothing and shows the photo the server stored', async (_what, failed) => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', failed as Reply);
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    answer('GET /api/auth/me', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=b' })));
    button('Skip photo').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5']);
    expect(session.user?.photo).toBe('/api/users/5/photo?v=b');
    expect(here()).toBe('/courses/alg');
  });

  it('Skip photo after a lost replacement shows the photo the server now has', async () => {
    session.user = { ...NAMELESS, photo: '/api/users/5/photo?v=a' } as typeof session.user;
    answer('PATCH /api/auth/me', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=a' })));
    answer('POST /api/auth/me/photo', async () => { throw new TypeError('Failed to fetch'); });
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    answer('GET /api/auth/me', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=b' })));
    button('Skip photo').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/me/photo?for=5']);
    expect(session.user?.photo).toBe('/api/users/5/photo?v=b');
    expect(here()).toBe('/courses/alg');
  });

  it('Skip photo after a removal whose answer was lost shows what the server has', async () => {
    session.user = { ...NAMELESS, photo: '/api/users/5/photo?v=a' } as typeof session.user;
    answer('PATCH /api/auth/me', async () => json(200, named('Nina', { photo: '/api/users/5/photo?v=a' })));
    answer('DELETE /api/auth/me/photo', async () => { throw new TypeError('Failed to fetch'); });
    show();
    await settle();
    type('Nina');
    button('Remove').click();
    await settle();
    button('Continue').click();
    await settle();
    answer('GET /api/auth/me', async () => json(200, named('Nina')));
    button('Skip photo').click();
    await settle();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'DELETE /api/auth/me/photo?for=5']);
    expect(session.user?.photo).toBeNull();
    expect(here()).toBe('/courses/alg');
  });

  it.each([
    ['a stored photo', () => json(200, named('Nina', { photo: '/api/users/5/photo?v=b' }))],
    ['another account', () => json(200, { ...NAMELESS, id: 9 })],
    ['a 401', () => json(401, { detail: 'x' })],
    ['a server error', () => json(500, { detail: 'boom' })],
  ])('a late re-read answer (%s) after signing back in, or after the page closed, does nothing', async (_what, reply) => {
    for (const close of ['sign-in again', 'unmount']) {
      replies = {};
      calls = [];
      session.user = { ...NAMELESS } as typeof session.user;
      answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
      answer('POST /api/auth/me/photo', async () => { throw new TypeError('Failed to fetch'); });
      go('/welcome?next=%2Fcourses%2Falg');
      component = mount(Welcome, { target });
      await settle();
      type('Nina');
      await pick();
      button('Continue').click();
      await settle();
      const release = held('GET /api/auth/me');
      button('Skip photo').click();
      await settle();
      const before = session.user;
      if (close === 'unmount') { unmount(component!); component = null; } else { bumpSession(); bumpSession(); }
      release(reply());
      await settle();
      expect(session.user).toBe(before);
      expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
      if (component) { unmount(component); component = null; }
    }
    expect(signedOut).not.toHaveBeenCalled();
    expect(pageReload.reload).not.toHaveBeenCalled();
  });

  it('Skip photo after a refused upload goes on without asking the server again', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    const gets = calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/auth/me')).length;
    button('Skip photo').click();
    await settle();
    expect(calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/auth/me')).length).toBe(gets);
    expect(here()).toBe('/courses/alg');
  });

  it('a failed re-read on Skip photo still goes on; a 401 goes to sign-in; another account reloads', async () => {
    const ends: string[] = [];
    for (const reply of [
      async () => json(500, { detail: 'boom' }),
      async () => json(401, { detail: 'x' }),
      async () => json(200, { ...NAMELESS, id: 9 }),
    ]) {
      replies = {};
      session.user = { ...NAMELESS } as typeof session.user;
      answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
      answer('POST /api/auth/me/photo', async () => { throw new TypeError('Failed to fetch'); });
      go('/welcome?next=%2Fcourses%2Falg');
      component = mount(Welcome, { target });
      await settle();
      type('Nina');
      await pick();
      button('Continue').click();
      await settle();
      answer('GET /api/auth/me', reply);
      button('Skip photo').click();
      await settle();
      ends.push(here());
      unmount(component!);
      component = null;
    }
    expect(ends).toEqual(['/courses/alg', '/welcome?next=%2Fcourses%2Falg', '/welcome?next=%2Fcourses%2Falg']);
    expect(signedOut).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
    expect(writes().filter((w) => w.startsWith('DELETE'))).toEqual([]);
  });

  it('Skip photo says it is unavailable while a retry is sent', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    held('POST /api/auth/me/photo');
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(button('Skip photo').getAttribute('aria-disabled')).not.toBe('true');
    button('Continue').click();
    await settle();
    expect(button('Skip photo').getAttribute('aria-disabled')).toBe('true');
    expect(button('Log out').getAttribute('aria-disabled')).not.toBe('true');
  });

  it('a late failed name or photo save after signing back in shows no error', async () => {
    const releaseName = held('PATCH /api/auth/me');
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    releaseName(json(500, { detail: 'boom' }));
    await settle();
    expect(target.querySelector('[role="alert"]')).toBeNull();
    unmount(component!);
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    const releasePhoto = held('POST /api/auth/me/photo');
    component = mount(Welcome, { target });
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    releasePhoto(json(413, { detail: 'This photo is too large.' }));
    await settle();
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(hasButton('Skip photo')).toBe(false);
  });

  it('a photo 401 after signing back in as the same person is dropped', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    const release = held('POST /api/auth/me/photo');
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    release(json(401, { detail: 'x' }));
    await settle();
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('a photo 409 after signing back in as the same person does not reload', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    const release = held('POST /api/auth/me/photo');
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    release(json(409, { detail: 'x', error_code: 'other_account' }));
    await settle();
    expect(pageReload.reload).not.toHaveBeenCalled();
  });

  it('a save answering after the page closed is not written and goes nowhere', async () => {
    const release = held('PATCH /api/auth/me');
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    unmount(component!);
    component = null;
    release(json(200, named('Nina')));
    await settle();
    expect(session.user?.full_name).toBe('');
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
  });

  it('a photo answer after signing out and back in as the same person is dropped', async () => {
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    const release = held('POST /api/auth/me/photo');
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    session.user = { ...named('Nina') } as typeof session.user;
    release(json(200, named('Nina', { photo: '/api/users/5/photo?v=late' })));
    await settle();
    expect(session.user?.photo).toBeNull();
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
  });

  it('a 401 on a save after signing back in as the same person is dropped', async () => {
    const release = held('PATCH /api/auth/me');
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    release(json(401, { detail: 'x' }));
    await settle();
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('a 409 on a save after signing back in as the same person does not reload', async () => {
    const release = held('PATCH /api/auth/me');
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    bumpSession();
    bumpSession();
    release(json(409, { detail: 'x', error_code: 'other_account' }));
    await settle();
    expect(pageReload.reload).not.toHaveBeenCalled();
  });
});

describe('on opening', () => {
  it('a refused picture does not stop the opening answer from taking a named person on', async () => {
    const release = held('GET /api/auth/me');
    vi.mocked(preparePhoto).mockRejectedValueOnce(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(writes()).toEqual([]);
    release(json(200, named('Nora')));
    await settle();
    expect(session.user?.full_name).toBe('Nora');
    expect(here()).toBe('/courses/alg');
  });

  it('an opening answer that arrives after Continue started does not undo the saved name', async () => {
    const release = held('GET /api/auth/me');
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    answer('POST /api/auth/me/photo', async () => json(413, { detail: 'This photo is too large.' }));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    expect(session.user?.full_name).toBe('Nina');
    release(json(200, NAMELESS));
    await settle();
    expect(session.user?.full_name).toBe('Nina');
    expect(pageReload.reload).not.toHaveBeenCalled();
  });

  it('after a name-only Continue, a late nameless opening answer does not undo the name', async () => {
    const release = held('GET /api/auth/me');
    answer('PATCH /api/auth/me', async () => json(200, named('Nina')));
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    expect(here()).toBe('/courses/alg');
    release(json(200, NAMELESS));
    await settle();
    expect(session.user?.full_name).toBe('Nina');
  });

  it('an opening answer for another account still switches, even after Continue started', async () => {
    const release = held('GET /api/auth/me');
    held('PATCH /api/auth/me');
    show();
    await settle();
    type('Nina');
    button('Continue').click();
    await settle();
    release(json(200, { ...NAMELESS, id: 9 }));
    await settle();
    await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
  });

  it('a person who has a name by now goes straight to next', async () => {
    answer('GET /api/auth/me', async () => json(200, named('Nina')));
    show();
    await settle();
    expect(session.user?.full_name).toBe('Nina');
    expect(here()).toBe('/courses/alg');
  });

  it('an opening answer with a name of only spaces keeps the person on the step', async () => {
    answer('GET /api/auth/me', async () => json(200, named('   ')));
    show();
    await settle();
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
    expect(nameInput()).not.toBeNull();
  });

  it.each([
    ['a named person', () => json(200, named('Nina'))],
    ['another account', () => json(200, { ...NAMELESS, id: 9 })],
  ])('a late opening answer (%s) after signing back in, or after the page closed, does nothing', async (_what, reply) => {
    for (const close of ['sign-in again', 'unmount']) {
      replies = {};
      session.user = { ...NAMELESS } as typeof session.user;
      const release = held('GET /api/auth/me');
      go('/welcome?next=%2Fcourses%2Falg');
      component = mount(Welcome, { target });
      await settle();
      const before = session.user;
      if (close === 'unmount') { unmount(component!); component = null; } else { bumpSession(); bumpSession(); }
      release(reply());
      await settle();
      expect(session.user).toBe(before);
      expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
      if (component) { unmount(component); component = null; }
    }
    expect(pageReload.reload).not.toHaveBeenCalled();
  });

  it('another person signed in elsewhere: the app reloads', async () => {
    answer('GET /api/auth/me', async () => json(200, { ...NAMELESS, id: 9 }));
    show();
    await settle();
    await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
    expect(session.user?.id).toBe(5);
  });

  it('a 401 goes to sign-in', async () => {
    answer('GET /api/auth/me', async () => json(401, { detail: 'x' }));
    show();
    await settle();
    expect(signedOut).toHaveBeenCalledTimes(1);
  });

  it('a late 401 after a new sign-in is dropped', async () => {
    const release = held('GET /api/auth/me');
    show();
    await settle();
    bumpSession();     // signed out and in again meanwhile
    release(json(401, { detail: 'x' }));
    await settle();
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('any other failure shows the form', async () => {
    answer('GET /api/auth/me', async () => json(500, { detail: 'boom' }));
    show();
    await settle();
    expect(nameInput()).not.toBeNull();
    expect(here()).toBe('/welcome?next=%2Fcourses%2Falg');
  });
});

describe('Log out', () => {
  it('during a name save: the late answer is not written and nothing more is sent', async () => {
    const release = held('PATCH /api/auth/me');
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    button('Log out').click();
    await settle();
    expect(location.pathname).toBe('/login');
    release(json(200, named('Nina')));
    await settle();
    expect(session.user).toBeNull();
    expect(writes()).toEqual(['PATCH /api/auth/me?for=5', 'POST /api/auth/logout']);
    expect(location.pathname).toBe('/login');
  });

  it('and a new sign-in while a picture is prepared: nothing is written afterwards', async () => {
    let finish!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((res) => { finish = res; }));
    show();
    await settle();
    type('Nina');
    await pick();
    button('Continue').click();
    await settle();
    bumpSession();     // Log out
    bumpSession();     // a new sign-in
    session.user = { ...NAMELESS, id: 7 } as typeof session.user;
    finish(new Blob(['j'], { type: 'image/jpeg' }));
    await settle();
    expect(writes()).toEqual([]);
    expect(session.user?.id).toBe(7);
  });
});
