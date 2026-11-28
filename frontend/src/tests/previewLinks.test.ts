import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../lib/preview/pageNav', () => ({ fullLoad: vi.fn(), reloadHere: vi.fn() }));

import { fullLoad } from '../lib/preview/pageNav';
import { previewHref, installPreviewLinks, __uninstallPreviewLinksForTests } from '../lib/preview/previewLinks';
import { currentRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { settle } from './support/settle';

function link(href: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.setAttribute('href', href);
  a.textContent = 'go';
  document.body.appendChild(a);
  return a;
}

// Records what the preview handler did, then stops jsdom from following the link.
let prevented: boolean | null = null;
const stopAtWindow = (e: Event) => { prevented = e.defaultPrevented; e.preventDefault(); };

function click(a: Element): { defaultPrevented: boolean | null } {
  prevented = null;
  a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  return { defaultPrevented: prevented };
}

beforeEach(() => {
  __resetGuardsForTests();
  history.replaceState(null, '', '/preview/v/5');
  currentRoute.path = '/preview/v/5';
  currentRoute.search = '';
  currentRoute.hash = '';
  vi.mocked(fullLoad).mockClear();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.addEventListener('click', stopAtWindow);
  installPreviewLinks('alg', 5);
});
afterEach(() => {
  __uninstallPreviewLinksForTests();
  window.removeEventListener('click', stopAtWindow);
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('preview links', () => {
  it('previewHref table', () => {
    expect(previewHref('/courses/alg', 'alg', 5)).toBe('/preview/v/5');
    expect(previewHref('/courses/alg/', 'alg', 5)).toBe('/preview/v/5');
    expect(previewHref('/courses/alg/seq/2#item=11', 'alg', 5)).toBe('/preview/v/5/seq/2#item=11');
    expect(previewHref(`${location.origin}/courses/alg/seq/2`, 'alg', 5)).toBe('/preview/v/5/seq/2');
    for (const other of [
      '/courses/other', '/courses/other/seq/2', '/courses/alg/blocks/b/mini-project', '/courses/alg/edit',
      '/courses', 'https://example.com/courses/alg', '/preview/v/5', '#top',
    ]) {
      expect(previewHref(other, 'alg', 5), other).toBeNull();
    }
  });

  it('same-course click navigates in-app to the preview address', async () => {
    const e = click(link('/courses/alg/seq/2#item=11'));
    expect(e.defaultPrevented).toBe(true);
    await settle();
    expect([currentRoute.path, currentRoute.hash]).toEqual(['/preview/v/5/seq/2', '#item=11']);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(fullLoad).not.toHaveBeenCalled();
  });

  it('other app link does a full page load', () => {
    for (const href of ['/courses', '/courses/other', '/courses/alg/blocks/b/mini-project']) {
      const e = click(link(href));
      expect(e.defaultPrevented, href).toBe(true);
    }
    expect(vi.mocked(fullLoad).mock.calls.map((c) => c[0])).toEqual([
      '/courses', '/courses/other', '/courses/alg/blocks/b/mini-project',
    ]);
    // Preview addresses, same-page anchors, files and other sites are left alone.
    for (const href of ['/preview/v/5/seq/2', '#top', '/api/assets/1/file.pdf', 'https://example.com/x']) {
      expect(click(link(href)).defaultPrevented, href).toBe(false);
    }
    expect(fullLoad).toHaveBeenCalledTimes(3);
  });

  it('pointerdown and focusin rewrite the href', () => {
    const a = link('/courses/alg/seq/2#item=11');
    a.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(a.getAttribute('href')).toBe('/preview/v/5/seq/2#item=11');
    const b = link('/courses/alg');
    b.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(b.getAttribute('href')).toBe('/preview/v/5');
    const c = link('/courses/other');
    c.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(c.getAttribute('href')).toBe('/courses/other');
  });
});
