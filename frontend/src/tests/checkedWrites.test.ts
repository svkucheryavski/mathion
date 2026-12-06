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
  publishVersion: ['POST', '/api/versions/2/publish', () => checked.publishVersion(2, 6)],
  deleteVersion: ['DELETE', '/api/versions/2', () => checked.deleteVersion(2, 6)],
  updateQuestion: ['PATCH', '/api/questions/9', () => checked.updateQuestion(9, { text_md: 'Q' }, 6)],
  deleteQuestion: ['DELETE', '/api/questions/9', () => checked.deleteQuestion(9, 6)],
  createOption: ['POST', '/api/questions/9/options', () => checked.createOption(9, { text: 'A', is_correct: true }, 6)],
  updateOption: ['PATCH', '/api/options/8', () => checked.updateOption(8, { text: 'A' }, 6)],
  deleteOption: ['DELETE', '/api/options/8', () => checked.deleteOption(8, 6)],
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
});
