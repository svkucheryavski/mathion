// Slice-5d: the real ItemEditorModal (through ItemEditorModalHarness, which
// provides the page's DirtyRegistry) over an in-memory quiz server. Only fetch
// is stubbed. The server models the backend rules the editor relies on: D12's
// single-choice clear, the last-correct 422, server-side order.
import { mount, unmount, flushSync } from 'svelte';
import { vi } from 'vitest';
import Harness from './ItemEditorModalHarness.svelte';
import { blockPermissions } from '../../lib/versionPermissions';
import { clearEditorVersion } from '../../stores/currentEditorVersion.svelte';
import { toasts, clearToasts } from '../../stores/toasts.svelte';
import type { AdminTreeItem, AdminTreeVersion } from '../../lib/types';
import type { AuthoringOption, AuthoringQuestion } from '../../lib/quizAuthoring';
import type { AuthorBoard, AuthorItem, AuthorZone, ItemCore, ItemZones } from '../../lib/dnd/authoring';
import { normaliseZone, oneZoneEach, zoneCore } from '../../lib/dnd/authoring';
import type { DirtyRegistry } from '../../lib/dirtyRegistry.svelte';
import { settle } from './settle';
import { namesIn } from '../../lib/formula/calc';
import { mark } from './mark';

/** As _apply_kind (api/questions.py): settings for maths only, defaults from the correct formula. */
function kindRules(qq: AuthoringQuestion, sentFormula: boolean) {
  if (qq.text_kind !== 'math') { if (!sentFormula || qq.formula === null) qq.formula = null; return; }
  if (qq.formula === null) {
    const names = namesIn(qq.correct_text ?? '', false) ?? [];
    qq.formula = { variables: names.map((name) => ({ name, low: 1, high: 10 })), samples: 20, tolerance: '0.001%', case_sensitive: false };
  }
}

export function resp(body: unknown, status = 200): Response {
  return {
    ok: status < 400, status, statusText: 'x',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : ''),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response;
}
// Intermediate states are always tested with hold(), so a full settle hides nothing.
export { settle };

export function q(over: Partial<AuthoringQuestion> & { id: number }): AuthoringQuestion {
  return {
    item_id: 7, text_md: `Q${over.id}`, text_html: `<p>Q${over.id}</p>`, type: 'single_choice', order: over.id,
    explanation_md: null, explanation_html: null, correct_numeric: null, precision: null, correct_text: null, board: null,
    text_kind: 'plain', formula: null,
    ...over,
  };
}
/** A made-up board: the server's new board with map.png as its picture. */
export function board(over: Partial<AuthorBoard> = {}): AuthorBoard {
  return {
    frame: { width: 800, height: 600 }, background: { file: 'map.png', description: '' }, zones: [], items: [],
    one_per_zone: false, show_labels: true, show_borders: true, ...over,
  };
}
// Close to the server's option renderer: escaped text, $…$ as MathML with its LaTeX annotation (no <mrow>).
export const optHtml = (text: string) => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\$([^$]+)\$/g,
    '<math><semantics><mi>$1</mi><annotation encoding="application/x-tex">$1</annotation></semantics></math>');
export function opt(id: number, question_id: number, text: string, is_correct = false, order = id): AuthoringOption {
  return { id, question_id, text, text_html: optHtml(text), is_correct, order };
}
export function mkVersion(over: Partial<AdminTreeVersion> = {}): AdminTreeVersion {
  return {
    id: 1, course_id: 1, state: 'created', is_disabled: false, info_md: '', info_html: '',
    max_quiz_attempts: 3, label: '', created_at: '2026-01-01T00:00:00Z',
    published_at: null, archived_at: null, content_updated_at: '2026-01-01T00:00:00Z', change: mark(), tree_change: mark(), run_count: null, ...over,
  };
}
function quizItem(over: Partial<AdminTreeItem> = {}): AdminTreeItem {
  return {
    id: 7, sequence_id: 3, title: 'Test me', slug: 'test-me', order: 1, type: 'quiz',
    content_md: null, content_html: '', video_url: null, script_url: null, questions_count: 0, change: mark(), ...over,
  } as AdminTreeItem;
}

/** A 412 body: Lars Holm changed the item 5 minutes ago; its number is now `no`. */
export function refusal(no = 8): object {
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  return { detail: 'Changed elsewhere', error_code: 'changed_elsewhere', unit: 'item', by: 'Lars Holm', at, no };
}
export const CHANGED = 'Lars Holm changed this item 5 minutes ago.';

type Call = { method: string; path: string; body: unknown; base: string | null };
type BoardAnswer = { board: AuthorBoard | null } | { status: number; detail: unknown };

// The core fields in the server's order, so two items compare as JSON.
const core = (i: ItemCore | null | undefined) =>
  (i ? JSON.stringify({ key: i.key, text: i.text, zones: i.zones, right: i.right, wrong: i.wrong }) : 'null');
const withHtml = (i: ItemCore): AuthorItem => ({
  ...i, text_html: optHtml(i.text), right_html: optHtml(i.right), wrong_html: optHtml(i.wrong),
});

/** As the server's apply_write for items: the same part is a no-op, a stale "before" is 409, else merge. */
// As _zones: Python round (half to even), then normalise_zone; fields in one order, so compares are by value.
const even = (v: number) => (Math.abs(v % 1) === 0.5 ? 2 * Math.round(v / 2) : Math.round(v));
const asServer = (z: AuthorZone) => zoneCore(normaliseZone({ ...z, x: even(z.x), y: even(z.y), w: even(z.w), h: even(z.h) }));

export const OUT_OF_DATE = 'This page is out of date. Reload it to remove the picture.';
const PUBLISHED_PICTURE = 'The picture of a published question cannot be removed, only replaced.';

export function applyBoardWrite(stored: AuthorBoard, w: any): BoardAnswer {   // eslint-disable-line @typescript-eslint/no-explicit-any
  const stale = { status: 409, detail: 'Someone else changed this meanwhile.' };
  const b = structuredClone(stored);
  // As apply_write: the stored board is checked first (check_board).
  if (b.items.some((i) => i.zones.some((z) => !b.zones.some((x) => x.key === z)))) return { status: 422, detail: 'zone no longer exists' };
  const at = (key: string) => b.items.find((i) => i.key === key);
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  // As _Zone's texts: when given, strings within their limits, with no NUL.
  const textsOk = (z: Record<string, unknown>) => ([['label', 200], ['description', 500]] as const).every(([k, n]) =>
    !(k in z) || (typeof z[k] === 'string' && [...(z[k] as string)].length <= n && !(z[k] as string).includes('\u0000')));
  // A request validation error, shaped as FastAPI sends it.
  const invalid = (msg: string) => ({ status: 422, detail: [{ loc: ['body'], msg, type: 'value_error' }] });
  // As _Strict: a picture or zones write has its own fields, the required ones present.
  const OWN: Record<string, string[]> = { background: ['part', 'before', 'value', 'zones', 'items'], zones: ['part', 'before', 'value', 'picture'] };
  if (OWN[w.part] && (Object.keys(w).some((k) => !OWN[w.part]!.includes(k)) || !('before' in w) || !('value' in w))) return invalid('Field required or extra');
  if (w.part === 'zones' && (!Array.isArray(w.before) || !Array.isArray(w.value))) return invalid('Input should be a valid list');
  if (w.part === 'background') {
    // As BackgroundWrite: zones and items together, never null; label and description optional.
    const has = (k: string) => k in w;
    const only = (o: object, need: string[], may: string[] = []) =>
      need.every((k) => k in o) && Object.keys(o).every((k) => need.includes(k) || may.includes(k));
    const numbers = (z: Record<string, unknown>) => ['x', 'y', 'w', 'h'].every((k) => typeof z[k] === 'number');
    if ((has('zones') || has('items')) && (!Array.isArray(w.zones) || !Array.isArray(w.items)
      || !(w.zones as Record<string, unknown>[]).every((z) => only(z, ['key', 'x', 'y', 'w', 'h'], ['label', 'description']) && numbers(z) && textsOk(z))
      || !(w.items as object[]).every((i) => only(i, ['key', 'zones'])))) {
      return invalid('A removal names its zones and items together.');
    }
    if (same(b.background, w.value)) return { board: null };
    const removal = w.value === null;
    // As OutOfDate: an old page's removal cannot say which zones it removes.
    if (removal && w.zones === undefined && b.zones.length > 0) return { status: 409, detail: OUT_OF_DATE };
    if (!same(b.background, w.before)) return stale;
    b.background = w.value;
    if (removal) {
      // Compared by value, as Python compares dicts: field order does not count.
      const pair = (i: ItemZones) => ({ key: i.key, zones: i.zones });
      const seenZones = () => (w.zones as Partial<AuthorZone>[]).map((z) => asServer({ label: '', description: '', ...z } as AuthorZone));
      if (w.zones !== undefined && (!same(seenZones(), b.zones.map(asServer)) || !same((w.items as ItemZones[]).map(pair), b.items.map(pair)))) return stale;
      b.zones = [];
      b.items = b.items.map((i) => ({ ...i, zones: [] }));
      b.frame = { width: 800, height: 600 };
    }
    return { board: b };
  }
  if (w.part === 'settings') {
    const cur = { one_per_zone: b.one_per_zone, show_labels: b.show_labels, show_borders: b.show_borders };
    if (same(cur, w.value)) return { board: null };
    if (!same(cur, w.before)) return stale;
    Object.assign(b, w.value);
    return { board: b };
  }
  if (w.part === 'item') {
    const cur = at(w.value.key);
    if (core(cur) === core(w.value)) return { board: null };
    if (core(cur) !== core(w.before)) return stale;
    if (!cur && b.background === null) return stale;   // a new item needs a picture
    // As check_board: only spaces, control or invisible format characters is no text.
    if (/^[\s\p{Cc}\p{Cf}]*$/u.test(w.value.text)) return { status: 422, detail: "an item's text must not be empty" };
    if ((w.value.zones as string[]).some((z) => !b.zones.some((x) => x.key === z))) {
      return { status: 422, detail: 'zone no longer exists' };
    }
    b.items = cur ? b.items.map((i) => (i.key === w.value.key ? withHtml(w.value) : i)) : [...b.items, withHtml(w.value)];
    // The server checks the merged board (check_board), so a 41st item is refused.
    if (b.items.length > 40) return { status: 422, detail: `items: List should have at most 40 items after validation, not ${b.items.length}` };
    return { board: b };
  }
  if (w.part === 'zones') {
    // As ZonesWrite and _PictureRef: { file } only, a plain name of 1 to 255 characters or null.
    const badName = (f: unknown) => f !== null && (typeof f !== 'string' || [...f].length < 1 || [...f].length > 255
      || f.includes('\u0000') || /[/\\]/.test(f) || f === '.' || f === '..');
    if ('picture' in w && (w.picture === null || typeof w.picture !== 'object' || Object.keys(w.picture).join() !== 'file' || badName(w.picture.file))) {
      return invalid('picture: a zone write names its picture by file only.');
    }
    // As _Zone: its own fields only, geometry a number (never a numeric string).
    const ZONE_FIELDS = ['key', 'label', 'description', 'x', 'y', 'w', 'h'];
    if ([...w.before, ...w.value].some((z: Record<string, unknown>) => ['x', 'y', 'w', 'h'].some((k) => typeof z[k] !== 'number')
      || Object.keys(z).some((k) => !ZONE_FIELDS.includes(k)) || typeof z.key !== 'string' || !/^z[a-z0-9]{8}$/.test(z.key) || !textsOk(z))) {
      return invalid('zones: a zone has its fields only, with number geometry');
    }
    // As ZonesWrite: more than 30 in before or value is a request validation error (a list).
    for (const f of ['before', 'value'] as const) {
      const n = (w[f] as AuthorZone[]).length;
      if (n > 30) return { status: 422, detail: [{ loc: ['body', f], msg: `List should have at most 30 items after validation, not ${n}`, type: 'too_long' }] };
    }
    // As _merge_zones: stored order kept, a listed key updates, an unknown key is added last; a repeated key is refused.
    // As _Zone: label and description default to empty.
    const full = (z: Partial<AuthorZone>) => asServer({ label: '', description: '', ...z } as AuthorZone);
    const sent = (w.value as AuthorZone[]).map(full);
    if (new Set(sent.map((z) => z.key)).size !== sent.length) return { status: 422, detail: 'a key appears twice in the board' };
    const have = b.zones.map(asServer);
    const merged = [...have.map((z) => sent.find((x) => x.key === z.key) ?? z),
      ...sent.filter((x) => !have.some((z) => z.key === x.key))];
    if (same(merged, have)) return { board: null };
    if (w.picture !== undefined && w.picture.file !== (b.background?.file ?? null)) return stale;
    if (!same(have, (w.before as AuthorZone[]).map(full))) return stale;
    if (b.background === null && merged.some((z) => !have.some((x) => x.key === z.key))) return stale;   // a new zone needs a picture
    if (merged.length > 30) return { status: 422, detail: `zones: List should have at most 30 items after validation, not ${merged.length}` };
    b.zones = merged;
    return { board: b };
  }
  if (w.part === 'delete_item') {
    const cur = at(w.key);
    if (!cur) return { board: null };
    if (core(cur) !== core(w.before)) return stale;
    b.items = b.items.filter((i) => i.key !== w.key);
    return { board: b };
  }
  if (w.part === 'delete_zone') {
    const cur = b.zones.find((z) => z.key === w.key);
    if (!cur) return { board: null };
    // As the server: the zone as sent (normalised) and the items that become decoys, as a set.
    const decoys = new Set(b.items.filter((i) => i.zones.length === 1 && i.zones[0] === w.key).map((i) => i.key));
    const sent = new Set(w.decoys as string[]);
    if (!same(zoneCore(cur), asServer(w.before)) || decoys.size !== sent.size || [...decoys].some((k) => !sent.has(k))) return stale;
    b.zones = b.zones.filter((z) => z.key !== w.key);
    b.items = b.items.map((i) => ({ ...i, zones: i.zones.filter((k) => k !== w.key) }));
    return { board: b };
  }
  return { status: 422, detail: 'unknown board part' };
}
/** As published_problem (dnd/write.py): why a published block cannot take this change, or null. */
export function publishedProblem(old: AuthorBoard, next: AuthorBoard): string | null {
  const keys = (l: { key: string }[]) => l.map((x) => x.key).join(' ');
  if (old.background !== null && next.background === null) return PUBLISHED_PICTURE;
  if (keys(next.zones) !== keys(old.zones)) return 'Zones can be added, deleted or reordered only in a draft block.';
  if (keys(next.items) !== keys(old.items)) return 'Items can be added, deleted or reordered only in a draft block.';
  if (next.one_per_zone !== old.one_per_zone) return 'Items per zone can be changed only in a draft block.';
  return null;
}
/** As publish_problem (dnd/score.py), in the route's sentence: the first publish rule the board breaks, or null. */
export function publishProblem(b: AuthorBoard, fileExists: boolean): string | null {
  const phrase = b.background === null ? 'needs a picture'
    : !fileExists ? `needs its picture '${b.background.file}', which is not among the course files`
      : b.zones.length === 0 ? 'needs at least one zone'
        : !b.items.some((i) => i.zones.length > 0) ? 'needs at least one item that belongs in a zone'
          : b.one_per_zone && !oneZoneEach(b) ? 'needs a correct zone of its own for every item, because one item per zone is on'
            : null;
  return phrase === null ? null : `This question ${phrase}.`;
}
type Handler = (path: string, method: string) => Promise<Response> | undefined;
// As sanitize_filename (backend/mathion/assets.py).
function tidyName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  const base = (dot >= 0 ? name.slice(0, dot) : name).normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase()
    .replace(/[\s\x1c-\x1f_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+|-+$/g, '') || 'file';
  const tail = ext ? `.${ext}` : '';
  return (base.slice(0, 255 - tail.length).replace(/-+$/, '') || 'file') + tail;
}
const asset = (a: { id: number; filename: string }) => ({
  id: a.id, version_id: 1, filename: a.filename, file_size: 10, mime_type: 'image/png',
  uploaded_at: '2026-01-01T00:00:00Z', uploaded_by: 1, is_referenced: false,
});
const html = (md: string | null) => (md == null ? null : `<p>${md}</p>`);

export class QuizServer {
  questions: AuthoringQuestion[];
  options: AuthoringOption[];
  calls: Call[] = [];
  // The version's course files (made-up names); map.png is the default board's picture.
  assets: { id: number; filename: string }[] = [{ id: 999, filename: 'map.png' }];
  // Board writes get the route's published checks, or its archived 409; renderQuiz sets both once (a test changing the version mid-way sets them itself).
  published = false;
  archived = false;
  #next = 1000;
  #holds: Handler[] = [];

  constructor(questions: AuthoringQuestion[] = [], options: AuthoringOption[] = []) {
    this.questions = structuredClone(questions);
    this.options = structuredClone(options);
  }

  /** Writes only (GETs are noise). */
  writes(): Call[] { return this.calls.filter((c) => c.method !== 'GET'); }

  /** The next matching request waits until release(), or answers fail(status, detail). */
  hold(method: string, re: RegExp) {
    let open!: (r: Response | null) => void;
    let drop!: (e: Error) => void;
    const gate = new Promise<Response | null>((r, j) => { open = r; drop = j; });
    gate.catch(() => {});   // an offline gate set before its request is no unhandled rejection
    let used = false;
    this.#holds.push((path, m) => {
      if (used || m !== method || !re.test(path)) return undefined;
      used = true;
      return gate.then((r) => r ?? this.#route(path, m, this.#pendingBody.get(path)));
    });
    return {
      release: () => open(null),
      // A string is the detail; an object is the whole body (a 412's changed_elsewhere).
      fail: (status: number, detail: string | object) => open(resp(typeof detail === 'string' ? { detail } : detail, status)),
      // As fetch does when the server cannot be reached.
      offline: () => drop(new TypeError('Failed to fetch')),
    };
  }
  /** The next matching request fails at once. */
  failNext(method: string, re: RegExp, status: number, detail: string | object) {
    this.hold(method, re).fail(status, detail);
  }
  /** The next matching request is refused as changed elsewhere; the refusal names `no`. */
  refuseNext(method: string, re: RegExp, no = 8) {
    this.failNext(method, re, 412, refusal(no));
  }

  #pendingBody = new Map<string, unknown>();

  handle(url: string, init?: RequestInit): Promise<Response> {
    const path = url.replace(/^.*?(\/api\/)/, '$1');
    const method = init?.method ?? 'GET';
    // JSON bodies are parsed; an upload's FormData is kept as is.
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    this.calls.push({ method, path, body, base: new Headers(init?.headers).get('X-Mathion-Base') });
    this.#pendingBody.set(path, body);
    for (const h of this.#holds) {
      const r = h(path, method);
      if (r) return r;
    }
    return Promise.resolve(this.#route(path, method, body));
  }

  #q(id: number) { return this.questions.find((x) => x.id === id); }
  #opts(qid: number) { return this.options.filter((o) => o.question_id === qid).sort((a, b) => a.order - b.order); }

  #route(path: string, method: string, body: any): Response {   // eslint-disable-line @typescript-eslint/no-explicit-any
    let m: RegExpExecArray | null;
    if (path.endsWith('/admin-tree')) {
      return resp({ course: { id: 1, name: 'C', slug: 'c', is_main_admin: true }, version: mkVersion(), blocks: [] });
    }
    if (path.endsWith('/render')) return resp({ html: '<p>rendered</p>' });
    if (path === '/api/versions/1/assets' && method === 'POST') {
      const f = (body as FormData).get('file') as File;
      // As upload_asset: the name is tidied, and a taken name is refused.
      const filename = tidyName(f.name);
      if (this.assets.some((x) => x.filename === filename)) return resp({ detail: `Asset '${filename}' already exists in this version` }, 409);
      const a = { id: this.#next++, filename };
      this.assets = [...this.assets, a];
      return resp(asset(a), 201);
    }
    if (path === '/api/versions/1/assets') return resp(this.assets.map(asset));
    if (/\/assets/.test(path)) return resp([]);
    if (path === '/api/items/7' && method === 'PATCH') {
      return resp({ ...quizItem(), ...body, title: String(body.title).trim() });
    }
    if (path === '/api/items/7/questions' && method === 'GET') {
      return resp(structuredClone([...this.questions].sort((a, b) => a.order - b.order)));
    }
    if (path === '/api/items/7/questions' && method === 'POST') {
      const created = q({
        id: this.#next++, ...body, order: Math.max(0, ...this.questions.map((x) => x.order)) + 1,
        text_html: html(body.text_md)!, explanation_html: html(body.explanation_md ?? null),
        board: body.type === 'drag_and_drop' ? board({ background: null }) : null,
      });
      kindRules(created, false);
      this.questions.push(created);
      return resp(structuredClone(created), 201);
    }
    if (path === '/api/items/7/questions/reorder') {
      for (const e of body.order as { id: number; order: number }[]) this.#q(e.id)!.order = e.order;
      return resp({ status: 'ok' });
    }
    if ((m = /^\/api\/questions\/(\d+)$/.exec(path))) {
      const qq = this.#q(Number(m[1]));
      if (!qq) return resp({ detail: 'Question not found' }, 404);
      if (method === 'DELETE') {
        this.questions = this.questions.filter((x) => x !== qq);
        this.options = this.options.filter((o) => o.question_id !== qq.id);
        return resp(null, 204);
      }
      // As update_question: a published block takes no kind; settings belong to maths only.
      if (this.published && 'text_kind' in body) return resp({ detail: "Cannot edit {'text_kind'} in published state" }, 409);
      if (body.formula != null && (body.text_kind ?? qq.text_kind) !== 'math') {
        return resp({ detail: 'Only a maths formula question has formula settings.' }, 422);
      }
      Object.assign(qq, body);
      kindRules(qq, 'formula' in body);
      if ('text_md' in body) qq.text_html = html(body.text_md)!;
      if ('explanation_md' in body) qq.explanation_html = html(body.explanation_md);
      return resp(structuredClone(qq));
    }
    if ((m = /^\/api\/questions\/(\d+)\/board$/.exec(path)) && method === 'PATCH') {
      const qq = this.#q(Number(m[1]));
      if (!qq) return resp({ detail: 'Question not found' }, 404);
      if (this.archived) return resp({ detail: 'Cannot edit questions in archived versions' }, 409);
      if (!qq.board) return resp({ detail: 'Only drag-and-drop questions have a board' }, 409);
      // As the route: a published picture is never removed, whatever page asks.
      if (this.published && body.part === 'background' && body.value === null && qq.board.background) {
        return resp({ detail: PUBLISHED_PICTURE }, 422);
      }
      const r = applyBoardWrite(qq.board, body);
      if ('status' in r) return resp({ detail: r.detail }, r.status);
      // As _new_picture: a newly picked file must be a picture among the course files.
      const file = r.board?.background?.file;
      if (file && file !== qq.board.background?.file) {
        if (!/\.(png|jpe?g|gif)$/i.test(file)) return resp({ detail: 'The picture must be a png, jpg, jpeg or gif course file.' }, 422);
        if (!this.assets.some((a) => a.filename === file)) return resp({ detail: `There is no course file named '${file}' in this version.` }, 422);
      }
      // As the route in a published block: published_problem, then publish_problem.
      if (r.board && this.published) {
        const pic = r.board.background;
        const problem = publishedProblem(qq.board, r.board) ?? publishProblem(r.board, !!pic && this.assets.some((a) => a.filename === pic.file));
        if (problem) return resp({ detail: problem }, 422);
      }
      if (r.board) qq.board = r.board;
      return resp(structuredClone(qq));
    }
    if ((m = /^\/api\/questions\/(\d+)\/options$/.exec(path))) {
      const qid = Number(m[1]);
      if (method === 'GET') return resp(structuredClone(this.#opts(qid)));
      const created = opt(this.#next++, qid, body.text, body.is_correct,
        Math.max(0, ...this.#opts(qid).map((o) => o.order)) + 1);
      if (created.is_correct && this.#q(qid)!.type === 'single_choice') {
        for (const o of this.#opts(qid)) o.is_correct = false;
      }
      this.options.push(created);
      return resp(structuredClone(created), 201);
    }
    if ((m = /^\/api\/questions\/(\d+)\/options\/reorder$/.exec(path))) {
      for (const e of body.order as { id: number; order: number }[]) {
        this.options.find((o) => o.id === e.id)!.order = e.order;
      }
      return resp({ status: 'ok' });
    }
    if ((m = /^\/api\/options\/(\d+)$/.exec(path))) {
      const o = this.options.find((x) => x.id === Number(m![1]));
      if (!o) return resp({ detail: 'Option not found' }, 404);
      if (method === 'DELETE') { this.options = this.options.filter((x) => x !== o); return resp(null, 204); }
      const qq = this.#q(o.question_id)!;
      if (body.is_correct === false && this.#opts(qq.id).filter((x) => x.is_correct && x !== o).length === 0) {
        return resp({ detail: 'At least one option must be correct' }, 422);
      }
      Object.assign(o, body);
      if ('text' in body) o.text_html = optHtml(body.text);
      if (body.is_correct === true && qq.type === 'single_choice') {
        for (const x of this.#opts(qq.id)) if (x !== o) x.is_correct = false;
      }
      return resp(structuredClone(o));
    }
    return resp({});
  }
}

let mounted: { cmp: ReturnType<typeof mount>; target: HTMLElement } | null = null;
const originalFetch = globalThis.fetch;

export async function renderQuiz(
  server: QuizServer,
  over: { version?: Partial<AdminTreeVersion>; item?: Partial<AdminTreeItem>; page?: boolean; block?: { published_at: string | null } } = {},
) {
  globalThis.fetch = vi.fn((url: string, init?: RequestInit) => server.handle(String(url), init)) as unknown as typeof fetch;
  const target = document.createElement('div');
  document.body.appendChild(target);
  const version = mkVersion(over.version);
  // A published or archived version's block is published unless the test says otherwise.
  const block = over.block ?? { published_at: version.state === 'created' ? null : '2026-12-03T10:00:00Z' };
  server.published = block.published_at !== null;
  server.archived = version.state === 'archived';
  let registry: DirtyRegistry | null = null;
  const onRequestClose = vi.fn();
  const onDeleteItem = vi.fn();
  const props = $state({
    modal: {
      vid: 1, version, perms: blockPermissions(version, block), block, blockTitle: 'Vectors', seqTitle: 'Linear combination',
      item: quizItem(over.item), itemIndex: 3, itemCount: 4,
      stillOnVid: () => true, onRequestClose, onDeleteItem, deleting: false,
    },
    onRegistry: (r: DirtyRegistry) => { registry = r; },
    withPage: over.page ?? false,
    onRemounted: () => { remounts++; },
  });
  let remounts = 0;
  const cmp = mount(Harness, { target, props });
  mounted = { cmp, target };
  await settle();
  return {
    props, onRequestClose, onDeleteItem,
    registry: () => registry!,
    // How often the window was rebuilt (Keep mine, Reload).
    remounts: () => remounts,
    anyDirty: () => target.querySelector('[data-testid="any-dirty"]')!.textContent,
    // The page closes the modal: unmount it, but keep fetch and the toasts.
    closeModal() { if (mounted) { unmount(mounted.cmp); mounted.target.remove(); mounted = null; } },
  };
}

export function cleanup() {
  if (mounted) { unmount(mounted.cmp); mounted.target.remove(); mounted = null; }
  globalThis.fetch = originalFetch;
  clearEditorVersion();
  clearToasts();
  document.documentElement.style.overflow = '';
  vi.restoreAllMocks();
}

// ---- DOM helpers ----
/** The quiz modal (level 2): the first dialog in document order. */
export const panel = () => document.querySelector<HTMLElement>('section.modal-panel')!;
/** The top dialog: a level-3 modal when one is open. */
export const topPanel = () => { const all = document.querySelectorAll<HTMLElement>('section.modal-panel'); return all[all.length - 1]!; };
export const cards = () => [...panel().querySelectorAll<HTMLElement>('li.qcard')];
export const rows = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>('li.ans-row')];
/** A button's accessible name: aria-label, else its text without aria-hidden parts. */
export function nameOf(b: HTMLElement): string {
  const label = b.getAttribute('aria-label');
  if (label !== null) return label;
  const copy = b.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  return copy.textContent!.replace(/\s+/g, ' ').trim();
}
/** A button by accessible name. */
export function byName(root: ParentNode, name: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => nameOf(b) === name);
}
export function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
export function press(el: Element, key: string, opts: KeyboardEventInit = {}) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts });
  el.dispatchEvent(e);
  flushSync();
  return e;
}
export const live = () => panel().querySelector('[data-testid="quiz-live"]')!.textContent;
/** The live text once say()'s 150 ms delay has passed. */
export async function said(): Promise<string | null> {
  await new Promise((r) => setTimeout(r, 160));
  flushSync();
  return live();
}
export const toastTexts = () => toasts.list.map((t) => t.message);
export const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
