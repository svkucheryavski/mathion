import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  QuizServer, q, mkVersion, renderQuiz, cleanup, settle, panel, topPanel, cards, byName, typeInto, press, said, toastTexts, text,
  CHANGED,
} from './support/quizHarness.svelte';
import { mark } from './support/mark';
import { DISCARD, DISCARD_CONTINUE } from '../lib/editorReasons';
import { usable } from '../lib/askInPlace.svelte';
import { FORBIDDEN_TITLE } from '../lib/quizEdits.svelte';
import { navigate } from '../lib/router.svelte';
import { versionPermissions } from '../lib/versionPermissions';

afterEach(cleanup);

const area = () => topPanel().querySelector<HTMLTextAreaElement>('textarea')!;
const footBtn = (label: string) =>
  [...topPanel().querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => text(b) === label)!;
const qWrites = (s: QuizServer) => s.writes().filter((c) => /^\/api\/questions\/\d+$/.test(c.path));
const isL3Open = () => document.querySelectorAll('section.modal-panel').length === 2;
// A question in place of the top modal's footer buttons (Polish 1).
const footAsk = () => topPanel().querySelector<HTMLElement>('footer.modal-foot .inline-confirm');
const footAskBtn = (k: 'confirm' | 'cancel') => footAsk()?.querySelector<HTMLButtonElement>(`button.${k}`) ?? null;
const xOf = (p: HTMLElement) => p.querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!;

async function openText(i = 0) { byName(cards()[i], `Edit question ${i + 1}`)!.click(); await settle(); }

describe('Question text modal (5d T7)', () => {
  it('opens on top, inside the quiz modal\'s DOM, titled "Question N" with the type; the textarea has focus', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, text_md: 'What is x?' })]));
    await openText();
    expect(isL3Open()).toBe(true);
    expect(panel().contains(topPanel())).toBe(true);
    expect(text(topPanel().querySelector('h2'))).toBe('Question 1');
    expect(text(topPanel().querySelector('.qt-sub'))).toBe('Single choice');
    expect(area().value).toBe('What is x?');
    expect(document.activeElement).toBe(area());
  });

  it('Save sends text_md, re-renders the card (links in a new tab), returns focus to ✎, announces "Saved"', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'See <a href="https://x.test">x</a>');
    footBtn('Save').click();
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ text_md: 'See <a href="https://x.test">x</a>' }]);
    expect(isL3Open()).toBe(false);
    expect(cards()[0].querySelector('.qtext a')!.getAttribute('target')).toBe('_blank');
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
    expect(await said()).toBe('Saved');
  });

  it('closing without changes just closes; with changes it asks in the footer (#15); Esc closes only the top modal', async () => {
    const r = await renderQuiz(new QuizServer([q({ id: 1 })]));
    await openText();
    footBtn('Cancel').click();
    await settle();
    expect(isL3Open()).toBe(false);
    await openText();
    typeInto(area(), 'changed');
    expect(r.anyDirty()).toBe('true');
    press(area(), 'Escape');
    await settle();
    expect(text(footAsk()!.querySelector('.warning'))).toBe(DISCARD);
    expect(text(footAskBtn('confirm'))).toBe('Discard');
    expect(document.activeElement).toBe(footAskBtn('cancel'));
    expect(topPanel().querySelector('div.modal-body')!.hasAttribute('inert')).toBe(true);
    expect(isL3Open()).toBe(true);
    footAskBtn('cancel')!.click();
    await settle();
    expect(footAsk()).toBeNull();
    expect(document.activeElement).toBe(xOf(topPanel()));      // Esc counts as ×
    press(area(), 'Escape');
    await settle();
    footAskBtn('confirm')!.click();
    await settle();
    expect(isL3Open()).toBe(false);
    expect(r.onRequestClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
  });

  it('the footer Cancel asks; Cancel on the question returns to it; ⌘S saves nothing while it asks (R48)', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'changed');
    footBtn('Cancel').click();
    await settle();
    const e = press(footAskBtn('cancel')!, 's', { metaKey: true });
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(qWrites(s)).toEqual([]);
    footAskBtn('cancel')!.click();
    await settle();
    expect(document.activeElement).toBe(footBtn('Cancel'));
  });

  it('empty text shows an error inside the modal and sends nothing', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    await openText();
    typeInto(area(), '   ');
    footBtn('Save').click();
    await settle();
    expect(text(topPanel().querySelector('.qt-err'))).toBe('Enter the question text');
    expect(qWrites(s)).toEqual([]);
  });

  it('while saving: read-only, Cancel and × disabled, Esc ignored, not unsaved work; a failure shows inside', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    const r = await renderQuiz(s);
    await openText();
    typeInto(area(), 'New');
    footBtn('Save').click();
    await settle();
    expect(area().readOnly).toBe(true);
    expect(footBtn('Cancel').disabled).toBe(true);
    expect(topPanel().querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!.disabled).toBe(true);
    press(area(), 'Escape');
    await settle();
    expect(isL3Open()).toBe(true);
    expect(r.anyDirty()).toBe('false');
    hold.fail(422, 'Too long');
    await settle();
    expect(isL3Open()).toBe(true);
    expect(text(topPanel().querySelector('.qt-err'))).toBe('Too long');
    expect(area().value).toBe('New');
    expect(toastTexts()).toEqual([]);
  });

  it('Back during a level-3 save does not prompt; a late failure toasts', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    const r = await renderQuiz(s);
    await openText();
    typeInto(area(), 'New');
    footBtn('Save').click();
    await settle();
    expect(r.anyDirty()).toBe('false');
    r.closeModal();
    hold.fail(500, 'Boom');
    await settle();
    expect(toastTexts()).toEqual(['Boom']);
  });

  it('an upload in flight disables Save', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.hold('POST', /\/assets$/);
    await renderQuiz(s);
    await openText();
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['a'], 'a.png', { type: 'image/png' })], types: ['Files'] } });
    area().dispatchEvent(drop);
    await settle();
    expect(footBtn('Save').disabled).toBe(true);
  });

  it('Tab and Shift+Tab stay in the top modal; ⌘S saves the top modal only', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    await openText();
    const save = footBtn('Save');
    save.focus();
    press(save, 'Tab');
    expect(topPanel().contains(document.activeElement)).toBe(true);
    press(document.activeElement!, 'Tab', { shiftKey: true });
    expect(topPanel().contains(document.activeElement)).toBe(true);
    typeInto(area(), 'Via keyboard');
    const e = press(area(), 's', { metaKey: true });
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(qWrites(s).map((c) => c.body)).toEqual([{ text_md: 'Via keyboard' }]);
    expect(s.writes().filter((c) => c.path === '/api/items/7')).toEqual([]);
  });

  it('an echo writes back only the fields its request carried', async () => {
    const s = new QuizServer([q({ id: 1, type: 'numeric_answer', correct_numeric: 5, precision: 2 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    byName(cards()[0], 'Edit the answer to question 1')!.click();
    await settle();
    typeInto(cards()[0].querySelector<HTMLInputElement>('input[aria-label="Answer"]')!, '6');
    press(cards()[0].querySelector('input[aria-label="Answer"]')!, 'Enter');
    await settle();
    // Another tab changes the text meanwhile; this echo carries it.
    s.questions[0].text_md = 'Elsewhere';
    s.questions[0].text_html = '<p>Elsewhere</p>';
    hold.release();
    await settle();
    expect(text(cards()[0].querySelector('.qtext'))).toBe('Q1');
    expect(text(cards()[0].querySelector('p.key-line'))).toBe('Answer 6 · 2 decimals (± 0.005)');
  });
});

describe('Explanation modal (5d T7)', () => {
  it('"+ Add explanation" opens it with no asset sidebar and the note; Save adds; focus goes to the new ✎', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    expect(text(topPanel().querySelector('h2'))).toBe('Explanation · question 1');
    expect(text(topPanel().querySelector('.ex-sub'))).toBe('Shown to students after they answer.');
    expect(text(topPanel().querySelector('.ex-note'))).toBe(
      'Markdown. Images already in an explanation keep working; new ones cannot be added here.');
    expect(topPanel().querySelector('[data-testid="asset-sidebar"]')).toBeNull();
    expect(byName(topPanel(), 'Remove explanation')).toBeUndefined();
    typeInto(area(), 'Because');
    footBtn('Save').click();
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ explanation_md: 'Because' }]);
    expect(text(cards()[0].querySelector('.qexpl-body'))).toBe('Because');
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit explanation for question 1'));
  });

  it('Remove asks in the footer (#8), sends null on Remove, and focus goes to "+ Add explanation"', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    expect(text(footAsk()!.querySelector('.warning'))).toBe('Remove the explanation for question 1?');
    expect(text(footAskBtn('confirm'))).toBe('Remove');
    expect(footAskBtn('confirm')!.classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(footAskBtn('cancel'));
    footAskBtn('cancel')!.click();
    await settle();
    expect(qWrites(s)).toEqual([]);
    expect(document.activeElement).toBe(byName(topPanel(), 'Remove explanation'));
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    footAskBtn('confirm')!.click();
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ explanation_md: null }]);
    expect(cards()[0].querySelector('.qexpl')).toBeNull();
    expect(document.activeElement).toBe(byName(cards()[0], 'Add explanation to question 1'));
  });

  it('saving an empty explanation also removes it', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    typeInto(area(), '  ');
    footBtn('Save').click();
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ explanation_md: null }]);
  });

  it('a page discard closes an open level-3 modal', async () => {
    const r = await renderQuiz(new QuizServer([q({ id: 1 })]));
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    typeInto(area(), 'typed');
    r.registry().discardAll();
    await settle();
    expect(isL3Open()).toBe(false);
  });

  it('published: text and explanation stay editable; archived: no pencils at all', async () => {
    await renderQuiz(new QuizServer([q({ id: 1 })]), { version: { state: 'published' } });
    expect(byName(cards()[0], 'Edit question 1')).toBeDefined();
    expect(byName(cards()[0], 'Add explanation to question 1')).toBeDefined();
    cleanup();
    await renderQuiz(new QuizServer([q({ id: 1, explanation_md: 'e', explanation_html: '<p>e</p>' })]), { version: { state: 'archived' } });
    expect(byName(cards()[0], 'Edit question 1')).toBeUndefined();
    expect(byName(cards()[0], 'Edit explanation for question 1')).toBeUndefined();
  });
});

describe('Level 3 — review fixes (5d T7)', () => {
  const archive = (r: Awaited<ReturnType<typeof renderQuiz>>) => {
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
  };

  it('⌘S from level 3 is handled once: it never reaches the item modal (T4 NOTE)', async () => {
    await renderQuiz(new QuizServer([q({ id: 1 })]));
    await openText();
    const e = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    const pd = vi.spyOn(e, 'preventDefault');
    area().dispatchEvent(e);
    await settle();
    expect(pd).toHaveBeenCalledTimes(1);
  });

  it('Remove: the busy confirm holds focus while the request runs; after a failure focus is on "Remove explanation" (R54)', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    const confirm = footAskBtn('confirm')!;
    confirm.click();
    await settle();
    expect(document.activeElement).toBe(confirm);
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    confirm.click();                              // busy: nothing answers twice
    hold.fail(500, 'Boom');
    await settle();
    expect(qWrites(s).length).toBe(1);
    expect(footAsk()).toBeNull();
    expect(text(topPanel().querySelector('.ex-err'))).toBe('Boom');
    expect(document.activeElement).toBe(byName(topPanel(), 'Remove explanation'));
  });

  it('R10: a 409 on a focused Save keeps level 3 open, the text and error, and focus inside it', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.failNext('PATCH', /\/api\/questions\/1$/, 409, 'Version is not editable');
    const r = await renderQuiz(s);
    await openText();
    typeInto(area(), 'Late');
    const save = footBtn('Save');
    save.focus();
    save.click();
    await settle();
    archive(r);
    await settle();
    expect(isL3Open()).toBe(true);
    expect(area().value).toBe('Late');
    expect(text(topPanel().querySelector('.qt-err'))).toBe('Version is not editable');
    expect(footBtn('Save').disabled).toBe(true);
    expect(footBtn('Save').title).toBe(FORBIDDEN_TITLE);
    expect(document.activeElement).toBe(area());     // never left on the disabled Save
    footBtn('Cancel').click();
    await settle();
    footAskBtn('confirm')!.click();
    await settle();
    expect(isL3Open()).toBe(false);
    expect(panel().contains(document.activeElement)).toBe(true);
  });

  it('#8 R49: the right to edit goes while Remove asks; Remove sends nothing and focus goes to the text (never <body>)', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    const r = await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    archive(r);
    await settle();
    footAskBtn('confirm')!.click();
    await settle();
    expect(qWrites(s)).toEqual([]);
    expect(footAsk()).toBeNull();
    expect(isL3Open()).toBe(true);
    expect(document.activeElement).toBe(area());
  });

  it('#8: the right to edit goes while Remove asks; Cancel sends nothing and focus lands on a live control, never <body> (whole-branch review)', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    const r = await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    archive(r);
    await settle();
    // A browser ignores focus() on the inert body (jsdom does not): focus is still on Cancel.
    footAskBtn('cancel')!.focus();
    footAskBtn('cancel')!.click();
    await settle();
    expect(qWrites(s)).toEqual([]);
    expect(footAsk()).toBeNull();
    expect(byName(topPanel(), 'Remove explanation')!.disabled).toBe(true);
    expect(document.activeElement).toBe(area());
  });

  it('R10 in Preview (no textarea): a 409 on a focused Save moves focus to Cancel', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.failNext('PATCH', /\/api\/questions\/1$/, 409, 'Version is not editable');
    const r = await renderQuiz(s);
    await openText();
    typeInto(area(), 'Late');
    topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
    await settle();
    expect(topPanel().querySelector('textarea')).toBeNull();
    const save = footBtn('Save');
    save.focus();
    save.click();
    await settle();
    archive(r);
    await settle();
    expect(document.activeElement).toBe(footBtn('Cancel'));
  });

  it('R10: a 409 on a focused Remove moves focus into the explanation field', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    s.failNext('PATCH', /\/api\/questions\/1$/, 409, 'Version is not editable');
    const r = await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    footAskBtn('confirm')!.click();
    await settle();
    archive(r);
    await settle();
    expect(isL3Open()).toBe(true);
    expect(byName(topPanel(), 'Remove explanation')!.disabled).toBe(true);
    expect(document.activeElement).toBe(area());
  });

  it('a stale success after the page left the version unlocks the modal and announces nothing', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    const r = await renderQuiz(s);
    await openText();
    typeInto(area(), 'New');
    footBtn('Save').click();
    await settle();
    (r.props.modal as { stillOnVid: () => boolean }).stillOnVid = () => false;
    hold.release();
    await settle();
    expect(await said()).not.toBe('Saved');
    expect(footBtn('Cancel').disabled).toBe(false);
    expect(area().readOnly).toBe(false);
  });

  it('whitespace over no stored explanation closes without a request', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    typeInto(area(), '   ');
    footBtn('Save').click();
    await settle();
    expect(qWrites(s)).toEqual([]);
    expect(isL3Open()).toBe(false);
  });
});

describe('Level 3 — the page question (Polish 1 R46, R53)', () => {
  it('a dirty level-3 modal + a navigation asks in its footer; Cancel keeps the text and focuses its ×', async () => {
    await renderQuiz(new QuizServer([q({ id: 1 })]), { page: true });
    await openText();
    typeInto(area(), 'changed');
    const before = location.pathname;
    const nav = navigate('/l3-elsewhere');
    await settle();
    expect(text(footAsk()!.querySelector('.warning'))).toBe(DISCARD_CONTINUE);
    expect(document.activeElement).toBe(footAskBtn('cancel'));
    expect(panel().querySelector('.inline-confirm')).toBe(footAsk());    // one question, at the top modal
    expect(topPanel().querySelector('div.modal-body')!.hasAttribute('inert')).toBe(true);
    footAskBtn('cancel')!.click();
    await nav;
    await settle();
    expect(location.pathname).toBe(before);
    expect(area().value).toBe('changed');
    expect(document.activeElement).toBe(xOf(topPanel()));
  });

  it('with its own close question open, a navigation is refused: the address stays, focus on that question\'s Cancel', async () => {
    await renderQuiz(new QuizServer([q({ id: 1 })]), { page: true });
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    typeInto(area(), 'typed');
    press(area(), 'Escape');
    await settle();
    const before = location.pathname;
    xOf(topPanel()).focus();
    await navigate('/l3-refused');
    await settle();
    expect(location.pathname).toBe(before);
    expect(document.activeElement).toBe(footAskBtn('cancel'));
    expect(text(footAsk()!.querySelector('.warning'))).toBe(DISCARD);
  });

  it('Discard on the page question drops the edit and lets the navigation through', async () => {
    const r = await renderQuiz(new QuizServer([q({ id: 1 })]), { page: true });
    await openText();
    typeInto(area(), 'changed');
    const nav = navigate('/l3-discarded');
    await settle();
    footAskBtn('confirm')!.click();
    await nav;
    await settle();
    expect(location.pathname).toBe('/l3-discarded');
    expect(isL3Open()).toBe(false);
    expect(r.anyDirty()).toBe('false');
  });
});

// Polish 3 C7 point 4: a level-3 modal's ⌘S with focus on <body> (its disabled
// Cancel, ×, type picker or toolbar dropped it there during a save).
describe('Level 3 — ⌘S with focus on <body>', () => {
  const fromBody = () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    expect(document.activeElement).toBe(document.body);
    const e = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    const pd = vi.spyOn(e, 'preventDefault');
    document.body.dispatchEvent(e);
    return { e, pd };
  };

  it('Question text: ⌘S with focus on body saves once', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'From body');
    const { e, pd } = fromBody();
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(pd).toHaveBeenCalledTimes(1);
    expect(qWrites(s).map((c) => c.body)).toEqual([{ text_md: 'From body' }]);
  });

  it('Explanation: ⌘S with focus on body saves once', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    typeInto(area(), 'Because');
    const { e, pd } = fromBody();
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(pd).toHaveBeenCalledTimes(1);
    expect(qWrites(s).map((c) => c.body)).toEqual([{ explanation_md: 'Because' }]);
  });

  it('New question: ⌘S with focus on body saves once', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    await renderQuiz(s);
    byName(panel(), 'Add question')!.click();
    await settle();
    typeInto(area(), 'Pick one');
    const { e, pd } = fromBody();
    await settle();
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(pd).toHaveBeenCalledTimes(1);
    expect(s.writes().filter((c) => c.method === 'POST' && c.path === '/api/items/7/questions').map((c) => c.body))
      .toEqual([{ text_md: 'Pick one', type: 'single_choice' }]);
  });
});

describe('Level 3 — ⌘S from Cancel or × keeps focus in the window', () => {
  const openExpl = async () => { byName(cards()[0], 'Add explanation to question 1')!.click(); await settle(); };
  const cases = [
    ['Question text', () => openText()],
    ['Explanation', openExpl],
  ] as const;

  for (const [name, open] of cases) {
    for (const from of ['Cancel', '×'] as const) {
      it(`${name}: ⌘S on ${from} saves, and focus moves to the text, never <body>`, async () => {
        const s = new QuizServer([q({ id: 1 })]);
        const hold = s.hold('PATCH', /\/api\/questions\/1$/);
        await renderQuiz(s);
        await open();
        typeInto(area(), 'Typed');
        const el = from === 'Cancel' ? footBtn('Cancel') : xOf(topPanel());
        el.focus();
        press(el, 's', { metaKey: true });
        await settle();
        expect(qWrites(s)).toHaveLength(1);
        expect(el.disabled).toBe(true);
        expect(document.activeElement).toBe(area());
        hold.release();
        await settle();
      });
    }

    it(`${name} in Preview: ⌘S on Cancel moves focus to Save, never <body>`, async () => {
      const s = new QuizServer([q({ id: 1 })]);
      const hold = s.hold('PATCH', /\/api\/questions\/1$/);
      await renderQuiz(s);
      await open();
      typeInto(area(), 'Typed');
      topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
      await settle();
      expect(topPanel().querySelector('textarea')).toBeNull();
      footBtn('Cancel').focus();
      press(footBtn('Cancel'), 's', { metaKey: true });
      await settle();
      expect(qWrites(s)).toHaveLength(1);
      expect(document.activeElement).toBe(footBtn('Save'));
      hold.release();
      await settle();
    });
  }

  const addFrom = ['Cancel', '×', 'the type picker'] as const;
  for (const from of addFrom) {
    it(`New question: ⌘S on ${from} adds, and focus moves to the text, never <body>`, async () => {
      const s = new QuizServer([q({ id: 1 })]);
      const hold = s.hold('POST', /\/api\/items\/7\/questions$/);
      await renderQuiz(s);
      byName(panel(), 'Add question')!.click();
      await settle();
      typeInto(area(), 'Pick one');
      const el = from === 'Cancel' ? footBtn('Cancel') : from === '×' ? xOf(topPanel())
        : topPanel().querySelector<HTMLInputElement>('input[name="question-type"]:checked')!;
      el.focus();
      press(el, 's', { metaKey: true });
      await settle();
      expect(s.writes().filter((c) => c.method === 'POST')).toHaveLength(1);
      expect(el.disabled).toBe(true);
      expect(document.activeElement).toBe(area());
      hold.release();
      await settle();
    });
  }

  it('Question text: ⌘S on an asset row (frozen while saving) moves focus to the text, never <body>', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.assets = [{ id: 1, filename: 'map.png' }];
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'Typed');
    const row = topPanel().querySelector<HTMLButtonElement>('button.row-click')!;
    row.focus();
    press(row, 's', { metaKey: true });
    await settle();
    expect(qWrites(s)).toHaveLength(1);
    expect(row.disabled).toBe(true);
    expect(document.activeElement).toBe(area());
    hold.release();
    await settle();
  });

  for (const win of ['Question text', 'Explanation'] as const) {
    it(`${win}: Reload after a refusal keeps focus in the window while the window reloads, never <body>`, async () => {
      const s = new QuizServer([q({ id: 1 })]);
      s.refuseNext('PATCH', /^\/api\/questions\/1$/);
      const r = await renderQuiz(s, { item: { change: mark(4) } });
      if (win === 'Question text') await openText();
      else { byName(cards()[0], 'Add explanation to question 1')!.click(); await settle(); }
      typeInto(area(), 'Mine');
      footBtn('Save').click();
      await settle();
      const win3 = topPanel();
      const hold = s.hold('GET', /./);
      footAsk()!.querySelector<HTMLButtonElement>('button.alt')!.click();
      await settle();
      expect(footAsk()).toBeNull();
      expect(usable(document.activeElement)).toBe(true);
      expect(win3.isConnected && win3.contains(document.activeElement)).toBe(true);
      hold.release();
      await settle(); await settle();
      expect(r.remounts()).toBe(1);
    });
  }

  it('Question text: Reload in Preview after the right went keeps focus in the window, never <body>', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    await openText();
    typeInto(area(), 'Mine');
    topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
    await settle();
    footBtn('Save').click();
    await settle();
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    const win3 = topPanel();
    const hold = s.hold('GET', /./);
    const reload = footAsk()!.querySelector<HTMLButtonElement>('button.alt')!;
    reload.focus();
    reload.click();
    await settle();
    expect(footAsk()).toBeNull();
    expect(usable(document.activeElement)).toBe(true);
    expect(win3.isConnected && win3.contains(document.activeElement)).toBe(true);
    expect(r.remounts()).toBe(0);
    hold.release();
    await settle(); await settle();
    expect(r.remounts()).toBe(1);
  });

  it('Explanation: the right goes while a confirmed removal sends; focus stays on the busy question', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    const r = await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    byName(topPanel(), 'Remove explanation')!.click();
    await settle();
    const confirm = footAskBtn('confirm')!;
    confirm.focus();
    confirm.click();
    await settle();
    expect(qWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(confirm);
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    expect(document.activeElement).toBe(confirm);
    hold.release();
    await settle();
  });

  for (const win of ['Question text', 'Explanation', 'New question'] as const) {
    it(`${win}: the right goes during a save from Preview; focus stays in the window, never <body>`, async () => {
      const s = new QuizServer([q({ id: 1 })]);
      const hold = win === 'New question' ? s.hold('POST', /\/api\/items\/7\/questions$/) : s.hold('PATCH', /\/api\/questions\/1$/);
      const r = await renderQuiz(s);
      if (win === 'Question text') await openText();
      else if (win === 'Explanation') { byName(cards()[0], 'Add explanation to question 1')!.click(); await settle(); }
      else { byName(panel(), 'Add question')!.click(); await settle(); }
      typeInto(area(), 'Typed');
      topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
      await settle();
      footBtn('Cancel').focus();
      press(footBtn('Cancel'), 's', { metaKey: true });
      await settle();
      expect(document.activeElement).toBe(footBtn(win === 'New question' ? 'Add question' : 'Save'));
      // Focus must leave before the button is disabled (a browser drops it to <body> then).
      const btn = footBtn(win === 'New question' ? 'Add question' : 'Save');
      let atDisable: Element | null = null;
      const setter = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled')!.set!;
      Object.defineProperty(btn, 'disabled', {
        configurable: true,
        get() { return this.hasAttribute('disabled'); },
        set(v: boolean) { if (v && atDisable === null) atDisable = document.activeElement; setter.call(this, v); },
      });
      const archived = mkVersion({ state: 'archived' });
      r.props.modal.version = archived;
      r.props.modal.perms = versionPermissions(archived);
      await settle();
      expect(footBtn(win === 'New question' ? 'Add question' : 'Save').disabled).toBe(true);
      expect(document.activeElement).toBe(topPanel());
      expect(atDisable).toBe(topPanel());
      hold.release();
      await settle();
    });
  }

  it('New question: ⌘S on Cancel in Preview moves focus to Add question, never <body>', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('POST', /\/api\/items\/7\/questions$/);
    await renderQuiz(s);
    byName(panel(), 'Add question')!.click();
    await settle();
    typeInto(area(), 'Pick one');
    topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
    await settle();
    footBtn('Cancel').focus();
    press(footBtn('Cancel'), 's', { metaKey: true });
    await settle();
    expect(s.writes().filter((c) => c.method === 'POST' && c.path === '/api/items/7/questions')).toHaveLength(1);
    expect(document.activeElement).toBe(footBtn('Add question'));
    hold.release();
    await settle();
  });

  it('⌘S from Save in Edit mode keeps focus on Save', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'Typed');
    footBtn('Save').focus();
    press(footBtn('Save'), 's', { metaKey: true });
    await settle();
    expect(qWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(footBtn('Save'));
    hold.release();
    await settle();
  });

  it('⌘S from the Preview tab keeps focus on the tab', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    typeInto(area(), 'Because');
    const tab = topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!;
    tab.click();
    await settle();
    tab.focus();
    press(tab, 's', { metaKey: true });
    await settle();
    expect(qWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(tab);
    hold.release();
    await settle();
  });

  it('Question text: a raw ⌘S keydown on Cancel (no synchronous flush) moves focus to the text', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'Typed');
    const cancel = footBtn('Cancel');
    cancel.focus();
    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(qWrites(s)).toHaveLength(1);
    expect(cancel.disabled).toBe(true);
    expect(document.activeElement).toBe(area());
    hold.release();
    await settle();
  });

  it('⌘S from Remove explanation keeps focus on Remove explanation', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    typeInto(area(), 'New');
    const remove = byName(topPanel(), 'Remove explanation')!;
    remove.focus();
    const spy = vi.spyOn(HTMLElement.prototype, 'focus');
    press(remove, 's', { metaKey: true });
    await settle();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(qWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(remove);
    hold.release();
    await settle();
  });

  for (const win of ['Question text', 'Explanation'] as const) {
    it(`${win}: Cancel on a refusal in Preview puts focus on Save`, async () => {
      const s = new QuizServer([q({ id: 1 })]);
      s.refuseNext('PATCH', /^\/api\/questions\/1$/);
      await renderQuiz(s, { item: { change: mark(4) } });
      if (win === 'Question text') await openText();
      else { byName(cards()[0], 'Add explanation to question 1')!.click(); await settle(); }
      typeInto(area(), 'Mine');
      topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
      await settle();
      footBtn('Save').click();
      await settle();
      footAskBtn('cancel')!.click();
      await settle();
      expect(footAsk()).toBeNull();
      expect(document.activeElement).toBe(footBtn('Save'));
    });
  }

  it('⌘S from the text keeps focus in the text', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    await openText();
    typeInto(area(), 'Typed');
    area().focus();
    const spy = vi.spyOn(HTMLElement.prototype, 'focus');
    press(area(), 's', { metaKey: true });
    await settle();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(qWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(area());
    hold.release();
    await settle();
  });

  it('⌘S from Save in Preview keeps focus on Save', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    byName(cards()[0], 'Add explanation to question 1')!.click();
    await settle();
    typeInto(area(), 'Because');
    topPanel().querySelector<HTMLButtonElement>('button[data-action="preview"]')!.click();
    await settle();
    footBtn('Save').focus();
    const spy = vi.spyOn(HTMLElement.prototype, 'focus');
    press(footBtn('Save'), 's', { metaKey: true });
    await settle();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(qWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(footBtn('Save'));
    hold.release();
    await settle();
  });
});

describe('Question text and explanation — changed elsewhere (overwrite protection P4)', () => {
  const footBtnOf = (k: 'alt' | 'confirm' | 'cancel') => footAsk()!.querySelector<HTMLButtonElement>(`button.${k}`)!;
  const labels = () => [...(footAsk()?.querySelectorAll<HTMLButtonElement>('.actions button') ?? [])].map((b) => text(b));
  const bases = (s: QuizServer) => qWrites(s).map((c) => c.base);
  async function openExpl() { byName(cards()[0], 'Add explanation to question 1')!.click(); await settle(); }

  it('the question text refused: the question in the footer; Keep mine resends with the named number and closes', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    await openText();
    typeInto(area(), 'Mine');
    footBtn('Save').click();
    await settle();
    expect(text(footAsk()!.querySelector('.warning'))).toBe(CHANGED);
    expect(labels()).toEqual(['Reload', 'Keep mine', 'Cancel']);
    footBtnOf('confirm').click();
    await settle(); await settle();
    expect(bases(s)).toEqual(['4', '8']);
    expect(s.questions[0]!.text_md).toBe('Mine');
  });

  it('Cancel on a refused question text keeps the modal and the typed text', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    await openText();
    typeInto(area(), 'Mine');
    footBtn('Save').click();
    await settle();
    footBtnOf('cancel').click();
    await settle();
    expect(isL3Open()).toBe(true);
    expect(footAsk()).toBeNull();
    expect(area().value).toBe('Mine');
    expect(footBtn('Save').disabled).toBe(false);
    expect(document.activeElement).toBe(area());
    expect(bases(s)).toEqual(['4']);
  });

  it('a refusal waiting in the question text window counts as unsaved work; Keep mine rebuilds the window', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    await openText();
    typeInto(area(), 'Mine');
    footBtn('Save').click();
    await settle();
    expect(r.anyDirty()).toBe('true');
    footBtnOf('confirm').click();
    await settle(); await settle();
    expect(r.anyDirty()).toBe('false');
    expect(r.remounts()).toBe(1);
  });

  it('Reload from the question text window rebuilds the window', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    await openText();
    typeInto(area(), 'Mine');
    footBtn('Save').click();
    await settle();
    footBtnOf('alt').click();
    await settle(); await settle();
    expect(r.remounts()).toBe(1);
    expect(bases(s)).toEqual(['4']);
  });

  it('Cancel on a refused removal keeps the explanation; focus back on Remove explanation', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    footBtn('Remove explanation').click();
    await settle();
    footBtnOf('confirm').click();
    await settle();
    footBtnOf('cancel').click();
    await settle(); await settle();
    expect(isL3Open()).toBe(true);
    expect(s.questions[0]!.explanation_md).toBe('Old');
    expect(document.activeElement).toBe(footBtn('Remove explanation'));
  });

  it('the explanation refused: Keep mine resends with the named number', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    await openExpl();
    typeInto(area(), 'Because');
    footBtn('Save').click();
    await settle();
    expect(text(footAsk()!.querySelector('.warning'))).toBe(CHANGED);
    footBtnOf('confirm').click();
    await settle(); await settle();
    expect(bases(s)).toEqual(['4', '8']);
    expect(s.questions[0]!.explanation_md).toBe('Because');
  });

  it('removing the explanation refused: the refusal replaces the remove question; Keep mine resends null', async () => {
    const s = new QuizServer([q({ id: 1, explanation_md: 'Old', explanation_html: '<p>Old</p>' })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Edit explanation for question 1')!.click();
    await settle();
    footBtn('Remove explanation').click();
    await settle();
    footBtnOf('confirm').click();
    await settle();
    expect(text(footAsk()!.querySelector('.warning'))).toBe(CHANGED);
    footBtnOf('confirm').click();
    await settle(); await settle();
    expect(qWrites(s).map((c) => [c.body, c.base])).toEqual([[{ explanation_md: null }, '4'], [{ explanation_md: null }, '8']]);
    expect(s.questions[0]!.explanation_md).toBeNull();
  });
});
