// Shared fixtures for the live preview tests.
import { vi } from 'vitest';
import type { ItemStateEntry, PreviewContent } from '../lib/types';

export const VID = 5;
export const UID = 1;

export function content(): PreviewContent {
  const c: PreviewContent = {
    course: { name: 'Algebra', slug: 'alg' },
    version: { id: VID, state: 'created', info_html: '', max_quiz_attempts: 2 },
    preview_label: 'L',
    blocks: [{
      id: 1, title: 'B', slug: 'b', order: 0, info: '', info_html: '',
      sequences: [{
        id: 2, title: 'S', slug: 's', order: 0,
        items: [
          { id: 11, sequence_id: 2, title: 'P', slug: 'p', order: 0, type: 'static_page', content_md: '', content_html: '<p>Hi</p>' },
          { id: 12, sequence_id: 2, title: 'Q', slug: 'q', order: 1, type: 'quiz', questions: [
            { id: 101, type: 'single_choice', text_md: '', text_html: 'a', order: 0, options: [
              { id: 1001, text: 'x', text_html: 'x' }, { id: 1002, text: 'y', text_html: 'y' }] },
            { id: 102, type: 'numeric_answer', text_md: '', text_html: 'b', order: 1 },
          ] },
          { id: 13, sequence_id: 2, title: 'R', slug: 'r', order: 2, type: 'quiz', questions: [
            { id: 103, type: 'multiple_choice', text_md: '', text_html: 'c', order: 0, options: [
              { id: 1031, text: 'u', text_html: 'u' }, { id: 1032, text: 'v', text_html: 'v' }] },
          ] },
        ],
      }],
    }],
  };
  // As the server sends them: numeric and text questions carry an empty options list.
  for (const it of c.blocks.flatMap((b) => b.sequences.flatMap((s) => s.items))) {
    if (it.type !== 'quiz') continue;
    for (const q of it.questions) if (!('options' in q)) (q as unknown as { options: unknown[] }).options = [];
  }
  return c;
}

export const Z1 = 'zleft0000';
export const Z2 = 'zright000';
export const IA = 'ialpha000';
export const IB = 'ibeta0000';

/** content() plus quiz 14 holding drag-and-drop question 105 (made up). */
export function dndContent(): PreviewContent {
  const c = content();
  c.blocks[0]!.sequences[0]!.items.push({
    id: 14, sequence_id: 2, title: 'D', slug: 'd', order: 3, type: 'quiz', questions: [{
      id: 105, type: 'drag_and_drop', text_md: '', text_html: 'd', order: 0,
      board: {
        frame: { width: 400, height: 200 }, background: null,
        zones: [
          { key: Z1, number: 1, label: 'Left', description: '', x: 0, y: 0, w: 5000, h: 10000 },
          { key: Z2, number: 2, label: '', description: '', x: 5000, y: 0, w: 5000, h: 10000 },
        ],
        items: [{ key: IA, text_html: 'Alpha' }, { key: IB, text_html: 'Beta' }],
        one_per_zone: false, show_labels: true, show_borders: true,
      },
    }],
  });
  return c;
}

export function snapshot(items: Record<string, ItemStateEntry> = {}, c: PreviewContent = content()) {
  return {
    key: `preview:${VID}`,
    slug: `preview:${VID}`,
    versionId: VID, runId: null,
    course: { id: 0, slug: c.course.slug, name: c.course.name },
    version: c.version,
    blocks: c.blocks,
    state: { version_id: VID, run_id: null, items },
    miniProjectsByBlockId: {},
    teachers: [],
  };
}

export function entry(over: Partial<ItemStateEntry> = {}): ItemStateEntry {
  return {
    is_covered: false, time_spent: 0, last_visited_at: null, attempt_count: 0, max_attempts: 2,
    last_score: null, last_answers: null, last_marks: null, ...over,
  };
}

export function fakeStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    key: (i: number) => [...m.keys()][i] ?? null,
    removeItem: (k: string) => { m.delete(k); },
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
  };
}

export function throwingStorage(): Storage {
  const no = () => { throw new DOMException('blocked', 'SecurityError'); };
  return { length: 0, clear: no, getItem: no, key: no, removeItem: no, setItem: no };
}

export function useStorage(s: Storage): void {
  Object.defineProperty(window, 'sessionStorage', { value: s, configurable: true, writable: true });
}

export function stubAssign(): ReturnType<typeof vi.fn> {
  const assign = vi.fn();
  Object.defineProperty(window, 'location', {
    value: { ...new URL('http://localhost/preview/v/5'), pathname: '/preview/v/5', assign },
    configurable: true,
    writable: true,
  });
  return assign;
}

export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
