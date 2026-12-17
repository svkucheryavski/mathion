import { describe, it, expect, afterEach } from 'vitest';
import {
  QuizServer, q, board, mkVersion, renderQuiz, cleanup, settle, cards, topPanel, byName, typeInto, press, text, toastTexts, CHANGED,
} from './support/quizHarness.svelte';
import { WAIT_TITLE, FORBIDDEN_TITLE, ANSWER_FIRST } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import { navigate } from '../lib/router.svelte';
import { DISCARD_CONTINUE } from '../lib/editorReasons';
import { setUploadLimit, resetUploadLimit } from '../lib/uploadLimit.svelte';
import type { AuthorBoard } from '../lib/dnd/authoring';

afterEach(() => { cleanup(); resetUploadLimit(); });

const Z1 = 'zaaaaaaa1';
const ZONE = { key: Z1, label: '', description: '', x: 1000, y: 1000, w: 2000, h: 2000 };
const FOX = { key: 'iaaaaaaa1', text: 'Fox', text_html: '<p>Fox</p>', zones: [Z1], right: '', right_html: '', wrong: '', wrong_html: '' };
const MAP = { file: 'map.png', description: 'A map' };
const server = (over: Partial<AuthorBoard> = {}, files: string[] = []) => {
  const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null, zones: [ZONE], items: [FOX], ...over }) })]);
  s.assets = files.map((filename, i) => ({ id: 500 + i, filename }));
  return s;
};
type Rendered = Awaited<ReturnType<typeof renderQuiz>>;
const STALE = 'This board changed meanwhile, maybe by your own earlier Save. It now shows the latest; check your change and save again.';
const SETTINGS = 'Edit board settings of question 1';
const CHANGE = 'Change picture of question 1';
const CHOOSE = 'Choose picture for question 1';
const BOARD = /\/board$/;
const FILES = /\/versions\/1\/assets$/;

const card = () => cards()[0]!;
const boardWrites = (s: QuizServer) => s.writes().filter((c) => BOARD.test(c.path));
const values = (s: QuizServer) => boardWrites(s).map((c) => (c.body as { value: unknown }).value);
const field = <T extends HTMLElement = HTMLInputElement>(sel: string) => topPanel().querySelector<T>(sel)!;
const desc = () => field<HTMLTextAreaElement>('textarea[name="description"]');
const pictures = () => [...topPanel().querySelectorAll<HTMLInputElement>('input[name="picture"]')];
const picture = (name: string) => pictures().find((p) => p.value === name)!;
const picked = () => pictures().filter((p) => p.checked).map((p) => p.value);
const notes = () => [...topPanel().querySelectorAll('.board-dialog .bd-note')].map((e) => text(e));
const alerts = () => [...topPanel().querySelectorAll('.board-dialog [role="alert"]')].map((e) => text(e));
const dialogOpen = () => !!document.querySelector('section.modal-panel .board-dialog');
const foot = () => topPanel().querySelector<HTMLElement>('footer.modal-foot')!;
const inert = () => topPanel().querySelector('.modal-body')!.hasAttribute('inert');
const click = async (el: HTMLElement | null | undefined) => { el!.click(); await settle(); };
const open = (name: string) => click(byName(card(), name));
const save = () => click(byName(topPanel(), 'Save'));
const ctrlS = async (el: Element) => { press(el, 's', { ctrlKey: true }); await settle(); };
const box = (name: 'show_labels' | 'show_borders') => field(`input[name="${name}"]`);
const radio = (value: 'one' | 'any') => field(`input[name="per_zone"][value="${value}"]`);

async function upload(name: string, size = 1) {
  const input = field('input[name="upload"]');
  Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(size)], name)], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}
function publish(r: Rendered) {
  r.props.modal.version = mkVersion({ state: 'published' });
  r.props.modal.perms = versionPermissions(r.props.modal.version);
  r.props.modal.block = { published_at: '2026-12-03T10:00:00Z' };
}
function archive(r: Rendered) {
  r.props.modal.version = mkVersion({ state: 'archived' });
  r.props.modal.perms = versionPermissions(r.props.modal.version);
}

describe('BoardSettings: more of the settings dialog', () => {
  it.each([
    { one_per_zone: true, show_labels: false, show_borders: true },
    { one_per_zone: false, show_labels: true, show_borders: false },
  ])('the dialog shows the stored settings %o, with focus on the chosen radio', async (stored) => {
    const s = server(stored);
    await renderQuiz(s);
    await open(SETTINGS);
    expect(text(topPanel().querySelector('h2'))).toBe('Board settings · question 1');
    expect({ one_per_zone: radio('one').checked, show_labels: box('show_labels').checked, show_borders: box('show_borders').checked }).toEqual(stored);
    expect(radio('any').checked).toBe(!stored.one_per_zone);
    expect(document.activeElement).toBe(radio(stored.one_per_zone ? 'one' : 'any'));
    await save();
    expect([dialogOpen(), boardWrites(s).length]).toEqual([false, 0]);
  });

  it('Any number is sent as such', async () => {
    const s = server({ one_per_zone: true });
    await renderQuiz(s);
    await open(SETTINGS);
    await click(radio('any'));
    await save();
    expect(values(s)).toEqual([{ one_per_zone: false, show_labels: true, show_borders: true }]);
    expect(text(card().querySelector('.board-settings'))).toContain('Any number per zone');
  });

  it('a changed dialog asks before it closes; Cancel and × get focus back; Discard closes without a request', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    await click(byName(topPanel(), 'Cancel'));
    expect(text(foot())).toContain('Discard unsaved changes?');
    expect([byName(foot(), 'Save'), inert()]).toEqual([undefined, true]);
    await ctrlS(foot());
    expect(boardWrites(s)).toHaveLength(0);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    expect(box('show_labels').checked).toBe(false);
    await click(byName(topPanel(), 'Close'));
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Close'));
    await click(byName(topPanel(), 'Close'));
    await click(byName(foot(), 'Discard'));
    expect([dialogOpen(), boardWrites(s).length]).toEqual([false, 0]);
    expect(text(card().querySelector('.board-settings'))).toContain('labels shown');
    expect(document.activeElement).toBe(byName(card(), SETTINGS));
  });

  it('a failed save shows its message and keeps the dialog; the next Save clears it', async () => {
    const s = server();
    s.failNext('PATCH', BOARD, 422, 'made-up refusal');
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    await save();
    expect([dialogOpen(), alerts(), box('show_labels').checked]).toEqual([true, ['made-up refusal'], false]);
    const gate = s.hold('PATCH', BOARD);
    await save();
    expect(alerts()).toEqual([]);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('settings changed elsewhere: a box changed there shows the stored setting, the own choice stays', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_borders'));
    s.questions[0]!.board!.show_labels = false;
    await save();
    expect([alerts(), box('show_borders').checked, box('show_labels').checked]).toEqual([[STALE], false, false]);
    expect(text(card().querySelector('.board-settings'))).toContain('labels hidden');
    await save();
    expect(boardWrites(s).map((c) => c.body)[1]).toEqual({
      part: 'settings',
      before: { one_per_zone: false, show_labels: false, show_borders: true },
      value: { one_per_zone: false, show_labels: false, show_borders: false },
    });
    expect(dialogOpen()).toBe(false);
  });

  it('a box changed elsewhere and changed back shows the stored setting again; it is never overwritten', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_borders'));
    s.questions[0]!.board!.show_labels = false;
    await save();
    expect(box('show_labels').checked).toBe(false);
    s.questions[0]!.board!.show_labels = true;
    await save();
    expect([alerts(), box('show_labels').checked, box('show_borders').checked]).toEqual([[STALE], true, false]);
    await save();
    expect(boardWrites(s).map((c) => (c.body as { value: unknown }).value)[2]).toEqual({ one_per_zone: false, show_labels: true, show_borders: false });
  });

  it('items per zone changed elsewhere shows the stored choice', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_borders'));
    s.questions[0]!.board!.one_per_zone = true;
    await save();
    expect([alerts(), radio('one').checked, box('show_borders').checked]).toEqual([[STALE], true, false]);
  });

  it('a box sent in a lost Save shows as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_borders'));
    const lost = s.hold('PATCH', BOARD);
    await save();
    s.questions[0]!.board!.show_borders = false;
    lost.fail(500, 'Boom');
    await settle();
    await click(box('show_labels'));
    await save();
    expect([alerts(), box('show_labels').checked, box('show_borders').checked]).toEqual([[STALE], false, false]);
  });

  it('an own lost Save plus a box changed elsewhere: both show as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_borders'));
    const lost = s.hold('PATCH', BOARD);
    await save();
    s.questions[0]!.board!.show_borders = false;
    lost.fail(500, 'Boom');
    await settle();
    s.questions[0]!.board!.one_per_zone = true;
    await save();
    expect([alerts(), radio('one').checked, box('show_borders').checked]).toEqual([[STALE], true, false]);
  });

  it('an own lost Save partly undone elsewhere: the undone box shows the stored setting, never overwritten', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    await click(box('show_borders'));
    const lost = s.hold('PATCH', BOARD);
    await save();
    s.questions[0]!.board!.show_labels = false;
    s.questions[0]!.board!.show_borders = false;
    lost.fail(500, 'Boom');
    await settle();
    s.questions[0]!.board!.show_labels = true;
    await save();
    expect([alerts(), box('show_labels').checked, box('show_borders').checked]).toEqual([[STALE], true, false]);
  });

  it('two failed Saves: every box they tried shows as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    const lost = s.hold('PATCH', BOARD);
    await save();
    s.questions[0]!.board!.show_labels = false;
    lost.fail(500, 'Boom');
    await settle();
    await click(box('show_borders'));
    s.failNext('PATCH', BOARD, 500, 'Boom');
    await save();
    await save();
    expect([alerts(), box('show_labels').checked, box('show_borders').checked]).toEqual([[STALE], false, true]);
  });

  it('a lost Save, a failed one, then an undo elsewhere: every box they tried shows as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    await click(box('show_borders'));
    const lost = s.hold('PATCH', BOARD);
    await save();
    s.questions[0]!.board!.show_labels = false;
    s.questions[0]!.board!.show_borders = false;
    lost.fail(500, 'Boom');
    await settle();
    await click(box('show_labels'));
    await click(radio('one'));
    s.failNext('PATCH', BOARD, 500, 'Boom');
    await save();
    s.questions[0]!.board!.show_labels = true;
    await click(box('show_labels'));
    await save();
    expect([alerts(), radio('one').checked, box('show_labels').checked, box('show_borders').checked]).toEqual([[STALE], false, true, false]);
  });

  it('Ctrl+S saves once, also when pressed twice', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    press(box('show_labels'), 's', { ctrlKey: true });
    await ctrlS(box('show_labels'));
    expect([boardWrites(s).length, alerts()]).toEqual([1, []]);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('a save that fails after focus was lost puts focus on the chosen radio', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    byName(topPanel(), 'Save')!.click();
    await settle();
    (document.activeElement as HTMLElement).blur();
    gate.fail(422, 'made-up refusal');
    await settle();
    expect([alerts(), document.activeElement === radio('any')]).toEqual([['made-up refusal'], true]);
  });

  it('while it saves: focus leaves Cancel, the fields cannot change, and the rest of the card waits', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    byName(topPanel(), 'Cancel')!.focus();
    await ctrlS(byName(topPanel(), 'Cancel')!);
    expect(document.activeElement).toBe(radio('any'));
    expect([byName(topPanel(), 'Cancel')!.disabled, byName(topPanel(), 'Close')!.disabled]).toEqual([true, true]);
    expect([radio('one'), box('show_borders')].map((e) => e.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    radio('one').click();
    box('show_borders').click();
    await settle();
    expect([radio('one').checked, box('show_borders').checked]).toEqual([false, true]);
    const busy = foot().querySelector<HTMLButtonElement>('button[aria-busy="true"]')!;
    expect([text(busy), busy.disabled]).toEqual(['Save', false]);
    for (const name of ['Edit item "Fox"', 'Delete question 1']) {
      const b = byName(card(), name)!;
      expect([name, b.disabled, b.title]).toEqual([name, true, WAIT_TITLE]);
    }
    gate.release();
    await settle();
    expect(values(s)).toEqual([{ one_per_zone: false, show_labels: false, show_borders: true }]);
    expect(dialogOpen()).toBe(false);
  });

  it('while "Keep mine" waits, the card says to answer first; Keep mine sends the same part again', async () => {
    const s = server();
    s.refuseNext('PATCH', BOARD, 8);
    const r = await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    expect(r.anyDirty()).toBe('true');
    await save();
    expect(text(foot())).toContain(CHANGED);
    expect([byName(card(), 'Edit item "Fox"')!.title, inert(), r.anyDirty()]).toEqual([ANSWER_FIRST, true, 'true']);
    await click(byName(foot(), 'Keep mine'));
    const mine = { one_per_zone: false, show_labels: false, show_borders: true };
    expect(values(s)).toEqual([mine, mine]);
  });

  it('a save that fails after the window closed is still reported', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    const r = await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    byName(topPanel(), 'Save')!.click();
    await settle();
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });

  it('a changed settings dialog + a navigation asks in its footer; Esc brings that question back; Cancel keeps the choice', async () => {
    const s = server();
    await renderQuiz(s, { page: true });
    await open(SETTINGS);
    await click(box('show_labels'));
    const before = location.pathname;
    const nav = navigate('/settings-elsewhere');
    await settle();
    const warning = () => text(foot().querySelector('.inline-confirm .warning'));
    expect([warning(), inert()]).toEqual([DISCARD_CONTINUE, true]);
    byName(topPanel(), 'Close')!.focus();
    press(byName(topPanel(), 'Close')!, 'Escape');
    await settle();
    expect([warning(), document.activeElement === byName(foot(), 'Cancel')]).toEqual([DISCARD_CONTINUE, true]);
    await click(byName(foot(), 'Cancel'));
    await nav;
    await settle();
    expect([location.pathname, box('show_labels').checked]).toEqual([before, false]);
  });

  it('when the version is archived under it, Save is refused with its reason', async () => {
    const s = server();
    const r = await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    archive(r);
    await settle();
    const b = byName(topPanel(), 'Save')!;
    expect([b.disabled, b.title]).toEqual([true, FORBIDDEN_TITLE]);
    await ctrlS(box('show_labels'));
    expect(boardWrites(s)).toHaveLength(0);
  });
});

describe('BoardSettings: more of the background dialog', () => {
  it('jpeg is a picture; a picture extension inside a longer name is not', async () => {
    const s = server({}, ['scan.jpeg', 'map.png.txt', 'photo.jpg.zip', 'anim.GIF']);
    await renderQuiz(s);
    await open(CHOOSE);
    expect(pictures().map((p) => p.value)).toEqual(['scan.jpeg', 'anim.GIF']);
  });

  it('the dialog names itself, shows thumbnails from the course files, and its fields carry their limits', async () => {
    const s = server({ background: MAP }, ['map.png']);
    await renderQuiz(s);
    await open(CHANGE);
    expect(text(topPanel().querySelector('h2'))).toBe('Picture · question 1');
    expect(topPanel().querySelector('.bd-pic img')!.getAttribute('src')).toBe('/assets/1/map.png');
    expect(field('input[name="upload"]').getAttribute('accept')).toBe('.png,.jpg,.jpeg,.gif');
    expect(desc().maxLength).toBe(1000);
    expect(text(document.getElementById(desc().getAttribute('aria-describedby')!))).toBe('Read aloud to screen-reader users instead of the picture.');
  });

  it('the list says when it loads and when it is empty; a current picture that is gone is named', async () => {
    const s = server({ background: MAP });
    const gate = s.hold('GET', FILES);
    await renderQuiz(s);
    await open(CHANGE);
    expect(notes()).toContain('Loading pictures…');
    gate.release();
    await settle();
    expect(notes()).toContain('No pictures among the course files yet.');
    expect(notes()).toContain('The current picture map.png is not among the course files.');
    await click(byName(topPanel(), 'Cancel'));
    s.assets = [{ id: 500, filename: 'map.png' }];
    await open(CHANGE);
    expect(notes()).toEqual(['Read aloud to screen-reader users instead of the picture.']);
  });

  it('a list that cannot be loaded says so', async () => {
    const s = server({}, ['map.png']);
    s.failNext('GET', FILES, 500, 'made-up failure');
    await renderQuiz(s);
    await open(CHOOSE);
    expect([alerts(), pictures()]).toEqual([['made-up failure'], []]);
  });

  it('while a picture uploads, Save waits; afterwards Save sends the uploaded picture', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('POST', FILES);
    await renderQuiz(s);
    await open(CHANGE);
    await upload('new.gif');
    const up = byName(topPanel(), 'Upload new picture')!;
    expect(up.getAttribute('aria-busy')).toBe('true');
    const b = byName(topPanel(), 'Save')!;
    expect([b.disabled, b.title]).toEqual([true, 'Wait for the upload to finish']);
    await ctrlS(desc());
    expect(s.writes()).toHaveLength(1);
    gate.release();
    await settle();
    expect([pictures().map((p) => p.value), picked()]).toEqual([['map.png', 'new.gif'], ['new.gif']]);
    expect([up.getAttribute('aria-busy'), byName(topPanel(), 'Save')!.disabled]).toEqual([null, false]);
    await save();
    expect(values(s)).toEqual([{ file: 'new.gif', description: 'A map' }]);
    expect(text(card().querySelector('.board-pic-line'))).toBe('new.gif · Change picture…');
  });

  it('a file over the limit is not sent', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    setUploadLimit(1);
    await upload('big.png', 1024 * 1024 + 1);
    expect([alerts(), s.writes().length]).toEqual([['big.png is over the 1 MB limit.'], 0]);
  });

  it('while it saves: focus leaves Cancel, nothing in the dialog can change, and the rest of the card waits', async () => {
    const s = server({ background: MAP }, ['map.png', 'photo.jpg']);
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    byName(topPanel(), 'Cancel')!.focus();
    await ctrlS(byName(topPanel(), 'Cancel')!);
    expect(document.activeElement).toBe(picture('map.png'));
    expect(['Cancel', 'Close'].map((n) => byName(topPanel(), n)!.disabled)).toEqual([true, true]);
    expect([desc().readOnly, picture('photo.jpg').getAttribute('aria-disabled')]).toEqual([true, 'true']);
    picture('photo.jpg').click();
    await upload('new.png');
    expect([picture('photo.jpg').checked, s.writes().filter((c) => FILES.test(c.path)).length]).toEqual([false, 0]);
    const b = byName(card(), 'Delete question 1')!;
    expect([b.disabled, b.title]).toEqual([true, WAIT_TITLE]);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
    expect(values(s)).toEqual([{ file: 'map.png', description: 'Mine' }]);
  });

  it('when the list comes, focus stays on a description the author changed, and on any other control', async () => {
    const s = server({ background: MAP }, ['map.png']);
    let gate = s.hold('GET', FILES);
    await renderQuiz(s);
    await open(CHANGE);
    expect(document.activeElement).toBe(desc());
    typeInto(desc(), 'A map of the island');
    gate.release();
    await settle();
    expect(document.activeElement).toBe(desc());
    await click(byName(topPanel(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    gate = s.hold('GET', FILES);
    await open(CHANGE);
    byName(topPanel(), 'Cancel')!.focus();
    gate.release();
    await settle();
    expect(document.activeElement).toBe(byName(topPanel(), 'Cancel'));
  });

  it('Save needs a picture, and says so; a description alone is not enough', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    typeInto(desc(), 'A map');
    const b = byName(topPanel(), 'Save')!;
    expect([b.disabled, b.title, byName(topPanel(), 'Remove picture')]).toEqual([true, 'Choose a picture first', undefined]);
    await ctrlS(desc());
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('an unchanged dialog closes on Save without sending; spaces around the description are no change', async () => {
    const s = server({ background: MAP }, ['map.png']);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), ' A map  ');
    await save();
    expect([dialogOpen(), boardWrites(s).length]).toEqual([false, 0]);
    expect(document.activeElement).toBe(byName(card(), CHANGE));
  });

  it('a part saved the same elsewhere closes the dialog without a message', async () => {
    const s = server({ background: MAP }, ['map.png']);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'A new map');
    s.questions[0]!.board!.background = { file: 'map.png', description: 'A new map' };
    await save();
    expect([dialogOpen(), toastTexts()]).toEqual([false, []]);
    expect(text(card().querySelector('.board-pic-desc'))).toBe('A new map');
  });

  it('a picture deleted from the course files meanwhile: Save says so and the dialog stays', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    await click(picture('map.png'));
    s.assets = [];
    await save();
    expect([dialogOpen(), alerts()]).toEqual([true, ["There is no course file named 'map.png' in this version."]]);
  });

  it('a changed dialog asks before it closes; Cancel gets focus back; Discard closes without a request', async () => {
    const s = server({ background: MAP }, ['map.png', 'photo.jpg']);
    await renderQuiz(s);
    await open(CHANGE);
    await click(picture('photo.jpg'));
    await click(byName(topPanel(), 'Cancel'));
    expect(text(foot())).toContain('Discard unsaved changes?');
    expect([byName(foot(), 'Save'), byName(foot(), 'Remove picture'), inert()]).toEqual([undefined, undefined, true]);
    await ctrlS(foot());
    expect(boardWrites(s)).toHaveLength(0);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    await click(byName(topPanel(), 'Close'));
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Close'));
    await click(byName(topPanel(), 'Close'));
    await click(byName(foot(), 'Discard'));
    expect([dialogOpen(), boardWrites(s).length, text(card().querySelector('.board-pic-line'))]).toEqual([false, 0, 'map.png · Change picture…']);
    expect(document.activeElement).toBe(byName(card(), CHANGE));
  });

  it('Ctrl+S saves once, also when pressed twice; a second failure replaces the first message', async () => {
    const s = server({ background: MAP }, ['map.png']);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    s.failNext('PATCH', BOARD, 422, 'made-up refusal');
    await ctrlS(desc());
    expect([dialogOpen(), alerts()]).toEqual([true, ['made-up refusal']]);
    const gate = s.hold('PATCH', BOARD);
    press(desc(), 's', { ctrlKey: true });
    await ctrlS(desc());
    expect([boardWrites(s).length, alerts()]).toEqual([2, []]);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it.each(['Cancel', 'Close'])('Ctrl+S from %s moves focus to the picture before that button is disabled', async (name) => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    byName(topPanel(), name)!.focus();
    await ctrlS(byName(topPanel(), name)!);
    expect([byName(topPanel(), name)!.disabled, document.activeElement === picture('map.png')]).toEqual([true, true]);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('an upload and a Remove clear an old message while they run', async () => {
    const s = server({ background: MAP }, ['map.png']);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    s.failNext('PATCH', BOARD, 422, 'made-up refusal');
    await save();
    expect(alerts()).toEqual(['made-up refusal']);
    let gate = s.hold('POST', FILES);
    await upload('new.png');
    expect(alerts()).toEqual([]);
    gate.fail(400, 'Uploaded file is empty');
    await settle();
    expect(alerts()).toEqual(['Uploaded file is empty']);
    gate = s.hold('PATCH', BOARD);
    await click(byName(topPanel(), 'Remove picture'));
    await click(byName(foot(), 'Remove'));
    expect(alerts()).toEqual([]);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('a save that fails after the window closed is still reported', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('PATCH', BOARD);
    const r = await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    byName(topPanel(), 'Save')!.click();
    await settle();
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });

  it('a changed background dialog + a navigation asks in its footer; Esc brings that question back', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const r = await renderQuiz(s, { page: true });
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    expect(r.anyDirty()).toBe('true');
    const before = location.pathname;
    const nav = navigate('/background-elsewhere');
    await settle();
    const warning = () => text(foot().querySelector('.inline-confirm .warning'));
    expect([warning(), inert()]).toEqual([DISCARD_CONTINUE, true]);
    byName(topPanel(), 'Close')!.focus();
    press(byName(topPanel(), 'Close')!, 'Escape');
    await settle();
    expect([warning(), document.activeElement === byName(foot(), 'Cancel')]).toEqual([DISCARD_CONTINUE, true]);
    await click(byName(foot(), 'Cancel'));
    await nav;
    await settle();
    expect([location.pathname, desc().value]).toEqual([before, 'Mine']);
  });

  it('when the version is archived under it: Save is refused with its reason and focus moves to the picture', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const r = await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    byName(topPanel(), 'Save')!.focus();
    archive(r);
    await settle();
    const b = byName(topPanel(), 'Save')!;
    expect([b.disabled, b.title, byName(topPanel(), 'Remove picture')]).toEqual([true, FORBIDDEN_TITLE, undefined]);
    expect(document.activeElement).toBe(picture('map.png'));
    await ctrlS(desc());
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('a block published while the remove question is open: Remove closes the question, focus goes to Cancel', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const r = await renderQuiz(s);
    await open(CHANGE);
    await click(byName(topPanel(), 'Remove picture'));
    publish(r);
    await settle();
    await click(byName(foot(), 'Remove'));
    expect([boardWrites(s).length, text(foot())]).toEqual([0, 'Cancel Save']);
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
  });

  it('a refused Remove asks "Keep mine"; Cancel keeps the picture; a failed Remove shows its message', async () => {
    const s = server({ background: MAP }, ['map.png']);
    await renderQuiz(s);
    await open(CHANGE);
    s.refuseNext('PATCH', BOARD, 8);
    await click(byName(topPanel(), 'Remove picture'));
    await click(byName(foot(), 'Remove'));
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'background', before: MAP, value: null, zones: [ZONE], items: [{ key: FOX.key, zones: [Z1] }],
    }]);
    expect(text(foot())).toContain(CHANGED);
    expect(byName(card(), 'Edit item "Fox"')!.title).toBe(ANSWER_FIRST);
    await click(byName(foot(), 'Cancel'));
    expect([text(foot()), alerts(), dialogOpen()]).toEqual(['Remove picture Cancel Save', [], true]);
    expect(document.activeElement).toBe(picture('map.png'));
    s.failNext('PATCH', BOARD, 422, 'made-up refusal');
    await click(byName(topPanel(), 'Remove picture'));
    await click(byName(foot(), 'Remove'));
    expect([text(foot()), alerts()]).toEqual(['Remove picture Cancel Save', ['made-up refusal']]);
    expect(document.activeElement).toBe(picture('map.png'));
    expect(text(card().querySelector('.board-pic-line'))).toBe('map.png · Change picture…');
  });
});

describe('BoardSettings: the card lines', () => {
  it('with 40 items the settings and the background still open', async () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ ...FOX, key: `i${String(i).padStart(8, 'a')}` }));
    const s = server({ background: MAP, items }, ['map.png']);
    await renderQuiz(s);
    expect(byName(card(), 'Add item to question 1')!.disabled).toBe(true);
    await open(SETTINGS);
    expect(dialogOpen()).toBe(true);
    await click(byName(topPanel(), 'Cancel'));
    await open(CHANGE);
    expect(dialogOpen()).toBe(true);
  });

  it('an archived version shows no Change and no settings ✎; a blank description shows no line', async () => {
    const s = server({ background: { file: 'map.png', description: '  ' } }, ['map.png']);
    await renderQuiz(s, { version: { state: 'archived' } });
    expect(text(card().querySelector('.board-pic-line'))).toBe('map.png');
    expect(card().querySelector('.board-pic-line button')).toBeNull();
    expect([byName(card(), CHANGE), byName(card(), SETTINGS), card().querySelector('.board-pic-desc')]).toEqual([undefined, undefined, null]);
  });

  it('while a delete is sent, Change and the settings ✎ wait; afterwards they open', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(card().querySelector<HTMLButtonElement>('.board-ask button.confirm'));
    for (const name of [CHANGE, SETTINGS]) {
      const b = byName(card(), name)!;
      expect([name, b.disabled, b.title]).toEqual([name, true, WAIT_TITLE]);
    }
    gate.release();
    await settle();
    expect([byName(card(), CHANGE)!.disabled, byName(card(), SETTINGS)!.title]).toEqual([false, 'Edit board settings']);
    await open(SETTINGS);
    expect(dialogOpen()).toBe(true);
  });
});

// ---- With the fixes of round 1 (each fails on t4-r1 and passes with its fix) ----
describe('BoardSettings: round 1 fixes', () => {
  // I-1: the Upload button keeps its focus; the uploaded picture is shown and focused.
  it('an upload keeps focus on the button while it runs, then focus goes to the new picture under the server\'s name', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('POST', FILES);
    await renderQuiz(s);
    await open(CHANGE);
    const up = byName(topPanel(), 'Upload new picture')!;
    up.focus();
    await upload('Made Up.GIF');
    expect([up.getAttribute('aria-busy'), up.disabled, document.activeElement === up]).toEqual(['true', false, true]);
    // A second press opens no file picker and sends nothing.
    let opened = 0;
    field('input[name="upload"]').addEventListener('click', (e) => { opened++; e.preventDefault(); });
    up.click();
    await upload('second.png');
    expect([opened, s.writes().length]).toEqual([0, 1]);
    gate.release();
    await settle();
    expect([pictures().map((p) => p.value), picked()]).toEqual([['map.png', 'made-up.gif'], ['made-up.gif']]);
    expect(document.activeElement).toBe(picture('made-up.gif'));
  });

  it('after an upload, focus the author moved elsewhere stays there', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('POST', FILES);
    await renderQuiz(s);
    await open(CHANGE);
    byName(topPanel(), 'Upload new picture')!.focus();
    await upload('new.png');
    desc().focus();
    gate.release();
    await settle();
    expect([picked(), document.activeElement === desc()]).toEqual([['new.png'], true]);
  });

  it('while it saves, Upload new picture keeps its focus and does nothing', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    const up = byName(topPanel(), 'Upload new picture')!;
    up.focus();
    await ctrlS(up);
    expect([up.disabled, up.getAttribute('aria-disabled'), document.activeElement === up]).toEqual([false, 'true', true]);
    let opened = 0;
    field('input[name="upload"]').addEventListener('click', (e) => { opened++; e.preventDefault(); });
    up.click();
    expect(opened).toBe(0);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  // M-1: Remove picture is disabled while saving, so focus leaves it first.
  it('Ctrl+S from Remove picture moves focus to the picture', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await open(CHANGE);
    typeInto(desc(), 'Mine');
    byName(topPanel(), 'Remove picture')!.focus();
    await ctrlS(byName(topPanel(), 'Remove picture')!);
    expect(byName(topPanel(), 'Remove picture')!.disabled).toBe(true);
    expect(document.activeElement).toBe(picture('map.png'));
    gate.release();
    await settle();
    expect(values(s)).toEqual([{ file: 'map.png', description: 'Mine' }]);
  });

  // M-2: a list that could not be read.
  it('a list that cannot be loaded says nothing about the current picture, and still shows an upload', async () => {
    const s = server({ background: MAP }, ['map.png']);
    s.failNext('GET', FILES, 500, 'made-up failure');
    await renderQuiz(s);
    await open(CHANGE);
    expect([alerts(), notes()]).toEqual([['made-up failure'], ['Read aloud to screen-reader users instead of the picture.']]);
    await upload('new.png');
    expect([pictures().map((p) => p.value), picked(), alerts()]).toEqual([['new.png'], ['new.png'], ['made-up failure']]);
  });

  // M-3: an upload answered before a slow list.
  it('a picture uploaded while the list loads stays in the list', async () => {
    const s = server({}, ['map.png']);
    const gate = s.hold('GET', FILES);
    await renderQuiz(s);
    await open(CHOOSE);
    await upload('new.png');
    expect(picked()).toEqual(['new.png']);
    // The list as it was read before the upload.
    gate.fail(200, [{ id: 500, filename: 'map.png' }]);
    await settle();
    expect([pictures().map((p) => p.value), picked()]).toEqual([['map.png', 'new.png'], ['new.png']]);
  });

  // M-4: Settings D11a.
  it('a proxy that refuses a large upload gets the upload-limit sentence', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    s.hold('POST', FILES).fail(413, {});
    await upload('big.png');
    expect(alerts()).toEqual(["This file is over the server's upload limit."]);
  });

  // M-5: rights that go while a dialog is open.
  it('settings, version archived under a draft block: focus leaves Save for a box that stays', async () => {
    const s = server();
    const r = await renderQuiz(s);
    await open(SETTINGS);
    await click(box('show_labels'));
    byName(topPanel(), 'Save')!.focus();
    archive(r);
    await settle();
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    expect(document.activeElement).toBe(box('show_labels'));
  });

  it('settings, block published while open: the stored items per zone stay, and focus moves off the radios', async () => {
    const s = server();
    const r = await renderQuiz(s);
    await open(SETTINGS);
    await click(radio('one'));
    await click(box('show_borders'));
    radio('one').focus();
    publish(r);
    await settle();
    expect(text(topPanel().querySelector('.bd-fixed'))).toContain('Items per zone: Any number');
    expect(document.activeElement).toBe(box('show_labels'));
    await save();
    expect(values(s)).toEqual([{ one_per_zone: false, show_labels: true, show_borders: false }]);
  });

  it('background, block published while focus is on Remove picture: the button goes, focus moves to the picture', async () => {
    const s = server({ background: MAP }, ['map.png']);
    const r = await renderQuiz(s);
    await open(CHANGE);
    byName(topPanel(), 'Remove picture')!.focus();
    publish(r);
    await settle();
    expect(byName(topPanel(), 'Remove picture')).toBeUndefined();
    expect(document.activeElement).toBe(picture('map.png'));
  });

  // M-6: the current picture uploaded again after a forced delete.
  it('the missing current picture uploaded again: Save sends the part; the card takes the new frame and shows the picture', async () => {
    const s = server({ frame: { width: 400, height: 400 }, background: MAP });
    await renderQuiz(s);
    card().querySelector('.board-pic img')!.dispatchEvent(new Event('error'));
    await settle();
    expect(card().querySelector('.board-pic img')).toBeNull();
    await open(CHANGE);
    expect(notes()).toContain('The current picture map.png is not among the course files.');
    // As upload_asset: the frames of the boards that use this file are set again.
    s.questions[0]!.board!.frame = { width: 800, height: 600 };
    await upload('map.png');
    expect([picked(), notes()]).toEqual([['map.png'], ['Read aloud to screen-reader users instead of the picture.']]);
    await save();
    expect([dialogOpen(), boardWrites(s).map((c) => c.body)]).toEqual([false, [{ part: 'background', before: MAP, value: MAP }]]);
    expect(card().querySelector('.board-pic img')).not.toBeNull();
    expect(card().querySelector<HTMLElement>('.board-pic')!.style.aspectRatio).toBe('800 / 600');
  });

  // M-9: the harness answers an upload as the server does.
  it('a taken name is refused as the server says', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    await upload('Map.png');
    expect([alerts(), picked(), pictures().map((p) => p.value)]).toEqual([["Asset 'map.png' already exists in this version"], [], ['map.png']]);
  });
});

describe('BoardSettings: review t4 Codex r1', () => {
  it('a list read that fails after an upload keeps the uploaded picture listed and chosen', async () => {
    const s = server({}, ['map.png']);
    const gate = s.hold('GET', FILES);
    await renderQuiz(s);
    await open(CHOOSE);
    await upload('new.png');
    gate.fail(500, 'made-up failure');
    await settle();
    expect([pictures().map((p) => p.value), picked(), alerts()]).toEqual([['new.png'], ['new.png'], ['made-up failure']]);
  });

  it('a picture chosen while an upload runs stays chosen; the uploaded one is listed', async () => {
    const s = server({}, ['map.png', 'chosen.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    const up = s.hold('POST', FILES);
    await upload('new.png');
    picture('chosen.png').click();
    await settle();
    up.release();
    await settle();
    expect([pictures().map((p) => p.value), picked()]).toEqual([['map.png', 'chosen.png', 'new.png'], ['chosen.png']]);
  });

  it('an upload that fails after the window closed is still reported', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    const up = s.hold('POST', FILES);
    await upload('new.png');
    byName(topPanel().querySelector('footer.modal-foot')!, 'Cancel')!.click();
    await settle();
    expect(document.querySelector('section.modal-panel .board-dialog')).toBeNull();
    up.fail(409, "Asset 'new.png' already exists in this version");
    await settle();
    expect(toastTexts()).toContain("Asset 'new.png' already exists in this version");
  });

  it('the server tidies a name fully: map(1).png is taken by map1.png', async () => {
    const s = server({}, ['map1.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    await upload('Map (1).PNG');
    expect([alerts(), picked()]).toEqual([[], ['map-1.png']]);
    await upload('map(1).png');
    expect(alerts()).toEqual(["Asset 'map1.png' already exists in this version"]);
    await upload('Café__plan--A.gif');
    expect([alerts(), picked()]).toEqual([[], ['cafe-plan-a.gif']]);
    // Python's \s also takes the file and unit separators U+001C to U+001F.
    await upload('pa\u001frt.png');
    expect([alerts(), picked()]).toEqual([[], ['pa-rt.png']]);
  });
});

describe('BoardSettings: review t4 Fable r3', () => {
  // Fails on t4-r3; passes once `again` is set before the early return.
  it('the missing current picture uploaded again while another is chosen: choosing it back still sends the part', async () => {
    const s = server({ frame: { width: 400, height: 400 }, background: MAP }, ['photo.jpg']);
    await renderQuiz(s);
    card().querySelector('.board-pic img')!.dispatchEvent(new Event('error'));
    await settle();
    await open(CHANGE);
    const up = s.hold('POST', FILES);
    await upload('map.png');
    await click(picture('photo.jpg'));
    // As upload_asset: the frames of the boards that use this file are set again.
    s.questions[0]!.board!.frame = { width: 800, height: 600 };
    up.release();
    await settle();
    expect([pictures().map((p) => p.value), picked()]).toEqual([['photo.jpg', 'map.png'], ['photo.jpg']]);
    await click(picture('map.png'));
    await save();
    expect([dialogOpen(), boardWrites(s).map((c) => c.body)]).toEqual([false, [{ part: 'background', before: MAP, value: MAP }]]);
    expect(card().querySelector('.board-pic img')).not.toBeNull();
    expect(card().querySelector<HTMLElement>('.board-pic')!.style.aspectRatio).toBe('800 / 600');
  });

  // These two pass on t4-r3.
  it('an upload that fails in the open dialog is said there only', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    s.failNext('POST', FILES, 400, 'Uploaded file is empty');
    await upload('new.png');
    expect([alerts(), toastTexts()]).toEqual([['Uploaded file is empty'], []]);
  });

  it('a too-large upload refused after the window closed is reported with the upload-limit sentence', async () => {
    const s = server({}, ['map.png']);
    await renderQuiz(s);
    await open(CHOOSE);
    const up = s.hold('POST', FILES);
    await upload('big.png');
    await click(byName(foot(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
    up.fail(413, {});
    await settle();
    expect(toastTexts()).toEqual(["This file is over the server's upload limit."]);
  });
});
