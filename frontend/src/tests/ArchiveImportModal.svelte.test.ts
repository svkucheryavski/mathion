import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

vi.mock('../lib/archive/readArchive', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/archive/readArchive')>();
  return { ...real, readArchive: vi.fn() };
});
vi.mock('../lib/archive/importRun', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/archive/importRun')>();
  return { ...real, uploadArchive: vi.fn(real.uploadArchive) };
});
vi.mock('../lib/router.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/router.svelte')>();
  return { ...real, navigate: vi.fn() };
});

import ArchiveImportModal from '../components/editor/ArchiveImportModal.svelte';
import { readArchive, type ArchiveRead } from '../lib/archive/readArchive';
import { uploadArchive, type ArchiveCheck } from '../lib/archive/importRun';
import { ReadError } from '../lib/olx/readExport';
import { navigate } from '../lib/router.svelte';
import type { GuardAsk } from '../lib/askInPlace.svelte';
import { blobKey } from '../lib/olx/types';
import type { Version } from '../lib/types';
import { clearToasts, toasts } from '../stores/toasts.svelte';
import { settle } from './support/settle';
import { session } from '../stores/session.svelte';

type Reply = { status: number; body?: unknown } | 'network';
type Queued = Reply | (() => Promise<Response>);

const CHECK_URL = 'POST /api/courses/3/archive-import/check';
const DRAFT_URL = 'POST /api/courses/3/versions';
const UP = 'POST /api/versions/9/archive-import/files';
const LIST = 'GET /api/versions/9/assets';
const BUILD = 'POST /api/versions/9/archive-import/build';
const discardUrl = (id: number) => `POST /api/versions/${id}/olx-import/discard`;
const statusUrl = (id: number) => `GET /api/versions/${id}/olx-import/status`;
const TRUST = "Import archives only from people you trust: interactive apps in them run in your students' browsers.";

let routes: Record<string, Queued[]>;
let calls: { key: string; body?: unknown; file?: string }[];
let target: HTMLDivElement;
let cmp: ReturnType<typeof mount> | null = null;

function respond(r: Reply): Response {
  if (r === 'network') throw new TypeError('Failed to fetch');
  if (r.status === 204) return new Response(null, { status: 204 });
  return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: { 'content-type': 'application/json' } });
}

function deferred(): { item: () => Promise<Response>; release: (r: Reply) => void } {
  let release!: (r: Reply) => void;
  const p = new Promise<Reply>((r) => { release = r; });
  return { item: () => p.then(respond), release };
}

beforeEach(() => {
  routes = {};
  calls = [];
  clearToasts();
  vi.mocked(readArchive).mockReset();
  vi.mocked(navigate).mockReset();
  vi.mocked(uploadArchive).mockClear();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const call: (typeof calls)[number] = { key };
    if (init?.body instanceof FormData) call.file = (init.body.get('file') as File).name;
    else if (typeof init?.body === 'string') call.body = JSON.parse(init.body);
    calls.push(call);
    const next = routes[key]?.shift();
    if (!next) throw new Error(`unexpected fetch ${key}`);
    return typeof next === 'function' ? next() : respond(next);
  });
});

afterEach(() => {
  if (cmp) unmount(cmp);
  cmp = null;
  target?.remove();
  document.documentElement.style.overflow = '';
  vi.unstubAllGlobals();
});

function mkVersion(over: Partial<Version> = {}): Version {
  return {
    id: 1, course_id: 3, state: 'created', is_disabled: false, info_md: '', info_html: '', max_quiz_attempts: 3, label: 'v',
    created_at: '2026-01-01T00:00:00Z', published_at: null, archived_at: null, block_count: 0, published_block_count: 0, ...over,
  };
}

type Props = {
  courseId: number; courseSlug: string; versions: Version[]; onClose: () => void;
  onBusyChange: (busy: boolean) => void; registerAsk: (guard: (() => GuardAsk) | null) => void;
};
let props: Props;
async function render(over: Partial<Props> = {}) {
  target = document.createElement('div');
  document.body.appendChild(target);
  props = { courseId: 3, courseSlug: 'c', versions: [], onClose: vi.fn(), onBusyChange: vi.fn(), registerAsk: vi.fn(), ...over };
  cmp = mount(ArchiveImportModal, { target, props });
  await settle();
}

const panel = () => document.querySelector<HTMLElement>('section.modal-panel')!;
const act = (a: string) => panel().querySelector<HTMLButtonElement>(`[data-action="${a}"]`);
const text = (sel: string) => panel().querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const askText = () => text('footer.modal-foot .inline-confirm .warning');

function readResult(): ArchiveRead {
  return {
    body: { document: { format: 1 }, files: [{ name: 'a.png', size: 3 }, { name: 'b.js', size: 3 }] },
    blobs: new Map<string, Blob>([[blobKey('static', 'a.png'), new Blob(['abc'])], [blobKey('static', 'b.js'), new Blob(['def'])]]),
  };
}
const SUMMARY = { blocks: 2, sequences: 3, items: 9, videos: 1, pages: 4, apps: 1, quizzes: 3, files: 2, bytes: 6 };
function checkResponse(over: Partial<ArchiveCheck> = {}): ArchiveCheck {
  return { blocking: false, reasons: [], notes: [], summary: SUMMARY, course_name: 'Calculus', label: 'L', made_by: 'cli-v0.9.1', max_quiz_attempts: 4, ...over };
}

const asset = (filename: string, size = 3) => ({
  id: 1, version_id: 9, filename, file_size: size, mime_type: 'image/png', uploaded_at: '', uploaded_by: 1, is_referenced: false,
});

async function pickAndCheck(check: ArchiveCheck = checkResponse()) {
  vi.mocked(readArchive).mockResolvedValue(readResult());
  routes[CHECK_URL] = [{ status: 200, body: check }];
  const input = panel().querySelector<HTMLInputElement>('input[data-role="archive"]')!;
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'c-v7.tar.gz')], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  act('check')!.click();
  await settle();
}

describe('ArchiveImportModal', () => {
  it('shows the title, one file field and the trust sentence', async () => {
    await render();
    expect(text('h2')).toBe('Import a Mathion archive');
    const inputs = panel().querySelectorAll<HTMLInputElement>('input[type="file"]');
    expect(inputs).toHaveLength(1);
    expect(inputs[0].accept).toBe('.tar.gz,.tgz,.tar,.gz');
    expect(panel().textContent).toContain(TRUST);
    expect(act('check')!.disabled).toBe(true);
  });

  it('never reads the site limits: the check notes them', async () => {
    await render();
    expect(document.activeElement).toBe(panel().querySelector('input[data-role="archive"]'));
    await pickAndCheck();
    expect(vi.mocked(readArchive).mock.calls[0]).toHaveLength(1);
    expect(calls.map((c) => c.key)).toEqual([CHECK_URL]);
  });

  it('lists notes under the summary and keeps Import enabled', async () => {
    await render();
    await pickAndCheck(checkResponse({ notes: ["1 file is over this site's limit of 20 MB per file; it will be imported anyway.",
      'Block 1: it has 17 sequences; the editor allows 16 per block, so a sequence can be added to it only once fewer than 16 remain'] }));
    expect([...panel().querySelectorAll('.arc-notes li')].map((l) => l.textContent)).toEqual([
      "1 file is over this site's limit of 20 MB per file; it will be imported anyway.",
      'Block 1: it has 17 sequences; the editor allows 16 per block, so a sequence can be added to it only once fewer than 16 remain']);
    expect(panel().querySelector('.arc-notes')!.getAttribute('role')).toBeNull();   // information, not an alert
    expect(act('import')!.disabled).toBe(false);
  });

  it('shows no notes list when there are none', async () => {
    await render();
    await pickAndCheck();
    expect(panel().querySelector('.arc-notes')).toBeNull();
  });

  it('a good check shows the summary and where the archive came from, and enables Import', async () => {
    await render();
    await pickAndCheck();
    expect(calls.find((c) => c.key === CHECK_URL)!.body).toEqual(readResult().body);
    expect(text('.arc-summary')).toBe('2 blocks, 3 sequences, 9 items: 1 video, 4 pages, 1 app, 3 quizzes; 2 files, 1 KB');
    expect(text('.arc-from')).toBe('From “Calculus”, label “L”, made by Mathion cli-v0.9.1.');
    expect(act('import')!.disabled).toBe(false);
  });

  it('a blocking check lists the reasons and disables Import', async () => {
    await render();
    await pickAndCheck(checkResponse({ blocking: true, reasons: ['Block 1: title — too long', 'File “x.exe”: type'] }));
    expect([...panel().querySelectorAll('.arc-reasons li')].map((l) => l.textContent)).toEqual(['Block 1: title — too long', 'File “x.exe”: type']);
    expect(panel().textContent).toContain('This archive cannot be imported.');
    expect(act('import')!.disabled).toBe(true);
    expect(text('.arc-foot-note')).toBe(''); // each reason says what to do
  });

  it('a refusal of an unreadable archive shows only the reasons', async () => {
    await render();
    const zeros = { blocks: 0, sequences: 0, items: 0, videos: 0, pages: 0, apps: 0, quizzes: 0, files: 0, bytes: 0 };
    await pickAndCheck(checkResponse({ blocking: true, reasons: ['This archive was made by a newer Mathion. Update this server first.'],
      summary: zeros, course_name: '', label: '', made_by: '' }));
    expect(panel().querySelector('.arc-summary')).toBeNull();
    expect(panel().querySelector('.arc-from')).toBeNull();
    expect([...panel().querySelectorAll('.arc-reasons li')].map((l) => l.textContent))
      .toEqual(['This archive was made by a newer Mathion. Update this server first.']);
  });

  it('Pick another file goes back to the file field', async () => {
    await render();
    await pickAndCheck(checkResponse({ blocking: true, reasons: ['x'] }));
    act('pick-again')!.click();
    await settle();
    expect(panel().querySelector('input[data-role="archive"]')).not.toBeNull();
    expect(act('check')!.disabled).toBe(true);
    expect(document.activeElement).toBe(panel().querySelector('input[data-role="archive"]'));
  });

  it('leaves out the release when the archive does not name one', async () => {
    await render();
    await pickAndCheck(checkResponse({ made_by: 'unknown' }));
    expect(text('.arc-from')).toBe('From “Calculus”, label “L”.');
  });

  it('a build still running offers Check again, which ends on Done', async () => {
    await render();
    await pickAndCheck();
    routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9 }) }];
    routes[UP] = [{ status: 201, body: asset('a.png') }, { status: 201, body: asset('b.js') }];
    routes[BUILD] = [{ status: 502, body: {} }];
    routes['GET /api/versions/9/olx-import/status'] = [{ status: 200, body: { state: 'running' } }, { status: 200, body: { state: 'built' } }];
    act('import')!.click();
    await settle();
    expect(text('.arc-status')).toBe('The import is still being built. Check again in a moment.');
    act('check-again')!.click();
    await settle();
    expect(text('.arc-done-note')).toBe('The draft was built, but its name could not be loaded.');
    expect(act('open-draft')).not.toBeNull();
  });

  it('Delete that finds the draft built ends on Done', async () => {
    await render();
    await pickAndCheck();
    routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9 }) }];
    routes[UP] = [{ status: 415, body: { detail: 'File type not allowed' } }];
    act('import')!.click();
    await settle();
    routes[discardUrl(9)] = [{ status: 409, body: { detail: 'kept', error_code: 'import_kept' } }];
    act('delete-draft')!.click();
    await settle();
    expect(text('.arc-done-note')).toBe('The draft was built or changed meanwhile, so it was kept.');
  });

  it('a read error is shown under the field', async () => {
    await render();
    vi.mocked(readArchive).mockRejectedValue(new ReadError('The archive is damaged. Download it again.'));
    const input = panel().querySelector<HTMLInputElement>('input[data-role="archive"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'c.tar.gz')], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    act('check')!.click();
    await settle();
    expect(text('.arc-error')).toBe('The archive is damaged. Download it again.');
    expect(act('check')).not.toBeNull();
  });

  it('Import creates the unfinished draft, uploads every file as linked, builds and offers the draft', async () => {
    await render();
    await pickAndCheck();
    routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9, label: 'Archive (unfinished): L' }) }];
    routes[UP] = [{ status: 201, body: asset('a.png') }, { status: 201, body: asset('b.js') }];
    routes[BUILD] = [{ status: 200, body: { label: 'L' } }];
    act('import')!.click();
    await settle();
    expect(calls.find((c) => c.key === DRAFT_URL)!.body).toEqual({ info_md: '', max_quiz_attempts: 4, label: 'Archive (unfinished): L' });
    expect(calls.filter((c) => c.key === UP).map((c) => c.file)).toEqual(['a.png', 'b.js']);
    expect(vi.mocked(uploadArchive).mock.calls[0][1]).toEqual(readResult().body.files);
    expect(calls.find((c) => c.key === BUILD)!.body).toEqual(readResult().body);
    expect(text('.arc-done')).toBe('Created the draft “L”.');
    act('open-draft')!.click();
    expect(navigate).toHaveBeenCalledWith('/courses/c/edit/v/9');
  });

  it('a refused file fails the import with Delete and no Retry', async () => {
    await render();
    await pickAndCheck();
    routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9 }) }];
    routes[UP] = [{ status: 415, body: { detail: 'File type not allowed' } }];
    act('import')!.click();
    await settle();
    expect(text('.arc-failed')).toContain('a.png');
    expect(act('retry')).toBeNull();
    expect(act('delete-draft')).not.toBeNull();
    routes[discardUrl(9)] = [{ status: 204 }];
    act('delete-draft')!.click();
    await settle();
    expect(props.onClose).toHaveBeenCalled();
    expect(toasts.list.map((t) => t.message)).toContain('The unfinished draft was deleted.');
  });

  it('an upload to retry offers Retry, which skips files already in the draft', async () => {
    await render();
    await pickAndCheck();
    routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9 }) }];
    vi.mocked(uploadArchive).mockResolvedValueOnce({ kind: 'retry', message: 'Press Retry to go on.' });
    act('import')!.click();
    await settle();
    expect(text('.arc-failed')).toBe('Press Retry to go on.');
    routes[LIST] = [{ status: 200, body: [asset('a.png')] }];
    routes[UP] = [{ status: 201, body: asset('b.js') }];
    routes[BUILD] = [{ status: 200, body: { label: 'L' } }];
    act('retry')!.click();
    await settle();
    expect(calls.filter((c) => c.key === UP).map((c) => c.file)).toEqual(['b.js']);
    expect(text('.arc-done')).toBe('Created the draft “L”.');
  });

  it('lists only unfinished archive drafts', async () => {
    routes[statusUrl(4)] = [{ status: 200, body: { state: 'empty' } }];
    await render({
      versions: [mkVersion({ id: 4, label: 'Archive (unfinished): A' }), mkVersion({ id: 5, label: 'Open edX (unfinished): B' }),
        mkVersion({ id: 6, label: 'Archive (unfinished): P', state: 'published' }), mkVersion({ id: 7, label: 'Plain' })],
    });
    expect([...panel().querySelectorAll('.arc-draft-label')].map((e) => e.textContent)).toEqual(['Archive (unfinished): A']);
    routes[discardUrl(4)] = [{ status: 204 }];
    panel().querySelector<HTMLButtonElement>('[aria-label="Delete Archive (unfinished): A"]')!.click();
    await settle();
    expect(text('.arc-drafts-note')).toBe('“Archive (unfinished): A” was deleted.');
  });

  it('lists a draft only once its status has answered', async () => {
    const status = deferred();
    routes[statusUrl(4)] = [status.item];
    await render({ versions: [mkVersion({ id: 4, label: 'Archive (unfinished): A' })] });
    expect(panel().querySelector('.arc-drafts')).toBeNull();   // a built one would flash Delete, then vanish
    status.release({ status: 200, body: { state: 'running' } });
    await settle();
    expect([...panel().querySelectorAll('.arc-draft-label')].map((e) => e.textContent)).toEqual(['Archive (unfinished): A']);
  });

  it('does not list a built draft that kept the archive prefix', async () => {
    routes[statusUrl(4)] = [{ status: 200, body: { state: 'empty' } }];
    routes[statusUrl(8)] = [{ status: 200, body: { state: 'built' } }];
    routes[statusUrl(10)] = [{ status: 500, body: {} }];
    await render({
      versions: [mkVersion({ id: 4, label: 'Archive (unfinished): A' }), mkVersion({ id: 8, label: 'Archive (unfinished): Old' }),
        mkVersion({ id: 10, label: 'Archive (unfinished): Unknown' })],
    });
    // a failed status call keeps the draft listed: discard refuses a built draft anyway
    expect([...panel().querySelectorAll('.arc-draft-label')].map((e) => e.textContent))
      .toEqual(['Archive (unfinished): A', 'Archive (unfinished): Unknown']);
  });

  it('asks before leaving while the import runs', async () => {
    await render();
    await pickAndCheck();
    const draft = deferred();
    routes[DRAFT_URL] = [draft.item];
    act('import')!.click();
    await settle();
    expect(props.onBusyChange).toHaveBeenLastCalledWith(true);
    const guard = vi.mocked(props.registerAsk).mock.calls.at(-1)![0]!;
    expect(guard).toBeTypeOf('function');
    const g = guard();
    await settle();
    expect(askText()).toBe('An import is running. Leaving stops it and leaves an unfinished draft.');
    g.dismiss();
    draft.release({ status: 500 });
    await settle();
  });
});

describe('ArchiveImportModal — a draft someone changed (overwrite protection P4)', () => {
  const fiveMin = () => new Date(Date.now() - 5 * 60_000).toISOString();
  const LARS = () => ({ no: 3, by_id: 2, by: 'Lars Holm', at: fiveMin() });
  const ME = () => ({ no: 3, by_id: 1, by: 'Me', at: fiveMin() });
  const NOBODY = { no: 0, by_id: null, by: null, at: null };
  const refused = () => ({ status: 412, body: { detail: 'x', error_code: 'changed_elsewhere', unit: 'version', by: 'Lars Holm', at: fiveMin(), no: 3 } });
  const keptChanged = (change: object) => ({ status: 409, body: { detail: 'kept', error_code: 'import_kept', reason: 'changed', change } });
  const STOPPED_TEXT = 'Lars Holm changed this draft 5 minutes ago, so the import stopped and the draft was kept. Start the import again.';
  beforeEach(() => {
    session.user = {
      id: 1, email: 'me@example.org', full_name: 'Me', is_superuser: false, is_disabled: false,
      photo_url: null, has_course_admin: true, has_main_admin: true, has_run_teacher: false,
    };
  });
  afterEach(() => { session.user = null; });

  async function importWith(build: unknown[], status?: unknown[]) {
    await render();
    await pickAndCheck();
    routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9 }) }];
    routes[UP] = [{ status: 201, body: asset('a.png') }, { status: 201, body: asset('b.js') }];
    routes[BUILD] = build as never;
    if (status) routes[statusUrl(9)] = status as never;
    act('import')!.click();
    await settle();
  }

  it('a refused build says who changed the draft and that it was kept; no Delete, never built', async () => {
    await importWith([refused()]);
    expect(text('.arc-failed')).toBe(STOPPED_TEXT);
    expect(act('delete-draft')).toBeNull();
    expect(panel().querySelector('.arc-done, .arc-done-note')).toBeNull();
    expect(act('open-draft')).toBeNull();
  });

  it('the same when the build answer is lost and the status says changed', async () => {
    await importWith([{ status: 502, body: {} }], [{ status: 200, body: { state: 'changed', change: LARS() } }]);
    expect(text('.arc-failed')).toBe(STOPPED_TEXT);
    expect(act('delete-draft')).toBeNull();
    expect(panel().querySelector('.arc-done, .arc-done-note')).toBeNull();
  });

  for (const [who, change, said] of [
    ['someone else', LARS, 'Lars Holm changed this draft 5 minutes ago, so it was kept.'],
    ['me', ME, 'You changed this draft, so it was kept.'],
    ['nobody named', () => NOBODY, 'This draft was changed, so it was kept.'],
  ] as const) {
    it(`Delete the unfinished draft, kept as changed by ${who}: says so, and offers no Delete again`, async () => {
      await render();
      await pickAndCheck();
      routes[DRAFT_URL] = [{ status: 201, body: mkVersion({ id: 9 }) }];
      routes[UP] = [{ status: 415, body: { detail: 'File type not allowed' } }];
      act('import')!.click();
      await settle();
      routes[discardUrl(9)] = [keptChanged(change())];
      act('delete-draft')!.click();
      await settle();
      expect(text('.arc-failed')).toBe(said);
      expect(act('delete-draft')).toBeNull();
      expect(panel().querySelector('.arc-done, .arc-done-note')).toBeNull();
    });
  }

  for (const [who, change, said] of [
    ['someone else', LARS, 'Lars Holm changed “Archive (unfinished): A” 5 minutes ago, so it was kept.'],
    ['me', ME, 'You changed “Archive (unfinished): A”, so it was kept.'],
    ['nobody named', () => NOBODY, '“Archive (unfinished): A” was changed, so it was kept.'],
  ] as const) {
    it(`the unfinished list: a draft kept as changed by ${who} stays listed and says so`, async () => {
      routes[statusUrl(4)] = [{ status: 200, body: { state: 'empty' } }];
      routes[discardUrl(4)] = [keptChanged(change())];
      await render({ versions: [mkVersion({ id: 4, label: 'Archive (unfinished): A' })] });
      const del = () => panel().querySelector<HTMLButtonElement>('[aria-label="Delete Archive (unfinished): A"]');
      del()!.focus();
      del()!.click();
      await settle();
      expect([...panel().querySelectorAll('.arc-draft-label')].map((e) => e.textContent)).toEqual(['Archive (unfinished): A']);
      expect(text('.arc-drafts-note')).toBe(said);
      expect(document.activeElement).toBe(del());
    });
  }

  it('the unfinished list: a draft found built keeps today\'s sentence', async () => {
    routes[statusUrl(4)] = [{ status: 200, body: { state: 'empty' } }];
    routes[discardUrl(4)] = [{ status: 409, body: { detail: 'kept', error_code: 'import_kept', reason: 'built', change: NOBODY } }];
    await render({ versions: [mkVersion({ id: 4, label: 'Archive (unfinished): A' })] });
    panel().querySelector<HTMLButtonElement>('[aria-label="Delete Archive (unfinished): A"]')!.click();
    await settle();
    expect(text('.arc-drafts-note')).toBe('“Archive (unfinished): A” was built meanwhile, so it was kept.');
  });
});
