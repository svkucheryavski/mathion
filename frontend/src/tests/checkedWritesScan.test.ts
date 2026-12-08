// Overwrite protection: every checked write goes through lib/checkedWrites, so it carries its number.
import { describe, it, expect } from 'vitest';

const files = import.meta.glob(['../**/*.ts', '../**/*.svelte', '!../tests/**', '!../**/*.test.ts', '!../lib/checkedWrites.ts'], {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;

const GENERIC = String.raw`(?:<(?:[^<>]|<[^<>]*>)*>)?`;   // one level of nesting: <Pick<X, 'a'>>
const CALL = String.raw`api\.(?:patch|delete)` + GENERIC + String.raw`\(\s*` + '`';
const POST = String.raw`api\.post` + GENERIC + String.raw`\(\s*` + '`';
const VAR = String.raw`\$\{(?:[^{}]|\{[^{}]*\})*\}`;
const UNCHECKED = [
  new RegExp(CALL + String.raw`/api/(?:items|blocks|sequences|questions|options)/`),
  // The version itself, the options of a question: whatever follows the variable but a deeper path.
  new RegExp(CALL + String.raw`/api/versions/` + VAR + '(?!/)'),
  new RegExp(POST + String.raw`/api/questions/` + VAR + '/options(?!/)'),
  new RegExp(POST + String.raw`/api/blocks/` + VAR + String.raw`/publish(?![\w/])`),
  // A path built some other way, on the same line as the call.
  new RegExp(String.raw`api\.(?:patch|delete)\b[^;\n]*/api/(?:items|blocks|sequences|questions|options)/`),
];
const unchecked = (src: string) => UNCHECKED.some((re) => re.test(src));

describe('checked writes', () => {
  it('reads the source', () => {
    const names = Object.keys(files);
    expect(names).toContain('../pages/editor/VersionEditPage.svelte');
    expect(names).toContain('../lib/quizAuthoring.ts');
    expect(names).not.toContain('../lib/checkedWrites.ts');
    expect(names.some((n) => n.includes('/tests/') || n.endsWith('.test.ts'))).toBe(false);
  });

  it('the patterns see each kind of checked write', () => {
    expect(unchecked('await api.patch(`/api/items/${id}`, body)')).toBe(true);
    expect(unchecked('api.patch<ItemEcho>(`/api/items/${id}`, body)')).toBe(true);
    expect(unchecked('await api.delete(`/api/sequences/${savedSid}`)')).toBe(true);
    expect(unchecked('await api.delete(`/api/versions/${id}`)')).toBe(true);
    expect(unchecked('api.post<AuthoringOption>(`/api/questions/${qid}/options`, body)')).toBe(true);
    expect(unchecked("api.patch<Pick<ItemEcho, 'title'>>(`/api/items/${id}`, body)")).toBe(true);
    expect(unchecked('api.delete(`/api/versions/${ids[at] ?? fallback({ x: 1 })}`)')).toBe(true);
    expect(unchecked("await api.delete('/api/items/' + id)")).toBe(true);
    expect(unchecked('await api.patch(`${base}/api/options/${oid}`, body)')).toBe(true);
    expect(unchecked('api.patch<Partial<Version>>(`/api/versions/${vid}`, body)')).toBe(true);
    expect(unchecked('await api.delete(`/api/versions/${id}${q}`)')).toBe(true);
    expect(unchecked('api.post(`/api/questions/${qid}/options?x=1`, body)')).toBe(true);
    expect(unchecked('await api.post<Version>(`/api/blocks/${id}/publish`)')).toBe(true);
  });

  it('the patterns leave the unchecked writes alone', () => {
    expect(unchecked('await api.post(`/api/sequences/${savedSid}/items/reorder`, { order })')).toBe(false);
    expect(unchecked('await api.post(`/api/versions/${savedVid}/blocks`, { title: newTitle })')).toBe(false);
    expect(unchecked('return api.post<RunResponse>(`/api/runs/${runId}/publish`)')).toBe(false);
    expect(unchecked('api.post(`/api/questions/${qid}/options/reorder`, { order })')).toBe(false);
    expect(unchecked('api.delete(`/api/versions/${vid}/olx-import`)')).toBe(false);
    expect(unchecked('api.post<Version>(`/api/blocks/${id}/unpublish`)')).toBe(false);
  });

  it('no file sends a checked write by itself', () => {
    for (const [name, src] of Object.entries(files)) expect(unchecked(src), name).toBe(false);
  });
});
