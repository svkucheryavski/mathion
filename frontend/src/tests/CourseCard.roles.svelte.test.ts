import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import CourseCard from '../components/course/CourseCard.svelte';
import type { CourseListItem } from '../lib/types';

// Co-admins R5: a co-admin's card has Edit, no Runs link, and reads CO-ADMIN.

type Role = 'main' | 'co';

let target: HTMLDivElement | null = null;
let cmp: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (cmp) { unmount(cmp); cmp = null; }
  target?.remove();
  target = null;
});

function row(role: Role, over: Partial<CourseListItem> = {}): CourseListItem {
  const main = role === 'main';
  return {
    course: { id: 1, slug: 'stats', name: 'Stats', description: '', is_admin: true, is_main_admin: main },
    version_id: 3, version_state: 'published', covered_items: 1, total_items: 4,
    is_active: true, is_admin: true, is_main_admin: main, ...over,
  };
}

function show(props: { course: CourseListItem }): void {
  target = document.createElement('div');
  document.body.appendChild(target);
  cmp = mount(CourseCard, { target, props });
  flushSync();
}

const q = (sel: string) => target!.querySelector(sel);
const all = (sel: string) => Array.from(target!.querySelectorAll(sel));

/** The one element's text; a missing or doubled element fails the test. */
function text(sel: string): string {
  const found = all(sel);
  expect(found.length).toBe(1);
  return (found[0].textContent ?? '').trim();
}

const footLinks = () => all('.footer a').map((a) => (a.textContent ?? '').trim());

// The two admin shapes of a card: enrolled, and not enrolled. The role does not change the body.
type Shape = { name: string; over: Partial<CourseListItem>; titleHref: string; hint: string | null };
const SHAPES: Shape[] = [
  { name: 'enrolled', over: {}, titleHref: '/courses/stats', hint: null },
  { name: 'not enrolled', over: { version_id: null, version_state: null },
    titleHref: '/courses/stats/edit', hint: 'No active enrolment' },
];

function expectBody(shape: Shape): void {
  expect(q('a.title-link')?.getAttribute('href')).toBe(shape.titleHref);
  expect(q('.hint')?.textContent?.trim() ?? null).toBe(shape.hint);
  expect(q('.bar') === null).toBe(shape.hint !== null);   // a progress bar only when enrolled
}

describe('CourseCard roles', () => {
  it.each(SHAPES)('a main admin card has Edit, Runs and ADMIN ($name)', (shape) => {
    show({ course: row('main', shape.over) });
    expectBody(shape);
    expect(q('a[aria-label="Edit Stats"]')?.getAttribute('href')).toBe('/courses/stats/edit');
    expect(q('a[aria-label="Runs for Stats"]')?.getAttribute('href')).toBe('/teaching/stats');
    expect(footLinks()).toEqual(['Edit', 'Runs']);
    expect(text('.badge-admin')).toBe('ADMIN');
  });

  it.each(SHAPES)('a co-admin card has Edit, no Runs link, and CO-ADMIN ($name)', (shape) => {
    show({ course: row('co', shape.over) });
    expectBody(shape);
    expect(q('a[aria-label="Edit Stats"]')?.getAttribute('href')).toBe('/courses/stats/edit');
    expect(q('a[aria-label="Runs for Stats"]')).toBeNull();
    expect(footLinks()).toEqual(['Edit']);
    expect(all('a[href^="/teaching"]')).toEqual([]);
    expect(text('.badge-admin')).toBe('CO-ADMIN');
  });

  it('a co-admin on a draft version still shows DRAFT', () => {
    show({ course: row('co', { version_state: 'created' }) });
    expect(text('.badge-draft')).toBe('DRAFT');
    expect(q('.badge-admin')).toBeNull();
    expect(footLinks()).toEqual(['Edit']);
  });

  it('a main admin on a draft version shows DRAFT and keeps the Runs link', () => {
    show({ course: row('main', { version_state: 'created' }) });
    expect(text('.badge-draft')).toBe('DRAFT');
    expect(q('.badge-admin')).toBeNull();
    expect(footLinks()).toEqual(['Edit', 'Runs']);
  });

  it('the card follows the role when the row changes', () => {
    const props = $state({ course: row('co') });
    show(props);
    expect(footLinks()).toEqual(['Edit']);
    props.course = row('main');
    flushSync();
    expect(footLinks()).toEqual(['Edit', 'Runs']);
    expect(text('.badge-admin')).toBe('ADMIN');
    props.course = row('co');
    flushSync();
    expect(footLinks()).toEqual(['Edit']);
    expect(text('.badge-admin')).toBe('CO-ADMIN');
  });
});
