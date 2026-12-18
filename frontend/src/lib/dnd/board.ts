import type { Answer, BoardKeyItem, StudentBoard, StudentBoardItem, StudentZone } from '../types';
import { blankText, shownText } from './text';

/** Item key to zone key. */
export type Placements = Record<string, string>;

export type RevealState = 'right' | 'wrong' | 'left_out' | 'decoy_out' | 'decoy_placed';

type Rect = { left: number; top: number; width: number; height: number };
type ZoneBox = Pick<StudentZone, 'key' | 'x' | 'y' | 'w' | 'h'>;

type Frame = { width: number; height: number };

/** The frame a board shows, in the editor and to a student: 4:3 with no picture and no zone; else no picture keeps it within 1:2..3:1. */
export function shownBoardFrame(board: { background: unknown; zones: readonly unknown[]; frame: Frame }): Frame {
  if (board.background !== null) return board.frame;
  if (board.zones.length === 0) return { width: 800, height: 600 };
  const r = board.frame.width / board.frame.height;
  return r > 3 ? { width: 3, height: 1 } : r < 0.5 ? { width: 1, height: 2 } : board.frame;
}

/** A point in hundredths of a percent of the rect, or null outside it. */
export function pointToBoard(clientX: number, clientY: number, rect: Rect): { fx: number; fy: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const fx = ((clientX - rect.left) / rect.width) * 10000;
  const fy = ((clientY - rect.top) / rect.height) * 10000;
  if (!(fx >= 0 && fx <= 10000 && fy >= 0 && fy <= 10000)) return null;
  return { fx, fy };
}

/** The smallest zone holding the point; a tie goes to the later zone. */
export function zoneAt(zones: ZoneBox[], fx: number, fy: number): string | null {
  let best: ZoneBox | null = null;
  for (const z of zones) {
    if (!(fx >= z.x && fx <= z.x + z.w && fy >= z.y && fy <= z.y + z.h)) continue;
    if (best === null || z.w * z.h <= best.w * best.h) best = z;
  }
  return best?.key ?? null;
}

/** The stored answer's placements that still fit the board and its one-per-zone rule. */
export function knownPlacements(value: Answer | null | undefined, board: StudentBoard): Placements {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const items = new Set(board.items.map((i) => i.key));
  const zones = new Set(board.zones.map((z) => z.key));
  const out: Placements = {};
  const taken = new Set<string>();
  for (const [item, zone] of Object.entries(value)) {
    if (!items.has(item) || typeof zone !== 'string' || !zones.has(zone)) continue;
    // One item per zone: a later item in a taken zone goes back to the list.
    if (board.one_per_zone && taken.has(zone)) continue;
    taken.add(zone);
    out[item] = zone;
  }
  return out;
}

export function place(p: Placements, item: string, zone: string, onePerZone: boolean): { placements: Placements; bumped: string | null } {
  const out: Placements = { ...p };
  let bumped: string | null = null;
  if (onePerZone) {
    for (const [other, z] of Object.entries(out)) {
      if (z === zone && other !== item) {
        delete out[other];
        bumped ??= other;
      }
    }
  }
  out[item] = zone;
  return { placements: out, bumped };
}

export function unplace(p: Placements, item: string): Placements {
  const out: Placements = { ...p };
  delete out[item];
  return out;
}

/** The items placed in a zone, in board order. */
export function itemsIn(p: Placements, board: StudentBoard, zone: string): StudentBoardItem[] {
  return board.items.filter((i) => p[i.key] === zone);
}

/** A label of only invisible characters counts as no label, as in the editor. */
export function zoneName(z: StudentZone): string {
  return blankText(z.label) ? `Zone ${z.number}` : `Zone ${z.number}, ${shownText(z.label)}`;
}

/** What a screen reader hears for a zone. */
export function zoneSpoken(z: StudentZone, holds: string[]): string {
  const parts = [zoneName(z)];
  if (!blankText(z.description)) parts.push(shownText(z.description));
  parts.push(holds.length === 0 ? 'holds nothing' : `holds: ${holds.join(', ')}`);
  return parts.join(', ');
}

/** Rule A per item; an item missing from the key counts as a decoy. */
export function revealState(item: string, p: Placements, key: BoardKeyItem[]): RevealState {
  const zones = key.find((k) => k.key === item)?.zones ?? [];
  const at = p[item];
  if (zones.length === 0) return at === undefined ? 'decoy_out' : 'decoy_placed';
  if (at === undefined) return 'left_out';
  return zones.includes(at) ? 'right' : 'wrong';
}
