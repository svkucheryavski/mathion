import { describe, it, expect, afterEach, vi } from 'vitest';
import { fakeSizes, realSizes } from './support/fakeSizes';
import { mount, unmount, flushSync } from 'svelte';
import BoardPicture from '../components/editor/quiz/board/BoardPicture.svelte';
import {
  QuizServer, q, board, renderQuiz, cleanup, settle, panel, topPanel, cards, byName, typeInto, text, toastTexts,
  mkVersion, press, CHANGED, applyBoardWrite, opt, rows,
} from './support/quizHarness.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import { ANSWER_FIRST } from '../lib/quizEdits.svelte';
import { navigate } from '../lib/router.svelte';
import { STALE_DELETE } from '../lib/dnd/boardSave';
import boardAnswersSource from '../components/editor/quiz/board/BoardAnswers.svelte?raw';
import boardPictureSource from '../components/editor/quiz/board/BoardPicture.svelte?raw';
import type { AuthorBoard, AuthorItem, AuthorZone } from '../lib/dnd/authoring';

afterEach(cleanup);

const Z1 = 'zaaaaaaa1';
const Z2 = 'zaaaaaaa2';
const zone = (key: string, over: Partial<AuthorZone> = {}): AuthorZone =>
  ({ key, label: '', description: '', x: 1000, y: 2000, w: 3000, h: 2500, ...over });
const item = (key: string, t: string, zones: string[]): AuthorItem =>
  ({ key, text: t, text_html: t, zones, right: '', right_html: '', wrong: '', wrong_html: '' });
const section = (card: HTMLElement) => card.querySelector<HTMLElement>('.board-answers')!;
const hints = (card: HTMLElement) => [...card.querySelectorAll('.qhint')].map((h) => text(h));
const footBtn = (label: string) =>
  [...topPanel().querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => text(b) === label)!;
const radio = (label: string) =>
  [...topPanel().querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) => text(r.closest('label')) === label)!;

// jsdom loads no component CSS: the card's look is pinned from its source.
const cardStyle = boardAnswersSource.slice(boardAnswersSource.indexOf('<style>'));
const topLevelStyle = cardStyle.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '');
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Declarations of the top-level rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  return topLevelStyle.match(new RegExp(`(?:^|\\n)\\s*${escapeRe(selector)}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
}
/** Declarations of every top-level rule whose selector list names `cls`. */
function rulesNaming(cls: string): string[] {
  const named = new RegExp(`${escapeRe(cls)}(?![\\w-])`);
  return [...topLevelStyle.matchAll(/(?:^|\n)\s*([^{}@\s][^{}]*)\{([^}]*)\}/g)].filter((m) => named.test(m[1]!)).map((m) => m[2]!);
}

describe('BoardAnswers: the card section', () => {
  it('each list sits in a thin grey frame', () => {
    const r = rule('.board-zones, .board-items, .board-empty');
    for (const d of ['border: 1px solid var(--border);', 'border-radius: var(--radius);', 'padding: 3px;']) expect(r).toContain(d);
  });

  it('zone and item rows have the answer row box', () => {
    const r = rule('.board-zones li, .board-items li');
    for (const d of ['min-height: calc(var(--control-h) + 2px);', 'padding: 0 8px;', 'border-radius: var(--radius);',
      'font-size: 13.5px;', 'align-items: center;', 'gap: 8px;', 'display: flex;']) expect(r).toContain(d);
    // The row never wraps, so its buttons stay beside the text.
    expect(r).not.toMatch(/flex-wrap:\s*wrap/);
  });

  it('a row\'s text is one part that shrinks and wraps, with room above and below', () => {
    const r = rule('.board-main');
    for (const d of ['flex: 1 1 auto;', 'min-width: 0;', 'display: flex;', 'flex-wrap: wrap;', 'padding-block: 0.35em;']) expect(r).toContain(d);
  });

  it('a row under the mouse gets the answer tint', () => {
    expect(rule('.board-zones li:hover, .board-items li:hover')).toContain('background: var(--focus-row);');
  });

  it('row buttons show only on hover or keyboard focus, always on touch', () => {
    expect(rule('.board-acts')).toContain('opacity: 0;');
    expect(rule('.board-acts')).toContain('flex: 0 0 auto;');
    expect(rule('li:hover > .board-acts, li:focus-within > .board-acts')).toContain('opacity: 1;');
    const touch = cardStyle.match(/@media \(hover: none\) \{((?:[^{}]*\{[^}]*\})*)\s*\}/)?.[1] ?? '';
    expect(touch.match(/(?:^|\})\s*\.board-acts\s*\{([^}]*)\}/)?.[1]).toContain('opacity: 1;');
    // The touch rule must come after the base rule to win.
    expect(cardStyle.indexOf('@media (hover: none)')).toBeGreaterThan(cardStyle.search(/\n\s*\.board-acts \{/));
  });

  it('names and item texts take the answer text colour', () => {
    expect(rule('.board-answers')).toContain('color: var(--text-2);');
    for (const cls of ['.board-main', '.board-name', '.board-text']) {
      expect(rulesNaming(cls).length).toBeGreaterThan(0);
      for (const r of rulesNaming(cls)) expect(r).not.toMatch(/(^|[\s;])color:/);
    }
    expect(rule('.board-desc')).toContain('color: var(--muted);');
  });

  it('a tall formula in an item has room inside its scrolling box, as in answers', () => {
    // The scroll box clips; the negative margin keeps the row's height.
    const r = rule('.board-text');
    for (const d of ['padding-block: 0.35em;', 'margin-block: -0.35em;', 'overflow-y: hidden;']) expect(r).toContain(d);
  });

  it('the line under a scrolling formula clears its box: the gap gives back the negative margin', () => {
    expect(rule('.board-items .board-main')).toContain('row-gap: 0.35em;');
  });

  it('add links and the delete question line up with the row text', () => {
    // 1px frame + 3px frame padding + 8px row padding.
    expect(rule('.board-add, .board-ask')).toContain('margin-left: 12px;');
  });

  it('an empty list keeps its frame, with None yet inside as one row-high line', () => {
    const frame = rule('.board-zones, .board-items, .board-empty');
    for (const d of ['border: 1px solid var(--border);', 'border-radius: var(--radius);', 'padding: 3px;']) expect(frame).toContain(d);
    const none = rule('.board-none');
    expect(none).toContain('padding: 0 8px;');
    expect(none).toContain('min-height: calc(var(--control-h) + 2px);');
    expect(rulesNaming('.board-none').join('')).not.toContain('margin-left');
  });

  it('an empty list is a framed line, not a list', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [], items: [] }) })]));
    const sec = section(cards()[0]!);
    const boxes = [...sec.querySelectorAll('.board-empty')];
    expect(boxes.map((b) => text(b))).toEqual(['None yet', 'None yet']);
    expect(sec.querySelector('.board-zones, .board-items')).toBeNull();
    expect(boxes.every((b) => b.querySelector('li') === null)).toBe(true);
  });

  it('a new drag-and-drop question is created with its type only', async () => {
    const s = new QuizServer([]);
    await renderQuiz(s);
    byName(panel(), 'Add question')!.click();
    await settle();
    radio('Drag and drop').click();
    await settle();
    expect(topPanel().querySelectorAll('input[aria-label="Answer"]')).toHaveLength(0);
    typeInto(topPanel().querySelector('textarea')!, 'Place the animals');
    footBtn('Add question').click();
    await settle();
    const posts = s.writes().filter((c) => c.method === 'POST' && c.path === '/api/items/7/questions');
    expect(posts.map((c) => c.body)).toEqual([{ text_md: 'Place the animals', type: 'drag_and_drop' }]);
    const card = cards()[0]!;
    expect(text(card.querySelector('.qchip'))).toBe('Drag and drop');
    expect(hints(card)).toEqual(['No picture yet']);
    expect(section(card)).not.toBeNull();
  });

  it('a zone name and description may shrink in their row, so Safari wraps them', () => {
    // jsdom has no layout; WebKit keeps a flex item at least as wide as its content without this.
    expect(boardAnswersSource).toMatch(/\.board-name, \.board-desc \{[^}]*\bmin-width: 0;/);
  });

  it('the card lists zones, items and settings', async () => {
    const b = board({
      background: { file: 'map.png', description: 'A map' },
      zones: [zone(Z1, { description: '\u200b  Left side ' }), zone(Z2, { label: 'Sea', x: 6000 }), zone('zaaaaaaa3', { label: 'Sky', description: 'The blue sky', y: 6000 }), zone('zaaaaaaa4', { description: '   ', x: 6000, y: 6000 }), zone('zaaaaaaa5', { label: 'Rock', description: '\u200b', x: 100, y: 100 })],
      items: [item('iaaaaaaa1', 'Fox', [Z2, Z1]), item('iaaaaaaa2', 'Cloud', [])],
      one_per_zone: true, show_labels: false,
    });
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]));
    const sec = section(cards()[0]!);
    expect(sec.querySelector('.board-bg')).toBeNull();
    expect(text(sec.querySelector('.board-preview .board-pic-line'))).toBe('map.png · Change picture…');
    expect(text(sec.querySelector('.board-preview .board-pic-desc'))).toBe('A map');
    expect(text(sec.querySelector('.board-parts')!.firstElementChild)).toBe('Zones · Arrange zones…');
    expect([...sec.querySelectorAll('.board-zones li')].map((li) => text(li))).toEqual(['1. no label · Left side', '2. Sea', '3. Sky · The blue sky', '4. no label', '5. Rock']);
    // A no-break space keeps the dot on the description's line.
    expect(sec.querySelector('.board-desc')!.textContent).toBe('·\u00a0Left side');
    expect(sec.querySelector('ol.board-zones')!.getAttribute('role')).toBe('list');
    expect([...sec.querySelectorAll('.board-items li')].map((li) => text(li))).toEqual(['Fox → 1, 2', 'Cloud → decoy']);
    // Each row is its text part and its buttons, like an answer row.
    const parts = (li: Element) => [...li.children].map((c) => c.className.split(' ')[0]);
    for (const li of sec.querySelectorAll('.board-zones li, .board-items li')) expect(parts(li)).toEqual(['board-main', 'board-acts']);
    expect(text(sec.querySelector('.board-settings'))).toBe('One item per zone · labels hidden · borders shown');
  });

  it('item text shows as rendered, the numbers as text', async () => {
    const b = board({
      zones: [zone(Z1)],
      items: [{ ...item('iaaaaaaa1', '$x$', [Z1]), text_html: '<math><mi>x</mi></math>' }],
    });
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]));
    const li = section(cards()[0]!).querySelector('.board-items li')!;
    expect(li.querySelector('math')).not.toBeNull();
    expect(text(li)).toBe('x → 1');
  });

  it('settings read Any number per zone and the shown labels', async () => {
    const b = board({ background: null, show_borders: false });
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]));
    const sec = section(cards()[0]!);
    expect(text(sec.querySelector('.board-settings'))).toBe('Any number per zone · labels shown · borders hidden');
    expect(sec.querySelector('.board-pic-line, .board-pic-desc, .board-bg')).toBeNull();
    expect([...sec.querySelectorAll('.board-head, .board-none')].map((e) => text(e))).toEqual(['Zones', 'Choose a picture first', 'Items', 'Choose a picture first']);
    expect(sec.querySelector('.board-zones, .board-items')).toBeNull();
  });

  it('the preview keeps the frame shape and numbers the zones', async () => {
    const b = board({
      frame: { width: 400, height: 200 },
      zones: [zone(Z1), zone(Z2, { x: 6000, y: 500, w: 1250, h: 4000 })],
    });
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]));
    const pic = section(cards()[0]!).querySelector<HTMLElement>('.board-pic')!;
    expect(pic.getAttribute('style')).toContain('aspect-ratio: 400 / 200');
    const zs = [...pic.querySelectorAll<HTMLElement>('.board-zone')];
    expect(zs.map((z) => text(z))).toEqual(['1', '2']);
    expect(zs.every((z) => z.getAttribute('aria-hidden') === 'true')).toBe(true);
    const box = (z: HTMLElement) => [z.style.left, z.style.top, z.style.width, z.style.height];
    expect(box(zs[0]!)).toEqual(['10%', '20%', '30%', '25%']);
    expect(box(zs[1]!)).toEqual(['60%', '5%', '12.5%', '40%']);
  });

  it('a picture that fails shows its description; no picture says so', async () => {
    const b = board({ background: { file: 'map.png', description: 'A map of the farm' } });
    await renderQuiz(new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: b }),
      q({ id: 2, type: 'drag_and_drop', board: board({ background: { file: 'gone.png', description: '' } }) }),
      q({ id: 3, type: 'drag_and_drop', board: board({ background: null }) }),
    ]));
    const [c1, c2, c3] = cards();
    const img = c1!.querySelector<HTMLImageElement>('.board-pic img')!;
    expect(img.getAttribute('src')).toBe('/assets/1/map.png');
    expect(img.getAttribute('alt')).toBe('A map of the farm');
    img.dispatchEvent(new Event('error'));
    await settle();
    expect(c1!.querySelector('.board-pic img')).toBeNull();
    expect(text(c1!.querySelector('.board-pic .board-fallback'))).toBe('A map of the farm');
    c2!.querySelector<HTMLImageElement>('.board-pic img')!.dispatchEvent(new Event('error'));
    await settle();
    expect(text(c2!.querySelector('.board-pic .board-fallback'))).toBe('The picture gone.png cannot be shown');
    expect(c3!.querySelector('.board-pic img')).toBeNull();
    expect(text(c3!.querySelector('.board-pic .board-empty-pic p'))).toBe('No picture yet');
  });

  it('a failed picture is tried again when the board names another file', () => {
    const target = document.body.appendChild(document.createElement('div'));
    const props = $state({ board: board({ background: { file: 'a.png', description: '   ' } }), src: (f: string) => `/assets/1/${f}` });
    const cmp = mount(BoardPicture, { target, props });
    target.querySelector('img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(text(target.querySelector('.board-fallback'))).toBe('The picture a.png cannot be shown');
    props.board = board({ background: { file: 'b.png', description: '' } });
    flushSync();
    expect(target.querySelector('img')!.getAttribute('src')).toBe('/assets/1/b.png');
    expect(target.querySelector('.board-fallback')).toBeNull();
    unmount(cmp);
    target.remove();
  });

  it('a question without a board draws its card with no board section', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: null })]));
    const card = cards()[0]!;
    expect(text(card.querySelector('.qchip'))).toBe('Drag and drop');
    expect(hints(card)).toEqual([]);
    expect(text(card.querySelector('.qanswers'))).toBe('');
  });

  it('a tall picture is capped in height as well as width', async () => {
    await renderQuiz(new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: board({ frame: { width: 300, height: 600 } }) }),
      q({ id: 2, type: 'drag_and_drop', board: board({ frame: { width: 1600, height: 900 } }) }),
    ]));
    const pre = (c: HTMLElement) => c.querySelector<HTMLElement>('.board-preview .board-pic-box')!.style.maxWidth;
    expect([pre(cards()[0]!), pre(cards()[1]!)]).toEqual(['160px', '320px']);
    // The column keeps room for the picture line under a narrow picture.
    const col = (c: HTMLElement) => c.querySelector<HTMLElement>('.board-preview')!.style.maxWidth;
    expect([col(cards()[0]!), col(cards()[1]!)]).toEqual(['200px', '320px']);
  });

  it('a very tall frame keeps its preview at most 320 px tall', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ frame: { width: 100, height: 9000 } }) })]));
    const w = parseFloat(cards()[0]!.querySelector<HTMLElement>('.board-pic-box')!.style.maxWidth);
    expect(cards()[0]!.querySelector<HTMLElement>('.board-preview')!.style.maxWidth).toBe('200px');
    expect(w * 9000 / 100).toBeLessThanOrEqual(320.001);
    expect(w * 9000 / 100).toBeGreaterThan(319.9);
  });

  it('a fallback text that overflows is a named Tab stop; a short one is not', () => {
    const sizes = { scroll: 500, client: 100 };
    fakeSizes(() => sizes.scroll, () => sizes.client);
    try {
      const target = document.body.appendChild(document.createElement('div'));
      const props = $state({ board: board({ background: { file: 'a.png', description: 'A long description' } }), src: (f: string) => f });
      const cmp = mount(BoardPicture, { target, props });
      target.querySelector('img')!.dispatchEvent(new Event('error'));
      flushSync();
      const fb = target.querySelector<HTMLElement>('.board-fallback')!;
      expect([fb.getAttribute('tabindex'), fb.getAttribute('role'), fb.getAttribute('aria-label')])
        .toEqual(['0', 'region', 'Picture description']);
      sizes.scroll = 100;
      props.board = board({ background: { file: 'a.png', description: 'Short' } });
      flushSync();
      // A new background is tried again; it fails again here.
      target.querySelector('img')!.dispatchEvent(new Event('error'));
      flushSync();
      const short = target.querySelector<HTMLElement>('.board-fallback')!;
      expect([short.getAttribute('tabindex'), short.getAttribute('role'), short.getAttribute('aria-label')]).toEqual([null, null, null]);
      unmount(cmp);
      target.remove();
    } finally {
      realSizes();
    }
  });

  it('the Tab stop follows the text when only the text resizes (a late font)', () => {
    const observers: { cb: () => void; els: Element[] }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      els: Element[] = [];
      constructor(public cb: () => void) { observers.push(this); }
      observe(e: Element) { this.els.push(e); }
      disconnect() { this.els = []; }
    });
    const resized = (el: Element) => observers.filter((o) => o.els.includes(el)).forEach((o) => o.cb());
    const sizes = { scroll: 100 };
    fakeSizes(() => sizes.scroll, () => 100);
    try {
      const target = document.body.appendChild(document.createElement('div'));
      const props = $state({ board: board({ background: { file: 'a.png', description: 'Some text' } }), src: (f: string) => f });
      const cmp = mount(BoardPicture, { target, props });
      target.querySelector('img')!.dispatchEvent(new Event('error'));
      flushSync();
      const fb = target.querySelector<HTMLElement>('.board-fallback')!;
      expect(fb.getAttribute('tabindex')).toBeNull();
      sizes.scroll = 500;
      resized(fb.firstElementChild!);
      expect(fb.getAttribute('tabindex')).toBe('0');
      sizes.scroll = 100;
      resized(fb.firstElementChild!);
      expect(fb.getAttribute('tabindex')).toBeNull();
      sizes.scroll = 101;
      resized(fb.firstElementChild!);
      expect(fb.getAttribute('tabindex')).toBeNull();
      sizes.scroll = 102;
      resized(fb);
      expect(fb.getAttribute('tabindex')).toBe('0');
      unmount(cmp);
      expect(observers.every((o) => o.els.length === 0)).toBe(true);
      target.remove();
    } finally {
      vi.unstubAllGlobals();
      realSizes();
    }
  });

  it('the fake sizes are removed again', () => {
    fakeSizes(() => 500, () => 100, () => 500, () => 100);
    realSizes();
    const el = document.createElement('p');
    expect([el.scrollHeight, el.clientHeight, el.scrollWidth, el.clientWidth]).toEqual([0, 0, 0, 0]);
  });

  it('a wide item text is a named Tab stop; a text that fits is not', async () => {
    fakeSizes((el) => (el.textContent?.includes('frac') ? 25 : 0), (el) => (el.textContent?.includes('frac') ? 22 : 0),
      (el) => (el.textContent?.includes('long') ? 900 : 50), () => 200);
    try {
      await renderQuiz(new QuizServer([q({
        id: 1, type: 'drag_and_drop',
        board: board({ items: [
          item('iaaaaaaa1', 'short', []),
          item('iaaaaaaa2', 'a long formula', []),
          item('iaaaaaaa3', 'a frac', []),
        ] }),
      })]));
      const spans = [...cards()[0]!.querySelectorAll<HTMLElement>('.board-items .board-text')];
      expect(spans.map((e) => [e.getAttribute('tabindex'), e.getAttribute('role'), e.getAttribute('aria-label')]))
        .toEqual([[null, null, null], ['0', 'region', 'Item 2'], [null, null, null]]);
      expect(spans.map((e) => [...e.parentElement!.children].slice(0, 2).map((c) => c.classList[0])))
        .toEqual([['board-text', 'board-to'], ['board-text', 'board-to'], ['board-text', 'board-to']]);
    } finally {
      realSizes();
    }
  });
});

describe('BoardAnswers: zone delete and the published block', () => {
  const FOX = item('iaaaaaaa1', 'Fox', [Z1]);
  const WAVE = item('iaaaaaaa2', 'Wave', [Z1]);
  const OWL = item('iaaaaaaa3', 'Owl', [Z1, Z2]);
  const LUNGS = zone(Z1, { label: 'Lungs' });
  const HEART = zone(Z2, { x: 6000 });
  const server = (over: Parameters<typeof board>[0] = {}) =>
    new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [LUNGS, HEART], items: [FOX, WAVE, OWL], ...over }) })]);
  // A board the server lets a published block keep: a course picture, zones and a real item.
  function publishable() {
    const s = server({ background: { file: 'map.png', description: '' } });
    s.assets = [{ id: 1, filename: 'map.png' }];
    return s;
  }
  const card = () => cards()[0]!;
  const ask = () => card().querySelector<HTMLElement>('.board-ask');
  const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
  const lines = () => [...card().querySelectorAll('.board-items li')].map((li) => `${text(li.querySelector('.board-text'))} ${text(li.querySelector('.board-to'))}`);
  const click = async (el: HTMLElement | null | undefined) => { el!.click(); await settle(); };
  const field = (name: string) => topPanel().querySelector<HTMLInputElement>(`[name="${name}"]`)!;

  it('deleting a zone names the items that become decoys and sends them', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    // The question shows under the zones, before the items.
    expect(ask()!.compareDocumentPosition(card().querySelector('.board-items')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text(ask())).toContain('Delete Zone 1? These items then become decoys: Fox, Wave.');
    expect(boardWrites(s)).toEqual([]);
    await click(byName(ask()!, 'Delete'));
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'delete_zone', key: Z1, before: LUNGS, decoys: ['iaaaaaaa1', 'iaaaaaaa2'],
    }]);
    expect(lines()).toEqual(['Fox → decoy', 'Wave → decoy', 'Owl → 1']);
    expect(ask()).toBeNull();
    // Focus goes to the zone that took its place.
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 1'));
    // The zone left takes number 1 in the card and in the item dialog.
    expect([...card().querySelectorAll('.board-zones li .board-name')].map((n) => text(n))).toEqual(['1. no label']);
    await click(byName(card(), 'Edit item "Owl"'));
    expect([...topPanel().querySelectorAll('.item-zone')].map((l) => text(l))).toEqual(['1. no label']);
  });

  it('a zone no item depends on is deleted without a decoy line; Cancel keeps it', async () => {
    const s = server({ items: [OWL] });
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 2'));
    expect(text(ask())).toContain('Delete Zone 2?');
    expect(text(ask())).not.toContain('decoys');
    await click(byName(ask()!, 'Cancel'));
    expect(ask()).toBeNull();
    expect(document.activeElement).toBe(byName(card(), 'Delete zone 2'));
    await click(byName(card(), 'Delete zone 2'));
    await click(byName(ask()!, 'Delete'));
    expect((boardWrites(s)[0]!.body as { decoys: string[] }).decoys).toEqual([]);
    expect(card().querySelectorAll('.board-zones li')).toHaveLength(1);
    // The last zone gone: focus goes to the one before it.
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 1'));
  });

  it('a zone delete refused as changed reloads the board', async () => {
    const s = server({ items: [] });
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 2'));
    // Another tab put an item in zone 2 meanwhile: the shown decoys are out of date.
    s.questions[0]!.board!.items = [item('iaaaaaaa9', 'Hawk', [Z2])];
    await click(byName(ask()!, 'Delete'));
    expect(toastTexts()).toContain(STALE_DELETE);
    expect(card().querySelectorAll('.board-zones li')).toHaveLength(2);
    expect(lines()).toEqual(['Hawk → 2']);
    expect(document.activeElement).toBe(byName(card(), 'Delete zone 2'));
  });

  it('a published block hides adding and deleting; an item edit still saves', async () => {
    const s = publishable();
    await renderQuiz(s, { version: { state: 'published' } });
    for (const name of ['Add zone to question 1', 'Add item to question 1', 'Delete zone 1', 'Delete zone 2', 'Delete item "Fox"']) {
      expect(byName(card(), name)).toBeUndefined();
    }
    for (const name of ['Arrange zones of question 1', 'Edit zone 1', 'Edit item "Fox"', 'Change picture of question 1', 'Edit board settings of question 1']) {
      expect(byName(card(), name)).toBeDefined();
    }
    await click(byName(card(), 'Edit item "Fox"'));
    typeInto(field('text'), 'Fox two');
    await click(byName(topPanel(), 'Save'));
    expect(boardWrites(s)).toHaveLength(1);
    expect(lines()[0]).toBe('Fox two → 1');
  });

  it('a published board the server cannot keep refuses the save, as the server does', async () => {
    // No picture: the real route answers 422 for a published block.
    const s = server({ background: null });
    await renderQuiz(s, { version: { state: 'published' } });
    await click(byName(card(), 'Edit item "Fox"'));
    typeInto(field('text'), 'Fox two');
    await click(byName(topPanel(), 'Save'));
    expect(text(topPanel().querySelector('.item-err'))).toBe('This question needs a picture.');
    expect(lines()[0]).toBe('Fox → 1');
  });

  it("a published item's zone change asks the key question", async () => {
    const s = publishable();
    await renderQuiz(s, { version: { state: 'published' } });
    await click(byName(card(), 'Edit item "Fox"'));
    await click(topPanel().querySelector<HTMLInputElement>(`input[name="zone"][value="${Z2}"]`));
    await click(byName(topPanel(), 'Save'));
    const foot = () => text(topPanel().querySelector('footer.modal-foot'));
    expect(foot()).toContain('Change the answer key?');
    expect(boardWrites(s)).toEqual([]);
    await click(byName(topPanel().querySelector('footer.modal-foot')!, 'Cancel'));
    expect(foot()).not.toContain('Change the answer key?');
    expect(boardWrites(s)).toEqual([]);
    await click(byName(topPanel(), 'Save'));
    await click(byName(topPanel(), 'Change key'));
    expect((boardWrites(s)[0]!.body as { value: { zones: string[] } }).value.zones).toEqual([Z1, Z2]);
    expect(lines()[0]).toBe('Fox → 1, 2');
  });

  it("a published item's text change saves without the key question; a draft zone change too", async () => {
    const s = publishable();
    await renderQuiz(s, { version: { state: 'published' } });
    await click(byName(card(), 'Edit item "Wave"'));
    typeInto(field('right'), 'Yes');
    await click(byName(topPanel(), 'Save'));
    expect(boardWrites(s)).toHaveLength(1);
    cleanup();
    const d = server();
    await renderQuiz(d);
    await click(byName(card(), 'Edit item "Fox"'));
    await click(topPanel().querySelector<HTMLInputElement>(`input[name="zone"][value="${Z2}"]`));
    await click(byName(topPanel(), 'Save'));
    expect(boardWrites(d)).toHaveLength(1);
  });

  it('an archived version shows the board without controls', async () => {
    await renderQuiz(publishable(), { version: { state: 'archived' } });
    expect(section(card()).querySelectorAll('button')).toHaveLength(0);
    expect(lines()).toEqual(['Fox → 1', 'Wave → 1', 'Owl → 1, 2']);
  });
});

// ---- Review round 1 (Task 7) ----
describe('review t7 round 1', () => {
const FOX = item('iaaaaaaa1', 'Fox', [Z1]);
const WAVE = item('iaaaaaaa2', 'Wave', [Z1]);
const OWL = item('iaaaaaaa3', 'Owl', [Z1, Z2]);
const LUNGS = zone(Z1, { label: 'Lungs' });
const HEART = zone(Z2, { x: 6000 });
const server = (over: Partial<AuthorBoard> = {}) =>
  new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [LUNGS, HEART], items: [FOX, WAVE, OWL], ...over }) })]);
function publishable(over: Partial<AuthorBoard> = {}) {
  const s = server({ background: { file: 'map.png', description: '' }, ...over });
  s.assets = [{ id: 1, filename: 'map.png' }];
  return s;
}
const PUBLISHED = { version: { state: 'published' as const } };
const card = () => cards()[0]!;
const ask = () => card().querySelector<HTMLElement>('.board-ask');
const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
const lines = () => [...card().querySelectorAll('.board-items li')].map((li) => `${text(li.querySelector('.board-text'))} ${text(li.querySelector('.board-to'))}`);
const click = async (el: HTMLElement | null | undefined) => { el!.click(); await settle(); };
const field = (name: string) => topPanel().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const zoneBox = (key: string) => topPanel().querySelector<HTMLInputElement>(`input[name="zone"][value="${key}"]`);
const foot = () => topPanel().querySelector<HTMLElement>('footer.modal-foot')!;
const dialogOpen = () => !!document.querySelector('section.modal-panel [name="text"]');
const KEY = 'Change the answer key?';
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

// Opens Fox in a published block, ticks zone 2 and presses Save: the key question is open.
async function askKey(s: QuizServer) {
  const r = await renderQuiz(s, PUBLISHED);
  await click(byName(card(), 'Edit item "Fox"'));
  await click(zoneBox(Z2));
  // A real click focuses Save (Chrome); jsdom's click does not.
  byName(topPanel(), 'Save')!.focus();
  await click(byName(topPanel(), 'Save'));
  expect(text(foot())).toContain(KEY);
  return r;
}

describe('review t7 Fable r1: the key question in the item dialog', () => {
  it('Cancel puts focus on Save; Esc cancels too; Ctrl+S on the question sends nothing', async () => {
    const s = publishable();
    await askKey(s);
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    expect(topPanel().querySelector('.modal-body')!.hasAttribute('inert')).toBe(true);
    press(byName(foot(), 'Change key')!, 's', { ctrlKey: true });
    await settle();
    expect([boardWrites(s).length, text(foot())!.includes(KEY)]).toEqual([0, true]);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Save'));
    await click(byName(topPanel(), 'Save'));
    press(byName(foot(), 'Cancel')!, 'Escape');
    await settle();
    expect([dialogOpen(), text(foot())!.includes(KEY), boardWrites(s).length]).toEqual([true, false, 0]);
    expect(document.activeElement).toBe(byName(topPanel(), 'Save'));
    expect(zoneBox(Z2)!.checked).toBe(true);
  });

  it('a save refused after "Change key" closes the question, shows the message and gives Save back', async () => {
    const s = publishable();
    await askKey(s);
    s.failNext('PATCH', /\/board$/, 422, 'made-up refusal');
    await click(byName(foot(), 'Change key'));
    expect(text(foot())).not.toContain(KEY);
    expect(text(topPanel().querySelector('.item-err'))).toBe('made-up refusal');
    expect(byName(foot(), 'Save')!.disabled).toBe(false);
    expect(document.activeElement).toBe(field('text'));
    expect(lines()[0]).toBe('Fox → 1');
    // The dialog is not stuck: Cancel asks to discard and closes.
    await click(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    expect(dialogOpen()).toBe(false);
  });

  it('a stale item after "Change key" reloads the board and closes the question', async () => {
    const s = publishable();
    await askKey(s);
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z1]);
    await click(byName(foot(), 'Change key'));
    expect(text(foot())).not.toContain(KEY);
    expect(lines()[0]).toBe('Wolf → 1');
    expect([dialogOpen(), byName(foot(), 'Save')!.disabled]).toEqual([true, false]);
    expect(document.activeElement).toBe(field('text'));
  });

  it('a stamp refusal after "Change key" asks "Keep mine" in its place; Keep mine saves the key', async () => {
    const s = publishable();
    await askKey(s);
    s.refuseNext('PATCH', /\/board$/, 8);
    await click(byName(foot(), 'Change key'));
    expect(text(foot())).toContain(CHANGED);
    expect(text(foot())).not.toContain(KEY);
    await click(byName(foot(), 'Keep mine'));
    const w = boardWrites(s);
    expect(w.map((c) => c.base)).toEqual([expect.any(String), '8']);
    expect(w[1]!.body).toEqual(w[0]!.body);
    expect(lines()[0]).toBe('Fox → 1, 2');
    expect(dialogOpen()).toBe(false);
  });

  it('the right to save goes while the key question is open: "Change key" sends nothing and focus stays in the dialog', async () => {
    const s = publishable();
    const r = await askKey(s);
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    await click(byName(foot(), 'Change key'));
    expect([boardWrites(s).length, text(foot())!.includes(KEY), dialogOpen()]).toEqual([0, false, true]);
    expect(document.activeElement).toBe(field('text'));
  });

  it('zones stored out of board order are no key change: a text edit saves without the question', async () => {
    const s = publishable({ items: [item('iaaaaaaa1', 'Fox', [Z2, Z1])] });
    await renderQuiz(s, PUBLISHED);
    await click(byName(card(), 'Edit item "Fox"'));
    typeInto(field('text'), 'Fox two');
    await click(byName(topPanel(), 'Save'));
    expect(boardWrites(s)).toHaveLength(1);
    expect(lines()).toEqual(['Fox two → 1, 2']);
  });
});

describe('review t7 Fable r1: zone delete on the card', () => {
  it('deleting the only zone puts focus on + Add zone', async () => {
    const s = server({ zones: [LUNGS], items: [FOX] });
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Delete'));
    expect(card().querySelectorAll('.board-zones li')).toHaveLength(0);
    expect(document.activeElement).toBe(byName(card(), 'Add zone to question 1'));
  });

  it('after a zone question, an item delete asks under the items again', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Cancel'));
    await click(byName(card(), 'Delete item "Owl"'));
    expect(text(ask())).toContain('Delete the item "Owl"?');
    expect(before(card().querySelector('.board-items')!, ask()!)).toBe(true);
  });

  it('a zone 🗑 while an item question waits brings that question back, where it was', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Owl"'));
    byName(card(), 'Delete zone 1')!.focus();
    await click(byName(card(), 'Delete zone 1'));
    expect(text(ask())).toContain('Delete the item "Owl"?');
    expect(before(card().querySelector('.board-items')!, ask()!)).toBe(true);
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
    // And the other way round.
    await click(byName(ask()!, 'Cancel'));
    await click(byName(card(), 'Delete zone 2'));
    byName(card(), 'Delete item "Fox"')!.focus();
    await click(byName(card(), 'Delete item "Fox"'));
    expect(text(ask())).toContain('Delete Zone 2?');
    expect(before(ask()!, card().querySelector('.board-items')!)).toBe(true);
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
    expect(boardWrites(s)).toEqual([]);
  });

  it('long item names are cut in the decoy line', async () => {
    await renderQuiz(server({ items: [item('iaaaaaaa1', 'A'.repeat(60), [Z1])] }));
    await click(byName(card(), 'Delete zone 1'));
    expect(text(ask())).toContain(`These items then become decoys: ${'A'.repeat(40)}….`);
  });

  it('a stamp refusal on a zone delete asks "Delete anyway?" under the zones and resends the same delete', async () => {
    const s = server();
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Delete'));
    expect(text(ask())).toContain(`${CHANGED} Delete anyway?`);
    expect(byName(ask()!, 'Reload')).toBeUndefined();
    expect(before(ask()!, card().querySelector('.board-items')!)).toBe(true);
    expect([byName(card(), 'Delete zone 1')!.disabled, byName(card(), 'Delete zone 2')!.title]).toEqual([false, ANSWER_FIRST]);
    await click(byName(ask()!, 'Delete anyway'));
    const w = boardWrites(s);
    expect(w.map((c) => c.base)).toEqual([expect.any(String), '8']);
    expect(w[1]!.body).toEqual(w[0]!.body);
    expect(card().querySelectorAll('.board-zones li')).toHaveLength(1);
    expect(ask()).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe('review t7 Fable r1: races the brief names', () => {
  it('a navigation while the key question is open is refused and brings the question back', async () => {
    const s = publishable();
    const r = await renderQuiz(s, { ...PUBLISHED, page: true });
    await click(byName(card(), 'Edit item "Fox"'));
    await click(zoneBox(Z2));
    await click(byName(topPanel(), 'Save'));
    const was = location.pathname;
    byName(topPanel(), 'Close')!.focus();
    const nav = navigate('/t7-elsewhere');
    await settle();
    await nav;
    expect([location.pathname, text(foot())!.includes(KEY), boardWrites(s).length, r.anyDirty()]).toEqual([was, true, 0, 'true']);
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    // Esc on × brings it back too.
    byName(topPanel(), 'Close')!.focus();
    press(byName(topPanel(), 'Close')!, 'Escape');
    await settle();
    expect([dialogOpen(), text(foot())!.includes(KEY)]).toEqual([true, true]);
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
  });

  it('while the key change is sent nothing closes the dialog; a failure after the window closed is still reported', async () => {
    const s = publishable();
    const gate = s.hold('PATCH', /\/board$/);
    const r = await askKey(s);
    await click(byName(foot(), 'Change key'));
    const busy = byName(foot(), 'Change key')!;
    expect([busy.getAttribute('aria-busy'), document.activeElement === busy]).toEqual(['true', true]);
    press(busy, 'Escape');
    press(busy, 's', { ctrlKey: true });
    await click(byName(topPanel(), 'Close'));
    await settle();
    expect([dialogOpen(), boardWrites(s).length]).toEqual([true, 1]);
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });

  it('the right to delete goes while a zone question is open: Cancel and Delete leave focus off <body>', async () => {
    for (const answer of ['Cancel', 'Delete']) {
      const s = server();
      const r = await renderQuiz(s);
      await click(byName(card(), 'Delete zone 1'));
      const published = mkVersion({ state: 'published' });
      r.props.modal.version = published;
      r.props.modal.perms = versionPermissions(published);
      await settle();
      expect(byName(card(), 'Delete zone 1')).toBeUndefined();
      await click(byName(ask()!, answer));
      expect([boardWrites(s).length, ask(), card().querySelectorAll('.board-zones li').length]).toEqual([0, null, 2]);
      expect(document.activeElement).not.toBe(document.body);
      cleanup();
    }
  });

  it('a zone delete that ends after the window closed says nothing on success and reports a failure', async () => {
    const s = server();
    const gate = s.hold('PATCH', /\/board$/);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Delete'));
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });
});

describe('review t7 Fable r1: the harness answers a zone delete as the server does', () => {
  const stored = () => board({ zones: [LUNGS, HEART], items: [FOX, WAVE, OWL] });
  const del = (over: object = {}) => ({ part: 'delete_zone', key: Z1, before: LUNGS, decoys: [FOX.key, WAVE.key], ...over });

  it('decoys compare as a set', () => {
    const r = applyBoardWrite(stored(), del({ decoys: [WAVE.key, FOX.key] }));
    expect('board' in r && r.board!.zones.map((z) => z.key)).toEqual([Z2]);
    expect(applyBoardWrite(stored(), del({ decoys: [FOX.key] }))).toMatchObject({ status: 409 });
    expect(applyBoardWrite(stored(), del({ decoys: [FOX.key, WAVE.key, OWL.key] }))).toMatchObject({ status: 409 });
  });

  it('the zone as sent is compared, after rounding half to even and normalising', () => {
    expect(applyBoardWrite(stored(), del({ before: { ...LUNGS, label: 'Old' } }))).toMatchObject({ status: 409 });
    expect(applyBoardWrite(stored(), del({ before: { ...LUNGS, x: 1000.2 } }))).toMatchObject({ board: expect.anything() });
    expect(applyBoardWrite(stored(), del({ before: { ...LUNGS, x: 1000.5 } }))).toMatchObject({ board: expect.anything() });
    expect(applyBoardWrite(stored(), del({ before: { ...LUNGS, x: 1001.5 } }))).toMatchObject({ status: 409 });
  });

  it('the key leaves every item; a key already gone is a success', () => {
    const r = applyBoardWrite(stored(), del());
    expect('board' in r && r.board!.items.map((i) => i.zones)).toEqual([[], [], [Z2]]);
    expect(applyBoardWrite(stored(), del({ key: 'zgone0001', before: zone('zgone0001'), decoys: [] }))).toEqual({ board: null });
  });

  it('the route in a published block: the structure rule first, then the publish rules', async () => {
    const patch = async (s: QuizServer, body: object) => {
      const r = await s.handle('/api/questions/1/board', { method: 'PATCH', body: JSON.stringify(body) });
      return [r.status, ((await r.json()) as { detail?: string }).detail];
    };
    // No picture: still the structure rule, as published_problem runs first.
    const bare = server({ background: null });
    bare.published = true;
    expect(await patch(bare, del())).toEqual([422, 'Zones can be added, deleted or reordered only in a draft block.']);
    expect(await patch(bare, { part: 'delete_item', key: FOX.key, before: { key: FOX.key, text: 'Fox', zones: [Z1], right: '', wrong: '' } }))
      .toEqual([422, 'Items can be added, deleted or reordered only in a draft block.']);
    // A picture that is not among the course files.
    const lost = server({ background: { file: 'map.png', description: '' } });
    lost.assets = [];
    lost.published = true;
    expect(await patch(lost, { part: 'settings', before: { one_per_zone: false, show_labels: true, show_borders: true },
      value: { one_per_zone: false, show_labels: false, show_borders: true } }))
      .toEqual([422, "This question needs its picture 'map.png', which is not among the course files."]);
  });
});

describe('review t7 Opus/Fable r1: more of the key question and the harness', () => {
  it('Cancel on the key question keeps a shown error and returns focus to where Save came from', async () => {
    const s = publishable();
    await renderQuiz(s, PUBLISHED);
    await click(byName(card(), 'Edit item "Fox"'));
    // A stale save first, so the dialog shows the stale note.
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z1]);
    await click(byName(topPanel(), 'Save'));
    expect(topPanel().querySelector('.item-err')).not.toBeNull();
    await click(zoneBox(Z2));
    // Enter in the text field saves: the question opens; Cancel goes back to the field and keeps the note.
    press(field('text'), 'Enter');
    await settle();
    expect(text(foot())).toContain(KEY);
    await click(byName(foot(), 'Cancel'));
    expect(topPanel().querySelector('.item-err')).not.toBeNull();
    expect(document.activeElement).toBe(field('text'));
  });

  it('the harness answers an archived version with 409, and each render sets the block state', async () => {
    const s = publishable();
    await renderQuiz(s, { version: { state: 'archived' } });
    const r = await s.handle('/api/questions/1/board', { method: 'PATCH', body: JSON.stringify(
      { part: 'settings', before: { one_per_zone: false, show_labels: true, show_borders: true }, value: { one_per_zone: false, show_labels: false, show_borders: true } }) });
    expect([r.status, ((await r.json()) as { detail: string }).detail]).toEqual([409, 'Cannot edit questions in archived versions']);
    cleanup();
    await renderQuiz(s);
    expect([s.published, s.archived]).toEqual([false, false]);
  });
});

// Fox open in a published block with zone 2 ticked; Ctrl+S from `from()` opens the key question.
async function askFrom(s: QuizServer, from: () => HTMLElement) {
  const r = await renderQuiz(s, PUBLISHED);
  await click(byName(card(), 'Edit item "Fox"'));
  await click(zoneBox(Z2));
  const el = from();
  if (el === document.body) (document.activeElement as HTMLElement | null)?.blur(); else el.focus();
  expect(document.activeElement).toBe(el);
  press(el, 's', { ctrlKey: true });
  await settle();
  expect(text(foot())).toContain(KEY);
  return r;
}

describe('review t7 Fable r2: Cancel on the key question goes back to where Save came from', () => {
  it('Ctrl+S with focus on <body>: Cancel puts focus on Save, never back on <body>', async () => {
    const s = publishable();
    await askFrom(s, () => document.body);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Save'));
    expect(boardWrites(s)).toEqual([]);
  });

  it('Ctrl+S on a zone box: Cancel puts focus back on that box', async () => {
    const s = publishable();
    await askFrom(s, () => zoneBox(Z2)!);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(zoneBox(Z2));
    expect(zoneBox(Z2)!.checked).toBe(true);
  });

  it('Ctrl+S on ×: Cancel puts focus back on ×', async () => {
    const s = publishable();
    await askFrom(s, () => byName(topPanel(), 'Close')!);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Close'));
  });

  it('Ctrl+S on the footer Cancel (it is drawn anew): focus goes to a control of the dialog, not <body>', async () => {
    const s = publishable();
    await askFrom(s, () => byName(foot(), 'Cancel')!);
    await click(byName(foot(), 'Cancel'));
    // The old Cancel is gone with the footer: Save takes it.
    expect(document.activeElement).toBe(byName(topPanel(), 'Save'));
  });

  it('the right to save goes while it asks, Save came from the text field: focus goes back to the field', async () => {
    const s = publishable();
    const r = await askFrom(s, () => field('text'));
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    await click(byName(foot(), 'Change key'));
    expect([boardWrites(s).length, text(foot())!.includes(KEY)]).toEqual([0, false]);
    expect(document.activeElement).toBe(field('text'));
  });

  it('after "Change key" and a refusal, the error shows and the next key question keeps it until it is confirmed', async () => {
    const s = publishable();
    await askFrom(s, () => field('text'));
    s.failNext('PATCH', /\/board$/, 422, 'made-up refusal');
    await click(byName(foot(), 'Change key'));
    expect(text(topPanel().querySelector('.item-err'))).toBe('made-up refusal');
    press(field('text'), 'Enter');
    await settle();
    expect([text(foot())!.includes(KEY), text(topPanel().querySelector('.item-err'))]).toEqual([true, 'made-up refusal']);
    const gate = s.hold('PATCH', /\/board$/);
    await click(byName(foot(), 'Change key'));
    expect(topPanel().querySelector('.item-err')).toBeNull();
    gate.release();
    await settle();
    expect(boardWrites(s)).toHaveLength(2);
  });
});

describe('review t7 Fable r2: the zone being deleted', () => {
  it('while "Delete anyway?" waits, the zone\'s own 🗑 keeps its title and brings the question back', async () => {
    const s = server();
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Delete'));
    expect(text(ask())).toContain(`${CHANGED} Delete anyway?`);
    const own = byName(card(), 'Delete zone 1')!;
    expect([own.disabled, own.title]).toEqual([false, 'Delete zone']);
    own.focus();
    await click(own);
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
    expect(boardWrites(s)).toHaveLength(1);
  });

  it('while a zone delete is sent, its own 🗑 stays enabled and every other 🗑, ✎ and + waits', async () => {
    const s = server();
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Delete'));
    const off = (name: string) => byName(card(), name)!.disabled;
    expect([off('Delete zone 1'), off('Delete zone 2'), off('Delete item "Fox"'), off('Edit zone 1'), off('Edit item "Fox"'),
      off('Add zone to question 1'), off('Add item to question 1')]).toEqual([false, true, true, true, true, true, true]);
    expect(byName(card(), 'Delete zone 1')!.title).toBe('Delete zone');
    gate.release();
    await settle();
    expect(card().querySelectorAll('.board-zones li')).toHaveLength(1);
    expect(off('Delete item "Fox"')).toBe(false);
  });
});

describe('review t7 Opus r2: Save clicked with focus on the panel (Safari)', () => {
  it('Cancel on the key question puts focus on Save, not on the panel', async () => {
    const s = publishable();
    await renderQuiz(s, PUBLISHED);
    await click(byName(card(), 'Edit item "Fox"'));
    await click(zoneBox(Z2));
    // Safari does not focus a clicked button: focus stays on the panel.
    topPanel().focus();
    await click(byName(topPanel(), 'Save'));
    expect(text(foot())).toContain(KEY);
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Save'));
  });
});

describe('review t7 Codex r1', () => {
  it('a zone delete that succeeds after the window closed says nothing', async () => {
    const s = server();
    const gate = s.hold('PATCH', /\/board$/);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Delete zone 1'));
    await click(byName(ask()!, 'Delete'));
    r.closeModal();
    gate.release();
    await settle(); await settle();
    expect(toastTexts()).toEqual([]);
    expect(s.questions[0]!.board!.zones.map((z) => z.key)).toEqual([Z2]);
  });

});

// Pins for the backlog item on refusal questions behind dialogs: the card ✎ is the focus fallback.
describe('review t7 r4/r5: focus never lands on <body> while the question is busy', () => {
  const trash = (r: HTMLElement) => r.querySelector<HTMLButtonElement>('button[data-glyph="trash"]')!;
  const keyLine = (c: HTMLElement) => c.querySelector<HTMLElement>('.ans-ask .inline-confirm');
  const btn = (root: HTMLElement | null, k: 'confirm' | 'cancel') => root!.querySelector<HTMLButtonElement>(`button.${k}`)!;
  const choice = () => new QuizServer([q({ id: 1, type: 'multiple_choice' }), q({ id: 2 })], [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C')]);
  const settle3 = async () => { for (let i = 0; i < 3; i++) await settle(); };

  it('Cancel on "Delete anyway?" for an answer deleted elsewhere: focus goes to the card\'s Edit question', async () => {
    const s = choice();
    s.refuseNext('DELETE', /^\/api\/options\/13$/);
    await renderQuiz(s);
    const t = trash(rows(cards()[0]!)[2]!);
    t.focus(); t.click();
    await settle();
    s.options = s.options.filter((o) => o.id !== 13);
    const cancel = btn(keyLine(cards()[0]!), 'cancel');
    cancel.focus(); cancel.click();
    await settle3();
    expect(rows(cards()[0]!).length).toBe(2);
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
  });

  it('the ✎ that holds focus is never disabled under it while the answers are re-read', async () => {
    const s = choice();
    s.refuseNext('DELETE', /^\/api\/options\/13$/);
    const r = await renderQuiz(s);
    const t = trash(rows(cards()[0]!)[2]!);
    t.focus(); t.click();
    await settle();
    const v = mkVersion({ state: 'published' });
    r.props.modal.version = v;
    r.props.modal.perms = versionPermissions(v);
    await settle();
    const gate = s.hold('GET', /\/api\/questions\/1\/options$/);
    const cancel = btn(keyLine(cards()[0]!), 'cancel');
    cancel.focus(); cancel.click();
    await settle();
    const a = document.activeElement as HTMLButtonElement;
    expect(a).toBe(byName(cards()[0]!, 'Edit question 1'));
    expect(a.disabled).toBe(false);
    gate.release();
    await settle3();
  });

  const marker = (r: HTMLElement) => r.querySelector<HTMLButtonElement>('button.ans-mark')!;
  const cardAsk = (c: HTMLElement) => c.querySelector<HTMLElement>('.qask .inline-confirm');
  const tap = async (b: HTMLButtonElement | null | undefined) => { b!.focus(); b!.click(); await settle(); };

  it('"Delete question 1?" cancelled while a marker of question 1 is saved: focus on its ✎', async () => {
    const s = choice();
    const gate = s.hold('PATCH', /\/api\/options\/12$/);
    await renderQuiz(s);
    await tap(byName(cards()[0]!, 'Delete question 1'));
    marker(rows(cards()[0]!)[1]!).click();
    await settle();
    await tap(cardAsk(cards()[0]!)!.querySelector<HTMLButtonElement>('button.cancel'));
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
    gate.release();
    await settle3();
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
  });

  it('Delete confirmed while a marker of question 1 is saved (withdrawn): focus on its ✎', async () => {
    const s = choice();
    const gate = s.hold('PATCH', /\/api\/options\/12$/);
    await renderQuiz(s);
    await tap(byName(cards()[0]!, 'Delete question 1'));
    marker(rows(cards()[0]!)[1]!).click();
    await settle();
    await tap(cardAsk(cards()[0]!)!.querySelector<HTMLButtonElement>('button.confirm'));
    await settle();
    expect(s.writes().filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
    gate.release();
    await settle3();
  });

  it('a refused marker cancelled while an answer move is saved: focus on its ✎', async () => {
    const s = choice();
    s.refuseNext('PATCH', /\/api\/options\/12$/);
    const gate = s.hold('POST', /\/options\/reorder$/);
    await renderQuiz(s);
    await tap(marker(rows(cards()[0]!)[1]!));
    byName(rows(cards()[0]!)[0]!, 'Move answer "A" down')!.click();
    await settle();
    await tap(keyLine(cards()[0]!)!.querySelector<HTMLButtonElement>('button.cancel'));
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
    gate.release();
    await settle3();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('board: "Delete question 1?" cancelled while its zone delete is saved: focus on its ✎', async () => {
    const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1), zone(Z2, { x: 6000 })] }) }), q({ id: 2 })], [opt(21, 2, 'One', true)]);
    const gate = s.hold('PATCH', /\/questions\/1\/board$/);
    await renderQuiz(s);
    await tap(byName(cards()[0]!, 'Delete question 1'));
    byName(cards()[0]!, 'Delete zone 1')!.click();
    await settle();
    byName(cards()[0]!.querySelector<HTMLElement>('.board-ask')!, 'Delete')!.click();
    await settle();
    await tap(cardAsk(cards()[0]!)!.querySelector<HTMLButtonElement>('button.cancel'));
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
    gate.release();
    await settle3();
  });
});
});

describe('BoardAnswers: the empty picture box', () => {
  it('read-only: an empty box has its text and no button', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null }) })]), { version: { state: 'archived' } });
    expect(text(cards()[0]!.querySelector('.board-pic'))).toBe('No picture yet');
    expect(cards()[0]!.querySelector('.board-pic button')).toBeNull();
  });

  it('the zones dialog draws the empty box with no button', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null, zones: [zone(Z1)] }) })]));
    byName(cards()[0]!, 'Arrange zones of question 1')!.click();
    await settle();
    expect(topPanel().querySelector('.board-pic')).not.toBeNull();
    expect(topPanel().querySelector('.board-pic button')).toBeNull();
  });

  it('the empty box sits above the zone outlines and scrolls when small', () => {
    const css = boardPictureSource.slice(boardPictureSource.indexOf('<style>'));
    const r = css.match(/\.board-empty-pic\s*\{([^}]*)\}/)?.[1] ?? '';
    for (const d of ['position: absolute;', 'inset: 0;', 'z-index: 1;', 'overflow: auto;']) expect(r).toContain(d);
    // The inner pair centres in a roomy box and starts at the top of a small one.
    const inner = css.match(/\.board-empty-in\s*\{([^}]*)\}/)?.[1] ?? '';
    for (const d of ['margin: auto;', 'flex-direction: column;', 'gap: 8px;']) expect(inner).toContain(d);
  });
});

describe('BoardAnswers: the picture comes first', () => {
  const ZA = zone(Z1);
  const FOXA = item('iaaaaaaa1', 'Fox', [Z1]);
  const one = (b: AuthorBoard) => new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]);
  const c = () => cards()[0]!;
  const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('no picture: no adding, no Arrange, both frames ask for a picture', async () => {
    await renderQuiz(one(board({ background: null })));
    for (const name of ['Add zone to question 1', 'Add item to question 1', 'Arrange zones of question 1']) expect(byName(c(), name)).toBeUndefined();
    expect([...c().querySelectorAll('.board-none')].map((e) => text(e))).toEqual(['Choose a picture first', 'Choose a picture first']);
    expect(c().querySelector('.board-bg, .board-pic-line')).toBeNull();
    expect(byName(c(), 'Choose picture for question 1')).toBeDefined();
  });

  it('read-only with no picture: the empty frames say None yet, not what the viewer cannot do', async () => {
    await renderQuiz(one(board({ background: null })), { version: { state: 'archived' } });
    expect([...c().querySelectorAll('.board-none')].map((e) => text(e))).toEqual(['None yet', 'None yet']);
  });

  it('deleting the last imported zone with no picture: focus goes to Choose picture…', async () => {
    const click = async (el: HTMLElement | null | undefined) => { el!.click(); await settle(); };
    await renderQuiz(one(board({ background: null, zones: [ZA] })));
    await click(byName(c(), 'Delete zone 1'));
    await click(byName(c().querySelector<HTMLElement>('.board-ask')!, 'Delete'));
    expect(document.activeElement).toBe(c().querySelector('[data-action="board-pick"]'));
  });

  it('no picture with an imported zone and item: they stay editable, Arrange is there, adding is not', async () => {
    await renderQuiz(one(board({ background: null, zones: [ZA], items: [FOXA] })));
    for (const name of ['Edit zone 1', 'Delete zone 1', 'Edit item "Fox"', 'Delete item "Fox"', 'Arrange zones of question 1']) {
      expect(byName(c(), name)).toBeDefined();
    }
    for (const name of ['Add zone to question 1', 'Add item to question 1']) expect(byName(c(), name)).toBeUndefined();
  });

  it('with a picture: the line under the preview, its description, Zones first on the right', async () => {
    await renderQuiz(one(board({ background: { file: 'map.png', description: 'A map' } })));
    const sec = section(c());
    const line = sec.querySelector('.board-preview .board-pic-line')!;
    expect(text(line)).toBe('map.png · Change picture…');
    expect(follows(sec.querySelector('.board-preview .board-pic')!, line)).toBe(true);
    expect(text(line.nextElementSibling)).toBe('A map');
    expect(byName(c(), 'Change picture of question 1')).toBe(line.querySelector('button.board-change'));
    expect(text(sec.querySelector('.board-parts .board-head'))).toBe('Zones · Arrange zones…');
    for (const name of ['Add zone to question 1', 'Add item to question 1']) expect(byName(c(), name)).toBeDefined();
  });

  it('read-only: the line names the file, with no button', async () => {
    await renderQuiz(one(board()), { version: { state: 'archived' } });
    expect(text(c().querySelector('.board-pic-line'))).toBe('map.png');
    expect(c().querySelector('.board-pic-line button')).toBeNull();
  });

  it('a no-picture, no-zone board shows at 4:3, up to 320 px wide', async () => {
    await renderQuiz(one(board({ background: null, frame: { width: 300, height: 600 } })));
    expect(c().querySelector<HTMLElement>('.board-pic')!.getAttribute('style')).toContain('aspect-ratio: 800 / 600');
    expect(c().querySelector<HTMLElement>('.board-pic-box')!.style.maxWidth).toBe('320px');
  });

  it('the box and the line carry their labels', async () => {
    await renderQuiz(one(board({ background: null })));
    expect(text(c().querySelector('.board-pic .board-empty-pic p'))).toBe('No picture yet');
    expect(c().querySelector('[data-action="board-pick"]')!.getAttribute('aria-label')).toBe('Choose picture for question 1');
  });
});
