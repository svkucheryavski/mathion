import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync, type Component } from 'svelte';
import SourceHarness from './support/SourceHarness.svelte';
import CourseView from '../pages/CourseView.svelte';
import SequencePlayer from '../pages/SequencePlayer.svelte';
import MiniProjectDetailPage from '../pages/MiniProjectDetailPage.svelte';
import { defaultSource, type StudentSource } from '../lib/studentSource';
import { ApiError } from '../lib/api';
import { clearCourse, courseMoved, currentCourse, currentPlace, loadCourse, loadCourseAs, markItemCovered, reloadCourse, stillIn, __test__forgetCourses, __test__setSlots, type CourseRead } from '../stores/currentCourse.svelte';
import { clearAllDrafts, draftKey, getDraft } from '../stores/quizDrafts.svelte';
import { currentRoute, navigate } from '../lib/router.svelte';
import { clearToasts, toasts } from '../stores/toasts.svelte';
import { session } from '../stores/session.svelte';
import { installResizeObserver } from './support/resizeObserver';
import { settle } from './support/settle';
import type { ItemStateEntry, StudentMiniProjectDetail, StudentMiniProjectListItem, User } from '../lib/types';

// Two pages of one course and one version: the current one and another with its own key and source.
const PAST = 'algebra/past/run/22';
const seen = (covered: boolean): ItemStateEntry => ({
  is_covered: covered, time_spent: 0, last_visited_at: null, attempt_count: 0, max_attempts: 3, last_score: null, last_answers: null, last_marks: null,
});
const mini = {
  mp_id: 60, block_id: 1, block_slug: 'b 1', block_title: 'Block one', run_id: 22, latest_status: 'not_submitted',
  deadline: '2999-01-01T00:00:00Z', deadline_kind: 'due', deadline_open: true, group: null,
} as unknown as StudentMiniProjectListItem;

function read(runId: number, covered = false): CourseRead {
  return {
    versionId: 5, runId,
    course: { id: 1, slug: 'algebra', name: `Algebra ${runId}` },
    version: { id: 5, state: 'published', info_html: '', max_quiz_attempts: 3 } as CourseRead['version'],
    blocks: [{ id: 1, title: 'B', slug: 'b 1', order: 0, info: '', info_html: '', sequences: [{ id: 2, title: 'S', slug: 's', order: 0, items: [
      { id: 11, sequence_id: 2, title: 'Text', slug: 'p', order: 0, type: 'static_page', content_md: '', content_html: '<p>Hi</p>' },
      { id: 12, sequence_id: 2, title: 'Film', slug: 'v', order: 1, type: 'video', video_url: 'https://example.org/v' },
      { id: 13, sequence_id: 2, title: 'Quiz', slug: 'q', order: 2, type: 'quiz', questions: [{
        id: 101, order: 0, type: 'single_choice', text_md: '', text_html: '<p>Q</p>',
        options: [{ id: 1, text: 'A', text_html: 'A' }, { id: 2, text: 'B', text_html: 'B' }],
      }] },
      { id: 14, sequence_id: 2, title: 'App', slug: 'a', order: 3, type: 'interactive_app', script_url: 'app.js' },
    ] }] }] as unknown as CourseRead['blocks'],
    state: { version_id: 5, run_id: runId, items: { '12': seen(covered) } },
    miniProjectsByBlockId: { '1': mini },
    teachers: [],
  };
}

const track = () => vi.fn(async () => {});
function source(over: Partial<StudentSource> = {}): StudentSource {
  return {
    ...defaultSource,
    key: () => PAST,
    load: (slug) => loadCourseAs(PAST, slug, async () => read(22)),
    track: track(),
    courseBase: (slug) => `/courses/${slug}/past/run/22`,
    miniProjectHref: (slug, block) => `/mini/${slug}/${block}`,
    ...over,
  };
}

let target: HTMLDivElement;
let open: ReturnType<typeof mount>[];
let clock: number;
let sizes: ReturnType<typeof installResizeObserver>;

function show(s: StudentSource, page: unknown, params: Record<string, string>): ReturnType<typeof mount> {
  const c = mount(SourceHarness, { target, props: { source: s, page: page as Component<Record<string, string>>, params } });
  open.push(c);
  return c;
}
function close(c: ReturnType<typeof mount>): void {
  open = open.filter((o) => o !== c);
  void unmount(c);
  flushSync();
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const asked = (part: string): string[] => vi.mocked(fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.includes(part));
// The current course: run 23 of the same version.
function currentAnswer(url: string): Response {
  const got = read(23);
  if (url.endsWith('/my-version')) return json({ version_id: 5, run_id: 23, course_id: 1, is_active: true });
  if (url.endsWith('/content')) return json({ course: got.course, version: got.version, blocks: got.blocks });
  if (url.endsWith('/state')) return json(got.state);
  return json([]);
}

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  open = [];
  clock = 0;
  sizes = installResizeObserver(1200);
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => currentAnswer(String(url))));
  session.user = { id: 7 } as User;
  clearToasts();
});
afterEach(() => {
  for (const c of open) void unmount(c);
  flushSync();
  target.remove();
  clearCourse();
  __test__forgetCourses();
  clearAllDrafts();
  sizes.restore();
  session.user = null;
  currentRoute.hash = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a page's own source", () => {
  it.each([['a text', 11], ['a film', 12], ['an app', 14]])('reaches %s; its last time goes through it, also when another page has opened', async (_n, id) => {
    const mine = source();
    const other = source({ key: () => 'algebra/past/run/21', load: (slug) => loadCourseAs('algebra/past/run/21', slug, async () => read(21)) });
    await mine.load('algebra');
    currentRoute.hash = `#item=${id}`;
    const page = show(mine, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    await settle();
    clock = 9000;
    show(other, CourseView, { courseSlug: 'algebra' });
    __test__setSlots({ key: 'algebra/past/run/21', slug: 'algebra', ...read(21) });       // landed just before this page closes
    close(page);
    await settle();
    expect(vi.mocked(mine.track).mock.calls).toContainEqual([id, { time_spent: 9 }, 22]);
    expect(other.track).not.toHaveBeenCalled();
    expect(asked('/track')).toEqual([]);
  });

  it.each([['a text', 11], ['a film', 12], ['an app', 14]])('that is read-only gets no time from %s, and no mark', async (_n, id) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const mine = source({ readOnly: true });
      await mine.load('algebra');
      currentRoute.hash = `#item=${id}`;
      const page = show(mine, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
      for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
      flushSync();
      clock = 40_000;
      await vi.advanceTimersByTimeAsync(40_000);
      close(page);
      expect(mine.track).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('sends the answers of a quiz and asks for its solution', async () => {
    const result = { item_id: 13, attempt_count: 3, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: false, marks: {} };
    const submit = vi.fn(async () => result);
    const reveal = vi.fn(async () => ({ item_id: 13, run_id: 22, attempt_count: 3, score_correct: 0, score_total: 1, questions: [] }));
    const mine = source({ submit, reveal });
    await mine.load('algebra');
    currentRoute.hash = '#item=13';
    show(mine, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    target.querySelector<HTMLInputElement>('article.quiz input')!.click();
    flushSync();
    target.querySelector<HTMLButtonElement>('.submit-row button')!.click();
    await settle();
    expect(submit).toHaveBeenCalledWith(13, { '101': [1] }, 22, 0);
    target.querySelector<HTMLButtonElement>('.result button')!.click();
    await settle();
    expect(reveal).toHaveBeenCalledWith(13);
    expect(asked('/items/')).toEqual([]);
  });

  it('gives the course page its links', async () => {
    show(source(), CourseView, { courseSlug: 'algebra' });
    await settle();
    const hrefs = [...target.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/courses/algebra/past/run/22/seq/2');
    expect(hrefs.filter((h) => h === '/mini/algebra/b 1')).toHaveLength(2);          // the block's link and the deadline's
    expect(hrefs.some((h) => h?.endsWith('/mini-project'))).toBe(false);
  });

  it('loads a mini-project and leads back to its own course page', async () => {
    const detail = {
      ...mini, assignment_html: '<p>Do</p>', submission_history: [], can_submit: false, can_submit_reason_if_not: null,
    } as unknown as StudentMiniProjectDetail;
    const fetchDetail = vi.fn(async () => detail);
    const page = show(source({ fetchDetail }), MiniProjectDetailPage, { courseSlug: 'algebra', blockSlug: 'b 1' });
    await settle();
    expect(fetchDetail).toHaveBeenCalledWith('algebra', 'b 1');
    const crumb = target.querySelector('nav.breadcrumb a')!;
    expect([crumb.getAttribute('href'), crumb.textContent]).toEqual(['/courses/algebra/past/run/22', 'Algebra 22']);
    close(page);

    show(source({ fetchDetail: vi.fn(async () => { throw new ApiError(404, 'x'); }) }), MiniProjectDetailPage, { courseSlug: 'algebra', blockSlug: 'b 1' });
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="fetch-error-banner"] button')!.click();
    await settle();
    expect(currentRoute.path).toBe('/courses/algebra/past/run/22');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it.each([
    ['an app whose file is gone', 14, {}],
    ['a text that is gone', 11, { track: vi.fn(async () => { throw new ApiError(404, 'Item not found'); }) }],
    ['a film that is gone', 12, { track: vi.fn(async () => { throw new ApiError(404, 'Item not found'); }) }],
    ['an answered quiz that is gone', 13, { submit: vi.fn(async () => { throw new ApiError(404, 'Item not found'); }) }],
    ['an app that is gone', 14, { track: vi.fn(async () => { throw new ApiError(404, 'Item not found'); }) }],
    ['a quiz whose solution is refused', 13, { reveal: vi.fn(async () => { throw new ApiError(403, 'No'); }) }],
  ])('%s loads the course again through it', async (name, id, over) => {
    vi.mocked(fetch).mockImplementation(async () => (name === 'an app that is gone' ? new Response('// app') : new Response('{}', { status: 404 })));
    const load = vi.fn((slug: string) => loadCourseAs(PAST, slug, async () => {
      const got = read(22);
      if (name.includes('refused')) got.state.items['13'] = { ...seen(true), attempt_count: 3 };     // used up: it asks at once
      return got;
    }));
    const mine = source({ ...over, load });
    await mine.load('algebra');
    currentRoute.hash = `#item=${id}`;
    const page = show(mine, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    clock = 9000;
    if (id === 11 || id === 12) close(page);          // its last save is refused
    if (name.includes('answered')) {
      target.querySelector<HTMLInputElement>('article.quiz input')!.click();
      flushSync();
      target.querySelector<HTMLButtonElement>('.submit-row button')!.click();
    }
    await settle();
    await settle();
    expect(load.mock.calls).toEqual([['algebra'], ['algebra']]);
    expect(asked('/my-version')).toEqual([]);
  });
});

describe('two pages of one version', () => {
  it('the player shows and marks nothing of the other one while its own loads', async () => {
    await loadCourse('algebra');
    const before = currentCourse.value;
    let go = () => {};
    const waits = new Promise<void>((r) => { go = r; });
    currentRoute.hash = '';
    const at = currentRoute.path;
    show(source({ load: (slug) => loadCourseAs(PAST, slug, async () => { await waits; return read(22, true); }) }), SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    expect(target.textContent).not.toContain('Algebra 23');
    expect([currentRoute.path, currentRoute.hash]).toEqual([at, '']);
    expect(Object.keys(before!.state.items)).toEqual(['12']);              // no visit noted
    expect(before!.state.items['12']!.last_visited_at).toBeNull();
    go();
    await settle();
    expect(target.textContent).toContain('Algebra 22');
  });

  it.each([['the course page', CourseView], ['the mini-project page', MiniProjectDetailPage]])('%s shows nothing of the other one that landed meanwhile', async (_n, page) => {
    const fetchDetail = async () => ({
      ...mini, assignment_html: '', submission_history: [], can_submit: false, can_submit_reason_if_not: null,
    } as unknown as StudentMiniProjectDetail);
    show(source({ fetchDetail }), page, { courseSlug: 'algebra', blockSlug: 'b 1' });
    await settle();
    expect(target.textContent).toContain('Algebra 22');
    await loadCourse('algebra');
    flushSync();
    expect(target.textContent).not.toContain('Algebra 2');
  });

  it('Back to the open player ends the load of the page just left', async () => {
    await loadCourse('algebra');
    const open = currentCourse.value;
    let go = () => {};
    const waits = new Promise<void>((r) => { go = r; });
    const left = loadCourseAs(PAST, 'algebra', async () => { await waits; return read(22); });
    currentRoute.hash = '#item=12';
    show(defaultSource, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    const film = target.querySelector('iframe, video');
    expect(film).not.toBeNull();
    vi.mocked(fetch).mockClear();
    go();
    await left;
    await settle();
    expect(currentCourse.value).toBe(open);
    expect(target.querySelector('iframe, video')).toBe(film);
    expect(asked('/my-version')).toEqual([]);
  });

  it('an ordinary load cut short by a third page keeps the open course', async () => {
    await loadCourse('algebra');
    const open = currentCourse.value;
    void loadCourseAs('algebra/past/run/21', 'algebra', () => new Promise(() => {}));
    void loadCourseAs(PAST, 'algebra', () => new Promise(() => {}));
    expect(currentCourse.value).toBe(open);
  });

  it('but not its own load', async () => {
    await loadCourse('algebra');
    const again = loadCourse('algebra');
    const open = currentCourse.value;
    show(defaultSource, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await again;
    expect(currentCourse.value).not.toBe(open);
  });

  it('loads of one course with different keys share neither the request nor the result', async () => {
    const past = vi.fn(async () => read(22, true));
    const first = loadCourse('algebra');
    const second = loadCourseAs(PAST, 'algebra', past);
    expect(loadCourseAs(PAST, 'algebra', past)).toBe(second);
    await Promise.all([first, second]);
    expect(past).toHaveBeenCalledTimes(1);
    expect([currentCourse.value?.key, currentCourse.value?.slug, currentCourse.value?.runId]).toEqual([PAST, 'algebra', 22]);
    await loadCourse('algebra');
    expect([currentCourse.value?.key, currentCourse.value?.runId]).toEqual(['algebra', 23]);
    expect(currentCourse.value?.state.items['12']!.is_covered).toBe(false);
    expect(toasts.list).toEqual([]);                                     // going there and back is no move
    const again = loadCourseAs(PAST, 'algebra', past);
    await Promise.all([again, loadCourse('algebra')]);
    expect(currentCourse.value?.key).toBe('algebra');
  });

  it('one run on both pages: a late answer or mark of one does not count in the other', async () => {
    await loadCourse('algebra');
    const place = currentPlace();
    let go = () => {};
    const waits = new Promise<void>((r) => { go = r; });
    const other = loadCourseAs(PAST, 'algebra', async () => { await waits; return read(23); });
    markItemCovered(12);
    expect(stillIn(place)).toBe(true);
    go();
    await other;
    expect(stillIn(place)).toBe(false);
    expect(currentCourse.value?.state.items['12']!.is_covered).toBe(false);
  });

  it.each([
    ['a quiz', 13, () => target.querySelector<HTMLButtonElement>('.submit-row button')!],
    ['a film', 12, () => [...target.querySelectorAll('button')].find((b) => b.textContent?.includes('Mark as watched'))!],
  ])('%s answered late, with the other page open on the same run, changes nothing there', async (_n, id, button) => {
    let answer: (v?: unknown) => void = () => {};
    const held = () => new Promise<never>((r) => { answer = r as (v?: unknown) => void; });
    const mine = source({ load: (slug) => loadCourseAs(PAST, slug, async () => read(23)), submit: held, track: held });
    await mine.load('algebra');
    currentRoute.hash = `#item=${id}`;
    const page = show(mine, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    target.querySelector<HTMLInputElement>('article.quiz input')?.click();
    flushSync();
    button().click();
    await settle();
    close(page);
    await loadCourse('algebra');
    answer({ item_id: 13, attempt_count: 1, max_attempts: 3, score_correct: 1, score_total: 1, can_retry: true });
    await settle();
    expect(currentCourse.value?.key).toBe('algebra');
    expect(currentCourse.value?.state.items['13']).toBeUndefined();
    expect(currentCourse.value?.state.items['12']!.is_covered).toBe(false);
  });

  it('a submit that fails after the other page opened keeps its draft, though the quiz is used up there', async () => {
    let fail: (e: unknown) => void = () => {};
    const mine = source({
      load: (slug) => loadCourseAs(PAST, slug, async () => read(23)),
      submit: () => new Promise<never>((_r, no) => { fail = no; }),
    });
    await mine.load('algebra');
    currentRoute.hash = '#item=13';
    const page = show(mine, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    target.querySelector<HTMLInputElement>('article.quiz input')!.click();
    flushSync();
    target.querySelector<HTMLButtonElement>('.submit-row button')!.click();
    await settle();
    close(page);
    await loadCourseAs('algebra/past/run/21', 'algebra', async () => {
      const got = read(21);
      got.state.items['13'] = { ...seen(true), attempt_count: 3 };
      return got;
    });
    fail(new TypeError('Failed to fetch'));
    await settle();
    expect(getDraft(draftKey(23, 13))).toEqual({ '101': [1] });
  });

  it('Back during a move that another page cut short: the old run is not shown, and the move is told', async () => {
    await navigate('/courses/algebra');
    await loadCourse('algebra');
    const old = currentPlace();
    const inRun24 = (url: string): Response => {
      if (url.endsWith('/my-version')) return json({ version_id: 5, run_id: 24, course_id: 1, is_active: true });
      if (url.endsWith('/state')) return json({ ...read(24).state });
      return currentAnswer(url);
    };
    let slow = true;
    let late: (r: Response) => void = () => {};
    vi.mocked(fetch).mockImplementation((u) => (slow && String(u).endsWith('/content') ? new Promise<Response>((r) => { late = r; }) : Promise.resolve(inRun24(String(u)))));
    const move = courseMoved(old);
    await settle();
    expect(asked('/content')).toHaveLength(2);                             // the new run is loading
    void loadCourseAs(PAST, 'algebra', () => new Promise(() => {}));
    slow = false;
    currentRoute.hash = '#item=12';
    show(defaultSource, SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
    await settle();
    await settle();
    expect(currentCourse.value?.runId).toBe(24);
    late(currentAnswer('/content'));                                       // the cut-short load changes nothing more
    await move;
    expect(currentCourse.value?.runId).toBe(24);
    expect(toasts.list.map((t) => t.message)).toEqual(['You have been moved to another run of this course.']);
  });

  it('an app lost on one page is looked for again on the other', async () => {
    const lost = (run: number): CourseRead => {
      const got = read(run);
      (got.blocks[0]!.sequences[0]!.items[3] as { script_url: string }).script_url = 'lost.js';
      return got;
    };
    vi.mocked(fetch).mockImplementation(async () => new Response('{}', { status: 404 }));
    for (const key of [PAST, 'algebra/past/run/21']) {
      const load = vi.fn((slug: string) => loadCourseAs(key, slug, async () => lost(22)));
      await load('algebra');
      currentRoute.hash = '#item=14';
      const page = show(source({ key: () => key, load }), SequencePlayer, { courseSlug: 'algebra', sequenceId: '2' });
      await settle();
      await settle();
      expect(load).toHaveBeenCalledTimes(2);
      close(page);
    }
  });

  it('a reload gives way to the other page, whether that one loads or fails', async () => {
    await loadCourse('algebra');
    const running = loadCourse('algebra');
    const waiting = reloadCourse('algebra');
    await loadCourseAs(PAST, 'algebra', async () => read(22));
    await running;
    vi.mocked(fetch).mockClear();
    expect(await waiting).toBe('skipped');
    expect([currentCourse.value?.key, vi.mocked(fetch).mock.calls.length]).toEqual([PAST, 0]);

    await loadCourse('algebra');
    const reload = reloadCourse('algebra');
    const failing = loadCourseAs(PAST, 'algebra', async () => { throw new ApiError(500, 'x'); });
    await expect(failing).rejects.toThrow();
    expect(await reload).toBe('skipped');
  });

  it('a reload for a page that is no longer open loads nothing', async () => {
    await loadCourseAs(PAST, 'algebra', async () => read(22));
    vi.mocked(fetch).mockClear();
    expect(await reloadCourse('algebra')).toBe('skipped');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a late refusal of the current page leaves the load of the other page alone', async () => {
    await navigate('/courses/algebra');
    await loadCourse('algebra');
    let answer: (r: Response) => void = () => {};
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>((r) => { answer = r; }));
    const moved = courseMoved(currentPlace());
    await navigate(`/courses/${PAST}`);
    let go = () => {};
    const waits = new Promise<void>((r) => { go = r; });
    const past = loadCourseAs(PAST, 'algebra', async () => { await waits; return read(22); });
    answer(json({ version_id: 5, run_id: 24, course_id: 1, is_active: true }));
    await moved;
    go();
    await past;
    expect(currentCourse.value?.key).toBe(PAST);
  });
});
