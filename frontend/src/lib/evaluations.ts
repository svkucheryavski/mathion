import { api, ApiError, OFFLINE_MESSAGE, REQUEST_ERROR_MESSAGE, errorDetail } from './api';
import { emitUnauthorized, sessionNumber } from './events';

export type EvaluationResult = 'rejected' | 'major_revision' | 'minor_revision' | 'accepted';

export interface Evaluation {
  id: number;
  submission_id: number;
  result: EvaluationResult;
  score: number | null;
  feedback_text: string | null;
  has_feedback_file: boolean;
  evaluated_at: string;
  evaluated_by: number;
}

export interface EvaluationCreateInput {
  submission_id: number;
  result: EvaluationResult;
  score?: number | null;
  feedback_text?: string | null;
  feedback_file?: File | null;
}

export interface EvaluationUpdateInput {
  result?: EvaluationResult;
  score?: number | null;
  feedback_text?: string | null;
}

// Wire-layer mirror of lib/runAssets.ts:uploadRunAsset — credentials: 'include'
// (cross-port dev cookie), X-Requested-With CSRF header, network failure ->
// ApiError(0), 401 -> emitUnauthorized + ApiError(401), non-ok -> ApiError(status,
// detail, error_code). User-cancelled saves (AbortError) propagate as-is so
// callers can distinguish cancel from server-unreachable.
export async function createEvaluation(
  input: EvaluationCreateInput,
  opts?: { signal?: AbortSignal },
): Promise<Evaluation> {
  const fd = new FormData();
  fd.append('result', input.result);
  if (input.score != null) fd.append('score', String(input.score));
  if (input.feedback_text != null) fd.append('feedback_text', input.feedback_text);
  if (input.feedback_file) fd.append('file', input.feedback_file);

  const startNo = sessionNumber();
  let r: Response;
  try {
    r = await fetch(`/api/submissions/${input.submission_id}/evaluation`, {
      method: 'POST',
      body: fd,
      credentials: 'include',
      headers: { 'X-Requested-With': 'mathion' },
      signal: opts?.signal,
    });
  } catch (e: unknown) {
    // jsdom's DOMException doesn't extend Error, so duck-type on .name.
    if (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'AbortError') throw e;
    throw new ApiError(0, OFFLINE_MESSAGE);
  }
  if (r.status === 401) {
    emitUnauthorized(location.pathname + location.search + location.hash, startNo);
    throw new ApiError(401, 'Not authenticated');
  }
  if (!r.ok) {
    let parsedBody: unknown = undefined;
    try {
      parsedBody = await r.json();
    } catch {
      // Non-JSON response (HTML error page, truncated payload) — body stays
      // undefined. Mirrors lib/api.ts non-2xx handling.
    }
    const detail = errorDetail(r, parsedBody, REQUEST_ERROR_MESSAGE);
    const errorCode = (parsedBody as { error_code?: string } | undefined)?.error_code;
    throw new ApiError(r.status, detail, errorCode, parsedBody);
  }
  return r.json();
}

export async function patchEvaluation(
  eid: number,
  input: EvaluationUpdateInput,
  opts?: { signal?: AbortSignal },
): Promise<Evaluation> {
  return api.patch<Evaluation>(`/api/evaluations/${eid}`, input, { signal: opts?.signal });
}
