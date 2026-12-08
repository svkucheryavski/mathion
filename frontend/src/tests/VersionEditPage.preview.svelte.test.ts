import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import VersionEditPage from '../pages/editor/VersionEditPage.svelte';
import { clearEditorVersion } from '../stores/currentEditorVersion.svelte';
import { navigate, __resetGuardsForTests } from '../lib/router.svelte';
import { clearToasts } from '../stores/toasts.svelte';
import type { AdminTree, AdminTreeVersion } from '../lib/types';
import { settle } from './support/settle';
import { mark } from './support/mark';

// The editor's Live preview link (live preview, Task 6).
const originalFetch = globalThis.fetch;
Element.prototype.scrollIntoView = () => {};
window.scrollTo = (() => {}) as typeof window.scrollTo;

function mkVersion(over: Partial<AdminTreeVersion> = {}): AdminTreeVersion {
  return {
    id: 7, course_id: 1, state: 'created', is_disabled: false, info_md: '', info_html: '',
    max_quiz_attempts: 3, label: 'Autumn', created_at: '2026-01-01T00:00:00Z',
    published_at: null, archived_at: null, content_updated_at: '2026-01-01T00:00:00Z', change: mark(), tree_change: mark(), run_count: null, ...over,
  };
}

let tree: AdminTree;
let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

beforeEach(async () => {
  __resetGuardsForTests();
  await navigate('/courses/c/edit/v/7', { force: true });
  tree = {
    course: { id: 1, name: 'Algebra', slug: 'c', is_main_admin: true },
    version: mkVersion(),
    blocks: [{ id: 10, version_id: 7, title: 'B', slug: 'b', order: 1, info: '', info_html: '',
      change: mark(), tree_change: mark(), published_at: null,
      sequences: [{ id: 20, block_id: 10, title: 'S', slug: 's', order: 1, items: [], change: mark() }] }],
  };
  globalThis.fetch = vi.fn((url: string) => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve(String(url).endsWith('/admin-tree') ? structuredClone(tree) : {}),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response)) as unknown as typeof fetch;
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(() => {
  if (component) { unmount(component); component = null; }
  target.remove();
  globalThis.fetch = originalFetch;
  clearEditorVersion();
  clearToasts();
  __resetGuardsForTests();
});

async function render(props: Record<string, string> = { courseSlug: 'c', versionId: '7' }) {
  component = mount(VersionEditPage, { target, props: props as { courseSlug: string; versionId: string } });
  await settle();
}

const link = () => [...target.querySelectorAll('a')].find((a) => a.textContent!.includes('Live preview')) ?? null;

describe('VersionEditPage: the Live preview link', () => {
  it('shows Live preview with target _blank and rel noopener', async () => {
    await render();
    const a = link()!;
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe('/preview/v/7');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener');
    expect(a.textContent!.replace(/\s+/g, ' ').trim()).toBe('Live preview (opens in a new tab)');
    // The app's shared hidden new-tab note, as externalLinks adds it.
    expect(a.querySelector(':scope > .vh.new-tab-note')!.textContent).toBe(' (opens in a new tab)');
  });

  it('links to the open sequence when there is one', async () => {
    await navigate('/courses/c/edit/v/7/blocks/10/sequences/20', { force: true });
    await render({ courseSlug: 'c', versionId: '7', blockId: '10', sequenceId: '20' });
    expect(link()!.getAttribute('href')).toBe('/preview/v/7/seq/20');
  });

  it('is absent while the version is disabled', async () => {
    tree.version = mkVersion({ is_disabled: true });
    await render();
    expect(target.querySelector('h1')).not.toBeNull();
    expect(link()).toBeNull();
    expect(target.querySelector('a[href^="/preview/"]')).toBeNull();
  });

  it('the icon is an svg, not a text arrow', async () => {
    await render();
    const a = link()!;
    const svg = a.querySelector('svg')!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    // The new-tab symbol sits in front of the words (spec).
    expect(a.firstElementChild).toBe(svg);
    expect(a.firstChild).toBe(svg);
    expect(a.textContent).not.toMatch(/[←-⇿⤀-⥿⬀-⯿]/);
  });
});
