import { describe, it, expect } from 'vitest';
import { nextPath } from '../lib/nextPath';
import type { User } from '../lib/types';

// Spec §4 `next`: safeNext's checks, one leading slash before and after normalising, never sign-in or welcome.
const student = { id: 1, full_name: 'S', has_course_admin: false, has_run_teacher: false } as User;
const teacher = { id: 2, full_name: 'T', has_course_admin: false, has_run_teacher: true } as User;

describe('nextPath', () => {
  it.each([
    ['/courses/x?y#z', '/courses/x?y#z'],
    ['/teaching', '/teaching'],
    ['/courses/x/edit', '/courses/x/edit'],
  ])('keeps %s', (raw, want) => {
    expect(nextPath(raw, student)).toBe(want);
  });

  it.each([
    ['nothing', null],
    ['an empty value', ''],
    ['the root', '/'],
    ['a protocol-relative address', '//x'],
    ['a backslash start', '/\\evil.example'],
    ['a path that normalises to //', '/courses/..//courses'],
    ['a dot path that normalises to //', '/x/..//y'],
    ['an address that cannot be decoded', '/courses/%'],
    ['another site', 'https://evil.example/courses'],
    ['a relative path', 'courses'],
    ['the sign-in page with a trailing slash', '/login/'],
    ['the sign-in page with a query', '/login?next=/x'],
    ['the welcome page with a next', '/welcome?next=/x'],
    ['the welcome page with a fragment', '/welcome#a'],
    ['a path with no page', '/no/such/page/here/at/all'],
    ['the welcome page with a trailing slash', '/welcome/'],
    ['a backslash that normalises to //', '/x/..\\/y'],
    ['a tab that hides //', '/\t/evil.example'],
    ['encoded slashes', '/%2F%2Fevil.example'],
    ['a query that cannot be decoded', '/courses/alg?tab=%'],
    ['a fragment that cannot be decoded', '/courses/alg#%FF'],
    ['an undecodable segment that normalising drops', '/courses/%FF/../alg'],
  ])('sends %s to the landing page', (_what, raw) => {
    expect(nextPath(raw, student)).toBe('/courses');
    expect(nextPath(raw, teacher)).toBe('/teaching');
  });
});
