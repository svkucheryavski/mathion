// Download a course version as a .tar.gz: ask the server first, then let the browser download it.
import { api } from './api';

export function archiveUrl(versionId: number): string {
  return `/api/versions/${versionId}/archive`;
}

/** Resolves when the version can be downloaded; throws the server's refusal otherwise. */
export async function checkArchive(versionId: number): Promise<void> {
  await api.get<{ filename: string }>(`${archiveUrl(versionId)}/check`);
}

export const DOWNLOAD_FAILED = 'Could not download this version';

/** The server's sentence from a refusal body, or the general one. */
export function refusalMessage(bodyText: string): string {
  try {
    const detail = (JSON.parse(bodyText) as { detail?: unknown } | null)?.detail;
    if (typeof detail === 'string' && detail.trim() !== '' && detail !== 'Not authenticated') return detail;
  } catch { /* not JSON */ }
  return DOWNLOAD_FAILED;
}

type Waiting = { path: string; attempt: string; onRefused: (message: string) => void };
const waiting = new WeakMap<HTMLIFrameElement, Waiting>();
let attempt = 0;

// A loaded page while a download waits is a refusal; a download itself loads no page.
function frameLoaded(frame: HTMLIFrameElement): void {
  const w = waiting.get(frame);
  if (!w) return;
  let doc: Document | null;
  try { doc = frame.contentDocument; } catch { doc = null; }
  if (doc) {
    let u: URL;
    try { u = new URL(doc.URL); } catch { return; }
    if (u.protocol === 'about:') return; // the frame's own blank page
    const tried = u.searchParams.get('attempt');
    if (u.pathname === w.path && tried !== null && tried !== w.attempt) return; // an earlier attempt's page
  }
  waiting.delete(frame);
  const message = doc ? refusalMessage(doc.body?.textContent ?? '') : DOWNLOAD_FAILED;
  try { frame.contentWindow?.location.replace('about:blank'); } catch { /* keep the answer */ } // no answered page stays alive
  w.onRefused(message);
}

// One hidden frame per address, so one download never cancels another.
function frameFor(path: string): HTMLIFrameElement {
  const found = [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-download-for]')]
    .find((f) => f.dataset.downloadFor === path);
  if (found) return found;
  const frame = document.createElement('iframe');
  frame.dataset.downloadFor = path;
  frame.hidden = true;
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.addEventListener('load', () => frameLoaded(frame));
  document.body.appendChild(frame);
  return frame;
}

/** Hands the address to the browser's own download, in the same tab; a refusal calls onRefused. */
export function startDownload(url: string, onRefused: (message: string) => void): void {
  const u = new URL(url, location.href);
  const tried = String(++attempt);
  u.searchParams.set('attempt', tried);
  const frame = frameFor(u.pathname);
  waiting.set(frame, { path: u.pathname, attempt: tried, onRefused });
  // replace() adds no history entry, so Back never steps through hidden refusals.
  const win = frame.contentWindow;
  if (win) win.location.replace(u.href);
  else frame.src = u.href;
}
