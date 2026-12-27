import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import App from '../App.svelte';
import { session } from '../stores/session.svelte';
import { currentCourse, clearCourse, loadCourse, reloadCourse, courseMoved, currentPlace, stillIn, markItemCovered, __test__forgetCourses } from '../stores/currentCourse.svelte';
import { clearAllDrafts, draftKey, getDraft, hasUnsavedDrafts, setDraft } from '../stores/quizDrafts.svelte';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import { currentRoute, navigate, __resetGuardsForTests } from '../lib/router.svelte';
import { onUnauthorized, setSessionBusy } from '../lib/events';
import { pageReload } from '../lib/profile';
import { verifyPin } from '../lib/auth.svelte';
import { installResizeObserver } from './support/resizeObserver';
import { settle } from './support/settle';
import type { ItemStateEntry, User } from '../lib/types';

// A student moved to another run while a page is open. The whole app runs against a small pretend server.
const MOVED = 'You have been moved to another run of this course.';
const LEFT = 'You are no longer enrolled in this course.';
const PAGE = 11, VIDEO = 12, QUIZ = 13, APP = 14;

const user = (id: number): User => ({
  id, email: `u${id}@x.test`, full_name: 'U', is_superuser: false, is_disabled: false, photo: null,
  has_course_admin: false, has_main_admin: false, has_run_teacher: false,
});
const entry = (over: Partial<ItemStateEntry> = {}): ItemStateEntry => ({
  is_covered: false, time_spent: 0, last_visited_at: null, attempt_count: 0, max_attempts: 3,
  last_score: null, last_answers: null, last_marks: null, ...over,
});

type Sent = { url: string; body: { run_id: number | null; user_id?: number | null; is_covered?: boolean } };
type Hold = { url: string; go: () => void };

let run: number | null;
let active: boolean;
let enrolled: boolean;
let past: { kind: 'run' | 'version'; id: number } | null;
let version: number;
let signedIn: number;          // the account of the browser's cookie
let progress: Record<string, Record<string, ItemStateEntry>>;
let sent: Sent[];
let gets: string[];
let broken: RegExp | null;     // answered with 500
let gone: RegExp | null;       // answered with 404
let holdOn: RegExp | null;     // waits for its go(); a save is decided when it arrives
let holds: Hold[];
let lateDecision: boolean;     // a held save is decided only at its go()
let hidden: number[];          // items in an unpublished block
let before: (url: string) => void;   // something that happens just before an answer

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function content() {
  return {
    course: { name: 'Algebra', slug: 'algebra' },
    version: { id: version, state: 'published', info_html: '', max_quiz_attempts: 3 },
    blocks: [{ id: 1, title: 'B', slug: 'b', order: 0, info: '', info_html: '', sequences: [{ id: version === 5 ? 2 : 3, title: 'S', slug: 's', order: 0, items: [
      { id: PAGE, sequence_id: 2, title: 'Text', slug: 'p', order: 0, type: 'static_page', content_md: '', content_html: '<p>Hi</p>' },
      { id: VIDEO, sequence_id: 2, title: 'Film', slug: 'v', order: 1, type: 'video', video_url: 'https://example.org/v' },
      { id: QUIZ, sequence_id: 2, title: 'Quiz', slug: 'q', order: 2, type: 'quiz', questions: [{
        id: 101, order: 0, type: 'single_choice', text_md: '', text_html: '<p>Q</p>',
        options: [{ id: 1, text: 'A', text_html: 'A' }, { id: 2, text: 'B', text_html: 'B' }],
      }] },
      { id: APP, sequence_id: 2, title: 'App', slug: 'a', order: 3, type: 'interactive_app', script_url: 'app.js' },
    ].filter((i) => !hidden.includes(i.id)) }] }],
  };
}

function answer(url: string, body: Sent['body'] | null): Response {
  before(url);
  if (broken?.test(url)) return json({ detail: 'boom' }, 500);
  if (gone?.test(url)) return json({ detail: 'Item not found' }, 404);
  if (body && body.user_id !== signedIn) return json({ detail: 'You are signed in as someone else now.', error_code: 'other_account' }, 409);
  const refuse = () => json({ detail: MOVED, error_code: 'run_changed' }, 409);
  if (url.endsWith('/my-version')) {
    return enrolled
      ? json({ course_slug: 'algebra', course_id: 1, version_id: version, is_active: active, run_id: run, past })
      : json({ detail: 'Not found' }, 404);
  }
  if (url.endsWith('/content')) return json(content());
  if (url.endsWith('/state')) return json({ version_id: version, run_id: run, items: progress[String(run)] ?? {} });
  if (!(active && enrolled) && /\/(mini-projects|my-teachers)$/.test(url)) return json({ detail: 'Not enrolled in this course' }, 404);
  if (url.includes('/mini-projects') || url.endsWith('/my-teachers') || url.endsWith('/my-courses')) return json([]);
  if (url.includes('/assets/')) return new Response("document.getElementById('app-root')");
  if (url.endsWith('/track')) return !active || body!.run_id !== run ? refuse() : json({});
  if (url.endsWith('/submit')) {
    if (!active || body!.run_id !== run) return refuse();
    const mine = (progress[String(run)] ??= {});
    const e = (mine[String(QUIZ)] ??= entry());
    e.attempt_count += 1;
    return json({ item_id: QUIZ, attempt_count: e.attempt_count, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: true });
  }
  if (/\/reveal(\?|$)/.test(url)) {
    if (!url.endsWith(`?user_id=${signedIn}`)) return json({ detail: 'You are signed in as someone else now.', error_code: 'other_account' }, 409);
    const e = progress[String(run)]?.[String(QUIZ)];
    if ((e?.attempt_count ?? 0) < 3) return json({ detail: 'Answers revealed only after all attempts are used' }, 403);
    return json({ item_id: QUIZ, run_id: run, attempt_count: 3, score_correct: 0, score_total: 1, questions: [] });
  }
  return json({ detail: 'Not found' }, 404);
}

function pretendFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (init?.method === 'POST') sent.push({ url, body }); else gets.push(url);
  return new Promise((resolve, reject) => {
    const decided = holdOn?.test(url) && body && !lateDecision ? answer(url, body) : null;
    const go = () => {
      if (!init?.signal?.aborted) resolve(decided ?? answer(url, body));
    };
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    if (holdOn?.test(url)) holds.push({ url, go });
    else go();
  });
}

const fakeClock = () => vi.useFakeTimers({
  toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
});

const originalFetch = globalThis.fetch;
let target: HTMLDivElement;
let app: ReturnType<typeof mount> | null = null;
let ro: ReturnType<typeof installResizeObserver>;

async function open(path: string): Promise<void> {
  history.replaceState(null, '', path);
  currentRoute.path = location.pathname;
  currentRoute.search = location.search;
  currentRoute.hash = location.hash;
  app = mount(App, { target });
  await settle();
  await settle();
}
const openItem = (id: number) => open(`/courses/algebra/seq/2#item=${id}`);
const said = () => toasts.list.map((t) => t.message);
const count = (re: RegExp) => gets.filter((u) => re.test(u)).length;
const saves = (id: number, what = 'track') => sent.filter((s) => s.url === `/api/items/${id}/${what}`);
const radios = () => [...target.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const button = (text: string) =>
  [...target.querySelectorAll('button')].find((b) => b.textContent!.trim() === text) as HTMLButtonElement;
async function pickAndSubmit(): Promise<void> {
  radios()[0]!.click();
  flushSync();
  button('Submit answer').click();
  await settle();
  await settle();
}
function unloadWarns(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

beforeEach(() => {
  run = 1; active = true; enrolled = true; past = null; version = 5; signedIn = 7;
  progress = {}; sent = []; gets = []; broken = null; gone = null; holdOn = null; holds = []; lateDecision = false; hidden = []; before = () => {};
  ro = installResizeObserver(928);
  __resetGuardsForTests();
  onUnauthorized(() => {});
  globalThis.fetch = vi.fn(pretendFetch) as unknown as typeof fetch;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  target = document.createElement('div');
  document.body.appendChild(target);
  session.user = user(7);
  session.loading = false;
});
afterEach(async () => {
  if (app) { void unmount(app); app = null; }
  await settle();
  vi.useRealTimers();
  clearCourse();
  __test__forgetCourses();
  clearAllDrafts();
  clearToasts();
  session.user = null;
  target.remove();
  ro.restore();
  globalThis.fetch = originalFetch;
});

describe('every save names the run the page was opened for', () => {
  it('a submit and a track carry it', async () => {
    await openItem(QUIZ);
    await pickAndSubmit();
    expect(saves(QUIZ, 'submit').map((s) => s.body.run_id)).toEqual([1]);
    await navigate('/courses/algebra/seq/2#item=12');
    await settle();
    button('Mark as watched').click();
    await settle();
    expect(saves(VIDEO).map((s) => s.body)).toEqual([{ time_spent: 0, is_covered: true, run_id: 1, user_id: 7 }]);
  });

  it('"no run" is named as null, not left out', async () => {
    run = null;
    await openItem(QUIZ);
    await pickAndSubmit();
    expect(saves(QUIZ, 'submit')[0]!.body).toEqual({ answers: { '101': [1] }, run_id: null, user_id: 7, attempt: 0 });
  });
});

describe('a refused submit', () => {
  it('loads the course once, says so once, and gives a fresh quiz with every attempt left', async () => {
    progress['1'] = { [QUIZ]: entry({ attempt_count: 2, last_visited_at: '2026-01-01T00:00:00Z' }) };
    await openItem(QUIZ);
    expect(target.textContent).toContain('1 attempt left');
    const loads = count(/\/content$/);
    run = 2;
    await pickAndSubmit();
    expect(said()).toEqual([MOVED]);
    expect(count(/\/content$/)).toBe(loads + 1);
    expect(currentCourse.value!.runId).toBe(2);
    expect(radios().some((r) => r.checked)).toBe(false);
    expect(target.textContent).toContain('3 attempts left');
    expect(hasUnsavedDrafts()).toBe(false);
    expect(unloadWarns()).toBe(false);
    await pickAndSubmit();
    expect(saves(QUIZ, 'submit').map((s) => s.body.run_id)).toEqual([1, 2]);
    expect(target.querySelector('.result')).not.toBeNull();
    expect(said()).toEqual([MOVED]);
  });

  it('the new load failing keeps the page and asks for a reload; the next submit tries again', async () => {
    await openItem(QUIZ);
    run = 2;
    broken = /\/content$/;
    await pickAndSubmit();
    expect(said()).toEqual([`${MOVED} Reload the page.`]);
    expect(radios()[0]!.checked).toBe(true);
    broken = null;
    clearToasts();
    button('Submit answer').click();
    await settle();
    await settle();
    expect(said()).toEqual([MOVED]);
    expect(currentCourse.value!.runId).toBe(2);
  });

  it('taken off the course: the other sentence, the course list, and nothing kept', async () => {
    await openItem(QUIZ);
    setDraft(draftKey(1, PAGE), { '1': 'another quiz' });
    active = false;
    await pickAndSubmit();
    expect(said()).toEqual([LEFT]);
    expect(location.pathname).toBe('/courses');
    expect(currentCourse.value).toBeNull();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(count(/\/content$/)).toBe(1);
  });

  it('taken off a course that can still be read: the other sentence, and its past page', async () => {
    await openItem(QUIZ);
    active = false;
    past = { kind: 'version', id: 5 };
    await pickAndSubmit();
    expect(said()).toEqual([LEFT]);
    expect(location.pathname).toBe('/courses/algebra/past/version/5');
    expect(currentCourse.value).toBeNull();
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('a course that cannot be found any more counts as taken off', async () => {
    await openItem(QUIZ);
    run = 2;
    enrolled = false;
    await pickAndSubmit();
    expect(said()).toEqual([LEFT]);
    expect(location.pathname).toBe('/courses');
  });

  it('back in the first run by then: the page is still built anew, with one message', async () => {
    await openItem(QUIZ);
    run = 2;
    before = (url) => { if (url.endsWith('/my-version')) run = 1; };
    await pickAndSubmit();
    expect(said()).toEqual([MOVED]);
    expect(currentCourse.value!.runId).toBe(1);
    expect(radios().some((r) => r.checked)).toBe(false);
    expect(hasUnsavedDrafts()).toBe(false);
  });
});

describe('a quiz used up in the old run', () => {
  beforeEach(() => { progress['1'] = { [QUIZ]: entry({ attempt_count: 3, is_covered: true }) }; });

  it('opened after a move, it becomes the fresh quiz of the new run', async () => {
    await openItem(PAGE);
    run = 2;
    await navigate(`/courses/algebra/seq/2#item=${QUIZ}`);
    for (let i = 0; i < 4; i++) await settle();
    expect(said()).toEqual([MOVED]);
    expect(target.textContent).toContain('3 attempts left');
  });

  it('used up in both runs: the answers of the new run are not shown on the old page', async () => {
    progress = { 1: { [QUIZ]: entry({ attempt_count: 3 }) }, 2: { [QUIZ]: entry({ attempt_count: 3 }) } };
    await openItem(VIDEO);
    run = 2;
    holdOn = /\/my-version$/;
    await navigate(`/courses/algebra/seq/2#item=${QUIZ}`);
    await settle();
    expect(count(/\/reveal/)).toBe(1);
    expect(target.textContent).not.toContain('Score:');
    holdOn = null;
    holds.pop()!.go();
    for (let i = 0; i < 4; i++) await settle();
    expect(said()).toEqual([MOVED]);
    expect(currentCourse.value!.runId).toBe(2);
    expect(target.querySelector('.result')).not.toBeNull();
    expect(target.textContent).toContain('Score:');
    expect(count(/\/reveal/)).toBe(2);        // once for each page
  });

  it('refused in the same run, it looks once and then shows the reason', async () => {
    await openItem(PAGE);
    progress['1'] = { [QUIZ]: entry({ attempt_count: 3 }) };
    broken = null;
    before = (url) => { if (url.includes('/reveal')) progress['1'] = {}; else if (url.endsWith('/state')) progress['1'] = { [QUIZ]: entry({ attempt_count: 3 }) }; };
    await navigate(`/courses/algebra/seq/2#item=${QUIZ}`);
    for (let i = 0; i < 6; i++) await settle();
    expect(said()).toEqual(['Answers revealed only after all attempts are used']);
    expect(count(/\/my-version$/)).toBe(2);
  });
});

describe('late answers', () => {
  it('an answer for the old run that lands after the move changes nothing', async () => {
    await openItem(QUIZ);
    holdOn = /\/submit$/;
    await pickAndSubmit();
    // Saved in run 1, but its answer is still on the way.
    holdOn = null;
    run = 2;
    await courseMoved(currentPlace());
    holds.pop()!.go();
    await settle();
    await settle();
    expect(currentCourse.value!.state.items[String(QUIZ)]?.attempt_count ?? 0).toBe(0);
    expect(target.querySelector('.result')).toBeNull();
    expect(target.textContent).toContain('3 attempts left');
  });

  it('a save refused after the page already moved asks for nothing more', async () => {
    lateDecision = true;
    await openItem(QUIZ);
    holdOn = /\/submit$/;
    await pickAndSubmit();
    run = 2;
    await courseMoved(currentPlace());
    await settle();
    const loads = count(/\/my-version$/);
    holds.pop()!.go();
    await settle();
    expect(said()).toEqual([MOVED]);
    expect(count(/\/my-version$/)).toBe(loads);
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('refused late in the first run, with the student back there: nothing more either', async () => {
    lateDecision = true;
    await openItem(QUIZ);
    holdOn = /\/submit$/;
    await pickAndSubmit();
    const stale = currentPlace();
    await courseMoved(stale);           // another save was refused; by then run 1 again
    expect(currentCourse.value!.runId).toBe(1);
    expect(stillIn(stale)).toBe(false);
    run = 2;
    holds.pop()!.go();
    await settle();
    expect(said()).toEqual([MOVED]);
  });

  it.each([['a text', PAGE], ['a video', VIDEO]])('%s accepted for the old run is not marked in the new one', async (_n, id) => {
    fakeClock();
    holdOn = /\/track$/;
    await openItem(id);
    if (id === VIDEO) button('Mark as watched').click();
    await vi.advanceTimersByTimeAsync(id === PAGE ? 30_000 : 0);
    const late = holds.splice(0);
    expect(late.length).toBeGreaterThan(0);
    run = 2;
    progress['2'] = { [id]: entry() };
    await courseMoved(currentPlace());
    holdOn = null;
    for (const h of late) h.go();
    await settle();
    expect(currentCourse.value!.state.items[String(id)]!.is_covered).toBe(false);
    expect(said()).toEqual([MOVED]);
  });

  it('a failed send of the old run brings no draft back', async () => {
    lateDecision = true;
    await openItem(QUIZ);
    holdOn = /\/submit$/;
    await pickAndSubmit();
    run = 2;
    await courseMoved(currentPlace());
    broken = /\/submit$/;
    holds.pop()!.go();
    await settle();
    expect(getDraft(draftKey(1, QUIZ))).toBeUndefined();
    expect(unloadWarns()).toBe(false);
  });

  it('two refusals at once make one move', async () => {
    await openItem(QUIZ);
    run = 2;
    const place = currentPlace();
    await Promise.all([courseMoved(place), courseMoved(place)]);
    expect(said()).toEqual([MOVED]);
    expect(count(/\/content$/)).toBe(2);
  });

  it('a move that lands after another account signed in says nothing', async () => {
    await openItem(QUIZ);
    run = 2;
    holdOn = /\/my-version$/;
    const moving = courseMoved(currentPlace());
    session.user = user(8);
    holdOn = null;
    holds.pop()!.go();
    await moving;
    expect(said()).toEqual([]);
  });
});

describe('another account', () => {
  let reload: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { reload = vi.spyOn(pageReload, 'reload').mockImplementation(() => {}); });
  afterEach(() => { reload.mockRestore(); session.switching = false; setSessionBusy(false); });

  it.each([['a submit', QUIZ], ['a track', APP]])('signed in in another tab: %s is not saved, and the app reloads', async (_n, id) => {
    signedIn = 8;
    await openItem(id);
    if (id === QUIZ) await pickAndSubmit();
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sent.map((s) => s.body.user_id)).toEqual([7]);
    expect(progress).toEqual({});
    expect(said()).toEqual([]);
    expect(unloadWarns()).toBe(false);
  });

  it('a refusal that lands after the next sign-in reloads nothing', async () => {
    signedIn = 8;
    await openItem(QUIZ);
    holdOn = /\/submit$/;
    await pickAndSubmit();
    const { bumpSession } = await import('../lib/events');
    bumpSession();
    holds.pop()!.go();
    await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it('signed in in another tab: their answers of a used-up quiz are not shown', async () => {
    progress = { 1: { [QUIZ]: entry({ attempt_count: 3 }) } };
    signedIn = 8;
    await openItem(QUIZ);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(target.textContent).not.toContain('Score:');
    expect(said()).toEqual([]);
  });

  it('signed out under an open film: its last seconds are not sent for whoever is signed in now', async () => {
    fakeClock();
    await openItem(VIDEO);
    await vi.advanceTimersByTimeAsync(5_000);
    session.user = null;
    await navigate('/login', { force: true });
    await settle();
    expect(sent).toEqual([]);
  });

  it('a course still loading when another account signs in here is not stored', async () => {
    holdOn = /\/state$/;
    void loadCourse('algebra');
    await settle();
    const late = holds.splice(0);
    const real = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => json({ user: user(8) })) as unknown as typeof fetch;
    await verifyPin('b@x.test', '123456', 1);
    globalThis.fetch = real;
    for (const h of late) h.go();
    await settle();
    expect(currentCourse.value).toBeNull();
  });

  it('nor does it find the course of the account before', async () => {
    await loadCourse('algebra');
    globalThis.fetch = vi.fn(async () => json({ user: user(8) })) as unknown as typeof fetch;
    await verifyPin('b@x.test', '123456', 1);
    expect(currentCourse.value).toBeNull();
  });
});

describe('items that save time', () => {
  it('an app that is gone for saving, though still listed, does not load the course again and again', async () => {
    gone = /\/track$/;
    await openItem(APP);
    for (let i = 0; i < 12; i++) await settle();
    expect(saves(APP).length).toBe(1);
    expect(count(/\/content$/)).toBe(2);
  });

  it('nor does its time, saved every 15 s', async () => {
    fakeClock();
    gone = /\/track$/;
    await openItem(APP);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saves(APP).length).toBe(1);
    expect(count(/\/content$/)).toBe(2);
  });

  it('a refused track stops that tracker for good; the new one names the new run', async () => {
    fakeClock();
    await openItem(VIDEO);
    run = 2;
    holdOn = /\/my-version$/;        // the move itself takes a while
    await vi.advanceTimersByTimeAsync(15_000);
    expect(saves(VIDEO).map((s) => s.body.run_id)).toEqual([1]);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(saves(VIDEO)).toHaveLength(1);
    holdOn = null;
    holds.pop()!.go();
    await settle();
    await settle();
    expect(said()).toEqual([MOVED]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(saves(VIDEO).map((s) => s.body.run_id)).toEqual([1, 2]);
  });

  it('a page is marked only once the server accepted it, and tries again after 15 s', async () => {
    fakeClock();
    broken = /\/track$/;
    await openItem(PAGE);
    const covers = () => saves(PAGE).filter((s) => s.body.is_covered).length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(covers()).toBe(1);
    expect(currentCourse.value!.state.items[String(PAGE)]?.is_covered ?? false).toBe(false);
    broken = null;
    await vi.advanceTimersByTimeAsync(14_000);
    expect(covers()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(covers()).toBe(2);
    expect(currentCourse.value!.state.items[String(PAGE)]!.is_covered).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(covers()).toBe(2);
  });

  it('a page read in the new run is marked there, also with no record of it yet', async () => {
    fakeClock();
    await openItem(PAGE);
    run = 2;
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(currentCourse.value!.runId).toBe(2);
    expect(currentCourse.value!.state.items[String(PAGE)]?.is_covered ?? false).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(currentCourse.value!.state.items[String(PAGE)]!.is_covered).toBe(true);
  });

  it('an app whose opening was not saved is marked by a later try', async () => {
    fakeClock();
    broken = /\/track$/;
    await openItem(APP);
    await settle();
    expect(saves(APP)).toHaveLength(1);
    expect(currentCourse.value!.state.items[String(APP)]?.is_covered ?? false).toBe(false);
    broken = null;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(currentCourse.value!.state.items[String(APP)]!.is_covered).toBe(true);
  });

  it('an app refused at its opening tells about the move', async () => {
    await open('/courses/algebra');
    await navigate(`/courses/algebra/seq/2#item=${VIDEO}`);
    run = 2;
    await navigate(`/courses/algebra/seq/2#item=${APP}`);
    for (let i = 0; i < 4; i++) await settle();
    expect(said()).toEqual([MOVED]);
    expect(currentCourse.value!.state.items[String(APP)]!.is_covered).toBe(true);
    expect(saves(APP).map((s) => s.body.run_id)).toEqual([1, 2]);
  });

  it('a text or an app that was left is not tried again', async () => {
    fakeClock();
    broken = /\/track$/;
    await openItem(APP);
    await settle();
    await navigate(`/courses/algebra/seq/2#item=${PAGE}`);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(saves(APP)).toHaveLength(1);
    await navigate(`/courses/algebra/seq/2#item=${QUIZ}`);
    await settle();
    const before15 = sent.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(before15);
  });

  it('an app closed for a narrow window tries again when it opens again', async () => {
    broken = /\/track$/;
    await openItem(APP);
    await settle();
    ro.resize(500);
    await settle();
    broken = null;
    ro.resize(928);
    await settle();
    await settle();
    expect(currentCourse.value!.state.items[String(APP)]!.is_covered).toBe(true);
  });

  it('"Mark as watched" on a film that is gone gives no second message', async () => {
    await openItem(VIDEO);
    gone = /\/track$/;
    button('Mark as watched').click();
    await settle();
    await settle();
    expect(said()).toEqual([]);
    expect(count(/\/content$/)).toBe(2);
  });

  it('"Mark as watched" that fails says so and stays', async () => {
    broken = /\/track$/;
    await openItem(VIDEO);
    button('Mark as watched').click();
    await settle();
    expect(said()).toEqual(['Could not mark as watched. Try again.']);
    expect(button('Mark as watched')).toBeDefined();
    broken = null;
    button('Mark as watched').click();
    await settle();
    expect(target.textContent).toContain('Marked as watched');
  });

  it('"Mark as watched" after a move that could not load asks again', async () => {
    await openItem(VIDEO);
    run = 2;
    broken = /\/content$/;
    button('Mark as watched').click();
    await settle();
    await settle();
    expect(said()).toEqual([`${MOVED} Reload the page.`]);
    broken = null;
    clearToasts();
    button('Mark as watched').click();
    await settle();
    await settle();
    expect(said()).toEqual([MOVED]);
    expect(currentCourse.value!.runId).toBe(2);
  });

  it('"Mark as watched" that fails on a film that came back says so', async () => {
    await openItem(VIDEO);
    gone = /\/track$/;
    button('Mark as watched').click();
    for (let i = 0; i < 4; i++) await settle();   // the course has loaded again
    expect(said()).toEqual([]);
    gone = null;
    broken = /\/track$/;
    button('Mark as watched').click();
    await settle();
    expect(said()).toEqual(['Could not mark as watched. Try again.']);
  });

  it('"Mark as watched" refused by a move says only that', async () => {
    await openItem(VIDEO);
    run = 2;
    button('Mark as watched').click();
    await settle();
    await settle();
    expect(said()).toEqual([MOVED]);
    expect(target.textContent).not.toContain('Marked as watched');
  });

  it('the last save on leaving names the old run; its refusal does not pull the student back', async () => {
    fakeClock();
    await openItem(VIDEO);
    setDraft(draftKey(1, QUIZ), { '101': [1] });
    await vi.advanceTimersByTimeAsync(5_000);
    run = 2;
    await navigate('/courses');
    await settle();
    await settle();
    expect(saves(VIDEO).map((s) => s.body)).toEqual([{ time_spent: 5, run_id: 1, user_id: 7 }]);
    expect(location.pathname).toBe('/courses');
    expect(said()).toEqual([]);
    expect(unloadWarns()).toBe(false);
    expect(count(/\/my-version$/)).toBe(1);
    // The old course is gone, so coming back loads it anew and says why.
    expect(currentCourse.value).toBeNull();
    await navigate('/courses/algebra/seq/2#item=12');
    await settle();
    await settle();
    expect(currentCourse.value!.runId).toBe(2);
    expect(said()).toEqual([MOVED]);
  });
});

describe('taken off the course', () => {
  it('a load still running does not bring it back', async () => {
    await openItem(QUIZ);
    holdOn = /\/content$/;
    void reloadCourse('algebra');
    await settle();
    holdOn = null;
    active = false;
    await courseMoved(currentPlace());
    for (const h of holds.splice(0)) h.go();
    await settle();
    expect(currentCourse.value).toBeNull();
    expect(said()).toEqual([LEFT]);
  });

  it('and enrolled in another run later: that is no move', async () => {
    await openItem(QUIZ);
    active = false;
    await courseMoved(currentPlace());
    run = 2; active = true;
    await loadCourse('algebra');
    expect(currentCourse.value!.runId).toBe(2);
    expect(said()).toEqual([LEFT]);
  });
});

describe('moved to a run on another version', () => {
  it('a refused save opens the course page, as the old sequence is not in it', async () => {
    await openItem(QUIZ);
    run = 2; version = 6;
    await pickAndSubmit();
    await settle();
    expect(location.pathname).toBe('/courses/algebra');
    expect(said()).toEqual([MOVED]);
    expect(target.textContent).not.toContain('Sequence not found');
    expect(target.querySelector('h1')?.textContent).toContain('Algebra');
  });

  it('so does a later visit to the old sequence; a wrong address alone does not', async () => {
    await loadCourse('algebra');
    clearCourse();
    await open('/courses/algebra/seq/99');
    expect(target.textContent).toContain('Sequence not found');
    run = 2; version = 6;
    clearCourse();
    await navigate('/courses/algebra/seq/2');
    await settle();
    await settle();
    expect(location.pathname).toBe('/courses/algebra');
    expect(said()).toEqual([MOVED]);
  });
});

describe('another course opened meanwhile', () => {
  it('a last save refused while it loads leaves that load alone', async () => {
    fakeClock();
    await openItem(VIDEO);
    await vi.advanceTimersByTimeAsync(5_000);
    run = 2;
    holdOn = /\/geometry\/my-version$/;
    await navigate('/courses/geometry');
    await settle();
    await settle();
    expect(saves(VIDEO)).toHaveLength(1);
    holdOn = null;
    holds.pop()!.go();
    await settle();
    await settle();
    expect(currentCourse.value!.slug).toBe('geometry');
    expect(target.querySelector('h1')?.textContent).toContain('Algebra');   // every pretend course has this name
    expect(said()).toEqual([]);
  });

  it.each([true, false])('a move still being looked up gives way to it (still enrolled: %s)', async (still) => {
    await openItem(VIDEO);
    run = 2;
    active = still;
    holdOn = /\/my-version$/;
    const moving = courseMoved(currentPlace());
    const lookup = holds.pop()!;
    await navigate('/courses/geometry');
    await settle();
    const other = holds.pop()!;
    holdOn = null;
    lookup.go();
    await moving;
    active = true;
    other.go();
    await settle();
    await settle();
    expect(location.pathname).toBe('/courses/geometry');
    expect(currentCourse.value!.slug).toBe('geometry');
    expect(said()).toEqual([]);
    expect(count(/\/algebra\/my-version$/)).toBe(2);
  });
});

describe('loading a course', () => {
  it('a move since the last visit is told once, and the old draft goes', async () => {
    await loadCourse('algebra');
    setDraft(draftKey(1, QUIZ), { '101': [1] });
    run = 2;
    await loadCourse('algebra');
    expect(said()).toEqual([MOVED]);
    expect(getDraft(draftKey(1, QUIZ))).toBeUndefined();
    expect(unloadWarns()).toBe(false);
    await loadCourse('algebra');
    expect(said()).toEqual([MOVED]);
  });

  it('the same run again keeps the draft and says nothing, also after a sign-in round trip', async () => {
    await loadCourse('algebra');
    setDraft(draftKey(1, QUIZ), { '101': [1] });
    const real = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => json({ user: user(7) })) as unknown as typeof fetch;
    await verifyPin('a@x.test', '123456', 1);
    globalThis.fetch = real;
    expect(currentCourse.value).toBeNull();
    await loadCourse('algebra');
    expect(getDraft(draftKey(1, QUIZ))).toEqual({ '101': [1] });
    expect(said()).toEqual([]);
  });

  it('another account in another run is not told about a move', async () => {
    await loadCourse('algebra');
    clearCourse();
    session.user = user(8);
    run = 2;
    await loadCourse('algebra');
    expect(said()).toEqual([]);
  });

  it('an open quiz is built anew when another load finds the move', async () => {
    await openItem(QUIZ);
    radios()[0]!.click();
    flushSync();
    run = 2;
    expect(await reloadCourse('algebra')).toBe('done');
    await settle();
    expect(radios().some((r) => r.checked)).toBe(false);
    expect(said()).toEqual([MOVED]);
  });

  it('there and back, found by ordinary loads: a late refusal from before is no new move', async () => {
    await loadCourse('algebra');
    const first = currentPlace();
    run = 2;
    await loadCourse('algebra');
    run = 1;
    await loadCourse('algebra');
    expect(stillIn(first)).toBe(false);
    expect(said()).toEqual([MOVED, MOVED]);
  });

  it('the draft of a quiz that was unpublished since goes with a move too', async () => {
    await loadCourse('algebra');
    setDraft(draftKey(1, QUIZ), { '101': [1] });
    hidden = [QUIZ];
    await reloadCourse('algebra');
    expect(unloadWarns()).toBe(true);
    run = 2;
    await loadCourse('algebra');
    expect(unloadWarns()).toBe(false);
  });

  it('without a run, a change of version drops the drafts of the old one', async () => {
    run = null;
    await loadCourse('algebra');
    setDraft(draftKey(null, QUIZ), { '101': [1] });
    version = 6;
    await loadCourse('algebra');
    expect(hasUnsavedDrafts()).toBe(false);
    expect(said()).toEqual([]);
  });

  it.each([
    ['/courses/algebra', '/courses'],
    ['/courses/algebra/seq/2', '/courses'],
    ['/courses/algebra/blocks/b/mini-project', '/courses'],
    ['/courses/algebra/edit/v/5', '/courses/algebra/edit/v/5'],
    ['/courses/algebra-two', '/courses/algebra-two'],
  ])('taken off while on %s: the student ends on %s', async (from, to) => {
    await loadCourse('algebra');
    await navigate(from);
    active = false;
    await courseMoved(currentPlace());
    expect(location.pathname).toBe(to);
    expect(currentCourse.value).toBeNull();
    expect(said()).toEqual(to === '/courses' ? [LEFT] : []);
  });

  it('keeps no local marks of another run', async () => {
    progress['1'] = { [PAGE]: entry() };
    progress['2'] = { [PAGE]: entry() };
    await loadCourse('algebra');
    run = 2;
    holdOn = /\/state$/;
    const again = loadCourse('algebra');
    await settle();
    markItemCovered(PAGE);       // in run 1, while run 2 loads
    holdOn = null;
    holds.pop()!.go();
    await again;
    expect(currentCourse.value!.runId).toBe(2);
    expect(currentCourse.value!.state.items[String(PAGE)]!.is_covered).toBe(false);
  });

  it('a move between its requests makes it read again', async () => {
    let moved = false;
    before = (url) => { if (url.endsWith('/content') && !moved) { moved = true; run = 2; } };
    await loadCourse('algebra');
    expect(currentCourse.value).toMatchObject({ runId: 2 });
    expect(count(/\/my-version$/)).toBe(2);
  });

  it('run answers that never agree end in the usual load error', async () => {
    before = (url) => { if (url.endsWith('/content')) run = (run ?? 0) + 1; };
    await openItem(PAGE);
    expect(target.textContent).toContain('Could not load course.');
    expect(count(/\/my-version$/)).toBe(2);
    expect(currentCourse.value).toBeNull();
  });

  it('an old load never ends or overwrites the one started after a sign-out', async () => {
    holdOn = /\/my-version$/;
    const old = loadCourse('algebra');
    clearCourse();
    const now = loadCourse('algebra');
    const [first, second] = holds;
    first!.go();
    await settle();
    expect(loadCourse('algebra')).toBe(now);      // still the one in flight
    expect(currentCourse.value).toBeNull();
    holdOn = null;
    second!.go();
    await Promise.all([old, now]);
    expect(currentCourse.value!.slug).toBe('algebra');
  });

  it('a load overtaken by a move settles with the newer one', async () => {
    await loadCourse('algebra');
    holdOn = /\/state$/;
    let settled = false;
    const page = loadCourse('algebra').then(() => { settled = true; });
    await settle();
    holdOn = null;
    run = 2;
    holdOn = /\/teachers|\/my-teachers$/;
    const moving = courseMoved(currentPlace());
    await settle();
    expect(settled).toBe(false);
    holdOn = null;
    for (const h of holds.splice(0)) h.go();
    await Promise.all([page, moving]);
    expect(currentCourse.value!.runId).toBe(2);
    expect(said()).toEqual([MOVED]);
  });

  it('a load overtaken by one that fails settles with that error', async () => {
    holdOn = /\/algebra\/my-version$/;
    const first = loadCourse('algebra');
    broken = /\/geometry\/my-version$/;
    const second = loadCourse('geometry');
    await expect(second).rejects.toMatchObject({ status: 500 });
    await expect(first).rejects.toMatchObject({ status: 500 });
  });

  it('a reload overtaken by another course whose load fails is skipped, not failed', async () => {
    await loadCourse('algebra');
    holdOn = /\/algebra\/my-version$/;
    const again = reloadCourse('algebra');
    broken = /\/geometry\/my-version$/;
    await expect(loadCourse('geometry')).rejects.toMatchObject({ status: 500 });
    expect(await again).toBe('skipped');
  });
});

describe('stillIn', () => {
  it('holds for the same person, course, version and run only', async () => {
    await loadCourse('algebra');
    const place = currentPlace();
    expect(stillIn(place)).toBe(true);
    await loadCourse('algebra');
    expect(stillIn(place)).toBe(true);
    session.user = user(8);
    expect(stillIn(place)).toBe(false);
    session.user = user(7);
    version = 6;
    await loadCourse('algebra');
    expect(stillIn(place)).toBe(false);
    clearCourse();
    expect(stillIn(place)).toBe(false);
    expect(stillIn(null)).toBe(true);
  });
});
