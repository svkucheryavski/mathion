import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import * as apiModule from '../lib/api';
import { ApiError } from '../lib/api';
import { currentEditorVersion, loadAdminTree, clearEditorVersion, setTreeFocusNet, dropTreeFocusNet } from '../stores/currentEditorVersion.svelte';

const tree = (id: number) => ({
  course: { id: 1, name: 'C', slug: 'c', is_main_admin: true },
  version: {
    id,
    course_id: 1,
    state: 'created' as const,
    is_disabled: false,
    info_md: '',
    info_html: '',
    max_quiz_attempts: 3,
    label: '',
    created_at: '',
    published_at: null,
    archived_at: null,
    content_updated_at: '',
  },
  blocks: [],
});

describe('currentEditorVersion', () => {
  beforeEach(() => clearEditorVersion());
  afterEach(() => vi.restoreAllMocks());

  it('loads a tree and stores it', async () => {
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await loadAdminTree(3);
    expect(currentEditorVersion.value?.version.id).toBe(3);
  });

  it('dedupes concurrent reads of the same versionId', async () => {
    const mock = vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await Promise.all([loadAdminTree(3), loadAdminTree(3), loadAdminTree(3)]);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('force=true does NOT dedupe (post-mutation refetch)', async () => {
    const mock = vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await loadAdminTree(3);
    await loadAdminTree(3, { force: true });
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('stale-guard: a slow response for an older versionId does not overwrite', async () => {
    let resolveFirst!: (v: unknown) => void;
    const slow = new Promise((r) => {
      resolveFirst = r;
    });
    vi.spyOn(apiModule.api, 'get')
      .mockImplementationOnce(() => slow as Promise<unknown>)
      .mockResolvedValueOnce(tree(4));
    const p1 = loadAdminTree(3);
    const p2 = loadAdminTree(4);
    await p2;
    resolveFirst(tree(3));
    await p1;
    expect(currentEditorVersion.value?.version.id).toBe(4);
    // Both settled: loading must be false, error null. A regression that lets
    // the stale path leave loading=true would otherwise pass undetected.
    expect(currentEditorVersion.loading).toBe(false);
    expect(currentEditorVersion.error).toBe(null);
  });

  it('clearEditorVersion empties the store and invalidates pending', () => {
    clearEditorVersion();
    expect(currentEditorVersion.value).toBe(null);
    expect(currentEditorVersion.loading).toBe(false);
  });

  it('clearEditorVersion called mid-flight prevents the response from writing', async () => {
    // Direct repro of plan behavior #5 ("invalidates pending"). A regression
    // that removes token++ from clearEditorVersion would silently let the
    // stale response clobber the cleared store; the previous test only
    // exercised the empty-store case.
    let resolve!: (v: unknown) => void;
    const deferred = new Promise((r) => {
      resolve = r;
    });
    vi.spyOn(apiModule.api, 'get').mockImplementationOnce(() => deferred as Promise<unknown>);
    const p = loadAdminTree(7);
    clearEditorVersion();
    resolve(tree(7));
    await p;
    expect(currentEditorVersion.value).toBe(null);
    expect(currentEditorVersion.loading).toBe(false);
    expect(currentEditorVersion.error).toBe(null);
  });

  it('error path: ApiError uses displayMessage, other errors use generic message', async () => {
    // Covers the otherwise-untested branch at currentEditorVersion.svelte.ts:43-46.
    // First call: ApiError → displayMessage.
    vi.spyOn(apiModule.api, 'get').mockRejectedValueOnce(new ApiError(500, 'boom'));
    await loadAdminTree(8);
    expect(currentEditorVersion.error).toBe('boom');
    expect(currentEditorVersion.loading).toBe(false);
    expect(currentEditorVersion.value).toBe(null);

    // Second call: plain Error → generic fallback. clearEditorVersion to reset.
    clearEditorVersion();
    vi.spyOn(apiModule.api, 'get').mockRejectedValueOnce(new Error('network down'));
    await loadAdminTree(9);
    expect(currentEditorVersion.error).toBe('Could not load version.');
    expect(currentEditorVersion.loading).toBe(false);
  });

  // Outcome contract (D-C1): loadAdminTree returns one of 'ok' | 'error' |
  // 'discarded' so callers can distinguish a refetch invalidated by a newer
  // navigation (clearEditorVersion / a newer load) from a true server error.
  // Without this, a save() followed by an unmount-driven clearEditorVersion
  // would leave the store with value=null and the page would mistake the
  // discarded refetch for a refetch failure and emit the misleading
  // "refresh failed — reload to see latest" toast.
  it('loadAdminTree returns "ok" on success', async () => {
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    const result = await loadAdminTree(3);
    expect(result).toBe('ok');
  });

  it('loadAdminTree returns "error" on ApiError', async () => {
    vi.spyOn(apiModule.api, 'get').mockRejectedValueOnce(new ApiError(500, 'boom'));
    const result = await loadAdminTree(8);
    expect(result).toBe('error');
  });

  it('loadAdminTree returns "discarded" when clearEditorVersion runs mid-flight', async () => {
    let resolve!: (v: unknown) => void;
    const deferred = new Promise((r) => {
      resolve = r;
    });
    vi.spyOn(apiModule.api, 'get').mockImplementationOnce(() => deferred as Promise<unknown>);
    const p = loadAdminTree(7);
    clearEditorVersion();
    resolve(tree(7));
    const result = await p;
    expect(result).toBe('discarded');
  });

  it('loadAdminTree returns "discarded" when a newer load supersedes it', async () => {
    let resolveFirst!: (v: unknown) => void;
    const slow = new Promise((r) => {
      resolveFirst = r;
    });
    vi.spyOn(apiModule.api, 'get')
      .mockImplementationOnce(() => slow as Promise<unknown>)
      .mockResolvedValueOnce(tree(4));
    const p1 = loadAdminTree(3);
    const p2 = loadAdminTree(4);
    const r2 = await p2;
    resolveFirst(tree(3));
    const r1 = await p1;
    expect(r2).toBe('ok');
    expect(r1).toBe('discarded');
  });

  it('dedupe path returns the in-flight result type', async () => {
    // Concurrent same-id calls share one promise — both must report 'ok' so
    // callers awaiting the dedupe path don't think their request was tossed.
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    const [a, b] = await Promise.all([loadAdminTree(3), loadAdminTree(3)]);
    expect(a).toBe('ok');
    expect(b).toBe('ok');
  });

  describe('a load with hold (overwrite protection: the window rebuild)', () => {
    const labelled = (label: string) => ({ ...tree(3), version: { ...tree(3).version, label } });
    // Each GET waits until the test answers it.
    function gatedGets() {
      const answer: ((v: unknown) => void)[] = [];
      vi.spyOn(apiModule.api, 'get').mockImplementation(() => new Promise((r) => { answer.push(r as (v: unknown) => void); }) as Promise<never>);
      return answer;
    }

    it('hold true after the fetch: nothing is stored and it answers held', async () => {
      vi.spyOn(apiModule.api, 'get').mockResolvedValueOnce(labelled('old')).mockResolvedValueOnce(labelled('new'));
      await loadAdminTree(3);
      const hold = vi.fn(() => true);
      expect(await loadAdminTree(3, { force: true, hold })).toBe('held');
      expect(hold).toHaveBeenCalledTimes(1);
      expect(currentEditorVersion.value?.version.label).toBe('old');
    });

    it('hold false: it stores and answers ok, without the loading flag', async () => {
      const answer = gatedGets();
      const p = loadAdminTree(3, { force: true, hold: () => false });
      expect(currentEditorVersion.loading).toBe(false);
      answer[0](labelled('fresh'));
      expect(await p).toBe('ok');
      expect(currentEditorVersion.value?.version.label).toBe('fresh');
    });

    it('a forced load running when a held load starts still stores its tree', async () => {
      const answer = gatedGets();
      const forced = loadAdminTree(3, { force: true });
      const held = loadAdminTree(3, { force: true, hold: () => true });
      answer[0](labelled('forced'));
      expect(await forced).toBe('ok');
      answer[1](labelled('held'));
      expect(await held).toBe('held');
      expect(currentEditorVersion.value?.version.label).toBe('forced');
    });

    it('a forced load started during a held load and answered first is not overwritten by the older tree', async () => {
      const answer = gatedGets();
      const held = loadAdminTree(3, { force: true, hold: () => false });
      const forced = loadAdminTree(3, { force: true });
      answer[1](labelled('newer'));
      expect(await forced).toBe('ok');
      answer[0](labelled('older'));
      expect(await held).toBe('discarded');
      expect(currentEditorVersion.value?.version.label).toBe('newer');
    });

    it('a load without hold that started earlier never stores over a later-started held tree', async () => {
      const answer = gatedGets();
      const forced = loadAdminTree(3, { force: true });
      const held = loadAdminTree(3, { force: true, hold: () => false });
      answer[1](labelled('later'));
      expect(await held).toBe('ok');
      answer[0](labelled('earlier'));
      expect(await forced).toBe('discarded');
      expect(currentEditorVersion.value?.version.label).toBe('later');
      expect(currentEditorVersion.loading).toBe(false);
    });

    it('an earlier load without hold that fails after a later held tree was stored sets no error', async () => {
      const answer: ((v: unknown) => void)[] = [];
      const fail: ((e: unknown) => void)[] = [];
      vi.spyOn(apiModule.api, 'get').mockImplementation(() => new Promise((r, j) => { answer.push(r as (v: unknown) => void); fail.push(j); }) as Promise<never>);
      const forced = loadAdminTree(3, { force: true });
      const held = loadAdminTree(3, { force: true, hold: () => false });
      answer[1](labelled('later'));
      expect(await held).toBe('ok');
      fail[0](new ApiError(500, 'Boom'));
      expect(await forced).toBe('discarded');
      expect(currentEditorVersion.error).toBe(null);
    });

    it('clearEditorVersion during a held load discards it', async () => {
      const answer = gatedGets();
      const held = loadAdminTree(3, { force: true, hold: () => false });
      clearEditorVersion();
      answer[0](labelled('x'));
      expect(await held).toBe('discarded');
      expect(currentEditorVersion.value).toBe(null);
    });

    it('a load of another version started meanwhile discards a held load', async () => {
      const answer = gatedGets();
      const held = loadAdminTree(3, { force: true, hold: () => false });
      const other = loadAdminTree(4);
      answer[0](labelled('v3'));
      expect(await held).toBe('discarded');
      answer[1](tree(4));
      expect(await other).toBe('ok');
      expect(currentEditorVersion.value?.version.id).toBe(4);
    });

    it('a held load that stores clears an earlier error', async () => {
      vi.spyOn(apiModule.api, 'get').mockRejectedValueOnce(new ApiError(500, 'Boom')).mockResolvedValueOnce(labelled('fresh'));
      expect(await loadAdminTree(3, { force: true, hold: () => false })).toBe('error');
      expect(await loadAdminTree(3, { force: true, hold: () => false })).toBe('ok');
      expect(currentEditorVersion.error).toBe(null);
    });

    it('a failed held load reports the error like any load', async () => {
      vi.spyOn(apiModule.api, 'get').mockRejectedValueOnce(new ApiError(500, 'Boom'));
      expect(await loadAdminTree(3, { force: true, hold: () => false })).toBe('error');
      expect(currentEditorVersion.error).toBe('Boom');
    });
  });

  describe('a quiet load (overwrite protection: the close reload)', () => {
    it('stores the tree without the loading flag', async () => {
      let answer!: (v: unknown) => void;
      vi.spyOn(apiModule.api, 'get').mockImplementationOnce(() => new Promise((r) => { answer = r; }));
      const p = loadAdminTree(3, { force: true, quiet: true });
      expect(currentEditorVersion.loading).toBe(false);
      answer(tree(3));
      expect(await p).toBe('ok');
      expect(currentEditorVersion.value?.version.id).toBe(3);
      expect(currentEditorVersion.loading).toBe(false);
    });

    it('a failure keeps the old tree, sets no error and answers error', async () => {
      vi.spyOn(apiModule.api, 'get').mockResolvedValueOnce(tree(3)).mockRejectedValueOnce(new ApiError(500, 'Boom'));
      await loadAdminTree(3);
      const old = currentEditorVersion.value;
      expect(await loadAdminTree(3, { force: true, quiet: true })).toBe('error');
      expect(currentEditorVersion.value).toBe(old);
      expect(currentEditorVersion.error).toBe(null);
      expect(currentEditorVersion.loading).toBe(false);
    });

    it('with hold: a held answer stores nothing', async () => {
      vi.spyOn(apiModule.api, 'get').mockResolvedValueOnce(tree(3)).mockResolvedValueOnce(tree(3));
      await loadAdminTree(3);
      const old = currentEditorVersion.value;
      expect(await loadAdminTree(3, { force: true, quiet: true, hold: () => true })).toBe('held');
      expect(currentEditorVersion.value).toBe(old);
    });

    it('with hold: a failure sets no error either', async () => {
      vi.spyOn(apiModule.api, 'get').mockRejectedValueOnce(new ApiError(500, 'Boom'));
      expect(await loadAdminTree(3, { force: true, quiet: true, hold: () => false })).toBe('error');
      expect(currentEditorVersion.error).toBe(null);
    });
  });
});

// Task 16 (owner, 2026-12-09): one safety net for every tree reload that removes the focused control.
describe('currentEditorVersion — the focus net', () => {
  const macrotask = () => new Promise<void>((r) => setTimeout(r, 0));
  let btn: HTMLButtonElement;
  let net: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    clearEditorVersion();
    btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.focus();
    net = vi.fn();
    setTreeFocusNet(net);
  });
  afterEach(() => { setTreeFocusNet(null); btn.remove(); vi.restoreAllMocks(); });

  for (const [name, opts] of [['a plain load', { force: true }], ['a held load', { hold: () => false }], ['a quiet load', { quiet: true }]] as const) {
    it(`${name} that removes the focused control calls the net after the render`, async () => {
      vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
      expect(await loadAdminTree(3, opts)).toBe('ok');
      btn.remove();   // as the re-render would
      expect(net).not.toHaveBeenCalled();
      await macrotask();
      expect(net).toHaveBeenCalledTimes(1);
    });
  }
  it('a control that stays: no call', async () => {
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await loadAdminTree(3);
    await macrotask();
    expect(net).not.toHaveBeenCalled();
  });
  it('focus on the body: no call', async () => {
    btn.blur();
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await loadAdminTree(3);
    btn.remove();
    await macrotask();
    expect(net).not.toHaveBeenCalled();
  });
  it('a net unregistered before the check: no call', async () => {
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await loadAdminTree(3);
    btn.remove();
    setTreeFocusNet(null);
    await macrotask();
    expect(net).not.toHaveBeenCalled();
  });
  it('a page drops only its own net', async () => {
    dropTreeFocusNet(vi.fn());          // another page's teardown
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    await loadAdminTree(3, { force: true });
    btn.remove();
    await macrotask();
    expect(net).toHaveBeenCalledTimes(1);
    dropTreeFocusNet(net);              // its own
    btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.focus();
    await loadAdminTree(3, { force: true });
    btn.remove();
    await macrotask();
    expect(net).toHaveBeenCalledTimes(1);
  });
  it('a held load stores nothing, so no call', async () => {
    vi.spyOn(apiModule.api, 'get').mockResolvedValue(tree(3));
    expect(await loadAdminTree(3, { hold: () => true })).toBe('held');
    btn.remove();
    await macrotask();
    expect(net).not.toHaveBeenCalled();
  });
});
