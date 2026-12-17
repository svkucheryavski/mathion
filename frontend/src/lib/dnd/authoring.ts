// Board rules for the editor: keys, geometry, names, hints and the parts a save sends.

// Geometry is in hundredths of a percent of the picture (0 to 10000).
export type AuthorZone = { key: string; label: string; description: string; x: number; y: number; w: number; h: number };

export type AuthorItem = {
  key: string; text: string; text_html: string; zones: string[];
  right: string; right_html: string; wrong: string; wrong_html: string;
};

export type AuthorBoard = {
  frame: { width: number; height: number };
  background: { file: string; description: string } | null;
  zones: AuthorZone[];
  items: AuthorItem[];
  one_per_zone: boolean;
  show_labels: boolean;
  show_borders: boolean;
};

export type ItemCore = Pick<AuthorItem, 'key' | 'text' | 'zones' | 'right' | 'wrong'>;
export type BoardSettings = Pick<AuthorBoard, 'one_per_zone' | 'show_labels' | 'show_borders'>;
export const settingsOf = (b: AuthorBoard): BoardSettings =>
  ({ one_per_zone: b.one_per_zone, show_labels: b.show_labels, show_borders: b.show_borders });
export type Background = { file: string; description: string };

// One part of the board per save, with the part as the dialog loaded it (server: dnd/write.py).
export type ItemZones = { key: string; zones: string[] };
export type BoardWrite =
  // A removal names the zones and item zones it removes, as shown.
  | { part: 'background'; before: Background | null; value: Background | null; zones?: AuthorZone[]; items?: ItemZones[] }
  | { part: 'settings'; before: BoardSettings; value: BoardSettings }
  // The picture the zones were drawn on.
  | { part: 'zones'; before: AuthorZone[]; value: AuthorZone[]; picture?: { file: string | null } }
  | { part: 'item'; before: ItemCore | null; value: ItemCore }
  | { part: 'delete_item'; key: string; before: ItemCore }
  | { part: 'delete_zone'; key: string; before: AuthorZone; decoys: string[] };

export const MAX_ZONES = 30;

const KEY_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const FULL = 10000;
const MIN_SIDE = 100;

/** A new zone or item key, made in the browser so a retried save is recognised. */
export function newKey(prefix: 'z' | 'i', taken: Iterable<string>): string {
  const used = new Set(taken);
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const key = prefix + Array.from(bytes, (b) => KEY_CHARS[b % KEY_CHARS.length]).join('');
    if (!used.has(key)) return key;
  }
}

/** A zone moved by dx, dy, its size kept, inside the picture. */
export function movedZone(z: AuthorZone, dx: number, dy: number): AuthorZone {
  const n = normaliseZone(z);
  const clamp = (v: number, size: number) => Math.min(Math.max(v, 0), FULL - size);
  return normaliseZone({ ...n, x: clamp(n.x + dx, n.w), y: clamp(n.y + dy, n.h) });
}

/** A zone grown by dx, dy from its bottom right corner. */
export function resizedZone(z: AuthorZone, dx: number, dy: number): AuthorZone {
  return normaliseZone({ ...z, w: z.w + dx, h: z.h + dy });
}

/** A zone drawn from (ax, ay) to (bx, by), the far corner kept inside the picture. */
export function drawnZone(z: AuthorZone, ax: number, ay: number, bx: number, by: number): AuthorZone {
  const cx = Math.min(Math.max(bx, 0), FULL);
  const cy = Math.min(Math.max(by, 0), FULL);
  return normaliseZone({ ...z, x: Math.min(ax, cx), y: Math.min(ay, cy), w: Math.abs(cx - ax), h: Math.abs(cy - ay) });
}

/** The server's rule: whole numbers, inside the picture, each side at least 1 %. */
export function normaliseZone(z: AuthorZone): AuthorZone {
  const x = Math.min(Math.max(Math.round(z.x), 0), FULL - MIN_SIDE);
  const y = Math.min(Math.max(Math.round(z.y), 0), FULL - MIN_SIDE);
  const w = Math.min(Math.max(Math.round(z.w), MIN_SIDE), FULL - x);
  const h = Math.min(Math.max(Math.round(z.h), MIN_SIDE), FULL - y);
  return { ...z, x, y, w, h };
}

export function newZone(taken: Iterable<string>): AuthorZone {
  return { key: newKey('z', taken), label: '', description: '', x: 4000, y: 4250, w: 2000, h: 1500 };
}

/** Hundredths as a percent text: "12.5" for 1250. */
export function toPercent(n: number): string {
  return String(Math.round(n) / 100);
}

/** A typed percent as hundredths, or null when it is not a plain number. */
export function fromPercent(text: string): number | null {
  const m = /^([+-]?)(\d{0,7})(?:\.(\d*))?$/.exec(text.trim());
  if (!m || (m[2] === '' && !m[3])) return null;
  // Round on the typed digits, so no float step can move a near half.
  const frac = (m[3] ?? '').padEnd(3, '0');
  const v = Number(m[2] || '0') * 100 + Number(frac.slice(0, 2)) + (frac[2]! >= '5' ? 1 : 0);
  return m[1] === '-' && v !== 0 ? -v : v;
}

export { blankText, shownText } from './text';

export function itemCore(i: ItemCore): ItemCore {
  return { key: i.key, text: i.text, zones: [...i.zones], right: i.right, wrong: i.wrong };
}

export function zoneCore(z: AuthorZone): AuthorZone {
  return { key: z.key, label: z.label, description: z.description, x: z.x, y: z.y, w: z.w, h: z.h };
}

/** The frame the editor shows: 4:3 while there is no picture and no zone. */
export function shownFrame(board: AuthorBoard): { width: number; height: number } {
  if (board.background !== null) return board.frame;
  if (board.zones.length === 0) return { width: 800, height: 600 };
  // No picture: an extreme stored frame shows between 1:2 and 3:1, so the box stays usable.
  const r = board.frame.width / board.frame.height;
  return r > 3 ? { width: 3, height: 1 } : r < 0.5 ? { width: 1, height: 2 } : board.frame;
}

/** What removing the picture removes, as the board shows it now (a copy). */
export function removalOf(board: AuthorBoard): { before: Background | null; zones: AuthorZone[]; items: ItemZones[] } {
  return {
    before: board.background ? { ...board.background } : null,
    zones: board.zones.map(zoneCore),
    items: board.items.map((i) => ({ key: i.key, zones: [...i.zones] })),
  };
}

/** An item's zone numbers in board order, "1, 3", or "decoy". */
export function itemZones(board: AuthorBoard, i: ItemCore): string {
  const numbers = board.zones.flatMap((z, n) => (i.zones.includes(z.key) ? [n + 1] : []));
  return numbers.length === 0 ? 'decoy' : numbers.join(', ');
}

/** "<text> → 1, 3", or "<text> → decoy". */
export function itemLine(board: AuthorBoard, i: ItemCore): string {
  return `${i.text} → ${itemZones(board, i)}`;
}

/** Items whose only correct zone is this one: they become decoys when it goes. */
export function decoysIfDeleted(board: AuthorBoard, zoneKey: string): string[] {
  return board.items.filter((i) => i.zones.length === 1 && i.zones[0] === zoneKey).map((i) => i.key);
}

/** Every real item can get its own correct zone (augmenting paths, as the server). */
export function oneZoneEach(board: AuthorBoard): boolean {
  const items = board.items.filter((i) => i.zones.length > 0);
  const owner = new Map<string, number>();
  const place = (n: number, seen: Set<string>): boolean => {
    for (const zone of items[n]!.zones) {
      if (seen.has(zone)) continue;
      seen.add(zone);
      const held = owner.get(zone);
      if (held === undefined || place(held, seen)) {
        owner.set(zone, n);
        return true;
      }
    }
    return false;
  };
  return items.every((_, n) => place(n, new Set()));
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));

/** The card's light hints, in display order. */
export function boardHints(board: AuthorBoard): string[] {
  const hints: string[] = [];
  // Without a picture nothing can be added, so the empty lists are not hinted.
  if (board.background === null) hints.push('No picture yet');
  if (board.background !== null && board.zones.length === 0) hints.push('No zones yet');
  if (board.background !== null && board.items.length === 0) hints.push('No items yet');
  if (board.items.length > 0 && board.items.every((i) => i.zones.length === 0)) hints.push('Every item is a decoy');
  board.zones.forEach((z, n) => {
    if (z.w < 300 || z.h < 300) hints.push(`Zone ${n + 1} is very small`);
  });
  // Items stack at a zone's centre, so near centres hide each other's items; one line per zone.
  const near = (a: AuthorZone, b: AuthorZone) =>
    Math.abs(a.x + a.w / 2 - b.x - b.w / 2) < 500 && Math.abs(a.y + a.h / 2 - b.y - b.h / 2) < 500;
  board.zones.forEach((z, n) => {
    const m = board.zones.slice(0, n).findIndex((e) => near(e, z));
    if (m >= 0) hints.push(`Zone ${n + 1} has almost the same centre as Zone ${m + 1}`);
  });
  const clash = board.items.some((a, n) => board.items.slice(n + 1).some(
    (b) => a.text.trim() === b.text.trim() && !sameSet(a.zones, b.zones),
  ));
  if (clash) hints.push('Items with the same text go to different zones');
  if (board.one_per_zone && !oneZoneEach(board)) hints.push('With one item per zone, not every item can get its own zone');
  return hints;
}
