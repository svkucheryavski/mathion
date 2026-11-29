// Links inside a preview document: same-course links stay in the preview, other app links load a new page.
import { matchRoute, navigate } from '../router.svelte';
import { routes } from '../../routes';
import { opensInNewTab } from '../externalLinks';
import { isPreviewPath } from './previewDocument';
import { fullLoad } from './pageNav';

function parse(href: string): URL | null {
  try {
    const u = new URL(href, location.href);
    return u.origin === location.origin ? u : null;
  } catch {
    return null;
  }
}

function segments(pathname: string): string[] | null {
  try {
    return pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
}

export function previewHref(href: string, courseSlug: string, versionId: number): string | null {
  const u = parse(href);
  const s = u && segments(u.pathname);
  if (!u || !s || s[0] !== 'courses' || s[1] !== courseSlug) return null;
  const base = `/preview/v/${versionId}`;
  if (s.length === 2) return base + u.hash;
  if (s.length === 4 && s[2] === 'seq') return `${base}/seq/${encodeURIComponent(s[3]!)}${u.hash}`;
  return null;
}

function appPath(pathname: string): boolean {
  if (pathname.startsWith('//') || isPreviewPath(pathname)) return false;
  if (pathname === '/') return true;
  try {
    return matchRoute(routes, pathname) !== null;
  } catch {
    return false;
  }
}

let current: { slug: string; vid: number } | null = null;

function linkOf(e: Event): HTMLAnchorElement | null {
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  return a instanceof HTMLAnchorElement ? a : null;
}

async function onClick(e: MouseEvent): Promise<void> {
  // Off the preview pages (the leave frame, sign-in) links behave as App decides.
  if (!current || !isPreviewPath(location.pathname) || e.defaultPrevented || e.button !== 0) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = linkOf(e);
  if (!a || a.hasAttribute('download')) return;
  const t = a.getAttribute('target');
  if (t !== null && t !== '' && t !== '_self') return;
  const href = a.getAttribute('href') ?? '';
  if (opensInNewTab(href)) return;
  const inPreview = previewHref(href, current.slug, current.vid);
  if (inPreview !== null) {
    e.preventDefault();
    // As the shared link router: to the top after a real move.
    if (await navigate(inPreview)) window.scrollTo(0, 0);
    return;
  }
  const u = parse(href);
  if (!u || !appPath(u.pathname)) return;
  e.preventDefault();
  fullLoad(u.pathname + u.search + u.hash);
}

// The browser's own ⌘-click, middle-click and status bar read the attribute.
function rewrite(e: Event): void {
  const a = current && linkOf(e);
  if (!current || !a || !isPreviewPath(location.pathname)) return;
  const inPreview = previewHref(a.getAttribute('href') ?? '', current.slug, current.vid);
  if (inPreview !== null) a.setAttribute('href', inPreview);
}

const clickListener = (e: MouseEvent) => void onClick(e);

export function installPreviewLinks(courseSlug: string, versionId: number): void {
  if (current) return;
  current = { slug: courseSlug, vid: versionId };
  document.addEventListener('click', clickListener, true);
  document.addEventListener('pointerdown', rewrite, true);
  document.addEventListener('focusin', rewrite, true);
}

export function __uninstallPreviewLinksForTests(): void {
  current = null;
  document.removeEventListener('click', clickListener, true);
  document.removeEventListener('pointerdown', rewrite, true);
  document.removeEventListener('focusin', rewrite, true);
}
