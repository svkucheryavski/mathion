import { describe, it, expect, afterEach, vi } from 'vitest';
import { fakeSizes, realSizes } from './support/fakeSizes';
import { mount, unmount, flushSync } from 'svelte';
import BoardPicture from '../components/editor/quiz/board/BoardPicture.svelte';
import {
  QuizServer, q, board, renderQuiz, cleanup, settle, panel, topPanel, cards, byName, typeInto, text,
} from './support/quizHarness.svelte';
import type { AuthorItem, AuthorZone } from '../lib/dnd/authoring';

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

describe('BoardAnswers: the card section', () => {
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
    expect(hints(card)).toEqual(['No background picture yet', 'No zones yet', 'No items yet']);
    expect(section(card)).not.toBeNull();
  });

  it('the card lists zones, items and settings', async () => {
    const b = board({
      background: { file: 'map.png', description: 'A map' },
      zones: [zone(Z1, { description: 'Left side' }), zone(Z2, { label: 'Sea', x: 6000 })],
      items: [item('iaaaaaaa1', 'Fox', [Z2, Z1]), item('iaaaaaaa2', 'Cloud', [])],
      one_per_zone: true, show_labels: false,
    });
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]));
    const sec = section(cards()[0]!);
    expect(text(sec.querySelector('.board-bg'))).toBe('Background: map.png · Change');
    expect(text(sec.querySelector('.board-bg-desc'))).toBe('A map');
    expect([...sec.querySelectorAll('.board-zones li')].map((li) => text(li))).toEqual(['Zone 1 Left side', 'Zone 2, Sea']);
    expect([...sec.querySelectorAll('.board-items li')].map((li) => text(li))).toEqual(['Fox → 1, 2', 'Cloud → decoy']);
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
    const b = board({ show_borders: false });
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: b })]));
    const sec = section(cards()[0]!);
    expect(text(sec.querySelector('.board-settings'))).toBe('Any number per zone · labels shown · borders hidden');
    expect(text(sec.querySelector('.board-bg'))).toBe('Background: none · Choose');
    expect(sec.querySelector('.board-bg-desc')).toBeNull();
    expect([...sec.querySelectorAll('.board-head, .board-none')].map((e) => text(e))).toEqual(['Zones · Arrange zones…', 'None yet', 'Items', 'None yet']);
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
      q({ id: 3, type: 'drag_and_drop', board: board() }),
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
    expect(text(c3!.querySelector('.board-pic .board-fallback'))).toBe('No background picture yet');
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
    const pre = (c: HTMLElement) => c.querySelector<HTMLElement>('.board-preview')!.style.maxWidth;
    expect([pre(cards()[0]!), pre(cards()[1]!)]).toEqual(['160px', '320px']);
  });

  it('a very tall frame keeps its preview at most 320 px tall', async () => {
    await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ frame: { width: 100, height: 9000 } }) })]));
    const w = parseFloat(cards()[0]!.querySelector<HTMLElement>('.board-preview')!.style.maxWidth);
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
