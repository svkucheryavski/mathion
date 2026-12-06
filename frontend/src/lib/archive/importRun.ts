// The archive import's network steps; drafts, uploads, status and discard are the Open edX import's own.
import { api } from '../api';
import { changedElsewhere } from '../changeMarks';
import { uploadAsset } from '../assets';
import { buildStatus, detailOf, statusOf, uploadAll, type BuildOutcome, type UploadProgress, type UploadResult } from '../olx/run';
import type { CheckSummary, PlannedUpload } from '../olx/types';
import type { ArchiveFile, ImportBody } from './readArchive';

export type ArchiveCheck = {
  blocking: boolean; reasons: string[]; notes: string[]; summary: CheckSummary; course_name: string; label: string; made_by: string;
  max_quiz_attempts: number;
};

/** The same prefix as backend/mathion/archive/format.py ARCHIVE_UNFINISHED. */
export const ARCHIVE_UNFINISHED = 'Archive (unfinished): ';
const MAX_LABEL = 200;

/** The characters Python's str.strip() removes, which the server applies to labels. */
const PY_SPACE_END = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/;

/** The draft's label while it fills: the prefix and the label, cut to 200 code points. */
export function unfinishedLabel(label: string): string {
  return [...`${ARCHIVE_UNFINISHED}${label}`].slice(0, MAX_LABEL).join('').replace(PY_SPACE_END, '');
}

export async function checkArchiveImport(courseId: number, body: ImportBody): Promise<ArchiveCheck> {
  const c = await api.post<ArchiveCheck>(`/api/courses/${courseId}/archive-import/check`, body);
  return { ...c, notes: Array.isArray(c.notes) ? c.notes : [] }; // an older server sends none
}

/** Every archive file is uploaded under its own name. */
export function plannedUploads(files: ArchiveFile[]): PlannedUpload[] {
  return files.map((f) => ({ source: f.name, target: f.name, kind: 'static', size: f.size }));
}

const sendArchiveFile = (versionId: number, file: File) => uploadAsset(versionId, file, undefined, 'archive-import/files');

/** Upload every archive file under its own name; each counts as linked, so a refused file fails the import. */
export function uploadArchive(versionId: number, files: ArchiveFile[], blobs: Map<string, Blob>, progress: UploadProgress,
                              onProgress: (done: number, total: number) => void,
                              beforeAttempt: () => void = () => {}): Promise<UploadResult> {
  return uploadAll(versionId, plannedUploads(files), blobs, new Set(files.map((f) => f.name)), progress, onProgress,
                   undefined, beforeAttempt, sendArchiveFile);
}

export async function buildArchiveImport(versionId: number, body: ImportBody): Promise<BuildOutcome> {
  try {
    const res = await api.post<{ label?: unknown } | null>(`/api/versions/${versionId}/archive-import/build`, body);
    if (typeof res?.label !== 'string') return { kind: 'committed-unknown' }; // a 2xx means it committed
    return { kind: 'done', report: [], label: res.label };
  } catch (e) {
    const changed = changedElsewhere(e);
    if (changed) return { kind: 'changed', changed };   // P3: someone else changed the draft
    const status = statusOf(e);
    if (status === 0 || status >= 500) return buildStatus(versionId); // a timeout or proxy error: the build may have committed
    return { kind: 'failed', message: detailOf(e), canDiscard: status !== 404 && status !== 403 };
  }
}
