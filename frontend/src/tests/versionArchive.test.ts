import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/api')>();
  return { ...real, api: { ...real.api, get: vi.fn() } };
});

import { api, ApiError } from '../lib/api';
import { DOWNLOAD_FAILED, archiveUrl, checkArchive, refusalMessage, startDownload } from '../lib/versionArchive';

afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll('iframe').forEach((f) => f.remove());
});

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-download-for]')];
const frameFor = (path: string) => frames().find((f) => f.dataset.downloadFor === path)!;
// Every frame navigation goes through location.replace; this records the addresses.
let navigated: string[] = [];
function spyNavigation() {
  navigated = [];
  const win = { location: { replace: (u: string) => { navigated.push(u); } } } as unknown as Window;
  vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(win);
}
// The frame's document, as the browser would show it after a load.
function showIn(f: HTMLIFrameElement, url: string, body: string | null) {
  Object.defineProperty(f, 'contentDocument', { configurable: true, get: () => ({ URL: url, body: body === null ? null : { textContent: body } }) });
}
const load = (f: HTMLIFrameElement) => f.dispatchEvent(new Event('load'));
const last = () => navigated[navigated.length - 1];

describe('versionArchive', () => {
  it('archiveUrl is the version\'s archive address', () => {
    expect(archiveUrl(7)).toBe('/api/versions/7/archive');
  });

  it('startDownload loads the address in a hidden frame, without a history entry or a download link', () => {
    spyNavigation();
    startDownload('/x', () => {});
    const f = frameFor('/x');
    expect(f.hasAttribute('hidden')).toBe(true);
    expect(f.getAttribute('aria-hidden')).toBe('true');
    expect(f.getAttribute('tabindex')).toBe('-1');
    expect(f.hasAttribute('src')).toBe(false);
    expect(new URL(last()).pathname).toBe('/x');
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('each attempt has its own address, and one address reuses its frame', () => {
    spyNavigation();
    startDownload('/x', () => {});
    startDownload('/x', () => {});
    expect(frames()).toHaveLength(1);
    expect(navigated).toHaveLength(2);
    expect(navigated[0]).not.toBe(navigated[1]);
  });

  it('a second address gets its own frame, so it does not cancel the first', () => {
    spyNavigation();
    const first = vi.fn();
    startDownload('/a', first);
    const atA = last();
    startDownload('/b', () => {});
    expect(frames()).toHaveLength(2);
    showIn(frameFor('/a'), atA, '{"detail":"old"}');
    load(frameFor('/a'));
    expect(first).toHaveBeenCalledWith('old');
  });

  it("a refusal in the frame calls onRefused once with the server's sentence", () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), last(), '{"detail":"A file of this version is missing."}');
    load(frameFor('/x'));
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(onRefused).toHaveBeenCalledWith('A file of this version is missing.');
  });

  it("an earlier attempt's refusal still in the frame is not the new attempt's answer", () => {
    spyNavigation();
    const first = vi.fn();
    const second = vi.fn();
    startDownload('/x', first);
    showIn(frameFor('/x'), last(), '{"detail":"old"}');
    load(frameFor('/x'));
    startDownload('/x', second);
    load(frameFor('/x'));
    expect(second).not.toHaveBeenCalled();
    showIn(frameFor('/x'), last(), '{"detail":"new"}');
    load(frameFor('/x'));
    expect(second).toHaveBeenCalledWith('new');
  });

  it('a frame without a window yet gets the address as its src', () => {
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(null);
    startDownload('/x', () => {});
    expect(new URL(frameFor('/x').src).pathname).toBe('/x');
    expect(new URL(frameFor('/x').src).searchParams.has('attempt')).toBe(true);
  });

  it("the frame's own about:blank load is ignored", () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), 'about:blank', '');
    load(frameFor('/x'));
    expect(onRefused).not.toHaveBeenCalled();
  });

  it('after answering, the frame is blanked and its blank load is ignored', () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), 'http://localhost:3000/login', '<html></html>');
    load(frameFor('/x'));
    expect(last()).toBe('about:blank');
    showIn(frameFor('/x'), 'about:blank', '');
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it('a refusal still answers when blanking the frame throws', () => {
    const replace = vi.fn((u: string) => { if (u === 'about:blank') throw new Error('blocked'); navigated.push(u); });
    navigated = [];
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue({ location: { replace } } as unknown as Window);
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), last(), '{"detail":"z"}');
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledWith('z');
  });

  it('a page of the site the address redirected to is a general refusal', () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), 'http://localhost:3000/login', '<html><body>Sign in</body></html>');
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledWith(DOWNLOAD_FAILED);
  });

  it('the address without its attempt number (a redirect dropped it) still answers', () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), 'http://localhost:3000/x', '{"detail":"y"}');
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledWith('y');
  });

  it('an unreadable page while a download waits is a general refusal', () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    Object.defineProperty(frameFor('/x'), 'contentDocument', { configurable: true, get: () => null });
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledWith(DOWNLOAD_FAILED);
  });

  it('a page that throws on reading is a general refusal too', () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    Object.defineProperty(frameFor('/x'), 'contentDocument', { configurable: true, get: () => { throw new Error('blocked'); } });
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledWith(DOWNLOAD_FAILED);
  });

  it('a refusal page with no body is a general refusal', () => {
    spyNavigation();
    const onRefused = vi.fn();
    startDownload('/x', onRefused);
    showIn(frameFor('/x'), last(), null);
    load(frameFor('/x'));
    expect(onRefused).toHaveBeenCalledWith(DOWNLOAD_FAILED);
  });

  it('refusalMessage reads the detail, or falls back', () => {
    expect(refusalMessage('{"detail":"x"}')).toBe('x');
    expect(DOWNLOAD_FAILED).toBe('Could not download this version');
    for (const body of ['{"detail":"Not authenticated"}', '{"detail":[{}]}', 'not json', '', '{"detail":""}', 'null']) {
      expect(refusalMessage(body)).toBe(DOWNLOAD_FAILED);
    }
  });

  it('checkArchive asks the check address', async () => {
    vi.mocked(api.get).mockResolvedValue({ filename: 'c-v7.tar.gz' });
    await checkArchive(7);
    expect(api.get).toHaveBeenCalledWith('/api/versions/7/archive/check');
  });

  it('checkArchive passes the server\'s refusal on', async () => {
    const refusal = new ApiError(409, 'no');
    vi.mocked(api.get).mockRejectedValue(refusal);
    await expect(checkArchive(7)).rejects.toBe(refusal);
  });
});
