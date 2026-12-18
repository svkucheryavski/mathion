import { describe, it, expect } from 'vitest';
import {
  pointToBoard, zoneAt, knownPlacements, place, unplace, itemsIn, zoneName, zoneSpoken, revealState, shownBoardFrame,
} from '../lib/dnd/board';
import type { BoardKeyItem, StudentBoard, StudentZone } from '../lib/types';

const BIG = 'zbig0000a';
const SMALL = 'zsmall00b';
const TWIN = 'ztwin000c';
const IA = 'ia0000000';
const IB = 'ib0000000';
const IC = 'ic0000000';

function zone(key: string, number: number, x: number, y: number, w: number, h: number, label = '', description = ''): StudentZone {
  return { key, number, label, description, x, y, w, h };
}

const zBig = zone(BIG, 1, 0, 0, 10000, 10000);
const zSmall = zone(SMALL, 2, 1000, 1000, 2000, 2000, 'Paris');
const zTwin = zone(TWIN, 3, 1000, 1000, 2000, 2000);
const zones = [zBig, zSmall, zTwin];

const board: StudentBoard = {
  frame: { width: 400, height: 200 },
  background: null,
  zones,
  items: [
    { key: IA, text_html: '<p>Alpha</p>' },
    { key: IB, text_html: '<p>Beta</p>' },
    { key: IC, text_html: '<p>Gamma</p>' },
  ],
  one_per_zone: false,
  show_labels: true,
  show_borders: true,
};

describe('shownBoardFrame', () => {
  const zone = [{ key: 'z' }];
  it('a picture keeps its frame, however extreme', () => {
    expect(shownBoardFrame({ background: {}, zones: zone, frame: { width: 10000, height: 10 } })).toEqual({ width: 10000, height: 10 });
  });
  it('no picture and no zone shows 4:3, whatever is stored', () => {
    expect(shownBoardFrame({ background: null, zones: [], frame: { width: 300, height: 900 } })).toEqual({ width: 800, height: 600 });
  });
  it('no picture keeps a frame between 1:2 and 3:1 and brings an extreme one to that range', () => {
    const at = (width: number, height: number) => shownBoardFrame({ background: null, zones: zone, frame: { width, height } });
    expect([at(10000, 10), at(10, 10000), at(3000, 1000), at(500, 1000), at(800, 600)]).toEqual([
      { width: 3, height: 1 }, { width: 1, height: 2 }, { width: 3000, height: 1000 }, { width: 500, height: 1000 }, { width: 800, height: 600 },
    ]);
  });
});

describe('pointToBoard', () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  it('gives the position in hundredths of a percent of the rect', () => {
    expect(pointToBoard(150, 60, rect)).toEqual({ fx: 2500, fy: 1000 });
  });
  it('gives null outside the rect', () => {
    expect(pointToBoard(99, 60, rect)).toBeNull();
    expect(pointToBoard(150, 151, rect)).toBeNull();
  });
  it('gives null for a zero-size rect', () => {
    expect(pointToBoard(100, 50, { ...rect, width: 0 })).toBeNull();
    expect(pointToBoard(100, 50, { ...rect, height: 0 })).toBeNull();
  });
  it('counts the rect edges as inside and refuses a point past any side', () => {
    expect(pointToBoard(100, 50, rect)).toEqual({ fx: 0, fy: 0 });
    expect(pointToBoard(300, 150, rect)).toEqual({ fx: 10000, fy: 10000 });
    expect(pointToBoard(301, 60, rect)).toBeNull();
    expect(pointToBoard(150, 49, rect)).toBeNull();
  });
  it('gives null for a point without numbers', () => {
    expect(pointToBoard(NaN, 60, rect)).toBeNull();
  });
});

describe('zoneAt', () => {
  it('picks the smallest zone, a tie going to the later zone', () => {
    expect(zoneAt(zones, 1500, 1500)).toBe(TWIN);
  });
  it('falls back to the big zone outside the small ones', () => {
    expect(zoneAt(zones, 8000, 8000)).toBe(BIG);
  });
  it('gives null outside every zone', () => {
    expect(zoneAt([zSmall], 9000, 9000)).toBeNull();
    expect(zoneAt([], 1, 1)).toBeNull();
  });
  it('counts the edges as inside', () => {
    expect(zoneAt([zSmall], 1000, 3000)).toBe(SMALL);
  });
  it('the smallest area wins whatever the order, also when that zone is the wider or the taller one', () => {
    expect(zoneAt([zSmall, zBig], 1500, 1500)).toBe(SMALL);
    const square = zone('zsquare0e', 5, 1000, 500, 1000, 1000);
    const flat = zone('zflat000d', 4, 0, 1000, 4000, 100);
    const tall = zone('ztall000f', 6, 1000, 0, 100, 4000);
    expect(zoneAt([flat, square], 1500, 1050)).toBe('zflat000d');
    expect(zoneAt([tall, square], 1050, 1000)).toBe('ztall000f');
  });
  it('needs the point inside on both axes, each edge included', () => {
    expect(zoneAt([zSmall], 2000, 999)).toBeNull();
    expect(zoneAt([zSmall], 2000, 3001)).toBeNull();
    expect(zoneAt([zSmall], 999, 2000)).toBeNull();
    expect(zoneAt([zSmall], 3001, 2000)).toBeNull();
    expect(zoneAt([zSmall], 3000, 1000)).toBe(SMALL);
  });
  it('gives null for a point without numbers', () => {
    expect(zoneAt(zones, NaN, NaN)).toBeNull();
  });
});

describe('knownPlacements', () => {
  it('gives nothing for a value that is not a placement object', () => {
    expect(knownPlacements([1], board)).toEqual({});
    expect(knownPlacements('x', board)).toEqual({});
    expect(knownPlacements(null, board)).toEqual({});
    expect(knownPlacements(undefined, board)).toEqual({});
  });
  it('keeps only known items placed on known zones', () => {
    const odd = { [IA]: BIG, iz9999999: BIG, [IB]: 'zgone0000', [IC]: 5 } as unknown as Record<string, string>;
    expect(knownPlacements(odd, board)).toEqual({ [IA]: BIG });
  });
  it('keeps the first item per zone when the board takes one per zone', () => {
    const one = { ...board, one_per_zone: true };
    expect(knownPlacements({ [IA]: BIG, [IB]: BIG, [IC]: SMALL }, one)).toEqual({ [IA]: BIG, [IC]: SMALL });
    expect(knownPlacements({ [IA]: BIG, [IB]: BIG }, board)).toEqual({ [IA]: BIG, [IB]: BIG });
  });
  it('a stale item does not take a zone from a known one', () => {
    const one = { ...board, one_per_zone: true };
    expect(knownPlacements({ iz9999999: BIG, [IA]: BIG }, one)).toEqual({ [IA]: BIG });
  });
});

describe('place and unplace', () => {
  it('with one per zone, sends the other item back', () => {
    const before = { [IA]: SMALL };
    const copy = { ...before };
    const r = place(before, IB, SMALL, true);
    expect(r).toEqual({ placements: { [IB]: SMALL }, bumped: IA });
    expect(r.placements).not.toBe(before);
    expect(before).toEqual(copy);
  });
  it('with one per zone, items in other zones stay', () => {
    expect(place({ [IA]: SMALL, [IC]: BIG }, IB, SMALL, true)).toEqual({ placements: { [IB]: SMALL, [IC]: BIG }, bumped: IA });
  });
  it('with one per zone, every item already there goes back, the first one named', () => {
    expect(place({ [IA]: SMALL, [IC]: SMALL }, IB, SMALL, true)).toEqual({ placements: { [IB]: SMALL }, bumped: IA });
  });
  it('without one per zone, both stay', () => {
    expect(place({ [IA]: SMALL }, IB, SMALL, false)).toEqual({ placements: { [IA]: SMALL, [IB]: SMALL }, bumped: null });
  });
  it('moving an item to the zone it is in bumps nothing', () => {
    expect(place({ [IA]: SMALL }, IA, SMALL, true)).toEqual({ placements: { [IA]: SMALL }, bumped: null });
  });
  it('unplace removes the item and leaves the input alone', () => {
    const before = { [IA]: SMALL, [IB]: BIG };
    expect(unplace(before, IA)).toEqual({ [IB]: BIG });
    expect(before).toEqual({ [IA]: SMALL, [IB]: BIG });
  });
});

describe('itemsIn', () => {
  it('keeps board order', () => {
    expect(itemsIn({ [IC]: BIG, [IA]: BIG, [IB]: SMALL }, board, BIG).map((i) => i.key)).toEqual([IA, IC]);
  });
});

describe('zone names', () => {
  it('names a zone by number, with its label when it has one', () => {
    expect(zoneName(zBig)).toBe('Zone 1');
    expect(zoneName(zSmall)).toBe('Zone 2, Paris');
    expect(zoneName({ ...zBig, label: '  ' })).toBe('Zone 1');
    expect(zoneName({ ...zSmall, label: ' Paris ' })).toBe('Zone 2, Paris');
  });
  it('speaks the description and what the zone holds', () => {
    expect(zoneSpoken({ ...zSmall, description: 'Capital' }, ['Oslo', 'Rome'])).toBe('Zone 2, Paris, Capital, holds: Oslo, Rome');
    expect(zoneSpoken(zBig, [])).toBe('Zone 1, holds nothing');
    expect(zoneSpoken({ ...zBig, description: '  ' }, [])).toBe('Zone 1, holds nothing');
  });
  it('treats a label of only invisible characters as no label, as the editor does', () => {
    expect(zoneName({ ...zBig, label: '\u200b' })).toBe('Zone 1');
    expect(zoneName({ ...zBig, label: ' \u2060\u00ad\u200f ' })).toBe('Zone 1');
    expect(zoneName({ ...zSmall, label: '\u200bParis\u200b' })).toBe('Zone 2, Paris');
  });
  it('leaves out a description of only invisible characters and trims one with text', () => {
    expect(zoneSpoken({ ...zBig, description: '\u200b' }, [])).toBe('Zone 1, holds nothing');
    expect(zoneSpoken({ ...zSmall, description: '\u200bCapital\u2060' }, [])).toBe('Zone 2, Paris, Capital, holds nothing');
    expect(zoneSpoken({ ...zBig, description: '\u200f' }, [])).toBe('Zone 1, holds nothing');
    expect(zoneSpoken({ ...zBig, label: '\u200b', description: 'Capital' }, [])).toBe('Zone 1, Capital, holds nothing');
  });
  it('keeps invisible characters outside the format class as text (owner ruling)', () => {
    expect(zoneName({ ...zBig, label: '\ufe0f' })).toBe('Zone 1, \ufe0f');
    expect(zoneName({ ...zBig, label: '\u3164' })).toBe('Zone 1, \u3164');
  });
});

describe('revealState', () => {
  const key: BoardKeyItem[] = [
    { key: IA, zones: [SMALL], right_html: '', wrong_html: '' },
    { key: IB, zones: [SMALL, TWIN], right_html: '', wrong_html: '' },
    { key: IC, zones: [], right_html: '', wrong_html: '' },
  ];
  it('marks real items right, wrong or left out', () => {
    expect(revealState(IA, { [IA]: SMALL }, key)).toBe('right');
    expect(revealState(IA, { [IA]: BIG }, key)).toBe('wrong');
    expect(revealState(IA, {}, key)).toBe('left_out');
    expect(revealState(IB, { [IB]: TWIN }, key)).toBe('right');
  });
  it('marks decoys left out or placed', () => {
    expect(revealState(IC, {}, key)).toBe('decoy_out');
    expect(revealState(IC, { [IC]: BIG }, key)).toBe('decoy_placed');
  });
  it('treats an item missing from the key as a decoy', () => {
    expect(revealState('id0000000', { id0000000: BIG }, key)).toBe('decoy_placed');
  });
});
