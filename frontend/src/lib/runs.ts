import { ApiError, api } from './api';
import type {
  Course, PublishConflict, RunResponse, RunCreateRequest, RunUpdateRequest, Version,
} from './types';
import type { TeachingRunRow } from './teaching';

/** The page error for someone who may see none of the course's runs. */
export const NO_RUNS_ACCESS = "You don't have access to this course's runs.";
/** Why New run is greyed: no version the server offers for a run. */
export const NEW_RUN_REASON = 'Publish the first block of a course version before creating a run.';
/** The run page's error when the course is open to the person and this run is not. */
export const NO_THIS_RUN_ACCESS = "You don't have access to this run.";

/** Co-admins R5: may author the course, is not its main admin, and teaches none of its runs. */
export function teachesNothingHere(course: Course, rows: TeachingRunRow[]): boolean {
  return course.is_admin && !course.is_main_admin && !rows.some((r) => r.course_id === course.id);
}

export function listRuns(courseId: number): Promise<RunResponse[]> {
  return api.get<RunResponse[]>(`/api/courses/${courseId}/runs`);
}

export function listVersions(courseId: number): Promise<Version[]> {
  return api.get<Version[]>(`/api/courses/${courseId}/versions`);
}

const VERSION_PAGE = 100;   // the server's default page of a course's versions

/** The first page of a course's versions, plus those of `ids` past it (a run may use an old one). */
export async function withVersions(courseId: number, ids: number[], firstPage: Version[]): Promise<Version[]> {
  const seen = new Set(firstPage.map((v) => v.id));
  const missing = new Set(ids.filter((id) => !seen.has(id)));
  const found: Version[] = [];
  if (firstPage.length < VERSION_PAGE) return firstPage;
  for (let offset = VERSION_PAGE; missing.size > 0; offset += VERSION_PAGE) {
    const page = await api.get<Version[]>(`/api/courses/${courseId}/versions?limit=${VERSION_PAGE}&offset=${offset}`);
    for (const v of page) if (missing.delete(v.id)) found.push(v);
    // A short page, or one with nothing new (a list that ignores paging), ends it.
    if (page.length < VERSION_PAGE || page.every((v) => seen.has(v.id))) break;
    page.forEach((v) => seen.add(v.id));
  }
  return found.length ? [...firstPage, ...found] : firstPage;
}

/** The versions a new run can use, newest first (the server decides). */
export function listRunVersions(courseId: number): Promise<Version[]> {
  return api.get<Version[]>(`/api/courses/${courseId}/run-versions`);
}

export function createRun(courseId: number, body: RunCreateRequest): Promise<RunResponse> {
  return api.post<RunResponse>(`/api/courses/${courseId}/runs`, body);
}

export function getRun(runId: number): Promise<RunResponse> {
  return api.get<RunResponse>(`/api/runs/${runId}`);
}

export function updateRun(runId: number, body: RunUpdateRequest): Promise<RunResponse> {
  return api.patch<RunResponse>(`/api/runs/${runId}`, body);
}

/** The students a refused publish or date change would put in two runs at once; empty for any other error. */
export function runClashes(e: unknown): PublishConflict[] {
  if (!(e instanceof ApiError) || e.errorCode !== 'student_already_active_in_course') return [];
  const raw = (e.body as { conflicts?: unknown } | undefined)?.conflicts;
  return Array.isArray(raw) ? (raw as PublishConflict[]) : [];
}

export function deleteRun(runId: number, opts: { force?: boolean } = {}): Promise<void> {
  return api.delete(`/api/runs/${runId}${opts.force ? '?force=true' : ''}`);
}

export function publishRun(runId: number): Promise<RunResponse> {
  return api.post<RunResponse>(`/api/runs/${runId}/publish`);
}

export function unpublishRun(runId: number): Promise<RunResponse> {
  return api.post<RunResponse>(`/api/runs/${runId}/unpublish`);
}
