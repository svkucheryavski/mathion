import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { ApiError, OFFLINE_MESSAGE, REQUEST_ERROR_MESSAGE, SERVER_ERROR_MESSAGE } from '../lib/api';
import * as events from '../lib/events';
import { uploadAsset, listAssets, deleteAsset, formatRef, type AssetResponse } from '../lib/assets';

const ASSET_RESPONSE: AssetResponse = {
  id: 7,
  version_id: 42,
  filename: 'histogram.png',
  file_size: 1024,
  mime_type: 'image/png',
  uploaded_at: '2026-05-17T12:00:00Z',
  uploaded_by: 3,
  is_referenced: false,
};

describe('lib/assets', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let fetchSpy: ReturnType<typeof vi.spyOn<any, any>>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    Object.defineProperty(window, 'location', {
      value: new URL('http://localhost/courses/foo/edit?tab=meta#item=87'),
      writable: true,
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    vi.restoreAllMocks();
  });

  describe('uploadAsset', () => {
    it('happy path returns the parsed AssetResponse', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(ASSET_RESPONSE), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const file = new File(['x'.repeat(1024)], 'Histogram.PNG', { type: 'image/png' });
      const result = await uploadAsset(42, file);
      expect(result).toEqual(ASSET_RESPONSE);
    });

    it('request shape: POST, FormData with file, no Content-Type, credentials, X-Requested-With', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(ASSET_RESPONSE), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const file = new File(['x'], 'foo.png', { type: 'image/png' });
      await uploadAsset(42, file);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/versions/42/assets');
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');
      const headers = new Headers(init.headers as HeadersInit);
      expect(headers.get('X-Requested-With')).toBe('mathion');
      expect(headers.get('Content-Type')).toBe(null);
      expect(init.body).toBeInstanceOf(FormData);
      const fd = init.body as FormData;
      const sent = fd.get('file');
      expect(sent).toBeInstanceOf(File);
      expect((sent as File).name).toBe('foo.png');
    });

    it('propagates ApiError with status + detail on 400 (extension)', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'File extension not allowed: foo.exe' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const file = new File(['x'], 'foo.exe', { type: 'application/x-msdownload' });
      const err = await uploadAsset(42, file).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 400, detail: 'File extension not allowed: foo.exe' });
    });

    it('propagates ApiError on 409 (already exists)', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "Asset 'foo.png' already exists in this version" }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const file = new File(['x'], 'foo.png', { type: 'image/png' });
      const err = await uploadAsset(42, file).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 409, detail: "Asset 'foo.png' already exists in this version" });
    });

    it('propagates ApiError on 403 disabled, 500 disk-write, 400 size, 400 total, 400 no-filename', async () => {
      const cases = [
        { status: 403, detail: 'Version is disabled' },
        { status: 500, detail: 'Failed to write asset to disk' },
        { status: 400, detail: 'File size 10485761 exceeds max 10485760' },
        { status: 400, detail: 'Total version asset size would exceed limit (104857600 bytes)' },
        { status: 400, detail: 'No filename provided' },
      ];
      for (const c of cases) {
        fetchSpy.mockResolvedValueOnce(
          new Response(JSON.stringify({ detail: c.detail }), {
            status: c.status,
            headers: { 'content-type': 'application/json' },
          }),
        );
        const file = new File(['x'], 'foo.png', { type: 'image/png' });
        const err = await uploadAsset(42, file).catch((e) => e);
        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ status: c.status, detail: c.detail });
      }
    });

    it('a non-JSON 4xx with no status text says the general sentence', async () => {
      fetchSpy.mockResolvedValueOnce(new Response('<html>Not allowed</html>', { status: 405, statusText: '' }));
      const err = await uploadAsset(42, new File(['x'], 'a.png', { type: 'image/png' })).catch((e) => e);
      expect(err).toMatchObject({ status: 405, detail: REQUEST_ERROR_MESSAGE });
    });

    it('a proxy 413 page says the general sentence, not the status text', async () => {
      fetchSpy.mockResolvedValueOnce(new Response('<html>Too big</html>', { status: 413, statusText: 'Request Entity Too Large' }));
      const err = await uploadAsset(42, new File(['x'], 'a.png', { type: 'image/png' })).catch((e) => e);
      expect(err).toMatchObject({ status: 413, detail: REQUEST_ERROR_MESSAGE });
    });

    it.each([
      [502, ''],
      [500, 'Internal Server Error'],
    ])('a %i with no sentence of its own says the server sentence, not the status text', async (status, statusText) => {
      fetchSpy.mockResolvedValueOnce(new Response('<html>error</html>', { status, statusText }));
      const err = await uploadAsset(42, new File(['x'], 'a.png', { type: 'image/png' })).catch((e) => e);
      expect(err).toMatchObject({ status, detail: SERVER_ERROR_MESSAGE });
    });

    it('wraps network failure in ApiError with status 0', async () => {
      fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const file = new File(['x'], 'foo.png', { type: 'image/png' });
      const err = await uploadAsset(42, file).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 0, detail: OFFLINE_MESSAGE });
    });

    it('preserves AbortError (does NOT wrap user-cancellation as ApiError(0))', async () => {
      // Codex T5a finding: course-context uploads previously caught EVERY
      // fetch rejection — including AbortError — and rewrote it as
      // ApiError(0, 'Could not reach server'). When the modal Cancel
      // aborts an in-flight upload, the UI then showed a network error
      // instead of silently dropping the cancellation. lib/runAssets.ts
      // already preserves AbortError; the course path must do the same.
      fetchSpy.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
      const file = new File(['x'], 'foo.png', { type: 'image/png' });
      const err = await uploadAsset(42, file).catch((e) => e);
      expect(err).not.toBeInstanceOf(ApiError);
      expect((err as Error).name).toBe('AbortError');
    });

    it('on 401 calls emitUnauthorized(pathname + search + hash) before throwing', async () => {
      const emitSpy = vi.spyOn(events, 'emitUnauthorized').mockImplementation(() => {});
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Not authenticated' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const file = new File(['x'], 'foo.png', { type: 'image/png' });
      await expect(uploadAsset(42, file)).rejects.toBeInstanceOf(ApiError);
      expect(emitSpy).toHaveBeenCalledTimes(1);
      expect(emitSpy).toHaveBeenCalledWith('/courses/foo/edit?tab=meta#item=87', events.sessionNumber());
    });
  });

  describe('listAssets', () => {
    it('returns the server-sorted array unchanged', async () => {
      const list = [ASSET_RESPONSE, { ...ASSET_RESPONSE, id: 8, filename: 'zebra.pdf', mime_type: 'application/pdf' }];
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(list), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const result = await listAssets(42);
      expect(result).toEqual(list);
      expect(fetchSpy.mock.calls[0][0]).toBe('/api/versions/42/assets');
    });
  });

  describe('deleteAsset', () => {
    it('resolves on 204', async () => {
      fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await expect(deleteAsset(7)).resolves.toBeUndefined();
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/assets/7');
      expect(init.method).toBe('DELETE');
    });

    it('propagates ApiError on 404 (race: someone else deleted)', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Asset not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const err = await deleteAsset(7).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 404, detail: 'Asset not found' });
    });
  });

  describe('formatRef', () => {
    it('image mime types return ![stem](filename) with surrounding newlines', () => {
      expect(formatRef('histogram.png', 'image/png')).toBe('\n![histogram](histogram.png)\n');
      expect(formatRef('shot.jpeg', 'image/jpeg')).toBe('\n![shot](shot.jpeg)\n');
      expect(formatRef('anim.gif', 'image/gif')).toBe('\n![anim](anim.gif)\n');
    });

    it('image stem strips ONLY the last extension', () => {
      // single dot
      expect(formatRef('histogram.png', 'image/png')).toBe('\n![histogram](histogram.png)\n');
      // multi-dot: strip ONLY the last dot-segment
      expect(formatRef('my.photo.png', 'image/png')).toBe('\n![my.photo](my.photo.png)\n');
      // no dot at all: stem equals full filename
      expect(formatRef('nodot', 'image/png')).toBe('\n![nodot](nodot)\n');
    });

    it('non-image mime types return [filename](filename) with surrounding newlines', () => {
      expect(formatRef('worksheet.pdf', 'application/pdf')).toBe('\n[worksheet.pdf](worksheet.pdf)\n');
      expect(formatRef('data.csv', 'text/csv')).toBe('\n[data.csv](data.csv)\n');
      expect(formatRef('script.py', 'text/plain')).toBe('\n[script.py](script.py)\n');
    });
  });
});
