import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import App from '../App.svelte';
import { clearCourse, currentCourse, __test__forgetCourses } from '../stores/currentCourse.svelte';
import { clearAllDrafts, draftKey, getDraft, setDraft } from '../stores/quizDrafts.svelte';
import { clearToasts, toasts } from '../stores/toasts.svelte';
import { session } from '../stores/session.svelte';
import { currentRoute, navigate, __resetGuardsForTests } from '../lib/router.svelte';
import { installResizeObserver } from './support/resizeObserver';
import { settle, until } from './support/settle';

// Past courses, design sections 5 and 6: the student was in run 22 and a version 4, and is now in run 23 of version 5.
const RUN = '/courses/algebra/past/run/22';
const LEFT = '/courses/algebra/past/version/4';
const USER = {
  id: 7, email: 's@x', full_name: 'Student', is_superuser: false, is_disabled: false, photo: null,
  has_course_admin: false, has_main_admin: false, has_run_teacher: false,
};
const course = { id: 1, slug: 'algebra', name: 'Algebra', description: '', is_admin: false, is_main_admin: false };
const run22 = { id: 22, title: 'Autumn 2025', start_date: '2025-09-01', end_date: '2025-12-20' };
type Json = Record<string, unknown>;
const card = (over: Json = {}): Json => ({
  course, version_id: 5, run: run22, total_items: 4, covered_items: 1, notice: 'earlier_run', is_current: false, ...over,
});
const leftCard = card({ version_id: 4, run: null, notice: 'left' });
const entry = (over: Json = {}): Json => ({
  is_covered: true, time_spent: 5, last_visited_at: null, attempt_count: 0, max_attempts: 2, last_score: null, last_answers: null, ...over,
});
const blocks = [{ id: 1, title: 'Block', slug: 'b-1', order: 0, info: '', info_html: '', published_at: '2025-01-01T00:00:00Z', sequences: [
  { id: 2, title: 'Seq', slug: 's', order: 0, items: [
    { id: 11, sequence_id: 2, title: 'Text', slug: 'p', order: 0, type: 'static_page', content_md: '', content_html: '<p>Hi</p>' },
    { id: 12, sequence_id: 2, title: 'Film', slug: 'v', order: 1, type: 'video', video_url: 'https://example.org/v' },
    { id: 13, sequence_id: 2, title: 'Quiz', slug: 'q', order: 2, type: 'quiz', questions: [{
      id: 101, order: 0, type: 'single_choice', text_md: '', text_html: '<p>Q</p>',
      options: [{ id: 1, text: 'A', text_html: 'A' }, { id: 2, text: 'B', text_html: 'B' }],
    }] },
    { id: 14, sequence_id: 2, title: 'App', slug: 'a', order: 3, type: 'interactive_app', script_url: 'app.js' },
  ] },
] }];
const mini = {
  mp_id: 60, block_id: 1, block_slug: 'b-1', block_order: 0, block_title: 'Block', deadline: null, deadline_kind: null,
  deadline_open: false, latest_status: 'not_submitted',
};
const group = { id: 18, name: 'One', is_disabled: false, members: [{ user_id: 7, full_name: 'Student', is_me: true, photo: null }] };

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null;
let sizes: ReturnType<typeof installResizeObserver>;
let clock: number;
let calls: { method: string; url: string }[];
// The answers of this test, by the address or by its path without the query; a number is an error, a string a page that is not JSON.
let answers: Record<string, Json | Json[] | number | string>;
// Paths whose answer waits until it is let go.
let held: Record<string, () => void>;

const asked = (part: string): string[] => calls.map((c) => c.url).filter((u) => u.includes(part));
const writes = () => calls.filter((c) => c.method !== 'GET');
const page = () => target.querySelector('.app-page')!;
const text = () => page().textContent!.replace(/\s+/g, ' ').trim();
const buttons = () => [...page().querySelectorAll('button')].map((b) => b.textContent!.trim()).filter(Boolean);
const here = () => location.pathname;

function respond(url: string): Json | Json[] | number | string {
  const path = url.split('?')[0]!;
  if (url in answers) return answers[url]!;
  if (path in answers) return answers[path]!;
  const past = url.includes('past_run=22');
  if (path.endsWith('/my-version')) return { course_slug: 'algebra', course_id: 1, version_id: 5, is_active: true, run_id: 23, past: null };
  if (path.endsWith('/content')) return { course, version: { id: 5, state: 'published', info_html: '', max_quiz_attempts: 2 }, blocks };
  if (path === '/api/versions/4/state') return { version_id: 4, run_id: null, items: { 12: entry() } };
  if (path.endsWith('/state')) return { version_id: 5, run_id: past ? 22 : 23, items: past ? { 12: entry() } : {} };
  if (path.endsWith('/my-teachers')) return past ? [{ user_id: 3, full_name: 'Last year teacher', photo: null }] : [];
  if (path.endsWith('/mini-projects')) return past ? [mini] : [];
  return 404;
}

async function open(path: string): Promise<void> {
  history.replaceState(null, '', path);
  currentRoute.path = location.pathname;
  currentRoute.search = location.search;
  currentRoute.hash = location.hash;
  component = mount(App, { target });
  await settle();
  await settle();
  await settle();
}
async function to(path: string): Promise<void> {
  void navigate(path);
  for (let i = 0; i < 4; i++) await settle();
}

beforeEach(() => {
  __resetGuardsForTests();
  clearToasts();
  calls = [];
  clock = 0;
  held = {};
  component = null;
  answers = {
    '/api/my-courses': [], '/api/my-past-courses': [card(), leftCard],
    '/api/courses/algebra/past/run/22': card(), '/api/courses/algebra/past/version/4': leftCard,
  };
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url) });
    if (String(url).includes('/assets/')) return new Response('1', { status: 200 });
    const path = String(url).split('?')[0]!;
    if (path in held) await new Promise<void>((r) => { held[path] = r; });
    const got = respond(String(url));
    if (typeof got === 'string') return new Response(got, { status: 200 });
    return typeof got === 'number'
      ? new Response(JSON.stringify({ detail: 'Not found' }), { status: got, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify(got), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  sizes = installResizeObserver(1200);
  target = document.createElement('div');
  document.body.appendChild(target);
  session.loading = false;
  session.user = { ...USER } as typeof session.user;
});
afterEach(() => {
  if (component) void unmount(component);
  flushSync();
  target.remove();
  clearCourse();
  __test__forgetCourses();
  clearAllDrafts();
  sizes.restore();
  session.user = null;
  history.replaceState(null, '', '/');
  currentRoute.hash = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Past courses list', () => {
  const section = () => page().querySelector('section.past');
  const current = { course, version_id: 5, version_state: 'published', covered_items: 2, total_items: 4, is_active: true, is_admin: false, is_main_admin: false };

  it('shows a run with its title and dates, then a version the student has left, each card a link', async () => {
    answers['/api/my-courses'] = [current];
    await open('/courses');
    expect(section()!.querySelector('h2')!.textContent).toBe('Past courses');
    const cards = [...section()!.querySelectorAll('a')];
    expect(cards.map((c) => c.getAttribute('href'))).toEqual([RUN, LEFT]);
    expect(cards[0]!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Algebra Autumn 2025 · 1 Sep – 20 Dec 2025 1/4 items Past course');
    expect(cards[1]!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Algebra 1/4 items Past course');
    expect(text()).toContain('1 enrolled');
    cards[0]!.click();
    for (let i = 0; i < 4; i++) await settle();
    expect(here()).toBe(RUN);
  });

  it('is not there without past courses', async () => {
    answers['/api/my-courses'] = [current];
    answers['/api/my-past-courses'] = [];
    await open('/courses');
    expect(text()).not.toContain('Past courses');
  });

  it('says so when only past courses are left', async () => {
    await open('/courses');
    expect(text()).toContain("You're not in any course right now.");
    expect(text()).not.toContain("You're not enrolled in any courses yet");
    expect(section()).not.toBeNull();
  });

  it('is awaited before the page says there are no courses', async () => {
    held['/api/my-past-courses'] = () => {};
    await open('/courses');
    expect(page().querySelector('.empty-state')).toBeNull();
    expect(page().querySelector('.skeleton')).not.toBeNull();
    answers['/api/my-past-courses'] = [];
    held['/api/my-past-courses']!();
    await settle();
    await settle();
    expect(text()).toContain("You're not enrolled in any courses yet");
  });

  it('has its own error with Retry; the main list stays', async () => {
    answers['/api/my-courses'] = [current];
    answers['/api/my-past-courses'] = 500;
    await open('/courses');
    expect(page().querySelectorAll('.grid a')).toHaveLength(1);
    expect(text()).toContain("Couldn't load your past courses");
    answers['/api/my-past-courses'] = [card()];
    const before = asked('/api/my-courses').length;
    [...page().querySelectorAll('button')].find((b) => b.textContent!.includes('Retry'))!.click();
    await settle();
    await settle();
    expect(section()!.querySelectorAll('a')).toHaveLength(1);
    expect(asked('/api/my-courses')).toHaveLength(before);
  });

  it('says the server is broken, not the connection, when an answer makes no sense', async () => {
    answers['/api/my-courses'] = '<h1>Maintenance</h1>';
    answers['/api/my-past-courses'] = '<h1>Maintenance</h1>';
    await open('/courses');
    expect(text().match(/Something went wrong on the server\. Try again\./g)).toHaveLength(2);
    expect(text()).not.toContain('Check your connection');
  });

  it('still shows when the main list cannot be loaded', async () => {
    answers['/api/my-courses'] = 500;
    await open('/courses');
    expect(text()).toContain("Couldn't load courses");
    expect(section()).not.toBeNull();
  });

  it('gives a course admin who has left both cards', async () => {
    answers['/api/my-courses'] = [{ ...current, course: { ...course, is_admin: true, is_main_admin: true }, version_id: null, version_state: null, is_active: false, is_admin: true, is_main_admin: true }];
    await open('/courses');
    expect(text()).toContain('No active enrolment');
    expect(section()!.querySelectorAll('a')).toHaveLength(2);
  });
});

describe('a past course', () => {
  it.each([
    ['earlier_run', RUN, 'This is an earlier run of the course. Open the current course'],
    ['newer_version', RUN, 'This is an earlier version of the course. You are now in a newer version. Open the current course'],
    ['left', LEFT, 'You are no longer enrolled in this course. You can still read it.'],
  ])('says %s on every page', async (notice, base, words) => {
    answers[`/api${base}`] = { ...(base === RUN ? card() : leftCard), notice };
    const pages = [base, `${base}/seq/2#item=11`, ...(base === RUN ? [`${base}/blocks/b-1/mini-project`] : [])];
    await open(pages[0]!);
    for (const p of pages) {
      await to(p);
      expect(page().querySelector('.past-notice')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(words);
      expect(page().querySelector('.past-notice a')?.getAttribute('href')).toBe(notice === 'left' ? undefined : '/courses/algebra');
    }
    expect(asked(`/api${base}`)).toHaveLength(1);                       // asked once for all its pages
  });

  it('reads the progress, teachers and mini-projects of its own run', async () => {
    await open(RUN);
    expect(asked('/my-version')).toEqual([]);
    expect(asked('past_run=22').map((u) => u.split('?')[0])).toEqual([
      '/api/versions/5/state', '/api/courses/algebra/mini-projects', '/api/courses/algebra/my-teachers']);
    expect(text()).toContain('25%');
    expect(text()).toContain('Last year teacher');
    const links = [...page().querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain(`${RUN}/seq/2`);
    expect(links).toContain(`${RUN}/blocks/b-1/mini-project`);
  });

  it('opens without its teachers when they cannot be loaded', async () => {
    answers['/api/courses/algebra/my-teachers'] = 500;
    await open(RUN);
    expect(text()).toContain('25%');
    expect(text()).not.toContain('Teachers');
  });

  it('shows nothing of one past course while another loads, and no late answer', async () => {
    await open(RUN);
    held[`/api${LEFT}`] = () => {};
    await to(LEFT);
    expect(page().querySelector('.past-notice, h1')).toBeNull();
    await to(RUN);
    expect(text()).toContain('This is an earlier run');
    held[`/api${LEFT}`]!();
    await settle();
    await settle();
    expect(text()).toContain('This is an earlier run');
  });

  it('forgets its old record when another one was opened in between', async () => {
    await open(RUN);
    held[`/api${LEFT}`] = () => {};
    await to(LEFT);
    answers[`/api${RUN}`] = 404;
    await to(RUN);
    expect(text()).toContain('Course not available');
    expect(page().querySelector('.past-notice')).toBeNull();
  });

  it('a late "current again" of a page already left leads nowhere', async () => {
    answers[`/api${RUN}`] = card({ is_current: true, notice: null });
    held[`/api${RUN}`] = () => {};
    await open(RUN);
    await to('/courses');
    held[`/api${RUN}`]!();
    await settle();
    await settle();
    expect(here()).toBe('/courses');
  });

  it('reads a left version as one, without teachers or mini-projects', async () => {
    await open(LEFT);
    expect(asked('/api/versions/4/state')).toEqual(['/api/versions/4/state?left=true']);
    expect([...asked('/mini-projects'), ...asked('/my-teachers')]).toEqual([]);
    expect(text()).toContain('25%');
    expect(text()).not.toContain('Teachers');
  });

  it.each([[RUN], [LEFT]])('writes nothing while it is read and left: %s', async (base) => {
    await open(`${base}/seq/2#item=11`);
    for (const [id, words] of [[11, 'Hi'], [12, 'Marked as watched'], [13, 'Question 1 of 1'], [14, 'App']] as const) {
      await to(`${base}/seq/2#item=${id}`);
      clock += 60_000;
      await settle();
      expect(text()).toContain(words);
      expect(buttons().join()).not.toMatch(/Mark as watched|Submit|Try again/);
      expect(text()).not.toMatch(/Marked covered once opened|attempts? left/);
    }
    expect(page().querySelector('iframe')).not.toBeNull();              // the app runs
    expect(Object.keys(currentCourse.value!.state.items)).toEqual(['12']);
    await to('/courses/algebra');
    expect(writes()).toEqual([]);
  });

  it('offers no button on a film that was not watched', async () => {
    answers['/api/versions/5/state'] = { version_id: 5, run_id: 22, items: {} };
    await open(`${RUN}/seq/2#item=12`);
    expect(page().querySelector('iframe')).not.toBeNull();
    expect(text()).not.toMatch(/as watched/);
  });

  it('has no footer under the player, as the current course', async () => {
    await open(`${RUN}/seq/2#item=11`);
    expect(target.querySelector('footer.powered')).toBeNull();
    await to(RUN);
    expect(target.querySelector('footer.powered')).not.toBeNull();
  });

  it.each([[RUN, 404], ['/courses/algebra/past/run/abc', 422], ['/courses/algebra/past/version/9', 404]])('%s answered %i: not available', async (path, code) => {
    answers[`/api${path}`] = code;
    await open(path);
    expect(text()).toContain('Course not available');
    expect(asked('/content')).toEqual([]);
  });

  it('goes to the normal page when it is the current course again', async () => {
    answers[`/api${RUN}`] = card({ is_current: true, notice: null });
    await open(`${RUN}/seq/2`);
    expect(here()).toBe('/courses/algebra');
    expect(page().querySelector('.past-notice')).toBeNull();
    expect(asked('past_run')).toEqual([]);
  });

  it.each([
    [RUN, '/api/versions/5/state?past_run=22'], [LEFT, '/api/versions/4/state?left=true'],
  ])('%s leads to the normal page when it became the current course while it was open', async (base, state) => {
    await open(`${base}/seq/2`);
    answers[state] = 404;
    answers[`/api${base}`] = card({ is_current: true, notice: null });
    await to(base);
    expect(here()).toBe('/courses/algebra');
    expect(text()).not.toContain('Course not available');
    expect(currentCourse.value?.runId).toBe(23);
  });

  it.each([['gone', 404], ['still past', null]])('whose progress is refused while it is %s stays, with the error', async (_n, code) => {
    await open(`${RUN}/seq/2`);
    answers['/api/versions/5/state?past_run=22'] = 404;
    if (code !== null) answers[`/api${RUN}`] = code;
    await to(RUN);
    expect(here()).toBe(RUN);
    expect(text()).toContain('Course not available');
  });

  it('leads nobody away who has gone to the list while it asks', async () => {
    await open(`${RUN}/seq/2`);
    answers['/api/versions/5/state?past_run=22'] = 404;
    answers[`/api${RUN}`] = card({ is_current: true, notice: null });
    held[`/api${RUN}`] = () => {};
    await to(RUN);
    await to('/courses');
    held[`/api${RUN}`]!();
    await settle();
    await settle();
    expect(here()).toBe('/courses');
  });

  it('leads no other account away that signed in while it asks', async () => {
    await open(`${RUN}/seq/2`);
    answers['/api/versions/5/state?past_run=22'] = 404;
    held[`/api${RUN}`] = () => {};
    await to(RUN);
    session.user = { ...USER, id: 8 } as typeof session.user;
    answers[`/api${RUN}`] = card({ is_current: true, notice: null });
    held[`/api${RUN}`]!();
    await settle();
    await settle();
    expect(here()).toBe(RUN);
  });

  it('leads to the sign-in page, which knows the way back, after a sign-out', async () => {
    await open(RUN);
    clearCourse();
    session.user = null;
    await settle();
    await settle();
    expect(here()).toBe('/login');
    expect(location.search).toBe(`?next=${encodeURIComponent(RUN)}`);
  });
});

describe('a past quiz', () => {
  const quiz = (over: Json | null) => {
    answers['/api/versions/5/state'] = { version_id: 5, run_id: 22, items: over === null ? {} : { 13: entry(over) } };
  };
  const inputs = () => [...page().querySelectorAll<HTMLInputElement>('article.quiz input')];
  const solution = {
    item_id: 13, run_id: 22, attempt_count: 2, score_correct: 0, score_total: 1,
    questions: [{ id: 101, type: 'single_choice', text_html: '', explanation_html: '<p>Because</p>', correct_option_ids: [1], correct_numeric: null, correct_text: null, board_key: null, student_answer: [2] }],
  };
  const AT = `${RUN}/seq/2#item=13`;

  it('never tried: the questions, closed', async () => {
    quiz(null);
    await open(AT);
    expect(inputs().map((i) => [i.disabled, i.checked])).toEqual([[true, false], [true, false]]);
    expect(text()).not.toContain('Score');
    expect(asked('/reveal')).toEqual([]);
  });

  it('tried: the last answers and score', async () => {
    quiz({ attempt_count: 1, last_score: { correct: 1, total: 1 }, last_answers: { 101: [2] } });
    await open(AT);
    expect(inputs().map((i) => [i.disabled, i.checked])).toEqual([[true, false], [true, true]]);
    expect(text()).toContain('Score: 1 / 1');
    expect(text()).toContain('Attempt 1 of 2');
    expect(asked('/reveal')).toEqual([]);
  });

  const marks = () => [...page().querySelectorAll('article.quiz .q-mark')].map((m) => m.textContent!.trim());

  it('past run with attempts left shows marks', async () => {
    quiz({ attempt_count: 1, last_score: { correct: 1, total: 1 }, last_answers: { 101: [2] }, last_marks: { '101': 'correct' } });
    await open(AT);
    expect(marks()).toEqual(['Correct']);
  });

  it('hidden answers show no marks', async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: null, last_marks: { '101': 'incorrect' } });
    await open(AT);
    expect(marks()).toEqual([]);
  });

  it("used-up past quiz shows the entry's marks", async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { 101: [2] }, last_marks: { '101': 'incorrect' } });
    answers['/api/items/13/reveal'] = { ...solution, marks: { '101': 'correct' } };
    held['/api/items/13/reveal'] = () => {};
    await open(AT);
    expect(marks()).toEqual(['Incorrect']);
    held['/api/items/13/reveal']!();
    await settle();
    await settle();
    expect(text()).toContain('Because');
    expect(marks()).toEqual(['Incorrect']);
  });

  it("failed reveal keeps the entry's marks", async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { 101: [2] }, last_marks: { '101': 'incorrect' } });
    answers['/api/items/13/reveal'] = 500;
    await open(AT);
    expect(text()).toContain("Couldn't load the correct answers");
    expect(marks()).toEqual(['Incorrect']);
  });

  it('all attempts used: also the correct answers, asked for the past run', async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { 101: [2] } });
    answers['/api/items/13/reveal'] = solution;
    await open(AT);
    expect(asked('/reveal')).toEqual(['/api/items/13/reveal?past_run=22&user_id=7']);
    expect(text()).toContain('Because');
    expect(inputs().map((i) => i.checked)).toEqual([false, true]);
    expect(text()).toContain('Score: 0 / 1');
  });

  it('the same in a left version', async () => {
    answers['/api/versions/4/state'] = { version_id: 4, run_id: null, items: { 13: entry({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { 101: [2] } }) } };
    answers['/api/items/13/reveal'] = { ...solution, run_id: null };
    await open(`${LEFT}/seq/2#item=13`);
    expect(asked('/reveal')).toEqual(['/api/items/13/reveal?left=true&user_id=7']);
    expect(text()).toContain('Because');
  });

  it('while the student retakes the course: only the score', async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: null });
    await open(AT);
    expect(text()).toContain('Score: 0 / 1');
    expect(text()).toContain('Your answers are shown after your current run has ended.');
    expect(inputs()).toEqual([]);
    expect(asked('/reveal')).toEqual([]);
  });

  it('asks anew on the way back from the list: a new run of the course may hide the answers', async () => {
    quiz({ attempt_count: 1, last_score: { correct: 0, total: 1 }, last_answers: { '101': [2] } });
    await open(AT);
    expect(inputs()[1]!.checked).toBe(true);
    await to('/courses');
    quiz({ attempt_count: 1, last_score: { correct: 0, total: 1 } });
    await to(AT);
    expect(inputs()).toEqual([]);
    expect(text()).toContain('Your answers are shown after your current run has ended.');
  });

  it('keeps the answers when the correct ones cannot be loaded, and tries again', async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { 101: [2] } });
    answers['/api/items/13/reveal'] = 500;
    await open(AT);
    expect(inputs().map((i) => i.checked)).toEqual([false, true]);
    expect(text()).toContain("Couldn't load the correct answers");
    answers['/api/items/13/reveal'] = solution;
    [...page().querySelectorAll('button')].find((b) => b.textContent!.includes('Retry'))!.click();
    await settle();
    await settle();
    expect(text()).toContain('Because');
    expect(text()).not.toContain("Couldn't load");
  });

  it('says the server is broken when the correct answers make no sense', async () => {
    quiz({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { 101: [2] } });
    answers['/api/items/13/reveal'] = '<h1>Maintenance</h1>';
    await open(AT);
    expect(text()).toContain('Something went wrong on the server. Try again.');
  });

  it('neither shows nor loses the answers being written in the current course', async () => {
    quiz(null);
    setDraft(draftKey(23, 13), { 101: [1] });
    await open(AT);
    expect(inputs().map((i) => i.checked)).toEqual([false, false]);
    delete answers['/api/versions/5/state'];
    await to('/courses/algebra/seq/2#item=13');
    expect(getDraft(draftKey(23, 13))).toEqual({ 101: [1] });
    expect(inputs().map((i) => [i.disabled, i.checked])).toEqual([[false, true], [false, false]]);
  });
});

describe('a past mini-project', () => {
  const AT = `${RUN}/blocks/b-1/mini-project`;
  const detail = {
    ...mini, run_id: 22, assignment_html: '<p>Write it</p>', group, can_submit: false, can_submit_reason_if_not: null, latest_status: 'accepted',
    submission_history: [{
      submission_id: 63, submission_number: 1, submitted_at: '2025-12-01T10:00:00Z', submitted_by_full_name: 'Student', submitter_is_me: true,
      submitted_by_photo: null, filename: 'report.pdf', file_size: 10, is_late: false, is_resubmission: false,
      evaluation: { eval_id: 47, result: 'accepted', score: 80, feedback_text: 'Good', has_feedback_file: true, evaluated_at: '2025-12-05T10:00:00Z', evaluated_by_full_name: 'T', evaluated_by_photo: null },
    }],
  };
  const URL = '/api/courses/algebra/blocks/b-1/mini-project';

  it('shows the assignment, the group, the hand-ins and evaluations, and no form', async () => {
    answers[URL] = detail;
    await open(AT);
    expect(asked(URL)).toEqual([`${URL}?past_run=22`]);
    for (const words of ['Write it', 'Student (you)', 'report.pdf', 'Good', '80/100']) expect(text()).toContain(words);
    const links = [...page().querySelectorAll('a')].map((a) => a.getAttribute('href'));
    for (const href of [RUN, '/api/submissions/63/file', '/api/evaluations/47/feedback-file']) expect(links).toContain(href);
    expect(page().querySelector('input[type=file], .submit-block')).toBeNull();
    expect(text()).not.toMatch(/Deadline|Overdue|Submit/);
  });

  it('promises no group to somebody who was in none', async () => {
    answers[URL] = { ...detail, group: null, submission_history: [], latest_status: 'pending_group_assignment' };
    await open(AT);
    expect(text()).toContain('You were not in a group.');
    expect(text()).not.toContain("you'll be able to submit");
  });

  it('asks for no contact with the teacher about a disabled group', async () => {
    answers[URL] = { ...detail, group: { ...group, is_disabled: true } };
    await open(AT);
    expect(text()).not.toContain('contact your teacher');
  });
});

describe('between the past and the current course', () => {
  const covered = () => page().querySelectorAll('.strip button.covered').length;

  it('Back and Forward show each with its own marks', async () => {
    await open('/courses/algebra/seq/2#item=11');
    const now = covered();
    expect(currentCourse.value?.runId).toBe(23);
    await to(`${RUN}/seq/2#item=11`);
    expect(currentCourse.value?.runId).toBe(22);
    const then = covered();
    expect(then).toBe(now + 1);
    for (const [move, run, marks] of [['back', 23, now], ['forward', 22, then], ['back', 23, now]] as const) {
      history[move]();
      await until(() => currentCourse.value?.runId === run && page().querySelector('article') !== null);
      expect(covered()).toBe(marks);
      expect(page().querySelector('.past-notice') === null).toBe(run === 23);
    }
  });

  it('an address with a slash at the end leads there too', async () => {
    answers['/api/courses/algebra/my-version'] = { course_slug: 'algebra', course_id: 1, version_id: 5, is_active: false, run_id: 22, past: { kind: 'run', id: 22 } };
    await open('/courses/algebra/');
    expect(here()).toBe(RUN);
  });

  it('the normal address of a course the student has left opens its past page, and its drafts go', async () => {
    await open('/courses/algebra/seq/2#item=13');
    setDraft(draftKey(23, 13), { 101: [1] });
    await to('/courses');
    answers['/api/courses/algebra/my-version'] = { course_slug: 'algebra', course_id: 1, version_id: 5, is_active: false, run_id: 22, past: { kind: 'run', id: 22 } };
    await to('/courses/algebra');
    await settle();
    expect(here()).toBe(RUN);
    expect(page().querySelector('.past-notice')).not.toBeNull();
    expect(page().querySelector('h1')!.textContent).toBe('Algebra');
    expect(getDraft(draftKey(23, 13))).toBeUndefined();
    expect(toasts.list).toEqual([]);
  });

  it('keeps nothing of the old run: no course if the past page fails, no "moved" when the student joins again', async () => {
    await open('/courses/algebra');
    await to('/courses');
    answers['/api/courses/algebra/my-version'] = { course_slug: 'algebra', course_id: 1, version_id: 5, is_active: false, run_id: 22, past: { kind: 'run', id: 22 } };
    answers[`/api${RUN}`] = 500;
    await to('/courses/algebra');
    expect(here()).toBe(RUN);
    expect(currentCourse.value).toBeNull();
    answers['/api/courses/algebra/my-version'] = { course_slug: 'algebra', course_id: 1, version_id: 5, is_active: true, run_id: 24, past: null };
    answers['/api/versions/5/state'] = { version_id: 5, run_id: 24, items: {} };
    await to('/courses/algebra');
    expect(currentCourse.value?.runId).toBe(24);
    expect(toasts.list).toEqual([]);
  });

  it('leads nobody away who has gone elsewhere meanwhile', async () => {
    let answer: (r: Response) => void = () => {};
    const real = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((u, i) => (String(u).endsWith('/my-version') ? new Promise<Response>((r) => { answer = r; }) : real(u, i)));
    await open('/courses/algebra');
    await to('/courses');
    answer(new Response(JSON.stringify({ course_id: 1, version_id: 5, is_active: false, run_id: 22, past: { kind: 'run', id: 22 } }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await settle();
    await settle();
    expect(here()).toBe('/courses');
  });
});
