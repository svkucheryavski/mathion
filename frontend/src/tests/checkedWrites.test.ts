import { describe, it, expect, vi, afterEach } from 'vitest';
import * as checked from '../lib/checkedWrites';

afterEach(() => vi.unstubAllGlobals());

type Call = [method: string, path: string, run: () => Promise<unknown>];

// Every checked write, its request, and the number it sends (always 6 here).
const TABLE: Record<keyof typeof checked, Call> = {
  saveItem: ['PATCH', '/api/items/3', () => checked.saveItem(3, { title: 'T' }, 6)],
  deleteItem: ['DELETE', '/api/items/3', () => checked.deleteItem(3, 6)],
  renameBlock: ['PATCH', '/api/blocks/4', () => checked.renameBlock(4, 'B', 6)],
  deleteBlock: ['DELETE', '/api/blocks/4', () => checked.deleteBlock(4, 6)],
  renameSequence: ['PATCH', '/api/sequences/5', () => checked.renameSequence(5, 'S', 6)],
  deleteSequence: ['DELETE', '/api/sequences/5', () => checked.deleteSequence(5, 6)],
  saveSettings: ['PATCH', '/api/versions/2', () => checked.saveSettings(2, { label: 'L' }, 6)],
  deleteVersion: ['DELETE', '/api/versions/2', () => checked.deleteVersion(2, 6)],
  publishBlock: ['POST', '/api/blocks/4/publish', () => checked.publishBlock(4, 6)],
  updateQuestion: ['PATCH', '/api/questions/9', () => checked.updateQuestion(9, { text_md: 'Q' }, 6)],
  deleteQuestion: ['DELETE', '/api/questions/9', () => checked.deleteQuestion(9, 6)],
  createOption: ['POST', '/api/questions/9/options', () => checked.createOption(9, { text: 'A', is_correct: true }, 6)],
  updateOption: ['PATCH', '/api/options/8', () => checked.updateOption(8, { text: 'A' }, 6)],
  deleteOption: ['DELETE', '/api/options/8', () => checked.deleteOption(8, 6)],
  writeBoard: ['PATCH', '/api/questions/9/board', () => checked.writeBoard(9, { part: 'delete_item', key: 'iaaaaaaa1', before: { key: 'iaaaaaaa1', text: 'A', zones: [], right: '', wrong: '' } }, 6)],
};

describe('checkedWrites', () => {
  it('exports exactly the table', () => {
    expect(Object.keys(checked).sort()).toEqual(Object.keys(TABLE).sort());
  });

  it.each(Object.entries(TABLE))('%s sends its number', async (_name, [method, path, run]) => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(path);
    expect(init.method).toBe(method);
    expect(new Headers(init.headers).get('X-Mathion-Base')).toBe('6');
    expect(new Headers(init.headers).get('X-Requested-With')).toBe('mathion');
  });

  it('writeBoard sends the part as given', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const w = { part: 'zones' as const, before: [], value: [{ key: 'zaaaaaaa1', label: 'Sea', description: '', x: 1, y: 2, w: 300, h: 400 }] };
    await checked.writeBoard(9, w, 6);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual(w);
  });

  it('publishBlock sends the settings number only when given', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await checked.publishBlock(4, 6, 2);
    await checked.publishBlock(4, 6);
    const heads = (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([, i]) => new Headers(i.headers));
    expect([heads[0].get('X-Mathion-Base'), heads[0].get('X-Mathion-Settings-Base')]).toEqual(['6', '2']);
    expect([heads[1].get('X-Mathion-Base'), heads[1].has('X-Mathion-Settings-Base')]).toEqual(['6', false]);
  });
});
