// Co-admins R5: the run screens ask for the main admin, never for "a course admin".
import { describe, it, expect } from 'vitest';
import { teachesNothingHere } from '../lib/runs';
import type { TeachingRunRow } from '../lib/teaching';
import type { Course } from '../lib/types';

const files = import.meta.glob(['../pages/runs/*.svelte', '../components/runs/*.svelte'], {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;

describe('the run screens\' source', () => {
  it('is read: pages and tabs', () => {
    const names = Object.keys(files);
    expect(names).toContain('../pages/runs/RunListPage.svelte');
    expect(names).toContain('../pages/runs/RunDetailPage.svelte');
    expect(names).toContain('../components/runs/RunTeachersTab.svelte');
    expect(names.length).toBeGreaterThan(15);
    for (const src of Object.values(files)) expect(src).toContain('<script');
  });

  it('no run screen reads is_admin', () => {
    for (const [name, src] of Object.entries(files)) expect(src, name).not.toMatch(/\bis_admin\b/);
  });

  it('no run screen sends people to "a course admin"', () => {
    for (const [name, src] of Object.entries(files)) {
      expect(src, name).not.toMatch(/course admins? (can|must|to|publishes|re-enables)/i);
    }
  });
});

describe('teachesNothingHere', () => {
  const course = (flags: Pick<Course, 'is_admin' | 'is_main_admin'>): Course =>
    ({ id: 1, slug: 'algebra', name: 'Algebra', description: '', ...flags });
  const row = (course_id: number): TeachingRunRow => ({
    run: { id: course_id * 10, version_id: 1, title: 'R', start_date: '2026-01-01', end_date: '2026-12-31', groups_enabled: false, is_published: true, created_at: '2026-01-01T00:00:00Z' },
    course_id, course_name: 'C', course_slug: 'c', student_count: 0,
  });
  const CO = { is_admin: true, is_main_admin: false };

  it('is true for a co-admin with no run of this course', () => {
    expect(teachesNothingHere(course(CO), [])).toBe(true);
    expect(teachesNothingHere(course(CO), [row(2), row(3)])).toBe(true);
  });

  it('is false for a co-admin who teaches a run of this course', () => {
    expect(teachesNothingHere(course(CO), [row(2), row(1)])).toBe(false);
  });

  it('is false for the main admin and for a teacher', () => {
    expect(teachesNothingHere(course({ is_admin: true, is_main_admin: true }), [])).toBe(false);
    expect(teachesNothingHere(course({ is_admin: false, is_main_admin: false }), [])).toBe(false);
  });
});
