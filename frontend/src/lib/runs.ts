import { api } from './api';
import type {
  Course, RunResponse, RunCreateRequest, RunUpdateRequest, Version,
} from './types';
import type { TeachingRunRow } from './teaching';

/** The page error for someone who may see none of the course's runs. */
export const NO_RUNS_ACCESS = "You don't have access to this course's runs.";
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

export function createRun(courseId: number, body: RunCreateRequest): Promise<RunResponse> {
  return api.post<RunResponse>(`/api/courses/${courseId}/runs`, body);
}

export function getRun(runId: number): Promise<RunResponse> {
  return api.get<RunResponse>(`/api/runs/${runId}`);
}

export function updateRun(runId: number, body: RunUpdateRequest): Promise<RunResponse> {
  return api.patch<RunResponse>(`/api/runs/${runId}`, body);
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
