import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

// PageItem starts a coverage tracker on mount; neither it nor the store matters here.
vi.mock('../lib/coverage.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/coverage.svelte')>()),
  createCoverageTracker: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(async () => {}), markCovered: vi.fn(async () => true) })),
}));
vi.mock('../stores/currentCourse.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../stores/currentCourse.svelte')>()), reloadCourse: vi.fn(),
}));
import { createCoverageTracker } from '../lib/coverage.svelte';
import { currentCourse, reloadCourse } from '../stores/currentCourse.svelte';
import { defaultSource } from '../lib/studentSource';

import PageItem from '../components/items/PageItem.svelte';
import type { StaticPageItem } from '../lib/types';

function makeItem(content_html: string): StaticPageItem {
  return { id: 1, sequence_id: 1, title: 'A page', slug: 'a-page', order: 0, type: 'static_page', content_md: '', content_html };
}

let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;
beforeEach(() => { target = document.createElement('div'); document.body.appendChild(target); });
afterEach(() => { if (component) { unmount(component); component = null; } target.remove(); });

describe('PageItem tracking', () => {
  it('a page whose item is gone reloads the course quietly', () => {
    currentCourse.value = { key: 'algebra', slug: 'algebra' } as never;
    component = mount(PageItem, { target, props: { item: makeItem('<p>x</p>') } });
    flushSync();
    const opts = vi.mocked(createCoverageTracker).mock.calls.at(-1)![1]!;
    expect(reloadCourse).not.toHaveBeenCalled();
    currentCourse.value = { slug: 'geometry' } as never;
    opts.onGone!();
    currentCourse.value = null;
    // The course the page belongs to, not whichever is open by then.
    expect(vi.mocked(reloadCourse).mock.calls).toEqual([['algebra', defaultSource.load]]);
  });
});

describe('PageItem authored content (Polish 2)', () => {
  it('math plan T7: old stored div.math content still renders', () => {
    component = mount(PageItem, { target, props: { item: makeItem('<div class="math block">x</div>') } });
    flushSync();
    expect(target.querySelector('.prose div.math')!.textContent).toBe('x');
  });

  it('D51: the content renders in the page-scale prose box', () => {
    component = mount(PageItem, { target, props: { item: makeItem('<p>x</p>') } });
    flushSync();
    const box = target.querySelector('.page-item .content')!;
    expect(box.classList.contains('prose')).toBe(true);
    expect(box.classList.contains('compact')).toBe(false);
  });

  it('D58: an external link opens in a new tab; a Mathion page link stays', () => {
    const html = `<p><a href="https://example.org/x">ext</a> <a href="${location.origin}/courses/x">page</a></p>`;
    component = mount(PageItem, { target, props: { item: makeItem(html) } });
    flushSync();
    const ext = target.querySelector('a[href="https://example.org/x"]')!;
    expect(ext.getAttribute('target')).toBe('_blank');
    expect(ext.getAttribute('rel')).toBe('noopener noreferrer');
    expect(ext.hasAttribute('data-new-tab')).toBe(true);
    expect(ext.textContent).toBe('ext');
    const page = target.querySelector(`a[href="${location.origin}/courses/x"]`)!;
    expect(page.hasAttribute('target')).toBe(false);
  });
});
