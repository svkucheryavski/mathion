import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  currentCourse,
  clearCourse,
  loadCourse,
  reloadCourse,
  markItemCovered,
  recordQuizAttempt,
  recordQuizResult,
  recordItemVisit,
  __test__setSlots,
} from '../stores/currentCourse.svelte';
import { clearAllDrafts, draftKey, getDraft, getRetry, isParked, restoreDraft, setDraft, takeDraft } from '../stores/quizDrafts.svelte';
import { session } from '../stores/session.svelte';
import { ApiError } from '../lib/api';
import { settle } from './support/settle';

// Local typed deferred helper for ordered-resolution tests. We do NOT use
// `Promise.withResolvers()` — it's not in this project's TS lib types and
// would fail svelte-check. The `!` definite-assignment is the TS-idiomatic
// Promise-constructor-IIFE pattern; it's NOT a test assertion.
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function defer<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}

// Minimal `Response` shim — same shape as the `jres` helper used in
// RunDetailPage.publish.svelte.test.ts:13-20. `api.ts` only touches `ok`,
// `status`, `json()`, and `statusText`.
function jres(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status === 500 ? 'Internal Server Error' : 'OK',
    json: () => Promise.resolve(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response;
}

describe('stores/currentCourse', () => {
  beforeEach(() => {
    clearCourse();
  });

  it('starts as null', () => {
    expect(currentCourse.value).toBeNull();
  });

  it('clearCourse resets to null', () => {
    __test__setSlots({
      slug: 's',
      versionId: 1, runId: null,
      course: { id: 1, slug: 's', name: 'T' },
      version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: 3 },
      blocks: [],
      state: { version_id: 1, run_id: null, items: {} },
      miniProjectsByBlockId: {}, teachers: [],
    });
    expect(currentCourse.value).not.toBeNull();
    clearCourse();
    expect(currentCourse.value).toBeNull();
  });

  it('markItemCovered mutates state.items[itemId].is_covered in place', () => {
    __test__setSlots({
      slug: 's',
      versionId: 1, runId: null,
      course: { id: 1, slug: 's', name: 'T' },
      version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: 3 },
      blocks: [],
      state: {
        version_id: 1, run_id: null,
        items: {
          '42': { is_covered: false, time_spent: 0, last_visited_at: null, last_answers: null, last_marks: null, attempt_count: 0, max_attempts: 3, last_score: null },
        },
      },
      miniProjectsByBlockId: {}, teachers: [],
    });
    markItemCovered(42);
    expect(currentCourse.value!.state.items['42'].is_covered).toBe(true);
  });

  it('recordItemVisit updates last_visited_at to now', () => {
    __test__setSlots({
      slug: 's',
      versionId: 1, runId: null,
      course: { id: 1, slug: 's', name: 'T' },
      version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: 3 },
      blocks: [],
      state: {
        version_id: 1, run_id: null,
        items: {
          '42': { is_covered: false, time_spent: 0, last_visited_at: null, last_answers: null, last_marks: null, attempt_count: 0, max_attempts: 3, last_score: null },
        },
      },
      miniProjectsByBlockId: {}, teachers: [],
    });
    recordItemVisit(42);
    expect(currentCourse.value!.state.items['42'].last_visited_at).not.toBeNull();
  });

  it('markItemCovered makes the record of an item that has none yet', () => {
    __test__setSlots({
      slug: 's',
      versionId: 1, runId: null,
      course: { id: 1, slug: 's', name: 'T' },
      version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: 3 },
      blocks: [],
      state: { version_id: 1, run_id: null, items: {} },
      miniProjectsByBlockId: {}, teachers: [],
    });
    markItemCovered(999);
    expect(currentCourse.value!.state.items['999']).toMatchObject({ is_covered: true, attempt_count: 0, max_attempts: 3 });
  });
});

// --- Fixtures shared across loadCourse tests ---

const MY_VERSION_FIXTURE = {
  course_slug: 'algebra',
  course_id: 1,
  version_id: 99,
  is_active: true,
  run_id: null,
};

const CONTENT_FIXTURE = {
  course: { name: 'Algebra', slug: 'algebra' },
  version: { id: 99, state: 'published' as const, info_html: '', max_quiz_attempts: 3 },
  blocks: [],
};

const STATE_FIXTURE = { version_id: 99, run_id: null, items: {} };

const MP_ITEM_FIXTURE = {
  mp_id: 7,
  block_id: 42,
  block_slug: 'final-project',
  block_order: 3,
  block_title: 'Final Project',
  deadline: null,
  deadline_kind: null,
  deadline_open: true,
  latest_status: 'not_submitted' as const,
};

describe('stores/currentCourse — loadCourse (E1)', () => {
  beforeEach(() => {
    clearCourse();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reloadCourse: nothing without a course; with one, it loads it again in place, a failure keeps it', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(STATE_FIXTURE));
      if (url.includes('/mini-projects')) return Promise.resolve(jres([]));
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await reloadCourse('algebra')).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
    await loadCourse('algebra');
    // A page of another course: this one stays.
    expect(await reloadCourse('geometry')).toBe('skipped');
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/my-version'))).toHaveLength(1);
    const before = currentCourse.value;
    const p = reloadCourse('algebra');
    // No loading screen: the page keeps the course while it reloads.
    expect(currentCourse.value).toBe(before);
    expect(await p).toBe('done');
    expect(currentCourse.value).not.toBe(before);
    fetchMock.mockImplementation(() => Promise.resolve(jres({ detail: 'boom' }, 500)));
    const kept = currentCourse.value;
    expect(await reloadCourse('algebra')).toBe('failed');
    expect(currentCourse.value).toBe(kept);
    // A 401 signs the student out; the sign-in page takes over, nothing to report.
    fetchMock.mockImplementation(() => Promise.resolve(jres({ detail: 'Not authenticated' }, 401)));
    expect(await reloadCourse('algebra')).toBe('skipped');
  });

  // Serves the course; a held mini-projects call keeps that load in flight.
  function course(state: () => unknown = () => STATE_FIXTURE) {
    const holds: Deferred<Response>[] = [];
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(state()));
      if (url.includes('/mini-projects')) {
        if (holds.length === 0) return Promise.resolve(jres([]));
        return holds.shift()!.promise;
      }
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);
    const hold = () => { const d = defer<Response>(); holds.push(d); return d; };
    const myVersionCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('/my-version')).length;
    return { hold, myVersionCalls };
  }
  const attempt = (item_id: number, attempt_count: number) => ({
    item_id, attempt_count, max_attempts: 3, score_correct: 1, score_total: 1, can_retry: true, marks: {},
  }) as never;

  it('reloadCourse leaves a Live preview alone: no request, skipped', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error('no request expected')));
    vi.stubGlobal('fetch', fetchMock);
    __test__setSlots({
      slug: 'preview:5',
      versionId: 5, runId: null,
      course: { id: 1, slug: 's', name: 'T' },
      version: { id: 5, state: 'created', info_html: '', max_quiz_attempts: 3 },
      blocks: [],
      state: { version_id: 5, run_id: null, items: {} },
      miniProjectsByBlockId: {}, teachers: [],
    });
    expect(await reloadCourse('preview:5')).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(currentCourse.value?.slug).toBe('preview:5');
  });

  it('reloadCourse waits for a load already in flight, then loads again (its content may predate the change)', async () => {
    const c = course();
    await loadCourse('algebra');
    const h = c.hold();
    const pageLoad = loadCourse('algebra');
    const r = reloadCourse('algebra');
    await settle();
    expect(c.myVersionCalls()).toBe(2);
    h.resolve(jres([]));
    await pageLoad;
    expect(await r).toBe('done');
    expect(c.myVersionCalls()).toBe(3);
  });

  it('a reload cut short by a sign-out reports skipped, not done', async () => {
    const c = course();
    await loadCourse('algebra');
    const h = c.hold();
    const r = reloadCourse('algebra');
    await settle();
    clearCourse();
    h.resolve(jres([]));
    expect(await r).toBe('skipped');
    expect(currentCourse.value).toBeNull();
  });

  it('a reload cut short by opening another course reports skipped, not done', async () => {
    const c = course();
    await loadCourse('algebra');
    const h = c.hold();
    const r = reloadCourse('algebra');
    let ended = false;
    void r.then(() => { ended = true; });
    await settle();
    const other = c.hold();
    const b = loadCourse('geometry');
    // The old load lands late (the mock ignores the abort); its result is dropped, and it waits for the new one.
    h.resolve(jres([]));
    await settle();
    expect(ended).toBe(false);
    other.resolve(jres([]));
    expect(await r).toBe('skipped');
    await b;
    expect(currentCourse.value?.slug).toBe('geometry');
  });

  it('a load keeps quiz progress recorded while it ran', async () => {
    // The server has more time on that quiz than the page knew.
    const seen = { is_covered: false, time_spent: 30, last_visited_at: null, attempt_count: 0, max_attempts: 3, last_score: null, last_answers: null, last_marks: null };
    let later = false;
    const c = course(() => (later ? { version_id: 99, run_id: null, items: { '5': seen } } : STATE_FIXTURE));
    await loadCourse('algebra');
    later = true;
    const h = c.hold();
    const r = reloadCourse('algebra');
    await settle();
    recordQuizAttempt(attempt(5, 1), { '1': [2] });
    h.resolve(jres([]));
    expect(await r).toBe('done');
    expect(currentCourse.value!.state.items['5']).toMatchObject({ attempt_count: 1, last_answers: { '1': [2] }, time_spent: 30, is_covered: true });
  });

  it('a visit during a load keeps the fetched grade_changed of the same attempt', async () => {
    const entry = { is_covered: true, time_spent: 9, last_visited_at: null, attempt_count: 1, max_attempts: 3, last_score: null, last_answers: null, last_marks: null };
    let fixed = false;
    const c = course(() => ({ version_id: 99, run_id: null, items: { '5': { ...entry, grade_changed: fixed } } }));
    await loadCourse('algebra');
    fixed = true;
    const h = c.hold();
    const r = reloadCourse('algebra');
    await settle();
    markItemCovered(5);
    h.resolve(jres([]));
    expect(await r).toBe('done');
    expect(currentCourse.value!.state.items['5']!.grade_changed).toBe(true);
  });

  it('a load whose state is ahead of a write made meanwhile keeps the state', async () => {
    const entry = { is_covered: true, time_spent: 9, last_visited_at: null, attempt_count: 2, max_attempts: 3, last_score: null, last_answers: null, last_marks: null };
    let ahead = false;
    const c = course(() => (ahead ? { version_id: 99, run_id: null, items: { '5': entry } } : STATE_FIXTURE));
    await loadCourse('algebra');
    ahead = true;
    const h = c.hold();
    const r = reloadCourse('algebra');
    await settle();
    recordQuizAttempt(attempt(5, 1), { '1': [2] });
    h.resolve(jres([]));
    await r;
    expect(currentCourse.value!.state.items['5']).toMatchObject({ attempt_count: 2, time_spent: 9 });
  });

  describe('quiz marks: finished results and drafts', () => {
    const entry = (count: number, answers: Record<string, unknown> | null = { '1': [2] }) => ({
      is_covered: true, time_spent: 0, last_visited_at: null, attempt_count: count, max_attempts: 3,
      last_score: { correct: 0, total: 1 }, last_answers: answers, last_marks: null,
    });
    beforeEach(() => {
      session.user = { id: 7, email: 'u@x.test', full_name: null, is_superuser: false, is_disabled: false,
        photo: null, has_course_admin: false, has_main_admin: false, has_run_teacher: false };
    });
    afterEach(() => { clearAllDrafts(); session.user = null; });

    it('delayed load does not undo a finish', async () => {
      let later = false;
      const c = course(() => (later ? { version_id: 99, run_id: null, items: { '5': entry(1) } } : STATE_FIXTURE));
      await loadCourse('algebra');
      later = true;
      const h = c.hold();
      const r = reloadCourse('algebra');
      await settle();
      recordQuizResult({ item_id: 5, attempt_count: 3, max_attempts: 3, score_correct: 0, score_total: 1,
        last_answers: { '1': [2] }, marks: { '1': 'incorrect' } });
      h.resolve(jres([]));
      expect(await r).toBe('done');
      expect(currentCourse.value!.state.items['5']).toMatchObject({ attempt_count: 3, last_marks: { '1': 'incorrect' } });
    });

    it('a load with a used-up quiz drops its draft', async () => {
      course(() => ({ version_id: 99, run_id: null, items: { '5': entry(3) } }));
      setDraft(draftKey(null, 5), { '1': [3] });
      await loadCourse('algebra');
      expect(getDraft(draftKey(null, 5))).toBeUndefined();
    });

    it('a load with old list-shaped answers leaves the draft alone', async () => {
      course(() => ({ version_id: 99, run_id: null, items: { '5': entry(2, [{ q: 1 }] as never) } }));
      const key = draftKey(null, 5);
      setDraft(key, { '1': [3] }, { base: 1, edited: ['1'] });
      await loadCourse('algebra');
      expect(getDraft(key)).toEqual({ '1': [3] });
      expect(getRetry(key)).toEqual({ base: 1, edited: ['1'] });
    });

    it('a load with a newer attempt rebases a parked draft of an item that is not open', async () => {
      course(() => ({ version_id: 99, run_id: null, items: { '5': entry(2, { '1': [4], '2': 'new' }) } }));
      const key = draftKey(null, 5);
      setDraft(key, { '1': [3], '2': 'old' }, { base: 1, edited: ['1'] });
      restoreDraft(key, takeDraft(key), { parked: true });
      await loadCourse('algebra');
      expect(getDraft(key)).toEqual({ '1': [3], '2': 'new' });
      expect(getRetry(key)).toEqual({ base: 2, edited: ['1'] });
      expect(isParked(key)).toBe(true);
    });
  });

  it('reloadCourse while another course loads leaves that load alone', async () => {
    const gate = defer<Response>();
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/geometry/my-version')) return gate.promise;
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(STATE_FIXTURE));
      if (url.includes('/mini-projects')) return Promise.resolve(jres([]));
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);
    await loadCourse('algebra');
    const b = loadCourse('geometry');
    // A late 404 from a page of the course the student left.
    expect(await reloadCourse('algebra')).toBe('skipped');
    gate.resolve(jres(MY_VERSION_FIXTURE));
    await b;
    await settle();
    expect(currentCourse.value?.slug).toBe('geometry');
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/algebra/my-version'))).toHaveLength(1);
  });

  it('happy path: populates miniProjectsByBlockId from the fetched map', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(STATE_FIXTURE));
      if (url.includes('/mini-projects')) return Promise.resolve(jres([MP_ITEM_FIXTURE]));
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);

    await loadCourse('algebra');

    expect(currentCourse.value).not.toBeNull();
    expect(currentCourse.value?.miniProjectsByBlockId).toEqual({ '42': MP_ITEM_FIXTURE });

    // Exactly one call to the mini-projects endpoint with the URL-encoded slug.
    const mpCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/api/courses/algebra/mini-projects'),
    );
    expect(mpCalls).toHaveLength(1);
  });

  it('stale-write guard: a newer loadCourse aborts the prior controller; late A does not overwrite B', async () => {
    // Deferred handles per (slug, endpoint).
    const aMyVersion = defer<Response>();
    const aContent = defer<Response>();
    const aState = defer<Response>();
    const aMiniProjects = defer<Response>();
    const bMyVersion = defer<Response>();
    const bContent = defer<Response>();
    const bState = defer<Response>();
    const bMiniProjects = defer<Response>();

    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/api/courses/A/my-version')) return aMyVersion.promise;
      if (url.includes('/api/versions/100/content')) return aContent.promise;
      if (url.includes('/api/versions/100/state')) return aState.promise;
      if (url.includes('/api/courses/A/mini-projects')) return aMiniProjects.promise;
      if (url.includes('/api/courses/B/my-version')) return bMyVersion.promise;
      if (url.includes('/api/versions/200/content')) return bContent.promise;
      if (url.includes('/api/versions/200/state')) return bState.promise;
      if (url.includes('/api/courses/B/mini-projects')) return bMiniProjects.promise;
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);

    // Fire A — don't await.
    const aPromise = loadCourse('A');

    // Resolve A's /my-version FIRST so loadCourse advances past the sequential
    // await and queues the 3-element Promise.all.
    aMyVersion.resolve(jres({ ...MY_VERSION_FIXTURE, course_slug: 'A', version_id: 100 }));

    // Let the queued Promise.all fan out its 3 fetches.
    await settle();

    // Verify A's mini-projects fetch fired AND capture its RequestInit.signal.
    let mpCallIndex = fetchMock.mock.calls.findIndex((c) =>
      String(c[0]).includes('/api/courses/A/mini-projects'),
    );
    if (mpCallIndex === -1) {
      // Guard against jsdom microtask reordering: drain once more.
      await settle();
      mpCallIndex = fetchMock.mock.calls.findIndex((c) =>
        String(c[0]).includes('/api/courses/A/mini-projects'),
      );
    }
    expect(mpCallIndex).toBeGreaterThanOrEqual(0);

    const aInit = (fetchMock.mock.calls[mpCallIndex] as unknown[])[1] as RequestInit;
    const capturedSignal = aInit.signal;
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // Fire B — this aborts A's controller and replaces the inflight slot.
    const bPromise = loadCourse('B');

    // Resolve all 4 of B's responses (/my-version first so loadCourse advances).
    bMyVersion.resolve(jres({ ...MY_VERSION_FIXTURE, course_slug: 'B', version_id: 200 }));
    await settle();
    bContent.resolve(jres({
      ...CONTENT_FIXTURE,
      course: { name: 'B Course', slug: 'B' },
      version: { ...CONTENT_FIXTURE.version, id: 200 },
    }));
    bState.resolve(jres({ version_id: 200, run_id: null, items: {} }));
    bMiniProjects.resolve(jres([]));

    await bPromise;
    expect(currentCourse.value).not.toBeNull();
    expect(currentCourse.value?.slug).toBe('B');

    // Capturing the signal confirms A's mini-projects fetch received the same
    // AbortController and that controller was aborted when B started — F17.
    expect(capturedSignal?.aborted).toBe(true);

    // Now resolve A's remaining responses LATE; A's promise must NOT overwrite B.
    aContent.resolve(jres({
      ...CONTENT_FIXTURE,
      course: { name: 'A Course', slug: 'A' },
      version: { ...CONTENT_FIXTURE.version, id: 100 },
    }));
    aState.resolve(jres({ version_id: 100, run_id: null, items: {} }));
    aMiniProjects.resolve(jres([MP_ITEM_FIXTURE]));

    await aPromise;
    expect(currentCourse.value?.slug).toBe('B');
  });

  it('F16: 5xx on /mini-projects rejects loadCourse and leaves snapshot null', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(STATE_FIXTURE));
      if (url.includes('/mini-projects')) return Promise.resolve(jres({ detail: 'Server error' }, 500));
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadCourse('algebra')).rejects.toBeInstanceOf(ApiError);
    expect(currentCourse.value).toBeNull();
  });

  it('F16: 403 on /mini-projects surfaces as empty map; loadCourse resolves successfully', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(STATE_FIXTURE));
      if (url.includes('/mini-projects')) return Promise.resolve(jres({ detail: 'Forbidden' }, 403));
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
    vi.stubGlobal('fetch', fetchMock);

    await loadCourse('algebra');

    expect(currentCourse.value).not.toBeNull();
    expect(currentCourse.value?.miniProjectsByBlockId).toEqual({});

    // URL-call assertion: without this the test passes vacuously against the
    // pre-E1 2-element Promise.all (which hardcoded `miniProjectsByBlockId: {}`
    // and never fired the request). Locks the F16/Phase C3 contract end-to-end.
    const mpCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/api/courses/algebra/mini-projects'),
    );
    expect(mpCalls).toHaveLength(1);
  });

  // D80: the Teachers card's names load with the course; any failure leaves an
  // empty list (the card is reference only and must never break the page).
  function teachersFetch(teachers: () => Promise<Response>) {
    return vi.fn((url: string) => {
      if (url.includes('/my-version')) return Promise.resolve(jres(MY_VERSION_FIXTURE));
      if (url.includes('/content')) return Promise.resolve(jres(CONTENT_FIXTURE));
      if (url.includes('/state')) return Promise.resolve(jres(STATE_FIXTURE));
      if (url.includes('/mini-projects')) return Promise.resolve(jres([]));
      if (url.includes('/my-teachers')) return teachers();
      return Promise.reject(new Error('unexpected URL: ' + url));
    });
  }

  const TEACHERS = [{ user_id: 1, full_name: 'Anna Larsen', photo: '/api/users/1/photo?v=a' }, { user_id: 2, full_name: 'Zed Olsen', photo: null }];
  it('D80: loads the run\'s teachers with the course', async () => {
    const fetchMock = teachersFetch(() => Promise.resolve(jres(TEACHERS)));
    vi.stubGlobal('fetch', fetchMock);

    await loadCourse('algebra');

    expect(currentCourse.value?.teachers).toEqual(TEACHERS);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/courses/algebra/my-teachers'))).toHaveLength(1);
  });

  it('D80: a failed teachers load (5xx or network) leaves an empty list; the course still loads', async () => {
    vi.stubGlobal('fetch', teachersFetch(() => Promise.resolve(jres({ detail: 'Server error' }, 500))));
    await loadCourse('algebra');
    expect(currentCourse.value).not.toBeNull();
    expect(currentCourse.value?.teachers).toEqual([]);

    clearCourse();
    vi.stubGlobal('fetch', teachersFetch(() => Promise.reject(new TypeError('network'))));
    await loadCourse('algebra');
    expect(currentCourse.value?.teachers).toEqual([]);
  });
});
