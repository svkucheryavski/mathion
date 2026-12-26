import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushSync } from 'svelte';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

import { api } from '../lib/api';
import { currentCourse } from '../stores/currentCourse.svelte';
import { createPreviewSource } from '../lib/preview/previewSource';
import { previewChecking, previewMeta } from '../lib/preview/previewState.svelte';
import { VID, UID, snapshot, deferred } from './previewFixture';

beforeEach(() => {
  vi.mocked(api.post).mockReset();
  currentCourse.value = snapshot();
  previewMeta.value = { versionId: VID, userId: UID, label: 'L' };
  previewChecking.clear();
});

describe('preview busy', () => {
  it('a page sees busy change while a check runs', async () => {
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const seen: boolean[] = [];
    const stop = $effect.root(() => { $effect(() => { seen.push(createPreviewSource(VID).busy(12)); }); });
    flushSync();
    const sent = createPreviewSource(VID).submit(12, { '101': [1001], '102': '3' }, null, 0);
    flushSync();
    reply.resolve({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    await sent;
    flushSync();
    stop();
    expect(seen).toEqual([false, true, false]);
  });
});
