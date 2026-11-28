import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';

vi.mock('../stores/quizDrafts.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/quizDrafts.svelte')>();
  return { ...actual, clearAllDrafts: vi.fn() };
});

import { clearAllDrafts } from '../stores/quizDrafts.svelte';
import { currentCourse } from '../stores/currentCourse.svelte';
import {
  previewKey, previewMeta, readSaved, startSaving, stopSaving, generation, startOver,
} from '../lib/preview/previewState.svelte';
import { isPreviewPath, isPreviewDocument, __setPreviewDocumentForTests } from '../lib/preview/previewDocument';
import { VID, UID, snapshot, entry, fakeStorage, throwingStorage, useStorage, stubAssign } from './previewFixture';

const KEY = previewKey(UID, VID);
let storage: Storage;

beforeEach(() => {
  storage = fakeStorage();
  useStorage(storage);
  currentCourse.value = snapshot();
  previewMeta.value = { versionId: VID, userId: UID, label: 'L' };
  vi.mocked(clearAllDrafts).mockReset();
});
afterEach(() => stopSaving());

describe('preview state', () => {
  it('saves only while the preview snapshot is loaded', () => {
    startSaving(VID);
    flushSync();
    expect(storage.getItem(KEY)).toBe('{}');

    currentCourse.value!.state.items['11'] = entry({ time_spent: 3 });
    flushSync();
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({ '11': entry({ time_spent: 3 }) });

    currentCourse.value = { ...snapshot({ '13': entry() }), slug: 'alg' };
    flushSync();
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({ '11': entry({ time_spent: 3 }) });

    stopSaving();
    currentCourse.value = snapshot({ '12': entry() });
    flushSync();
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({ '11': entry({ time_spent: 3 }) });

    useStorage(throwingStorage());
    startSaving(VID);
    expect(() => flushSync()).not.toThrow();
  });

  it('saves under the signed-in user of the latest cold load', () => {
    startSaving(VID);
    currentCourse.value!.state.items['11'] = entry({ time_spent: 1 });
    flushSync();
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({ '11': entry({ time_spent: 1 }) });

    currentCourse.value = null; // the sign-in round trip clears the store
    flushSync();
    currentCourse.value = snapshot({ '13': entry({ time_spent: 5 }) });
    previewMeta.value = { versionId: VID, userId: 2, label: 'L' };
    flushSync();
    expect(JSON.parse(storage.getItem(previewKey(2, VID))!)).toEqual({ '13': entry({ time_spent: 5 }) });
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({ '11': entry({ time_spent: 1 }) });

    previewMeta.value = null;
    currentCourse.value!.state.items['12'] = entry();
    flushSync();
    expect(JSON.parse(storage.getItem(previewKey(2, VID))!)).toEqual({ '13': entry({ time_spent: 5 }) });
  });

  it('the key is per user and version', () => {
    expect(KEY).toBe('mathion.preview.1.5');
    expect(new Set([previewKey(1, 5), previewKey(2, 5), previewKey(1, 6)]).size).toBe(3);
    expect(readSaved(KEY)).toBeNull();
    for (const bad of ['not json', '[]', '3', 'null']) {
      storage.setItem(KEY, bad);
      expect(readSaved(KEY)).toBeNull();
    }
    storage.setItem(KEY, JSON.stringify({ '11': entry() }));
    expect(readSaved(KEY)).toEqual({ '11': entry() });
    useStorage(throwingStorage());
    expect(readSaved(KEY)).toBeNull();
  });

  it('startOver stops saving, bumps the generation, clears drafts and storage, then loads the course page', () => {
    const assign = stubAssign();
    currentCourse.value = snapshot({ '11': entry({ time_spent: 3 }) });
    startSaving(VID);
    flushSync();
    const before = generation();
    let atClear = -1;
    vi.mocked(clearAllDrafts).mockImplementation(() => { atClear = generation(); });
    assign.mockImplementation(() => {
      expect(currentCourse.value!.state.items).toEqual({});
      expect(storage.getItem(KEY)).toBeNull();
    });

    startOver(KEY, VID);

    expect(atClear).toBe(before + 1);
    expect(generation()).toBe(before + 1);
    expect(assign.mock.calls).toEqual([['/preview/v/5']]);
    currentCourse.value!.state.items['12'] = entry();
    flushSync();
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('isPreviewPath', () => {
    for (const p of ['/preview/v/5', '/preview/v/abc', '/preview/v/5/', '/preview/v/5/seq/9', '/preview/v/5/seq/x']) {
      expect(isPreviewPath(p), p).toBe(true);
    }
    for (const p of ['/', '/preview', '/preview/v', '/preview/v/5/seq', '/preview/v/5/seq/9/x', '/preview/x/5', '/courses/alg', '/courses/alg/seq/2']) {
      expect(isPreviewPath(p), p).toBe(false);
    }
    expect(isPreviewDocument()).toBe(false);
    __setPreviewDocumentForTests(true);
    expect(isPreviewDocument()).toBe(true);
    __setPreviewDocumentForTests(false);
  });
});
