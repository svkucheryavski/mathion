import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_UNFINISHED, buildArchiveImport, checkArchiveImport, plannedUploads, unfinishedLabel, uploadArchive,
} from '../lib/archive/importRun';
import { type UploadProgress } from '../lib/olx/run';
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

  it('checkArchiveImport posts the body to the course check', async () => {
    const answer = { blocking: false, reasons: [], summary: {}, course_name: 'C', label: 'L', made_by: 'x', max_quiz_attempts: 3 };
    routes['POST /api/courses/3/archive-import/check'] = [{ status: 200, body: answer }];
    expect(await checkArchiveImport(3, BODY)).toEqual(answer);
    expect(calls[0].body).toEqual(BODY);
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

  it('a refused archive file fails the upload instead of being skipped', async () => {
    routes['POST /api/versions/7/assets'] = [{ status: 415, body: { detail: 'File type not allowed' } }];
    const progress: UploadProgress = { outcome: new Map(), lines: [], uncertain: new Set() };
    const blobs = new Map([[blobKey('static', 'a.png'), new Blob(['PNG!'])]]);
    const res = await uploadArchive(7, [{ name: 'a.png', size: 4 }], blobs, progress, () => {});
    expect(res.kind).toBe('failed');
    expect(progress.outcome.size).toBe(0);
  });
});
