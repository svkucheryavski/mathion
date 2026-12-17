import { describe, it, expect, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import { QuizServer, q, board, mkVersion, renderQuiz, cleanup, settle, cards, topPanel, panel, byName, typeInto, text } from './support/quizHarness.svelte';
import type { AuthorBoard } from '../lib/dnd/authoring';
import { versionPermissions } from '../lib/versionPermissions';
import { WAIT_TITLE } from '../lib/quizEdits.svelte';

afterEach(cleanup);

const Z1 = 'zaaaaaaa1';
const ZONE = { key: Z1, label: '', description: '', x: 1000, y: 1000, w: 2000, h: 2000 };
const FOX = { key: 'iaaaaaaa1', text: 'Fox', text_html: '<p>Fox</p>', zones: [Z1], right: '', right_html: '', wrong: '', wrong_html: '' };
const server = (over: Partial<AuthorBoard> = {}, files: string[] = []) => {
  const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [ZONE], items: [FOX], ...over }) })]);
  s.assets = files.map((filename, i) => ({ id: 500 + i, filename }));
  return s;
};

const card = () => cards()[0]!;
const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
const field = <T extends HTMLElement = HTMLInputElement>(sel: string) => topPanel().querySelector<T>(sel)!;
const pictures = () => [...topPanel().querySelectorAll<HTMLInputElement>('input[name="picture"]')];
const dialogOpen = () => !!document.querySelector('section.modal-panel .board-dialog');
const click = async (el: HTMLElement | null | undefined) => { el!.click(); await settle(); };
const save = () => click(byName(topPanel(), 'Save'));
const box = () => card().querySelector<HTMLElement>('.board-pic')!;
const pick = () => [...box().querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Choose picture…');
const lineLink = () => card().querySelector<HTMLButtonElement>('button.board-bg-btn')!;
const foot = () => topPanel().querySelector<HTMLElement>('footer.modal-foot')!;

async function upload(name: string) {
  const input = field('input[name="upload"]');
  Object.defineProperty(input, 'files', { value: [new File(['x'], name)], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

describe('BoardSettings: the settings dialog', () => {
  it('settings send the three as before and value', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit board settings of question 1'));
    expect(text(topPanel())).toContain('Zone labels are always read aloud to screen-reader users, even when hidden.');
    await click(field('input[name="per_zone"][value="one"]'));
    await click(field('input[name="show_borders"]'));
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'settings',
      before: { one_per_zone: false, show_labels: true, show_borders: true },
      value: { one_per_zone: true, show_labels: true, show_borders: false },
    }]);
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-settings'))).toContain('One item per zone · labels shown · borders hidden');
    expect(document.activeElement).toBe(byName(card(), 'Edit board settings of question 1'));
  });

  it('items per zone is text only in a published block', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(s, { version: { state: 'published' } });
    await click(byName(card(), 'Edit board settings of question 1'));
    expect(topPanel().querySelector('input[name="per_zone"]')).toBeNull();
    expect(text(topPanel())).toContain('Items per zone: Any number');
    await click(field('input[name="show_labels"]'));
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'settings',
      before: { one_per_zone: false, show_labels: true, show_borders: true },
      value: { one_per_zone: false, show_labels: false, show_borders: true },
    }]);
  });

  it('an unchanged dialog closes on Save without sending', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit board settings of question 1'));
    await save();
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toHaveLength(0);
  });
});

describe('BoardSettings: the background dialog', () => {
  it('the background dialog lists pictures only', async () => {
    const s = server({}, ['map.png', 'Photo.JPG', 'notes.pdf']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose background for question 1'));
    expect(pictures().map((p) => p.value)).toEqual(['map.png', 'Photo.JPG']);
    expect(pictures().some((p) => p.checked)).toBe(false);
  });

  it('picking a picture and a description saves the background', async () => {
    const s = server({}, ['map.png', 'Photo.JPG']);
    await renderQuiz(s);
    expect(text(card().querySelector('.board-bg'))).toBe('Background: none · Choose');
    await click(byName(card(), 'Choose background for question 1'));
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    await click(pictures()[0]);
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), '  A map ');
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{ part: 'background', before: null, value: { file: 'map.png', description: 'A map' } }]);
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-bg'))).toBe('Background: map.png · Change');
    expect(document.activeElement).toBe(byName(card(), 'Change background of question 1'));
  });

  it('the current picture is checked and its description loaded', async () => {
    const s = server({ background: { file: 'Photo.JPG', description: 'A photo' } }, ['map.png', 'Photo.JPG']);
    await renderQuiz(s);
    await click(byName(card(), 'Change background of question 1'));
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['Photo.JPG']);
    expect(field<HTMLTextAreaElement>('textarea[name="description"]').value).toBe('A photo');
  });

  it('an uploaded picture is selected', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose background for question 1'));
    await upload('made-up.gif');
    expect(s.writes().filter((c) => c.path === '/api/versions/1/assets')).toHaveLength(1);
    expect(pictures().map((p) => p.value)).toEqual(['map.png', 'made-up.gif']);
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['made-up.gif']);
  });

  it('a file that is not a picture is not uploaded', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose background for question 1'));
    await upload('notes.pdf');
    expect(s.writes()).toHaveLength(0);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('Choose a png, jpg, jpeg or gif picture.');
  });

  it('an upload error shows in the dialog', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose background for question 1'));
    s.failNext('POST', /\/assets$/, 413, 'The file is too large.');
    await upload('big.png');
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The file is too large.');
    expect(pictures().map((p) => p.value)).toEqual(['map.png']);
  });

  it('an unreadable picture keeps the dialog open with the reason', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose background for question 1'));
    await click(pictures()[0]);
    s.failNext('PATCH', /\/board$/, 422, 'This picture cannot be read.');
    await save();
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('This picture cannot be read.');
    expect(text(card().querySelector('.board-bg'))).toBe('Background: none · Choose');
  });

  it('remove picture asks first and is missing in a published block', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change background of question 1'));
    await click(byName(topPanel(), 'Remove picture'));
    expect(text(topPanel())).toContain('Remove the background picture?');
    expect(boardWrites(s)).toHaveLength(0);
    await click(byName(topPanel(), 'Remove'));
    expect(boardWrites(s).map((c) => c.body)).toEqual([{ part: 'background', before: { file: 'map.png', description: '' }, value: null }]);
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-bg'))).toBe('Background: none · Choose');
    cleanup();

    const p = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(p, { version: { state: 'published' } });
    await click(byName(card(), 'Change background of question 1'));
    expect(byName(topPanel(), 'Remove picture')).toBeUndefined();
  });

  it('after a background save the card tries the picture again', async () => {
    const s = server({ background: { file: 'map.png', description: 'A map' } }, ['map.png']);
    await renderQuiz(s);
    card().querySelector('.board-pic img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(card().querySelector('.board-pic img')).toBeNull();
    await click(byName(card(), 'Change background of question 1'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'A new map');
    await save();
    expect(card().querySelector('.board-pic img')).not.toBeNull();
  });

  it('focus starts on the current picture once the list is loaded', async () => {
    const s = server({ background: { file: 'Photo.JPG', description: '' } }, ['map.png', 'Photo.JPG']);
    await renderQuiz(s);
    await click(byName(card(), 'Change background of question 1'));
    expect(document.activeElement).toBe(pictures()[1]);
  });

  it('Cancel on the remove question keeps the picture and goes back to Remove picture', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change background of question 1'));
    await click(byName(topPanel(), 'Remove picture'));
    await click(byName(topPanel().querySelector('footer.modal-foot')!, 'Cancel'));
    expect(boardWrites(s)).toHaveLength(0);
    expect(document.activeElement).toBe(byName(topPanel(), 'Remove picture'));
  });

  it('a block published while the remove question is open sends nothing; focus stays in the dialog', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Change background of question 1'));
    await click(byName(topPanel(), 'Remove picture'));
    r.props.modal.version = mkVersion({ state: 'published' });
    r.props.modal.perms = versionPermissions(r.props.modal.version);
    r.props.modal.block = { published_at: '2026-12-03T10:00:00Z' };
    await settle();
    const remove = byName(topPanel(), 'Remove');
    if (remove) await click(remove);
    expect(boardWrites(s)).toHaveLength(0);
    expect(topPanel().contains(document.activeElement)).toBe(true);
  });

  it('a background changed elsewhere reloads; the next Save sends the latest as before', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change background of question 1'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'Mine');
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('Someone else changed this board meanwhile.');
    expect(field<HTMLTextAreaElement>('textarea[name="description"]').value).toBe('Mine');
    await save();
    expect(boardWrites(s).map((c) => c.body)[1]).toEqual({
      part: 'background', before: { file: 'map.png', description: 'Theirs' }, value: { file: 'map.png', description: 'Mine' },
    });
    expect(dialogOpen()).toBe(false);
  });
});

describe('BoardSettings: the picture button in the empty box', () => {
  it('no picture: the box offers Choose picture…, which opens the background dialog', async () => {
    await renderQuiz(server({}, ['map.png']));
    const b = pick()!;
    expect(b.getAttribute('aria-label')).toBe('Choose background for question 1');
    expect(b.closest('[role="region"], .board-fallback')).toBeNull();
    expect(text(box().querySelector('.board-empty-pic'))).toBe('No background picture yet Choose picture…');
    await click(b);
    expect(pictures().map((p) => p.value)).toEqual(['map.png']);
  });

  it('Cancel from the box button gives focus back to it; a save moves focus to Change', async () => {
    await renderQuiz(server({}, ['map.png']));
    await click(pick());
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(pick());
    await click(pick());
    await click(pictures()[0]);
    await save();
    expect(dialogOpen()).toBe(false);
    expect(pick()).toBeUndefined();
    expect(document.activeElement).toBe(byName(card(), 'Change background of question 1'));
  });

  it('Cancel after a picture arrived from elsewhere puts focus on the line link', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(pick());
    await click(pictures()[0]);
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('Someone else changed this board meanwhile.');
    expect(pick()).toBeUndefined();
    await click(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Change background of question 1'));
  });

  it('a save from the line link moves focus to Change', async () => {
    await renderQuiz(server({}, ['map.png']));
    await click(lineLink());
    await click(pictures()[0]);
    await save();
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Change background of question 1'));
    expect(document.activeElement).toBe(lineLink());
  });

  // A failed Add question, then its question-list refresh held until release().
  async function lateRefresh(s: QuizServer) {
    s.failNext('POST', /^\/api\/items\/7\/questions$/, 500, 'Boom');
    const refresh = s.hold('GET', /^\/api\/items\/7\/questions$/);
    await click(byName(panel(), 'Add question'));
    typeInto(topPanel().querySelector<HTMLTextAreaElement>('textarea')!, 'Pick one');
    await click([...foot().querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Add question'));
    await click(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    expect(document.querySelector('section.modal-panel textarea')).toBeNull();
    return refresh;
  }

  it('a focused box button that a late refresh removes hands focus to Change', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    pick()!.focus();
    expect(document.activeElement).toBe(pick());
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    refresh.release();
    await settle();
    expect(pick()).toBeUndefined();
    expect(document.activeElement).toBe(byName(card(), 'Change background of question 1'));
  });

  it('leaving the window with focus on the box button still hands focus to Change', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    pick()!.focus();
    // A window switch: focusout with no target while the button keeps focus.
    pick()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    await settle();
    expect(document.activeElement).toBe(pick());
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    refresh.release();
    await settle();
    expect(pick()).toBeUndefined();
    expect(document.activeElement).toBe(byName(card(), 'Change background of question 1'));
  });

  it('focus the author moved off the box button stays where it is when the button goes', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    pick()!.focus();
    pick()!.blur();
    await settle();
    expect(document.activeElement).toBe(document.body);
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    refresh.release();
    await settle();
    expect(pick()).toBeUndefined();
    expect(document.activeElement).toBe(document.body);
  });

  it('the line link still opens the dialog and gets focus back', async () => {
    await renderQuiz(server({}, ['map.png']));
    await click(lineLink());
    expect(dialogOpen()).toBe(true);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(lineLink());
  });

  it('a picture set, or set but failing, shows no button', async () => {
    await renderQuiz(server({ background: { file: 'map.png', description: '' } }, ['map.png']));
    expect(pick()).toBeUndefined();
    box().querySelector<HTMLImageElement>('img')!.dispatchEvent(new Event('error'));
    await settle();
    expect(pick()).toBeUndefined();
    expect(text(box().querySelector('.board-fallback'))).toBe('The picture map.png cannot be shown');
  });

  it('the box button is disabled and titled exactly as the line link', async () => {
    const s = server({}, ['map.png']);
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    expect([pick()!.disabled, lineLink().disabled]).toEqual([false, false]);
    await click(byName(card(), 'Edit item "Fox"'));
    typeInto(field('input[name="text"], textarea[name="text"]'), 'Fox two');
    byName(topPanel(), 'Save')!.click();
    await settle();
    expect([pick()!.disabled, pick()!.title]).toEqual([true, WAIT_TITLE]);
    expect([lineLink().disabled, lineLink().title]).toEqual([true, WAIT_TITLE]);
    gate.release();
    await settle();
    expect([pick()!.disabled, lineLink().disabled]).toEqual([false, false]);
  });
});
