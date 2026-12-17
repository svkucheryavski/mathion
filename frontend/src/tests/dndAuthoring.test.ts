import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  newKey, normaliseZone, newZone, toPercent, fromPercent, itemCore, zoneCore, shownText, itemLine, itemZones,
  decoysIfDeleted, oneZoneEach, boardHints, blankText, movedZone, resizedZone, drawnZone, shownFrame, removalOf,
  type AuthorBoard, type AuthorItem, type AuthorZone,
} from '../lib/dnd/authoring';

const Z1 = 'zaaaaaaa1';
const Z2 = 'zaaaaaaa2';
const Z3 = 'zaaaaaaa3';

function zone(key: string, over: Partial<AuthorZone> = {}): AuthorZone {
  return { key, label: '', description: '', x: 0, y: 0, w: 1000, h: 1000, ...over };
}
function item(key: string, text: string, zones: string[], over: Partial<AuthorItem> = {}): AuthorItem {
  return { key, text, text_html: text, zones, right: '', right_html: '', wrong: '', wrong_html: '', ...over };
}
function board(over: Partial<AuthorBoard> = {}): AuthorBoard {
  return {
    frame: { width: 800, height: 600 }, background: null, zones: [], items: [],
    one_per_zone: false, show_labels: true, show_borders: true, ...over,
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('newKey', () => {
  it('makes the pattern and skips taken keys', () => {
    const seen = new Set<string>();
    for (let n = 0; n < 200; n++) {
      const k = newKey('z', seen);
      expect(k).toMatch(/^z[a-z0-9]{8}$/);
      seen.add(k);
    }
    expect(newKey('i', [])).toMatch(/^i[a-z0-9]{8}$/);
  });

  it('draws again when the key is taken', () => {
    let call = 0;
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
      const bytes = a as unknown as Uint8Array;
      bytes.fill(call++ === 0 ? 0 : 1);
      return a;
    });
    const taken = newKey('z', []);
    call = 0;
    const next = newKey('z', [taken]);
    expect(next).not.toBe(taken);
    expect(next).toMatch(/^z[a-z0-9]{8}$/);
  });
});

describe('zones', () => {
  it('normaliseZone follows the server', () => {
    expect(normaliseZone(zone(Z1, { x: -5, y: 9950, w: 50, h: 20000 }))).toMatchObject({ x: 0, y: 9900, w: 100, h: 100 });
    expect(normaliseZone(zone(Z1, { x: 9000.6, w: 2000 }))).toMatchObject({ x: 9001, w: 999 });
  });

  it('newZone is 20 by 15 percent in the middle, with no label', () => {
    expect(newZone([])).toMatchObject({ label: '', description: '', x: 4000, y: 4250, w: 2000, h: 1500 });
    expect(newZone([]).key).toMatch(/^z[a-z0-9]{8}$/);
  });

  it('toPercent and fromPercent round trip', () => {
    expect([toPercent(1250), toPercent(700), toPercent(1), toPercent(0)]).toEqual(['12.5', '7', '0.01', '0']);
    expect([fromPercent('12.5'), fromPercent('7'), fromPercent('0.01'), fromPercent(' 3 ')]).toEqual([1250, 700, 1, 300]);
    expect(fromPercent('abc')).toBeNull();
    expect(fromPercent('')).toBeNull();
    expect(fromPercent('Infinity')).toBeNull();
    expect(fromPercent('1e307')).toBeNull();
    expect(fromPercent('12.345')).toBe(1235);
    expect([fromPercent('4.015'), fromPercent('1.005'), fromPercent('0.005')]).toEqual([402, 101, 1]);
    expect([fromPercent('10.075'), fromPercent('10.0049999')]).toEqual([1008, 1000]);
    expect([fromPercent('99.99499999999'), fromPercent('13.92499999999')]).toEqual([9999, 1392]);
    expect([fromPercent('.5'), fromPercent('-2.5'), fromPercent('0099.5'), fromPercent('1234567')]).toEqual([50, -250, 9950, 123456700]);
    expect([fromPercent('99.994999999999999'), fromPercent('99.995000000000000001')]).toEqual([9999, 10000]);
    expect(fromPercent('12.' + '9'.repeat(400))).toBe(1300);
    expect(['0x10', '1e', '1e2e3', '+', '.', '1e2', '5e-3', '12345678'].map(fromPercent)).toEqual([null, null, null, null, null, null, null, null]);
    expect(['+5', '5.', '-0.004'].map(fromPercent)).toEqual([500, 500, 0]);
    expect(['--5', '+-5', '- 5', '1.2.3', '..5'].map(fromPercent)).toEqual([null, null, null, null, null]);
    expect(fromPercent('-4.015')).toBe(-402);
  });

  it('fromPercent refuses a long pasted digit run at once', () => {
    const start = performance.now();
    expect(fromPercent('1'.repeat(100_000) + 'x')).toBeNull();
    expect(fromPercent('0.' + '1'.repeat(100_000) + 'x')).toBeNull();
    expect(performance.now() - start).toBeLessThan(300);
  });

  it('the cores keep only the fields the server takes', () => {
    const i = item('iaaaaaaa1', 'Fox', [Z1], { right: 'Yes', wrong: 'No' });
    expect(itemCore(i)).toEqual({ key: 'iaaaaaaa1', text: 'Fox', zones: [Z1], right: 'Yes', wrong: 'No' });
    const z = { ...zone(Z1), number: 3 } as AuthorZone;
    expect(zoneCore(z)).toEqual(zone(Z1));
  });
});

describe('more zone rules', () => {
  it('normaliseZone clamps and rounds every side, and keeps the rest', () => {
    const z = zone(Z1, { label: 'Sea', description: 'Blue' });
    expect(normaliseZone({ ...z, x: 12000, y: -5, w: 150.4, h: 20 })).toEqual({ ...z, x: 9900, y: 0, w: 100, h: 100 });
    expect(normaliseZone({ ...z, x: 10.4, y: 20.6, w: 300.6, h: 400.4 })).toEqual({ ...z, x: 10, y: 21, w: 301, h: 400 });
    expect(normaliseZone({ ...z, x: 9950, y: 9950, w: 100, h: 100 })).toEqual({ ...z, x: 9900, y: 9900, w: 100, h: 100 });
    expect(normaliseZone({ ...z, x: -500, y: 0, w: 10400, h: 10000 })).toEqual({ ...z, x: 0, y: 0, w: 10000, h: 10000 });
    expect(normaliseZone({ ...z, w: 300.4 }).w).toBe(300);
  });

  it('newZone skips taken keys', () => {
    let call = 0;
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
      (a as unknown as Uint8Array).fill(call++ === 0 ? 0 : 1);
      return a;
    });
    expect(newZone(['zaaaaaaaa']).key).toBe('zbbbbbbbb');
  });

  it('the percent helpers: two decimals at most, and only one plain number is read', () => {
    expect(toPercent(1250.4)).toBe('12.5');
    expect(['12,5', '12abc', '12.5%', '1 2', '   '].map(fromPercent)).toEqual([null, null, null, null, null]);
  });

  it('the cores take each field from its own place, with a new zones list', () => {
    const z = zone(Z1, { label: 'Sea', description: 'Blue', x: 1, y: 2, w: 3, h: 4 });
    expect(zoneCore(z)).toEqual(z);
    const i = item('iaaaaaaa1', 'Fox', [Z1]);
    expect(itemCore(i).zones).not.toBe(i.zones);
  });
});

describe('shownText', () => {
  it('drops spaces, controls and invisible characters at both ends only', () => {
    expect(shownText('\u200b \u00adSky\u200bblue\t\u2060\ufeff\u200b')).toBe('Sky\u200bblue');
    expect(shownText('\u200b\u00ad  ')).toBe('');
    expect(shownText('Sea')).toBe('Sea');
  });

  it('keeps a flag\'s tag characters and a direction mark at the end', () => {
    const england = 'England \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
    expect(shownText(england)).toBe(england);
    expect(shownText('\u05e9\u05dc\u05d5\u05dd!\u200e')).toBe('\u05e9\u05dc\u05d5\u05dd!\u200e');
  });
});

describe('names', () => {
  const b = board({
    zones: [zone(Z1), zone(Z2, { label: 'Sea' }), zone(Z3)],
    items: [item('iaaaaaaa1', 'Fox', [Z3, Z1]), item('iaaaaaaa2', 'Cloud', [])],
  });

  it('itemLine lists zone numbers in board order, or decoy', () => {
    expect(itemLine(b, b.items[0]!)).toBe('Fox → 1, 3');
    expect(itemLine(b, b.items[1]!)).toBe('Cloud → decoy');
    expect([itemZones(b, b.items[0]!), itemZones(b, b.items[1]!)]).toEqual(['1, 3', 'decoy']);
  });
});

describe('decoysIfDeleted', () => {
  it('lists only items left with no zone', () => {
    const b = board({
      zones: [zone(Z1), zone(Z2)],
      items: [
        item('iaaaaaaa1', 'Only one', [Z1]), item('iaaaaaaa2', 'Both', [Z1, Z2]),
        item('iaaaaaaa3', 'Decoy', []), item('iaaaaaaa4', 'Other', [Z2]),
      ],
    });
    expect(decoysIfDeleted(b, Z1)).toEqual(['iaaaaaaa1']);
    expect(decoysIfDeleted(b, Z2)).toEqual(['iaaaaaaa4']);
    const two = board({ zones: [zone(Z1)], items: [item('iaaaaaaa1', 'A', [Z1]), item('iaaaaaaa2', 'B', [Z1])] });
    expect(decoysIfDeleted(two, Z1)).toEqual(['iaaaaaaa1', 'iaaaaaaa2']);
  });
});

describe('oneZoneEach', () => {
  it('needs a different correct zone for every real item', () => {
    const zones = [zone(Z1), zone(Z2)];
    expect(oneZoneEach(board({ zones, items: [item('iaaaaaaa1', 'A', [Z1]), item('iaaaaaaa2', 'B', [Z1])] }))).toBe(false);
    expect(oneZoneEach(board({ zones, items: [item('iaaaaaaa1', 'A', [Z1, Z2]), item('iaaaaaaa2', 'B', [Z1])] }))).toBe(true);
    expect(oneZoneEach(board({ zones, items: [item('iaaaaaaa1', 'A', [Z1]), item('iaaaaaaa2', 'D', [])] }))).toBe(true);
  });
});

describe('boardHints', () => {
  const pic = { file: 'map.png', description: '' };

  it('a new board asks for its picture only', () => {
    expect(boardHints(board())).toEqual(['No picture yet']);
  });

  it('no picture keeps the decoy hint', () => {
    expect(boardHints(board({ items: [item('iaaaaaaa1', 'A', [])] }))).toEqual(['No picture yet', 'Every item is a decoy']);
  });

  it('(guard) a picture and empty lists still hint the lists', () => {
    expect(boardHints(board({ background: pic }))).toEqual(['No zones yet', 'No items yet']);
  });

  it('every item a decoy', () => {
    expect(boardHints(board({ background: pic, zones: [zone(Z1)], items: [item('iaaaaaaa1', 'A', [])] })))
      .toEqual(['Every item is a decoy']);
  });

  it('a zone with a side under 3 percent is very small', () => {
    const items = [item('iaaaaaaa1', 'A', [Z1])];
    expect(boardHints(board({ background: pic, zones: [zone(Z1, { w: 299 }), zone(Z2, { x: 5000, h: 299 })], items })))
      .toEqual(['Zone 1 is very small', 'Zone 2 is very small']);
    expect(boardHints(board({ background: pic, zones: [zone(Z1, { w: 300, h: 300 })], items }))).toEqual([]);
  });

  it('items with the same text in different zones', () => {
    const zones = [zone(Z1), zone(Z2, { x: 5000 })];
    const same = [item('iaaaaaaa1', 'Fox', [Z1]), item('iaaaaaaa2', ' Fox ', [Z2])];
    expect(boardHints(board({ background: pic, zones, items: same })))
      .toEqual(['Items with the same text go to different zones']);
    const alike = [item('iaaaaaaa1', 'Fox', [Z1, Z2]), item('iaaaaaaa2', 'Fox', [Z2, Z1])];
    expect(boardHints(board({ background: pic, zones, items: alike }))).toEqual([]);
    const partly = [item('iaaaaaaa1', 'Fox', [Z1, Z2]), item('iaaaaaaa2', 'Fox', [Z1, Z3])];
    expect(boardHints(board({ background: pic, zones: [...zones, zone(Z3, { x: 8000 })], items: partly })))
      .toEqual(['Items with the same text go to different zones']);
    const decoys = [item('iaaaaaaa1', 'Fox', []), item('iaaaaaaa2', 'Fox', []), item('iaaaaaaa3', 'Owl', [Z1])];
    expect(boardHints(board({ background: pic, zones, items: decoys }))).toEqual([]);
  });

  it('zones with almost the same centre', () => {
    const items = [item('iaaaaaaa1', 'A', [Z1])];
    const big = zone(Z1, { x: 1000, y: 1000, w: 4000, h: 4000 });
    const inner = zone(Z2, { x: 2500, y: 2500, w: 1000, h: 1000 });
    expect(boardHints(board({ background: pic, zones: [big, zone(Z3, { x: 6000 }), inner], items })))
      .toEqual(['Zone 3 has almost the same centre as Zone 1']);
    const near = zone(Z2, { x: 2999, y: 2501, w: 1000, h: 1000 });
    expect(boardHints(board({ background: pic, zones: [big, near], items })))
      .toEqual(['Zone 2 has almost the same centre as Zone 1']);
    const off = zone(Z2, { x: 3000, y: 2500, w: 1000, h: 1000 });
    expect(boardHints(board({ background: pic, zones: [big, off], items }))).toEqual([]);
  });

  it('the centre rule holds on both axes, for any zone shape, one line per zone', () => {
    const items = [item('iaaaaaaa1', 'A', [Z1])];
    const hints = (...zones: AuthorZone[]) => boardHints(board({ background: pic, zones, items }));
    const wide = zone(Z1, { x: 1000, y: 1000, w: 4000, h: 2000 });   // centre 3000, 2000
    const at = (cx: number, cy: number, key = Z2) => zone(key, { x: cx - 300, y: cy - 500, w: 600, h: 1000 });
    const near = 'Zone 2 has almost the same centre as Zone 1';
    expect(hints(wide, at(3000, 2499))).toEqual([near]);
    expect(hints(wide, at(3000, 2500))).toEqual([]);
    expect(hints(wide, at(3000, 1501))).toEqual([near]);
    expect(hints(wide, at(3000, 1500))).toEqual([]);
    expect(hints(wide, at(3400, 2400))).toEqual([near]);
    expect(hints(wide, at(2500, 2000))).toEqual([]);
    expect(hints(wide, at(3400, 2000), at(3800, 2000, Z3)))
      .toEqual([near, 'Zone 3 has almost the same centre as Zone 2']);
    expect(hints(wide, at(3000, 2000), zone(Z3, { x: 8000, w: 299 }))).toEqual(['Zone 3 is very small', near]);
    expect(hints(wide, at(3000, 2000), at(3000, 2000, Z3))).toEqual([
      near, 'Zone 3 has almost the same centre as Zone 1',
    ]);
    expect(hints(zone(Z1, { x: 0 }), at(5000, 5000), at(5000, 5000, Z3)))
      .toEqual(['Zone 3 has almost the same centre as Zone 2']);
  });

  it('one decoy among real items is no hint', () => {
    const items = [item('iaaaaaaa1', 'A', [Z1]), item('iaaaaaaa2', 'B', [])];
    expect(boardHints(board({ background: pic, zones: [zone(Z1)], items }))).toEqual([]);
  });

  it('hints keep their order when several apply', () => {
    const zones = [zone(Z1, { w: 299 }), zone(Z2, { x: 5000 })];
    const items = [
      item('iaaaaaaa1', 'Fox', [Z1]), item('iaaaaaaa2', 'Owl', [Z1]),
      item('iaaaaaaa3', 'Fox', [Z1, Z2]), item('iaaaaaaa4', 'Owl', [Z1]),
    ];
    expect(boardHints(board({ zones: [...zones, zone(Z3, { x: 5000 })], items, one_per_zone: true }))).toEqual([
      'No picture yet', 'Zone 1 is very small', 'Zone 3 has almost the same centre as Zone 2',
      'Items with the same text go to different zones',
      'With one item per zone, not every item can get its own zone',
    ]);
    expect(boardHints(board({ zones, items: [item('iaaaaaaa1', 'A', [])] })))
      .toEqual(['No picture yet', 'Every item is a decoy', 'Zone 1 is very small']);
  });

  it('one item per zone that cannot work', () => {
    const items = [item('iaaaaaaa1', 'A', [Z1]), item('iaaaaaaa2', 'B', [Z1])];
    expect(boardHints(board({ background: pic, zones: [zone(Z1)], items, one_per_zone: true })))
      .toEqual(['With one item per zone, not every item can get its own zone']);
    expect(boardHints(board({ background: pic, zones: [zone(Z1)], items }))).toEqual([]);
    const apart = [item('iaaaaaaa1', 'A', [Z1]), item('iaaaaaaa2', 'B', [Z2])];
    expect(boardHints(board({ background: pic, zones: [zone(Z1), zone(Z2, { x: 5000 })], items: apart, one_per_zone: true })))
      .toEqual([]);
  });
});

describe('blankText', () => {
  it('only spaces, control and invisible format characters is blank, as on the server', () => {
    expect(['', '  ', '\u200b', ' \u200b\u200d\t', '\u00ad', '\u0007'].map(blankText)).toEqual([true, true, true, true, true, true]);
    expect(['a', ' a ', '\u200ba', '$x$'].map(blankText)).toEqual([false, false, false, false]);
  });
});

describe('review t6 Fable r1: zones changed with the pointer', () => {
  const z = zone(Z1, { label: 'A', x: 1000, y: 2000, w: 3000, h: 4000 });

  it('movedZone keeps the size and stops at every edge', () => {
    expect(movedZone(z, 500.4, -300.6)).toEqual({ ...z, x: 1500, y: 1699 });
    expect(movedZone(z, 9000, 9000)).toEqual({ ...z, x: 7000, y: 6000 });
    expect(movedZone(z, -9000, -9000)).toEqual({ ...z, x: 0, y: 0 });
  });

  it('resizedZone grows from the bottom right corner, at least 1 % and inside the picture', () => {
    expect(resizedZone(z, 500, -1000)).toEqual({ ...z, w: 3500, h: 3000 });
    expect(resizedZone(z, -9000, -9000)).toEqual({ ...z, w: 100, h: 100 });
    expect(resizedZone(z, 9000, 9000)).toEqual({ ...z, w: 9000, h: 8000 });
  });

  it('drawnZone spans the two corners in any direction, the far one kept inside the picture', () => {
    expect(drawnZone(z, 1000, 1000, 3000, 4000)).toEqual({ ...z, x: 1000, y: 1000, w: 2000, h: 3000 });
    expect(drawnZone(z, 3000, 4000, 1000, 1000)).toEqual({ ...z, x: 1000, y: 1000, w: 2000, h: 3000 });
    // Past the top left and the bottom right edges.
    expect(drawnZone(z, 3000, 4000, -2000, -500)).toEqual({ ...z, x: 0, y: 0, w: 3000, h: 4000 });
    expect(drawnZone(z, 3000, 4000, 12000, 15000)).toEqual({ ...z, x: 3000, y: 4000, w: 7000, h: 6000 });
    // A line is a 1 % zone.
    expect(drawnZone(z, 3000, 4000, 3000, 4000)).toEqual({ ...z, x: 3000, y: 4000, w: 100, h: 100 });
  });
});

describe('shownFrame', () => {
  it('a board with no picture and no zone shows at 4:3', () => {
    expect(shownFrame(board({ frame: { width: 300, height: 600 } }))).toEqual({ width: 800, height: 600 });
  });

  it('a board with zones keeps its frame', () => {
    expect(shownFrame(board({ frame: { width: 300, height: 600 }, zones: [zone(Z1)] }))).toEqual({ width: 300, height: 600 });
  });

  it('a board with a picture keeps its frame', () => {
    const b = board({ frame: { width: 300, height: 600 }, background: { file: 'map.png', description: '' } });
    expect(shownFrame(b)).toEqual({ width: 300, height: 600 });
  });

  it('a board with zones but no picture shows an extreme frame between 1:2 and 3:1', () => {
    const at = (width: number, height: number) => shownFrame(board({ frame: { width, height }, zones: [zone(Z1)] }));
    expect([at(10000, 10), at(10, 10000), at(3000, 1000), at(500, 1000)])
      .toEqual([{ width: 3, height: 1 }, { width: 1, height: 2 }, { width: 3000, height: 1000 }, { width: 500, height: 1000 }]);
  });

  it('a board with a picture keeps even an extreme frame', () => {
    const b = board({ frame: { width: 10000, height: 10 }, background: { file: 'map.png', description: '' } });
    expect(shownFrame(b)).toEqual({ width: 10000, height: 10 });
  });
});

describe('removalOf', () => {
  it('names the picture, the zones and each item\'s zones as shown', () => {
    const b = board({
      background: { file: 'map.png', description: 'd' },
      zones: [zone(Z1, { label: 'A' }), zone(Z2)],
      items: [item('iaaaaaaa1', 'Fox', [Z1, Z2]), item('iaaaaaaa2', 'Owl', [])],
    });
    expect(removalOf(b)).toEqual({
      before: { file: 'map.png', description: 'd' },
      zones: [zoneCore(b.zones[0]!), zoneCore(b.zones[1]!)],
      items: [{ key: 'iaaaaaaa1', zones: [Z1, Z2] }, { key: 'iaaaaaaa2', zones: [] }],
    });
  });

  it('is a copy: later changes to the board do not reach it', () => {
    const b = board({ background: { file: 'map.png', description: '' }, zones: [zone(Z1)], items: [item('iaaaaaaa1', 'Fox', [Z1])] });
    const r = removalOf(b);
    b.zones[0]!.x = 9; b.items[0]!.zones.push(Z2); b.background!.file = 'plan.png';
    expect(r.zones[0]!.x).not.toBe(9);
    expect(r.items[0]!.zones).toEqual([Z1]);
    expect(r.before!.file).toBe('map.png');
  });
});
