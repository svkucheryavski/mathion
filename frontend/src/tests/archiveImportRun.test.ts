import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_UNFINISHED, buildArchiveImport, checkArchiveImport, plannedUploads, unfinishedLabel, uploadArchive,
} from '../lib/archive/importRun';
import { draftIsBuilt, type UploadProgress } from '../lib/olx/run';
import { blobKey } from '../lib/olx/types';

type Reply = { status: number; body?: unknown } | 'network';

let routes: Record<string, Reply[]>;
let calls: { key: string; body?: unknown }[];

beforeEach(() => {
  routes = {};
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const queue = routes[key];
    if (!queue || queue.length === 0) throw new Error(`unexpected fetch ${key}`);
    const r = queue.shift()!;
    if (r === 'network') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const BODY = { document: { format: 1 }, files: [{ name: 'a.png', size: 4 }] };
const BUILD = 'POST /api/versions/7/archive-import/build';
const STATUS = 'GET /api/versions/7/olx-import/status';
const FILES = 'POST /api/versions/7/archive-import/files';
const asset = (filename: string) => ({ id: 1, version_id: 7, filename, file_size: 4, mime_type: 'image/png',
                                       uploaded_at: '2026-11-28T00:00:00Z', uploaded_by: 1, is_referenced: false });

describe('archive import run', () => {
  it('unfinishedLabel fits 200 code points and never splits a surrogate pair', () => {
    expect(unfinishedLabel('L')).toBe(`${ARCHIVE_UNFINISHED}L`);
    const label = 'a'.repeat(176) + '😀'.repeat(24);
    const out = unfinishedLabel(label);
    expect([...out].length).toBe(200);
    expect(out.startsWith(ARCHIVE_UNFINISHED)).toBe(true);
    expect(out.endsWith('😀')).toBe(true);
    expect(unfinishedLabel(`${'b'.repeat(177)} ${'c'.repeat(20)}`).endsWith(' ')).toBe(false);
  });

  it("unfinishedLabel trims the end exactly as the server's Python strip does", () => {
    expect(unfinishedLabel('\uFEFF')).toBe(`${ARCHIVE_UNFINISHED}\uFEFF`);   // Python keeps a BOM
    // Every character Python's str.isspace() accepts (backend/.venv python: [c for c in chars if c.isspace()]).
    const py = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
      0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000];
    for (const c of py) expect(unfinishedLabel(`v1${String.fromCodePoint(c)}`)).toBe(`${ARCHIVE_UNFINISHED}v1`);
  });

  it('checkArchiveImport posts the body to the course check', async () => {
    const answer = { blocking: false, reasons: [], notes: ['n'], summary: {}, course_name: 'C', label: 'L', made_by: 'x', max_quiz_attempts: 3 };
    routes['POST /api/courses/3/archive-import/check'] = [{ status: 200, body: answer }];
    expect(await checkArchiveImport(3, BODY)).toEqual(answer);
    expect(calls[0].body).toEqual(BODY);
  });

  it('checkArchiveImport reads a missing notes list as none', async () => {
    const { notes: _, ...older } = { blocking: false, reasons: [], notes: [], summary: {}, course_name: 'C', label: 'L', made_by: 'x', max_quiz_attempts: 3 };
    routes['POST /api/courses/3/archive-import/check'] = [{ status: 200, body: older }];
    expect((await checkArchiveImport(3, BODY)).notes).toEqual([]);
  });

  it('plannedUploads names every file as itself', () => {
    expect(plannedUploads([{ name: 'a.png', size: 4 }])).toEqual([{ source: 'a.png', target: 'a.png', kind: 'static', size: 4 }]);
  });

  it('buildArchiveImport maps the answers', async () => {
    routes[BUILD] = [{ status: 200, body: { label: 'L' } }];
    expect(await buildArchiveImport(7, BODY)).toEqual({ kind: 'done', report: [], label: 'L' });
    routes[BUILD] = [{ status: 200, body: {} }];
    expect(await buildArchiveImport(7, BODY)).toEqual({ kind: 'committed-unknown' });
    routes[BUILD] = [{ status: 409, body: { detail: 'The import is blocked: no.' } }];
    expect(await buildArchiveImport(7, BODY)).toEqual({ kind: 'failed', message: 'The import is blocked: no.', canDiscard: true });
    routes[BUILD] = [{ status: 404, body: { detail: 'Version not found' } }];
    expect(await buildArchiveImport(7, BODY)).toMatchObject({ kind: 'failed', canDiscard: false });
    routes[BUILD] = [{ status: 403, body: { detail: 'Version is disabled' } }];
    expect(await buildArchiveImport(7, BODY)).toMatchObject({ kind: 'failed', canDiscard: false });
    routes[BUILD] = [{ status: 500 }];
    routes[STATUS] = [{ status: 200, body: { state: 'built' } }];
    expect(await buildArchiveImport(7, BODY)).toEqual({ kind: 'committed-unknown' });
    routes[BUILD] = ['network'];
    routes[STATUS] = [{ status: 200, body: { state: 'empty' } }];
    expect(await buildArchiveImport(7, BODY)).toMatchObject({ kind: 'failed', canDiscard: true });
  });

  it('buildArchiveImport: a refusal, or a lost answer whose status says changed, is changed', async () => {
    const at = '2026-12-06T10:00:00Z';
    routes[BUILD] = [{ status: 412, body: { detail: 'x', error_code: 'changed_elsewhere', unit: 'version', by: 'Lars Holm', at, no: 3 } }];
    expect(await buildArchiveImport(7, BODY)).toEqual({ kind: 'changed', changed: { unit: 'version', by: 'Lars Holm', at, no: 3 } });
    routes[BUILD] = [{ status: 504 }];
    routes[STATUS] = [{ status: 200, body: { state: 'changed', change: { no: 3, by_id: 2, by: 'Lars Holm', at } } }];
    expect(await buildArchiveImport(7, BODY)).toEqual({ kind: 'changed', changed: { unit: 'version', by: 'Lars Holm', at, no: 3 } });
  });

  it('a refused archive file fails the upload instead of being skipped', async () => {
    routes[FILES] = [{ status: 400, body: { detail: 'The file “a.png” is empty.' } }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a.png'), new Blob(['PNG!'])]]);
    const res = await uploadArchive(7, [{ name: 'a.png', size: 4 }], blobs, progress, () => {});
    expect(res).toEqual({ kind: 'failed', message: 'The file “a.png” is empty.' });   // the sentence names the file once
    expect(progress.outcome.size).toBe(0);
  });

  it('a long name the server shortens is still named once', async () => {
    const long = `${'a'.repeat(116)}.png`;
    const shown = `${'a'.repeat(99)}…`;
    routes[FILES] = [{ status: 400, body: { detail: `The file “${shown}” is empty.` } }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', long), new Blob(['PNG!'])]]);
    expect(await uploadArchive(7, [{ name: long, size: 4 }], blobs, progress, () => {}))
      .toEqual({ kind: 'failed', message: `The file “${shown}” is empty.` });
  });

  it('uploads archive files through the archive route', async () => {
    routes[FILES] = [{ status: 201, body: asset('a-.png') }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a-.png'), new Blob(['PNG!'])]]);
    expect(await uploadArchive(7, [{ name: 'a-.png', size: 4 }], blobs, progress, () => {})).toEqual({ kind: 'done' });
    expect(calls.map((c) => c.key)).toEqual([FILES]);
    expect(progress.outcome.get('a-.png')).toBe('done');
  });

  it('a name already in the draft counts as done when the listing shows the same size', async () => {
    routes[FILES] = [{ status: 409, body: { detail: "Asset 'a.png' already exists in this version" } }];
    routes['GET /api/versions/7/assets'] = [{ status: 200, body: [asset('a.png')] }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a.png'), new Blob(['PNG!'])]]);
    expect(await uploadArchive(7, [{ name: 'a.png', size: 4 }], blobs, progress, () => {})).toEqual({ kind: 'done' });
  });

  it('a draft refusal says what it is, not that another file has the name', async () => {
    routes[FILES] = [{ status: 409, body: { detail: 'This draft already has content; import into a new draft' } }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a.png'), new Blob(['PNG!'])]]);
    expect(await uploadArchive(7, [{ name: 'a.png', size: 4 }], blobs, progress, () => {})).toEqual({
      kind: 'failed', message: 'The file “a.png” could not be uploaded: This draft already has content; import into a new draft' });
    expect(calls.map((c) => c.key)).toEqual([FILES]);
  });

  it('a draft deleted meanwhile fails the upload with the server sentence', async () => {
    routes[FILES] = [{ status: 404, body: { detail: 'Version not found' } }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a.png'), new Blob(['PNG!'])]]);
    expect(await uploadArchive(7, [{ name: 'a.png', size: 4 }], blobs, progress, () => {})).toEqual({
      kind: 'failed', message: 'The file “a.png” could not be uploaded: Version not found' });
  });

  it('a proxy 413 without a sentence says the file is too large for the server', async () => {
    routes[FILES] = [{ status: 413 }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a.png'), new Blob(['PNG!'])]]);
    expect(await uploadArchive(7, [{ name: 'a.png', size: 4 }], blobs, progress, () => {})).toEqual({
      kind: 'failed', message: 'The file “a.png” could not be uploaded: the file is too large for the server.' });
  });

  it('draftIsBuilt is true only when the status says built', async () => {
    routes[STATUS] = [{ status: 200, body: { state: 'built' } }, { status: 200, body: { state: 'empty' } },
                      { status: 200, body: { state: 'running' } }, { status: 500 }, 'network'];
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push(await draftIsBuilt(7));
    expect(answers).toEqual([true, false, false, false, false]);
  });
});
