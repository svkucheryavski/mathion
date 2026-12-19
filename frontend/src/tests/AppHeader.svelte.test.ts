// AppHeader tests — slice A T7. Uses the project's established
// `mount/unmount/flushSync` pattern (see InlineConfirm.svelte.test.ts and
// RunAssetsTab.svelte.test.ts). We intentionally do NOT use
// @testing-library/svelte: it is not a project dependency and CLAUDE.md /
// MEMORY.md forbids adding new JS deps.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

vi.mock('../lib/auth.svelte', () => ({
  logout: vi.fn(async () => {}),
}));

import AppHeader from '../components/chrome/AppHeader.svelte';
import { session } from '../stores/session.svelte';
import { currentRoute } from '../lib/router.svelte';
import * as router from '../lib/router.svelte';
import { logout } from '../lib/auth.svelte';
import { settle } from './support/settle';

const userBase = {
  id: 1,
  email: 'u@x',
  full_name: 'Sergey' as string | null,
  is_superuser: false,
  is_disabled: false,
  photo: null as string | null,
};

function setSession(extra: Partial<typeof userBase> & {
  has_course_admin: boolean;
  has_main_admin: boolean;
  has_run_teacher: boolean;
}) {
  session.user = { ...userBase, ...extra };
  session.loading = false;
}

// Find a link/anchor by visible text under target. Returns null when absent.
function linkByText(target: HTMLElement, text: string): HTMLAnchorElement | null {
  const anchors = Array.from(target.querySelectorAll('a')) as HTMLAnchorElement[];
  return anchors.find((a) => (a.textContent ?? '').trim() === text) ?? null;
}

function nodeByText(target: HTMLElement, text: string): HTMLElement | null {
  const all = Array.from(target.querySelectorAll('*')) as HTMLElement[];
  return all.find((el) => {
    // pick the deepest node whose own direct text matches
    const direct = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => (n.textContent ?? '').trim())
      .join('');
    return direct === text;
  }) ?? null;
}

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  session.user = null;
  session.loading = false;
  currentRoute.path = '/courses';
  currentRoute.search = '';
  currentRoute.hash = '';
  vi.mocked(logout).mockClear();
});

afterEach(() => {
  if (component) { unmount(component); component = null; }
  document.body.removeChild(target);
  vi.restoreAllMocks();
});

describe('AppHeader', () => {
  it('renders both nav links when both flags are true', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: true });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Authoring')).not.toBeNull();
    expect(linkByText(target, 'Teaching')).not.toBeNull();
  });

  it('a main admin who teaches nothing gets Authoring and Teaching (D3)', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Authoring')).not.toBeNull();
    expect(linkByText(target, 'Teaching')).not.toBeNull();
  });

  it('hides Teaching from a co-admin who teaches nothing', () => {
    setSession({ has_course_admin: true, has_main_admin: false, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Authoring')).not.toBeNull();
    expect(linkByText(target, 'Teaching')).toBeNull();
    expect(target.querySelector('a[href="/teaching"]')).toBeNull();
  });

  it('shows Teaching to a co-admin who teaches a run', () => {
    setSession({ has_course_admin: true, has_main_admin: false, has_run_teacher: true });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Authoring')).not.toBeNull();
    expect(linkByText(target, 'Teaching')).not.toBeNull();
  });

  it('a co-admin gets Teaching once they become a main admin', () => {
    setSession({ has_course_admin: true, has_main_admin: false, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Teaching')).toBeNull();
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    flushSync();
    expect(linkByText(target, 'Teaching')).not.toBeNull();
  });

  it("a co-admin's brand link goes to /courses, teaching or not", () => {
    for (const teaches of [false, true]) {
      setSession({ has_course_admin: true, has_main_admin: false, has_run_teacher: teaches });
      component = mount(AppHeader, { target });
      flushSync();
      expect(linkByText(target, 'Mathion')?.getAttribute('href')).toBe('/courses');
      unmount(component);
      component = null;
    }
  });

  it('a superuser gets the Teaching pill', () => {
    setSession({ is_superuser: true, has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Teaching')).not.toBeNull();
  });

  it('renders only Teaching when only has_run_teacher', () => {
    setSession({ has_course_admin: false, has_main_admin: false, has_run_teacher: true });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Teaching')).not.toBeNull();
    expect(linkByText(target, 'Authoring')).toBeNull();
  });

  it('renders no nav links when both flags are false', () => {
    setSession({ has_course_admin: false, has_main_admin: false, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Authoring')).toBeNull();
    expect(linkByText(target, 'Teaching')).toBeNull();
  });

  it('marks Authoring active on deep /courses routes', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: true });
    currentRoute.path = '/courses/foo/edit';
    component = mount(AppHeader, { target });
    flushSync();
    const link = linkByText(target, 'Authoring');
    expect(link?.getAttribute('aria-current')).toBe('page');
  });

  it('marks Teaching active on deep /teaching routes (startsWith, not ===)', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: true });
    currentRoute.path = '/teaching/runs/42';
    component = mount(AppHeader, { target });
    flushSync();
    const link = linkByText(target, 'Teaching');
    expect(link?.getAttribute('aria-current')).toBe('page');
  });

  it('a run page is under Teaching, not Authoring', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    currentRoute.path = '/teaching/s/runs/8';
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Teaching')?.getAttribute('aria-current')).toBe('page');
    expect(linkByText(target, 'Authoring')?.getAttribute('aria-current')).toBeNull();
  });

  it('updates aria-current reactively when currentRoute.path changes', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: true });
    currentRoute.path = '/courses';
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Authoring')?.getAttribute('aria-current')).toBe('page');
    currentRoute.path = '/teaching';
    flushSync();
    expect(linkByText(target, 'Teaching')?.getAttribute('aria-current')).toBe('page');
    expect(linkByText(target, 'Authoring')?.getAttribute('aria-current')).toBeNull();
  });

  it('shows full_name when present', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(nodeByText(target, 'Sergey')).not.toBeNull();
  });

  it('falls back to email when full_name is null', () => {
    setSession({ full_name: null, has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(nodeByText(target, 'u@x')).not.toBeNull();
  });

  it('the name is a button that says it opens your profile', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    const btn = target.querySelector<HTMLButtonElement>('button.name')!;
    expect(btn.type).toBe('button');
    expect(btn.textContent).toBe('Sergey, your profile');
    expect(btn.querySelector('.vh')?.textContent).toBe(', your profile');
  });

  it('shows the person\'s photo before the name, and the silhouette without one', () => {
    setSession({ photo: '/api/users/1/photo?v=a', has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    const btn = target.querySelector<HTMLButtonElement>('button.name')!;
    expect(btn.firstElementChild?.classList.contains('avatar')).toBe(true);
    expect(btn.querySelector('.avatar img')?.getAttribute('src')).toBe('/api/users/1/photo?v=a');
    session.user = { ...session.user!, photo: null };
    flushSync();
    expect(btn.querySelector('.avatar img')).toBeNull();
    expect(btn.querySelector('.avatar svg')).not.toBeNull();
  });

  it('the email is the button when there is no name', () => {
    setSession({ full_name: null, has_course_admin: false, has_main_admin: false, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(target.querySelector('button.name')?.textContent).toBe('u@x, your profile');
  });

  it('the name button opens Your profile; Save updates the header and focus returns', async () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({
      ...userBase, full_name: 'Anna Berg', has_course_admin: true, has_main_admin: true, has_run_teacher: false,
    }) }) as Response);
    vi.stubGlobal('fetch', fetchMock);
    try {
      component = mount(AppHeader, { target });
      flushSync();
      const btn = target.querySelector<HTMLButtonElement>('button.name')!;
      btn.focus();
      btn.click();
      flushSync();
      const dialog = target.querySelector('[role="dialog"]')!;
      expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Your profile');
      const input = dialog.querySelector<HTMLInputElement>('input')!;
      await vi.waitFor(() => expect(document.activeElement).toBe(input));
      input.value = 'Anna Berg';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
      [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save')!.click();
      await settle();
      expect(target.querySelector('[role="dialog"]')).toBeNull();
      expect(target.querySelector('button.name')?.textContent).toBe('Anna Berg, your profile');
      expect(nodeByText(target, 'Authoring')).not.toBeNull();
      expect(document.activeElement).toBe(target.querySelector('button.name'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('brand href is /courses for admin, /teaching for teacher-only, /courses for student/empty', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    expect(linkByText(target, 'Mathion')?.getAttribute('href')).toBe('/courses');
    unmount(component);
    component = null;

    setSession({ has_course_admin: false, has_main_admin: false, has_run_teacher: true });
    const target2 = document.createElement('div');
    document.body.appendChild(target2);
    const c2 = mount(AppHeader, { target: target2 });
    flushSync();
    expect(linkByText(target2, 'Mathion')?.getAttribute('href')).toBe('/teaching');
    unmount(c2);
    document.body.removeChild(target2);

    setSession({ has_course_admin: false, has_main_admin: false, has_run_teacher: false });
    const target3 = document.createElement('div');
    document.body.appendChild(target3);
    const c3 = mount(AppHeader, { target: target3 });
    flushSync();
    expect(linkByText(target3, 'Mathion')?.getAttribute('href')).toBe('/courses');
    unmount(c3);
    document.body.removeChild(target3);
  });

  it('Logout calls the shared logout(), which does the navigation', async () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    const navSpy = vi.spyOn(router, 'navigate').mockImplementation(() => Promise.resolve(true));
    component = mount(AppHeader, { target });
    flushSync();
    const buttons = Array.from(target.querySelectorAll('button')) as HTMLButtonElement[];
    buttons.find((b) => (b.textContent ?? '').trim() === 'Logout')!.click();
    await settle();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(navSpy).not.toHaveBeenCalled(); // logout.svelte.test.ts covers the address
  });

  it('Logout is a ghost button without the text-action underline', () => {
    setSession({ has_course_admin: true, has_main_admin: true, has_run_teacher: false });
    component = mount(AppHeader, { target });
    flushSync();
    const btn = (Array.from(target.querySelectorAll('button')) as HTMLButtonElement[])
      .find((b) => (b.textContent ?? '').trim() === 'Logout');
    expect(btn?.dataset.variant).toBe('ghost');
    expect(btn?.classList.contains('text-action')).toBe(false);
  });
});
