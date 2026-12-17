import { describe, it, expect, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import { STALE_REMOVE } from '../lib/dnd/boardSave';
import { QuizServer, q, board, mkVersion, renderQuiz, cleanup, settle, cards, topPanel, panel, byName, typeInto, text, applyBoardWrite, OUT_OF_DATE, toastTexts } from './support/quizHarness.svelte';
import type { AuthorBoard } from '../lib/dnd/authoring';
import { versionPermissions } from '../lib/versionPermissions';
import { WAIT_TITLE } from '../lib/quizEdits.svelte';
import inlineConfirmSource from '../components/ui/InlineConfirm.svelte?raw';

afterEach(cleanup);

const Z1 = 'zaaaaaaa1';
const ZONE = { key: Z1, label: '', description: '', x: 1000, y: 1000, w: 2000, h: 2000 };
const FOX = { key: 'iaaaaaaa1', text: 'Fox', text_html: '<p>Fox</p>', zones: [Z1], right: '', right_html: '', wrong: '', wrong_html: '' };
const server = (over: Partial<AuthorBoard> = {}, files: string[] = []) => {
  const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null, zones: [ZONE], items: [FOX], ...over }) })]);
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
const changeBtn = () => card().querySelector<HTMLButtonElement>('button.board-change')!;
const PIC = { file: 'map.png', description: '' };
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
    await click(byName(card(), 'Choose picture for question 1'));
    expect(pictures().map((p) => p.value)).toEqual(['map.png', 'Photo.JPG']);
    expect(pictures().some((p) => p.checked)).toBe(false);
  });

  it('picking a picture and a description saves the background', async () => {
    const s = server({}, ['map.png', 'Photo.JPG']);
    await renderQuiz(s);
    expect(card().querySelector('.board-pic-line')).toBeNull();
    await click(byName(card(), 'Choose picture for question 1'));
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    await click(pictures()[0]);
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), '  A map ');
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{ part: 'background', before: null, value: { file: 'map.png', description: 'A map' } }]);
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-pic-line'))).toBe('map.png · Change picture…');
    expect(document.activeElement).toBe(byName(card(), 'Change picture of question 1'));
  });

  it('the current picture is checked and its description loaded', async () => {
    const s = server({ background: { file: 'Photo.JPG', description: 'A photo' } }, ['map.png', 'Photo.JPG']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['Photo.JPG']);
    expect(field<HTMLTextAreaElement>('textarea[name="description"]').value).toBe('A photo');
  });

  it('an uploaded picture is selected', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose picture for question 1'));
    await upload('made-up.gif');
    expect(s.writes().filter((c) => c.path === '/api/versions/1/assets')).toHaveLength(1);
    expect(pictures().map((p) => p.value)).toEqual(['map.png', 'made-up.gif']);
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['made-up.gif']);
  });

  it('a file that is not a picture is not uploaded', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose picture for question 1'));
    await upload('notes.pdf');
    expect(s.writes()).toHaveLength(0);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('Choose a png, jpg, jpeg or gif picture.');
  });

  it('an upload error shows in the dialog', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose picture for question 1'));
    s.failNext('POST', /\/assets$/, 413, 'The file is too large.');
    await upload('big.png');
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The file is too large.');
    expect(pictures().map((p) => p.value)).toEqual(['map.png']);
  });

  it('an unreadable picture keeps the dialog open with the reason', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Choose picture for question 1'));
    await click(pictures()[0]);
    s.failNext('PATCH', /\/board$/, 422, 'This picture cannot be read.');
    await save();
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('This picture cannot be read.');
    expect(card().querySelector('.board-pic-line')).toBeNull();
  });

  it('remove picture asks first and is missing in a published block', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(byName(topPanel(), 'Remove picture'));
    expect(text(topPanel())).toContain('Remove the picture map.png? Its 1 zone is removed too, and the items lose their zones.');
    expect(boardWrites(s)).toHaveLength(0);
    await click(byName(topPanel(), 'Remove'));
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'background', before: { file: 'map.png', description: '' }, value: null,
      zones: [ZONE], items: [{ key: FOX.key, zones: [Z1] }],
    }]);
    expect(dialogOpen()).toBe(false);
    expect(card().querySelector('.board-pic-line')).toBeNull();
    cleanup();

    const p = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(p, { version: { state: 'published' } });
    await click(byName(card(), 'Change picture of question 1'));
    expect(byName(topPanel(), 'Remove picture')).toBeUndefined();
  });

  it('after a background save the card tries the picture again', async () => {
    const s = server({ background: { file: 'map.png', description: 'A map' } }, ['map.png']);
    await renderQuiz(s);
    card().querySelector('.board-pic img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(card().querySelector('.board-pic img')).toBeNull();
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'A new map');
    await save();
    expect(card().querySelector('.board-pic img')).not.toBeNull();
  });

  it('focus starts on the current picture once the list is loaded', async () => {
    const s = server({ background: { file: 'Photo.JPG', description: '' } }, ['map.png', 'Photo.JPG']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    expect(document.activeElement).toBe(pictures()[1]);
  });

  it('Cancel on the remove question keeps the picture and goes back to Remove picture', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(byName(topPanel(), 'Remove picture'));
    await click(byName(topPanel().querySelector('footer.modal-foot')!, 'Cancel'));
    expect(boardWrites(s)).toHaveLength(0);
    expect(document.activeElement).toBe(byName(topPanel(), 'Remove picture'));
  });

  it('a block published while the remove question is open sends nothing; focus stays in the dialog', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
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

  it('a description changed elsewhere shows the stored one; the next Save sends the latest as before', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'Mine');
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('This board changed meanwhile, maybe by your own earlier Save.');
    expect(field<HTMLTextAreaElement>('textarea[name="description"]').value).toBe('Theirs');
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'Mine again');
    await save();
    expect(boardWrites(s).map((c) => c.body)[1]).toEqual({
      part: 'background', before: { file: 'map.png', description: 'Theirs' }, value: { file: 'map.png', description: 'Mine again' },
    });
    expect(dialogOpen()).toBe(false);
  });
});

describe('BoardSettings: the background dialog after changed elsewhere', () => {
  const desc = () => field<HTMLTextAreaElement>('textarea[name="description"]');
  const checked = () => pictures().filter((p) => p.checked).map((p) => p.value);
  const alert = () => text(topPanel().querySelector('[role="alert"]'));

  it('a picture changed elsewhere shows the stored one; the own description stays', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'Mine');
    s.questions[0]!.board!.background = { file: 'sky.png', description: 'Old' };
    await save();
    expect([alert(), checked(), desc().value]).toEqual([expect.stringContaining('meanwhile'), ['sky.png'], 'Mine']);
  });

  it('a description changed elsewhere shows the stored one; the own picture choice stays', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect([checked(), desc().value]).toEqual([['sky.png'], 'Theirs']);
  });

  it('a description sent in a lost Save shows as stored; the typing after it goes', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'Mine');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Mine' };
    lost.fail(500, 'Boom');
    await settle();
    typeInto(desc(), 'Mine two');
    await save();
    expect([alert(), desc().value]).toEqual([expect.stringContaining('This board changed meanwhile'), 'Mine']);
  });
});

describe('BoardSettings: the background dialog after changed elsewhere, more', () => {
  const desc = () => field<HTMLTextAreaElement>('textarea[name="description"]');
  const checked = () => pictures().filter((p) => p.checked).map((p) => p.value);
  const alert = () => text(topPanel().querySelector('[role="alert"]'));

  it('an own lost Save plus a picture changed elsewhere: both show as stored', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'Mine');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.background = { file: 'sky.png', description: 'Mine' };
    lost.fail(500, 'Boom');
    await settle();
    typeInto(desc(), 'Mine two');
    await save();
    expect([alert(), checked(), desc().value]).toEqual([expect.stringContaining('This board changed meanwhile'), ['sky.png'], 'Mine']);
  });

  it('a picture uploaded and chosen elsewhere is in the list and chosen', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'Mine');
    s.assets = [...s.assets, { id: 600, filename: 'new.png' }];
    s.questions[0]!.board!.background = { file: 'new.png', description: 'Old' };
    await save();
    expect([checked(), desc().value]).toEqual([['new.png'], 'Mine']);
    expect(text(topPanel())).not.toContain('is not among the course files');
  });
});

describe('BoardSettings: the background dialog and lost answers', () => {
  const desc = () => field<HTMLTextAreaElement>('textarea[name="description"]');
  const checked = () => pictures().filter((p) => p.checked).map((p) => p.value);
  const alert = () => text(topPanel().querySelector('[role="alert"]'));
  const confirmRemove = async () => { await click(byName(topPanel(), 'Remove picture')); await click(byName(topPanel(), 'Remove')); };

  it('a refused removal says to remove the picture again', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await confirmRemove();
    expect([alert(), checked(), desc().value]).toEqual([STALE_REMOVE, ['map.png'], 'Theirs']);
  });

  it('the window closing while a refused removal reloads says it was not removed', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    s.failNext('PATCH', /\/board$/, 409, 'Someone else changed this meanwhile.');
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    await confirmRemove();
    r.closeModal();
    read.release();
    await settle(); await settle();
    expect(toastTexts()).toEqual(['Not removed: this board changed meanwhile.']);
  });

  it('a chosen picture deleted elsewhere gives way after a description-only change', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.assets = s.assets.filter((a) => a.filename !== 'sky.png');
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect([checked(), pictures().map((p) => p.value), desc().value]).toEqual([['map.png'], ['map.png'], 'Theirs']);
  });

  it('an own lost Save partly undone elsewhere: the undone description shows as stored', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(pick());
    await click(pictures()[0]);
    typeInto(desc(), 'A map');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.background = { file: 'map.png', description: 'A map' };
    lost.fail(500, 'Boom');
    await settle();
    s.questions[0]!.board!.background = { file: 'map.png', description: '' };
    await save();
    expect([alert(), checked(), desc().value]).toEqual([expect.stringContaining('This board changed meanwhile'), ['map.png'], '']);
  });

  it('a lost removal shows no picture after the reload; the choice after it goes', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    const lost = s.hold('PATCH', /\/board$/);
    await confirmRemove();
    s.questions[0]!.board!.background = null;
    s.questions[0]!.board!.zones = [];
    s.questions[0]!.board!.items = [{ ...FOX, zones: [] }];
    lost.fail(500, 'Boom');
    await settle();
    await click(pictures().find((p) => p.value === 'sky.png'));
    typeInto(desc(), 'New sky');
    await save();
    expect([alert(), checked(), desc().value]).toEqual([expect.stringContaining('This board changed meanwhile'), [], '']);
  });

  it('a refused removal after an own lost Save shows the stored picture and description', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'New');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.background = { file: 'map.png', description: 'New' };
    lost.fail(500, 'Boom');
    await settle();
    await confirmRemove();
    expect([alert(), desc().value]).toEqual([STALE_REMOVE, 'New']);
  });

  it('two failed Saves: the picture and description they tried show as stored', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'Mine');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Mine' };
    lost.fail(500, 'Boom');
    await settle();
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await save();
    await save();
    expect([alert(), checked(), desc().value]).toEqual([expect.stringContaining('This board changed meanwhile'), ['map.png'], 'Mine']);
  });

  it('a failed removal, then a description cleared elsewhere: the stored picture and description show', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await confirmRemove();
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.questions[0]!.board!.background = { file: 'map.png', description: '' };
    await save();
    expect([checked(), desc().value]).toEqual([['map.png'], '']);
  });

  it('a chosen picture deleted elsewhere gives way to the stored one when the list is read again', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.assets = [{ id: 700, filename: 'map.png' }];
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect([checked(), desc().value]).toEqual([['map.png'], 'Theirs']);
  });

  it('a chosen picture gives way to the stored one when the file list cannot be read again', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    s.failNext('GET', /\/assets$/, 500, 'down');
    await save();
    expect(checked()).toEqual([]);
    expect([...topPanel().querySelectorAll('.bd-err')].map((e) => text(e))).toContain('down');
    typeInto(desc(), 'Mine');
    await save();
    expect((boardWrites(s).at(-1)!.body as { value: { file: string } | null }).value).toEqual({ file: 'map.png', description: 'Mine' });
  });

  it('a picture uploaded here stays chosen when the file list cannot be read again', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, []);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await upload('sky.png');
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    s.failNext('GET', /\/assets$/, 500, 'down');
    await save();
    expect(checked()).toEqual(['sky.png']);
    expect([...topPanel().querySelectorAll('.bd-err')].map((e) => text(e))).toContain('down');
  });

  it('Save waits while the list is read again for a chosen picture it cannot show', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    const list = s.hold('GET', /\/assets$/);
    await save();
    const btn = () => [...foot().querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Save')!;
    expect([btn().disabled, btn().title]).toEqual([true, 'Wait for the pictures to load']);
    list.release();
    await settle();
    expect([checked(), btn().disabled]).toEqual([['sky.png'], false]);
  });

  it('a failed list read does not bring back an own upload a later read found deleted', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'plan.png', 'other.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await upload('tmp.png');
    s.assets = s.assets.filter((a) => a.filename !== 'tmp.png');
    s.questions[0]!.board!.background = { file: 'plan.png', description: 'Old' };
    await save();
    expect(pictures().map((p) => p.value)).not.toContain('tmp.png');
    typeInto(desc(), 'Mine');
    s.questions[0]!.board!.background = { file: 'other.png', description: 'Old' };
    s.failNext('GET', /\/assets$/, 500, 'down');
    await save();
    expect(pictures().map((p) => p.value)).not.toContain('tmp.png');
  });

  it('a list read that ends during an upload leaves the upload to choose the new picture', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.assets = [{ id: 700, filename: 'map.png' }];
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    const list = s.hold('GET', /\/assets$/);
    await save();
    const sent = s.hold('POST', /\/assets$/);
    await upload('new.png');
    list.release();
    await settle();
    sent.release();
    await settle();
    expect(checked()).toEqual(['new.png']);
  });

  it('an upload that fails while the list loads keeps the chosen picture', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['sky.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    const list = s.hold('GET', /\/assets$/);
    await save();
    s.failNext('POST', /\/assets$/, 500, 'Boom');
    await upload('new.png');
    list.release();
    await settle();
    expect(checked()).toEqual(['sky.png']);
  });

  it('a failed list read after a second upload still lists both own uploads', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'plan.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await upload('one.png');
    s.questions[0]!.board!.background = { file: 'plan.png', description: 'Old' };
    const list = s.hold('GET', /\/assets$/);
    await save();
    await upload('two.png');
    list.fail(500, 'down');
    await settle();
    expect(pictures().map((p) => p.value)).toEqual(expect.arrayContaining(['one.png', 'two.png']));
  });

  it('a missing picture uploaded again elsewhere is listed and chosen', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, []);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    expect(text(topPanel())).toContain('is not among the course files');
    typeInto(desc(), 'Mine');
    s.assets = [{ id: 700, filename: 'map.png' }];
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect([checked(), desc().value]).toEqual([['map.png'], 'Theirs']);
    expect(text(topPanel())).not.toContain('is not among the course files');
  });

  it('a missing picture uploaded again elsewhere while the first list is loading is listed and chosen', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, []);
    await renderQuiz(s);
    const first = s.hold('GET', /\/assets$/);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(desc(), 'Mine');
    s.assets = [{ id: 700, filename: 'map.png' }];
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    // The first read answers as from before the upload.
    s.assets = [];
    first.release();
    await settle();
    expect([checked(), desc().value]).toEqual([['map.png'], 'Theirs']);
    expect(text(topPanel())).not.toContain('is not among the course files');
  });

  it('a re-upload of the missing picture is no unsaved work after a reload that keeps the picture', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, []);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await upload('map.png');
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect([checked(), desc().value]).toEqual([['map.png'], 'Theirs']);
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('a re-upload of the missing picture is no unsaved work once the picture is removed elsewhere', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, []);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    await upload('map.png');
    s.questions[0]!.board!.background = null;
    await save();
    expect(checked()).toEqual([]);
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });
});

describe('BoardSettings: the picture button in the empty box', () => {
  it('no picture: the box offers Choose picture…, which opens the background dialog', async () => {
    await renderQuiz(server({}, ['map.png']));
    const b = pick()!;
    expect(b.getAttribute('aria-label')).toBe('Choose picture for question 1');
    expect(b.closest('[role="region"], .board-fallback')).toBeNull();
    expect(text(box().querySelector('.board-empty-pic'))).toBe('No picture yet Choose picture…');
    await click(b);
    expect(pictures().map((p) => p.value)).toEqual(['map.png']);
  });

  it('an extreme flat frame: the empty box is at most 3:1, a picture box keeps the frame', async () => {
    const s = server({ frame: { width: 10000, height: 10 } }, ['map.png']);
    await renderQuiz(s);
    expect(box().style.aspectRatio).toBe('3 / 1');
    await click(pick());
    await click(pictures()[0]);
    await save();
    expect(box().style.aspectRatio).toBe('10000 / 10');
  });

  it('a read-only version: the no-picture box at an extreme frame is clamped too', async () => {
    await renderQuiz(server({ frame: { width: 10000, height: 10 } }), { version: { state: 'archived' } });
    expect([pick(), box().style.aspectRatio, text(box().querySelector('.board-fallback'))]).toEqual([undefined, '3 / 1', 'No picture yet']);
  });

  it('an extreme tall frame: the empty box is at least 1:2; a usual frame is kept', async () => {
    await renderQuiz(server({ frame: { width: 10, height: 10000 } }));
    // The card's column is sized from the same shape: 1:2 at 320 px tall is 160 px wide.
    expect([box().style.aspectRatio, box().parentElement!.style.maxWidth]).toEqual(['1 / 2', '160px']);
    cleanup();
    await renderQuiz(server({ frame: { width: 1600, height: 900 } }));
    expect(box().style.aspectRatio).toBe('1600 / 900');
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
    expect(document.activeElement).toBe(byName(card(), 'Change picture of question 1'));
  });

  it('Cancel after a picture arrived from elsewhere puts focus on Change', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await click(pick());
    await click(pictures()[0]);
    s.questions[0]!.board!.background = { file: 'map.png', description: 'Theirs' };
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('This board changed meanwhile, maybe by your own earlier Save.');
    expect(pick()).toBeUndefined();
    // The dialog now shows what is stored: nothing to discard.
    expect(field<HTMLTextAreaElement>('textarea[name="description"]').value).toBe('Theirs');
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Change picture of question 1'));
  });

  it('a save from Change moves focus back to Change', async () => {
    await renderQuiz(server({ background: PIC }, ['map.png', 'plan.png']));
    await click(changeBtn());
    await click(pictures()[1]);
    await save();
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-pic-line'))).toBe('plan.png · Change picture…');
    expect(document.activeElement).toBe(changeBtn());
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

  it('a picture removed elsewhere clears a description typed over an empty one', async () => {
    const s = server({ background: { file: 'map.png', description: '' } }, ['map.png']);
    await renderQuiz(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'Foo');
    s.questions[0]!.board!.background = null;
    await save();
    expect([pictures().filter((p) => p.checked).length, field<HTMLTextAreaElement>('textarea[name="description"]').value]).toEqual([0, '']);
  });

  it('after "removed elsewhere" on Remove, an earlier failed Save no longer resets the description typed since', async () => {
    const s = server({ background: { file: 'map.png', description: 'Old' } }, ['map.png', 'sky.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Change picture of question 1'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'Mine');
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await save();
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    await click(byName(foot(), 'Remove picture'));
    await click(pictures().find((p) => p.value === 'sky.png'));
    typeInto(field<HTMLTextAreaElement>('textarea[name="description"]'), 'Fresh');
    // Elsewhere a picture comes back, with no description.
    s.questions[0]!.board!.background = { file: 'map.png', description: '' };
    await save();
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['map.png']);
    expect(field<HTMLTextAreaElement>('textarea[name="description"]').value).toBe('Fresh');
  });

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
    expect(document.activeElement).toBe(byName(card(), 'Change picture of question 1'));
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
    expect(document.activeElement).toBe(byName(card(), 'Change picture of question 1'));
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

  it('Change opens the dialog and gets focus back', async () => {
    await renderQuiz(server({ background: PIC }, ['map.png']));
    await click(changeBtn());
    expect(dialogOpen()).toBe(true);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(changeBtn());
  });

  it('a picture set, or set but failing, shows no button', async () => {
    await renderQuiz(server({ background: { file: 'map.png', description: '' } }, ['map.png']));
    expect(pick()).toBeUndefined();
    box().querySelector<HTMLImageElement>('img')!.dispatchEvent(new Event('error'));
    await settle();
    expect(pick()).toBeUndefined();
    expect(text(box().querySelector('.board-fallback'))).toBe('The picture map.png cannot be shown');
  });

  it('the box button and Change are disabled and titled while the card saves', async () => {
    for (const [over, el] of [[{}, () => pick()!], [{ background: PIC }, changeBtn]] as const) {
      const s = server(over, ['map.png']);
      const gate = s.hold('PATCH', /\/board$/);
      await renderQuiz(s);
      expect(el().disabled).toBe(false);
      await click(byName(card(), 'Edit item "Fox"'));
      typeInto(field('input[name="text"], textarea[name="text"]'), 'Fox two');
      byName(topPanel(), 'Save')!.click();
      await settle();
      expect([el().disabled, el().title]).toEqual([true, WAIT_TITLE]);
      gate.release();
      await settle();
      expect(el().disabled).toBe(false);
      cleanup();
    }
  });
});

describe('BoardSettings: removing the picture', () => {
  const Z2 = 'zaaaaaaa2';
  const ZONE2 = { ...ZONE, key: Z2, x: 5000 };
  const ask = () => text(topPanel().querySelector('footer.modal-foot'));
  const removeBtn = () => byName(topPanel(), 'Remove picture');

  // A failed Add question, then its question-list refresh held until release().
  async function lateRefresh(s: QuizServer) {
    s.failNext('POST', /^\/api\/items\/7\/questions$/, 500, 'Boom');
    const refresh = s.hold('GET', /^\/api\/items\/7\/questions$/);
    await click(byName(panel(), 'Add question'));
    typeInto(topPanel().querySelector<HTMLTextAreaElement>('textarea')!, 'Pick one');
    await click([...foot().querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Add question'));
    await click(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    return refresh;
  }

  it('the dialog is titled Picture', async () => {
    await renderQuiz(server({ background: PIC }, ['map.png']));
    await click(changeBtn());
    expect(text(topPanel().querySelector('h2'))).toBe('Picture · question 1');
  });

  it('the question counts the zones that go', async () => {
    for (const [zones, said] of [
      [[ZONE, ZONE2], 'Remove the picture map.png? Its 2 zones are removed too, and the items lose their zones.'],
      [[ZONE], 'Remove the picture map.png? Its 1 zone is removed too, and the items lose their zones.'],
      [[], 'Remove the picture map.png?'],
    ] as const) {
      await renderQuiz(server({ background: PIC, zones: [...zones], items: zones.length ? [FOX] : [] }, ['map.png']));
      await click(changeBtn());
      await click(removeBtn());
      expect(ask()).toContain(said);
      if (zones.length === 0) expect(ask()).not.toContain('Its');
      cleanup();
    }
  });

  it('a long file name shows whole in the question, and may break', async () => {
    const name = `${'a'.repeat(56)}.png`;
    await renderQuiz(server({ background: { file: name, description: '' } }, [name]));
    await click(changeBtn());
    await click(removeBtn());
    expect(ask()).toContain(`Remove the picture ${name}?`);
    expect(text(topPanel().querySelector('footer.modal-foot .warning'))).toContain(name);
    expect(inlineConfirmSource).toMatch(/\.warning \{[^}]*overflow-wrap: anywhere;/);
  });

  it('a confirmed removal leaves no zones, every item a decoy, the box at 4:3 and focus on Choose picture', async () => {
    const s = server({ background: PIC, frame: { width: 300, height: 600 } }, ['map.png']);
    await renderQuiz(s);
    await click(changeBtn());
    await click(removeBtn());
    await click(byName(topPanel(), 'Remove'));
    expect(dialogOpen()).toBe(false);
    expect(card().querySelector('.board-zones')).toBeNull();
    expect([...card().querySelectorAll('.board-items li')].map((li) => text(li))).toEqual(['Fox → decoy']);
    expect(box().getAttribute('style')).toContain('aspect-ratio: 800 / 600');
    expect(s.questions[0]!.board!.frame).toEqual({ width: 800, height: 600 });
    expect(document.activeElement).toBe(pick());
  });

  it('one snapshot: a refresh while the question asks changes neither the question nor the request', async () => {
    const s = server({ background: PIC, zones: [ZONE, ZONE2] }, ['map.png', 'plan.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    await click(removeBtn());
    expect(ask()).toContain('Remove the picture map.png? Its 2 zones');
    const ZONE3 = { ...ZONE, key: 'zaaaaaaa3', y: 5000 };
    s.questions[0]!.board!.background = { file: 'plan.png', description: '' };
    s.questions[0]!.board!.zones = [ZONE, ZONE2, ZONE3];
    refresh.release();
    await settle();
    expect(text(card().querySelector('.board-pic-line'))).toBe('plan.png · Change picture…');
    expect(ask()).toContain('Remove the picture map.png? Its 2 zones');
    await click(byName(topPanel(), 'Remove'));
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'background', before: PIC, value: null, zones: [ZONE, ZONE2], items: [{ key: FOX.key, zones: [Z1] }],
    }]);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe(STALE_REMOVE);
    expect(s.questions[0]!.board!.background!.file).toBe('plan.png');
  });

  it('a picture replaced before Remove is pressed: the question and the request name the new one', async () => {
    const s = server({ background: PIC }, ['map.png', 'plan.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['map.png']);
    const PLAN = { file: 'plan.png', description: '' };
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    // The dialog's own choice stays; the question and the request follow the board.
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['map.png']);
    await click(removeBtn());
    expect(ask()).toContain('Remove the picture plan.png? Its 1 zone');
    await click(byName(topPanel(), 'Remove'));
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'background', before: PLAN, value: null, zones: [ZONE], items: [{ key: FOX.key, zones: [Z1] }],
    }]);
    expect(dialogOpen()).toBe(false);
  });

  it('a picture already removed elsewhere: Remove asks nothing, goes, and focus moves to the first field', async () => {
    // map.png is no course file yet, so the upload marks it uploaded again.
    const s = server({ background: PIC }, []);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    await upload('map.png');
    expect(byName(topPanel(), 'Save')!.disabled).toBe(false);
    s.questions[0]!.board!.background = null;
    s.questions[0]!.board!.zones = [];
    s.questions[0]!.board!.items = [{ ...FOX, zones: [] }];
    refresh.release();
    await settle();
    removeBtn()!.focus();
    await click(removeBtn());
    expect(ask()).not.toContain('Remove the picture');
    expect(boardWrites(s)).toHaveLength(0);
    expect(removeBtn()).toBeUndefined();
    expect(dialogOpen()).toBe(true);
    expect(document.activeElement).toBe(pictures()[0]);
    expect(pictures().some((p) => p.checked)).toBe(false);
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    // Nothing is left unsaved: "uploaded again" went with the picture.
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('already removed after a failed upload: Remove clears the upload error too', async () => {
    const s = server({ background: PIC }, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    s.failNext('POST', /\/assets$/, 413, 'The file is too large.');
    await upload('big.png');
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('The file is too large.');
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    await click(removeBtn());
    expect(dialogOpen()).toBe(true);
    expect(topPanel().querySelector('[role="alert"]')).toBeNull();
  });

  it('already removed, the checked picture second in the list: focus goes to the first picture', async () => {
    const s = server({ background: PIC }, ['plan.png', 'map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    expect(pictures().map((p) => p.checked)).toEqual([false, true]);
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    await click(removeBtn());
    expect(boardWrites(s)).toHaveLength(0);
    expect(pictures().some((p) => p.checked)).toBe(false);
    expect(document.activeElement).toBe(pictures()[0]);
  });

  it('one snapshot of the zones: a zone changed meanwhile, same picture, is refused', async () => {
    const s = server({ background: PIC, zones: [ZONE, ZONE2] }, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    await click(removeBtn());
    s.questions[0]!.board!.zones = [ZONE, { ...ZONE2, label: 'Moved' }];
    refresh.release();
    await settle();
    expect(text(card().querySelector('.board-zones'))).toContain('Moved');
    await click(byName(topPanel(), 'Remove'));
    expect((boardWrites(s)[0]!.body as { zones: unknown }).zones).toEqual([ZONE, ZONE2]);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe(STALE_REMOVE);
    expect(s.questions[0]!.board!.background).toEqual(PIC);
  });

  it('one snapshot of the items: an item zone changed meanwhile, same picture, is refused', async () => {
    const s = server({ background: PIC, zones: [ZONE, ZONE2] }, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(changeBtn());
    await click(removeBtn());
    s.questions[0]!.board!.items = [{ ...FOX, zones: [Z2] }];
    refresh.release();
    await settle();
    expect([...card().querySelectorAll('.board-items li')].map((li) => text(li))).toEqual(['Fox → 2']);
    await click(byName(topPanel(), 'Remove'));
    expect((boardWrites(s)[0]!.body as { items: unknown }).items).toEqual([{ key: FOX.key, zones: [Z1] }]);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe(STALE_REMOVE);
    expect(s.questions[0]!.board!.background).toEqual(PIC);
  });
});

describe('BoardSettings: focus when a late refresh removes the picture', () => {
  async function lateRefresh(s: QuizServer) {
    s.failNext('POST', /^\/api\/items\/7\/questions$/, 500, 'Boom');
    const refresh = s.hold('GET', /^\/api\/items\/7\/questions$/);
    await click(byName(panel(), 'Add question'));
    typeInto(topPanel().querySelector<HTMLTextAreaElement>('textarea')!, 'Pick one');
    await click([...foot().querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Add question'));
    await click(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    return refresh;
  }

  it.each(['Change picture of question 1', 'Arrange zones of question 1', 'Add zone to question 1', 'Add item to question 1'])(
    'focus on %s goes to Choose picture when the picture goes', async (name) => {
      const s = server({ background: PIC, zones: [] , items: [] }, ['map.png']);
      await renderQuiz(s);
      const refresh = await lateRefresh(s);
      byName(card(), name)!.focus();
      expect(document.activeElement).toBe(byName(card(), name));
      s.questions[0]!.board!.background = null;
      refresh.release();
      await settle();
      expect(byName(card(), name)).toBeUndefined();
      expect(document.activeElement).toBe(pick());
    });

  it('after a removed picture, a closed add dialog hands focus to Choose picture', async () => {
    const s = server({ background: PIC, zones: [], items: [] }, ['map.png']);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Add item to question 1'));
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    expect(document.querySelector('section.modal-panel .item-title')).not.toBeNull();
    await click(byName(topPanel(), 'Cancel'));
    expect(document.querySelector('section.modal-panel .item-title')).toBeNull();
    expect(document.activeElement).toBe(pick());
  });
});

describe('BoardSettings: the harness checks a removal as the server does', () => {
  const stored = () => board({ background: PIC, zones: [ZONE], items: [FOX] });
  const base = { part: 'background', before: PIC, value: null };
  const status = (w: object) => { const r = applyBoardWrite(stored(), w); return 'status' in r ? r.status : 200; };

  it('zones and items come together and never null; a zone carries its fields only', () => {
    expect(status({ ...base, zones: [ZONE], items: [{ key: FOX.key, zones: [Z1] }] })).toBe(200);
    expect(status({ ...base, zones: [ZONE] })).toBe(422);
    expect(status({ ...base, items: [{ key: FOX.key, zones: [Z1] }] })).toBe(422);
    expect(status({ ...base, zones: null, items: null })).toBe(422);
    expect(status({ ...base, zones: [{ ...ZONE, label_html: '' }], items: [{ key: FOX.key, zones: [Z1] }] })).toBe(422);
    expect(status({ ...base, zones: [ZONE], items: [{ key: FOX.key, zones: [Z1], text: 'Fox' }] })).toBe(422);
    // As the server: label and description have defaults; field order does not count.
    const { label: _l, description: _d, ...bare } = ZONE;
    expect(status({ ...base, zones: [bare], items: [{ zones: [Z1], key: FOX.key }] })).toBe(200);
  });

  it("an old page's removal without zones or items goes through when the board has no zones", () => {
    const r = applyBoardWrite(board({ background: PIC, zones: [], items: [{ ...FOX, zones: [] }] }), { ...base });
    expect('status' in r ? r.status : 200).toBe(200);
    expect('board' in r && r.board !== null ? r.board.background : 'kept').toBeNull();
  });

  it('a picture or zones write needs its own fields, and refusals read as FastAPI validation', () => {
    const r = applyBoardWrite(board({ background: null }), { part: 'background', value: null });
    expect('status' in r && r.status).toBe(422);
    expect('status' in r && Array.isArray(r.detail)).toBe(true);
    expect(status({ part: 'zones', before: null, value: [ZONE] })).toBe(422);
    expect(status({ part: 'zones', value: [ZONE] })).toBe(422);
  });

  it('a picture or zones write has its own fields only', () => {
    expect(status({ ...base, zones: [ZONE], items: [{ key: FOX.key, zones: [Z1] }], file: 'map.png' })).toBe(422);
    expect(status({ part: 'zones', before: [ZONE], value: [ZONE], file: 'map.png' })).toBe(422);
  });

  it('a zone write names its picture by file only, never null', () => {
    const zw = (picture: unknown) => ({ part: 'zones', before: [ZONE], value: [{ ...ZONE, x: 50 }], picture });
    // As _file_name: a path is refused even when nothing else changes.
    expect(status({ part: 'zones', before: [ZONE], value: [ZONE], picture: { file: '../x.png' } })).toBe(422);
    // Counted in characters, as Python: 126 emoji and .png are 130, not 256.
    expect(status({ part: 'zones', before: [ZONE], value: [ZONE], picture: { file: `${'😀'.repeat(126)}.png` } })).toBe(200);
    for (const file of [42, '', 'a\u0000.png', `${'a'.repeat(252)}.png`]) {
      expect(status({ part: 'zones', before: [ZONE], value: [ZONE], picture: { file } })).toBe(422);
    }
    expect(status({ part: 'zones', before: [ZONE], value: [ZONE], picture: { file: null } })).toBe(200);
    // As _Zone: label and description default, so a bare unchanged zone is a no-op.
    const { label: _l, description: _d, ...bare } = ZONE;
    expect(status({ part: 'zones', before: [bare], value: [bare], picture: { file: 'old.png' } })).toBe(200);
    expect(status({ part: 'zones', before: [bare], value: [{ ...ZONE, x: 50 }], picture: { file: 'map.png' } })).toBe(200);
    // As _Zone: a zone has a key of the zone pattern.
    expect(status({ part: 'zones', before: [ZONE], value: [ZONE, { ...ZONE, key: 'invalid', x: 5000 }], picture: { file: 'map.png' } })).toBe(422);
    const { key: _k, ...keyless } = { ...ZONE, x: 5000 };
    expect(status({ part: 'zones', before: [ZONE], value: [ZONE, keyless], picture: { file: 'map.png' } })).toBe(422);
    // As _Zone's texts: strings within their limits, never null.
    for (const bad of [{ label: null }, { label: 'a'.repeat(201) }, { description: 'a'.repeat(501) }, { label: 'a\u0000' }]) {
      expect(status({ part: 'zones', before: [ZONE], value: [{ ...ZONE, ...bad }], picture: { file: 'map.png' } })).toBe(422);
    }
    // As _Number: geometry is a number, never a numeric string.
    expect(status({ part: 'zones', before: [ZONE], value: [{ ...ZONE, x: '50' }], picture: { file: 'map.png' } })).toBe(422);
    // As _Zone: no other fields, even on a no-op.
    expect(status({ part: 'zones', before: [ZONE], value: [{ ...ZONE, label_html: '' }], picture: { file: 'map.png' } })).toBe(422);
    expect(status({ ...base, zones: [{ ...ZONE, x: String(ZONE.x) }], items: [{ key: FOX.key, zones: [Z1] }] })).toBe(422);
    expect(status(zw({ file: 'map.png' }))).toBe(200);
    expect(status(zw({ file: 'map.png', description: '' }))).toBe(422);
    expect(status(zw(null))).toBe(422);
    expect(status({ part: 'zones', before: [ZONE], value: [{ ...ZONE, x: 50 }] })).toBe(200);
  });

});

describe('BoardSettings: a refused removal reloads the picture dialog', () => {
  const ZONE2 = { ...ZONE, key: 'zaaaaaaa2', x: 5000 };
  const ZONE3 = { ...ZONE, key: 'zaaaaaaa3', x: 7000 };
  const STORED = { file: 'map.png', description: 'A map' };
  const removeBtn = () => byName(topPanel(), 'Remove picture');
  const ask = () => text(topPanel().querySelector('footer.modal-foot'));
  const values = () => pictures().map((p) => p.value);
  const desc = () => field<HTMLTextAreaElement>('textarea[name="description"]');
  // Remove is pressed; another tab adds zones before the confirm is sent.
  async function refusedRemoval(s: QuizServer) {
    await click(removeBtn());
    s.questions[0]!.board!.zones = [ZONE, ZONE2, ZONE3];
    await click(byName(topPanel(), 'Remove'));
  }

  it('shows the stored picture and description; a new Remove asks with Its 3 zones', async () => {
    const s = server({ background: STORED }, ['map.png', 'plan.png']);
    await renderQuiz(s);
    await click(changeBtn());
    await click(pictures().find((p) => p.value === 'plan.png'));
    typeInto(desc(), 'Draft');
    await refusedRemoval(s);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe(STALE_REMOVE);
    expect(pictures().filter((p) => p.checked).map((p) => p.value)).toEqual(['map.png']);
    expect(desc().value).toBe('A map');
    await click(removeBtn());
    expect(ask()).toContain('Remove the picture map.png? Its 3 zones are removed too');
    await click(byName(topPanel(), 'Remove'));
    expect([dialogOpen(), s.questions[0]!.board!.background, s.questions[0]!.board!.zones]).toEqual([false, null, []]);
  });

  it('"uploaded again" is reset, so Cancel closes without asking', async () => {
    const s = server({ background: PIC }, []);
    await renderQuiz(s);
    await click(changeBtn());
    await upload('map.png');
    await refusedRemoval(s);
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('the course-picture list is read again from scratch, and an earlier list error is cleared', async () => {
    const s = server({ background: PIC }, ['map.png', 'old.png']);
    s.failNext('GET', /^\/api\/versions\/1\/assets$/, 500, 'Boom');
    await renderQuiz(s);
    await click(changeBtn());
    expect(text(topPanel().querySelector('.bd-err'))).toContain('Boom');
    await upload('mine.png');
    await upload('tmp.png');
    // Elsewhere: old.png and tmp.png are deleted.
    s.assets = s.assets.filter((a) => a.filename !== 'old.png' && a.filename !== 'tmp.png');
    await refusedRemoval(s);
    expect([...topPanel().querySelectorAll('.bd-err')].map((e) => text(e))).toEqual([STALE_REMOVE]);
    expect(values()).toEqual(['map.png', 'mine.png']);
  });

  it('a picture uploaded while the fresh list loads stays', async () => {
    const s = server({ background: PIC }, ['map.png']);
    await renderQuiz(s);
    await click(changeBtn());
    const fresh = s.hold('GET', /^\/api\/versions\/1\/assets$/);
    await refusedRemoval(s);
    await upload('mine.png');
    // The list as it was read before the upload.
    fresh.fail(200, [{ id: 999, filename: 'map.png' }]);
    await settle();
    expect(values()).toEqual(['map.png', 'mine.png']);
  });

  it('the old list is gone while the fresh one loads, and the fresh one takes focus from an untouched description', async () => {
    const s = server({ background: PIC }, ['map.png', 'old.png']);
    await renderQuiz(s);
    await click(changeBtn());
    s.assets = s.assets.filter((a) => a.filename !== 'old.png');
    const fresh = s.hold('GET', /^\/api\/versions\/1\/assets$/);
    await refusedRemoval(s);
    expect([values(), document.activeElement === desc()]).toEqual([[], true]);
    fresh.release();
    await settle();
    expect(values()).toEqual(['map.png']);
    expect(document.activeElement).toBe(pictures()[0]);
  });

  it('an upload while the fresh list loads does not call the stored picture missing', async () => {
    const s = server({ background: PIC }, ['map.png']);
    await renderQuiz(s);
    await click(changeBtn());
    const fresh = s.hold('GET', /^\/api\/versions\/1\/assets$/);
    await refusedRemoval(s);
    await upload('mine.png');
    expect(text(topPanel())).not.toContain('is not among the course files');
    fresh.fail(200, [{ id: 999, filename: 'map.png' }]);
    await settle();
    expect(text(topPanel())).not.toContain('is not among the course files');
  });

  it('(guard) a stored picture not among the files is called missing once the list is read', async () => {
    const s = server({ background: PIC }, ['plan.png']);
    await renderQuiz(s);
    await click(changeBtn());
    expect(text(topPanel())).toContain('The current picture map.png is not among the course files.');
  });

  it('a failed fresh read keeps no old file', async () => {
    const s = server({ background: PIC }, ['map.png', 'old.png']);
    await renderQuiz(s);
    await click(changeBtn());
    s.failNext('GET', /^\/api\/versions\/1\/assets$/, 500, 'Boom');
    await refusedRemoval(s);
    expect(values()).toEqual([]);
    expect(text(topPanel())).toContain('Boom');
  });

  it('a slow first read answering after the fresh one cannot undo it', async () => {
    const s = server({ background: PIC }, ['map.png', 'old.png']);
    const first = s.hold('GET', /^\/api\/versions\/1\/assets$/);
    await renderQuiz(s);
    await click(changeBtn());
    s.assets = s.assets.filter((a) => a.filename !== 'old.png');
    await refusedRemoval(s);
    expect(values()).toEqual(['map.png']);
    // The first read now answers with a list the fresh one has not seen.
    s.assets = [...s.assets, { id: 900, filename: 'late.png' }];
    first.release();
    await settle();
    expect(values()).toEqual(['map.png']);
  });

  it('(guard) the old-page refusal text shows as the dialog\'s error', async () => {
    const s = server({ background: PIC }, ['map.png']);
    await renderQuiz(s);
    await click(changeBtn());
    await click(removeBtn());
    s.failNext('PATCH', /\/board$/, 409, OUT_OF_DATE);
    await click(byName(topPanel(), 'Remove'));
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain(OUT_OF_DATE);
    expect(dialogOpen()).toBe(true);
  });
});
