// Asset upload + media library helpers.
//
// `uploadAsset` uses raw `fetch` rather than `api.post` because `api.post`
// hardcodes Content-Type: application/json and JSON.stringify(body). Both
// would silently corrupt a multipart upload — the multipart boundary must
// come from the browser-set Content-Type, and the body must be FormData.
//
// On 401 this helper mirrors api.ts:request and calls emitUnauthorized
// with all three location parts (pathname + search + hash) — without this,
// an expired session mid-upload surfaces as a confusing inline error
// rather than a redirect to login.
//
// `listAssets` and `deleteAsset` delegate to api.get / api.delete since
// they don't carry multipart concerns.

import { api, ApiError, OFFLINE_MESSAGE, REQUEST_ERROR_MESSAGE, errorDetail } from './api';
import { emitUnauthorized, sessionNumber } from './events';

export type AssetResponse = {
  id: number;
  version_id: number;
  filename: string;
  file_size: number;
  mime_type: string;
  uploaded_at: string;
  uploaded_by: number | null;
  is_referenced: boolean;
};

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);

export async function uploadAsset(
  versionId: number,
  file: File,
  signal?: AbortSignal,
  path = 'assets', // the archive import posts to 'archive-import/files'
): Promise<AssetResponse> {
  const formData = new FormData();
  formData.append('file', file);

  const startNo = sessionNumber();
  let res: Response;
  try {
    res = await fetch(`/api/versions/${versionId}/${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'mathion' },
      body: formData,
      signal,
    });
  } catch (e: unknown) {
    // Preserve AbortError so modal-cancel paths stay silent (jsdom's
    // DOMException doesn't extend Error — duck-check `.name`). Matches
    // lib/runAssets.ts wire pattern so both surfaces handle cancel
    // identically.
    if (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'AbortError') throw e;
    // Network failure (DNS, offline, CORS). Surface a uniform ApiError so
    // the UI maps it through the same channel as server errors.
    throw new ApiError(0, OFFLINE_MESSAGE);
  }

  if (res.status === 401) {
    emitUnauthorized(location.pathname + location.search + location.hash, startNo);
    throw new ApiError(401, 'Not authenticated');
  }
  if (!res.ok) {
    let parsedBody: unknown = undefined;
    try {
      parsedBody = await res.json();
    } catch {
      // Non-JSON response (HTML error page, truncated payload) — body stays
      // undefined. Mirrors lib/api.ts non-2xx handling.
    }
    const detail = errorDetail(res, parsedBody, REQUEST_ERROR_MESSAGE);
    const errorCode = (parsedBody as { error_code?: string } | undefined)?.error_code;
    throw new ApiError(res.status, detail, errorCode, parsedBody);
  }
  return res.json() as Promise<AssetResponse>;
}

// Fetch an asset's raw text via a credentialed same-origin GET. Used to inline
// an interactive-app's JS SOURCE into the sandboxed InteractiveFrame srcdoc
// (upload-model spec §4/§7). Cannot use api.get — that always does res.json();
// this needs res.text(). The session cookie is SameSite=Lax and this GET is
// same-origin from the authenticated main document, so the cookie attaches and
// the /assets auth gate holds (no CSRF header needed for GET). On 401 mirror
// api.ts:request → emitUnauthorized with the full location.
export async function fetchAssetSource(
  versionId: number,
  filename: string,
  signal?: AbortSignal,
): Promise<string> {
  const startNo = sessionNumber();
  let res: Response;
  try {
    // encodeURIComponent is defensive: the endpoint only ever stores sanitized
    // filenames (`[a-z0-9.-]`, so it is a no-op for real data), but it keeps the
    // client from depending on that server invariant if a write path ever loosens.
    res = await fetch(`/assets/${versionId}/${encodeURIComponent(filename)}`, { credentials: 'include', signal });
  } catch (e: unknown) {
    if (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'AbortError') throw e;
    throw new ApiError(0, OFFLINE_MESSAGE);
  }
  if (res.status === 401) {
    emitUnauthorized(location.pathname + location.search + location.hash, startNo);
    throw new ApiError(401, 'Not authenticated');
  }
  if (!res.ok) {
    throw new ApiError(res.status, errorDetail(res, undefined, REQUEST_ERROR_MESSAGE));
  }
  return res.text();
}

// The server's refusal of a name already taken (assets.py, run_assets.py uploads); the server tests check it.
export const NAME_TAKEN = /already exists in this (version|run)$/;

export function nameTaken(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && NAME_TAKEN.test(e.displayMessage);
}

export function listAssets(versionId: number): Promise<AssetResponse[]> {
  return api.get<AssetResponse[]>(`/api/versions/${versionId}/assets`);
}

export function deleteAsset(assetId: number): Promise<void> {
  return api.delete(`/api/assets/${assetId}`);
}

export function formatRef(filename: string, mimeType: string): string {
  if (IMAGE_MIME_TYPES.has(mimeType)) {
    const stem = filename.includes('.') ? filename.slice(0, filename.lastIndexOf('.')) : filename;
    return `\n![${stem}](${filename})\n`;
  }
  return `\n[${filename}](${filename})\n`;
}
