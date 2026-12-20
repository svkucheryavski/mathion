import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCoverageTracker, keepCovering } from '../lib/coverage.svelte';

describe('lib/coverage', () => {
  let now: number;
  let postCalls: { itemId: number; payload: { time_spent: number; is_covered?: boolean } }[];
  let postTrack: (itemId: number, payload: { time_spent: number; is_covered?: boolean }) => Promise<void>;

  beforeEach(() => {
    now = 0;
    postCalls = [];
    postTrack = async (itemId, payload) => {
      postCalls.push({ itemId, payload });
    };
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
  });

  it('start() is idempotent — second call does not double-count', () => {
    const t = createCoverageTracker(42, { now: () => now, postTrack });
    t.start();
    t.start();
    t.stop();
    expect(postCalls.length).toBeLessThanOrEqual(1);
  });

  it('flushes accumulated time_spent on stop()', async () => {
    const t = createCoverageTracker(42, { now: () => now, postTrack });
    t.start();
    now = 5000; // 5s elapsed
    await t.stop();
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0].payload.time_spent).toBe(5);
  });

  it('clamps time_spent to 60s per post', async () => {
    const t = createCoverageTracker(42, { now: () => now, postTrack });
    t.start();
    now = 999_999; // huge delta (e.g. tab returned after long absence)
    await t.stop();
    expect(postCalls[0].payload.time_spent).toBe(60);
  });

  it('does not accrue time while document.visibilityState is hidden', async () => {
    const t = createCoverageTracker(42, { now: () => now, postTrack });
    t.start();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    now = 10_000;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    now = 12_000;
    await t.stop();
    // Only the 2 seconds while visible should count.
    expect(postCalls[0].payload.time_spent).toBe(2);
  });

  it('markCovered() sends is_covered=true with current accumulated time', async () => {
    const t = createCoverageTracker(42, { now: () => now, postTrack });
    t.start();
    now = 3000;
    await t.markCovered();
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0].payload).toMatchObject({ time_spent: 3, is_covered: true });
  });

  it('silently stops on 403 from postTrack', async () => {
    const failing403: typeof postTrack = async () => {
      const e: Error & { status?: number } = new Error('forbidden');
      e.status = 403;
      throw e;
    };
    const t = createCoverageTracker(42, { now: () => now, postTrack: failing403 });
    t.start();
    now = 1000;
    await t.markCovered(); // first call fails 403; tracker should swallow
    now = 5000;
    await t.markCovered(); // second call should be a no-op (silently stopped)
    expect(true).toBe(true); // didn't throw — pass
  });

  const failing = (status: number): typeof postTrack => async (itemId, payload) => {
    postCalls.push({ itemId, payload });
    const e: Error & { status?: number } = new Error('no');
    e.status = status;
    throw e;
  };

  it('a 404 on track stops the tracker and calls onGone once', async () => {
    const onGone = vi.fn();
    const t = createCoverageTracker(42, { now: () => now, postTrack: failing(404), onGone });
    t.start();
    now = 1000;
    await t.markCovered();
    now = 5000;
    await t.markCovered();
    await t.stop();
    expect(postCalls).toHaveLength(1);
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('two posts refused 404 at once still call onGone once', async () => {
    const onGone = vi.fn();
    const t = createCoverageTracker(42, { now: () => now, postTrack: failing(404), onGone });
    t.start();
    now = 1000;
    await Promise.all([t.markCovered(), t.markCovered()]);
    expect(postCalls).toHaveLength(2);
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('a 403 still only stops', async () => {
    const onGone = vi.fn();
    const t = createCoverageTracker(42, { now: () => now, postTrack: failing(403), onGone });
    t.start();
    now = 1000;
    await t.markCovered();
    now = 5000;
    await t.markCovered();
    expect(postCalls).toHaveLength(1);
    expect(onGone).not.toHaveBeenCalled();
  });

  it('another error keeps tracking and is not "gone"', async () => {
    const onGone = vi.fn();
    const t = createCoverageTracker(42, { now: () => now, postTrack: failing(500), onGone });
    t.start();
    now = 1000;
    await t.markCovered();
    now = 5000;
    await t.markCovered();
    expect(postCalls).toHaveLength(2);
    expect(onGone).not.toHaveBeenCalled();
  });

  const moved: typeof postTrack = async (itemId, payload) => {
    postCalls.push({ itemId, payload });
    throw Object.assign(new Error('moved'), { status: 409, errorCode: 'run_changed' });
  };

  it('a run_changed stops the tracker for good and calls onMoved once', async () => {
    const onMoved = vi.fn();
    const onGone = vi.fn();
    const t = createCoverageTracker(42, { now: () => now, postTrack: moved, onMoved, onGone });
    t.start();
    now = 1000;
    expect(await Promise.all([t.markCovered(), t.markCovered()])).toEqual([false, false]);
    now = 5000;
    expect(await t.markCovered()).toBe(false);
    await t.stop();
    expect(postCalls).toHaveLength(2);
    expect(onMoved).toHaveBeenCalledTimes(1);
    expect(onGone).not.toHaveBeenCalled();
  });

  it('another 409 is not a move', async () => {
    const onMoved = vi.fn();
    const t = createCoverageTracker(42, { now: () => now, postTrack: failing(409), onMoved });
    await t.markCovered();
    await t.markCovered();
    expect(postCalls).toHaveLength(2);
    expect(onMoved).not.toHaveBeenCalled();
  });

  it('markCovered tells whether the server accepted it; every post names the run', async () => {
    const runs: (number | null)[] = [];
    const t = createCoverageTracker(42, { now: () => now, runId: 31, postTrack: async (_i, _p, runId) => { runs.push(runId); } });
    expect(await t.markCovered()).toBe(true);
    expect(await createCoverageTracker(42, { postTrack: failing(500) }).markCovered()).toBe(false);
    t.start();
    now = 5000;
    await t.stop();
    expect(runs).toEqual([31, 31]);
  });

  it('keepCovering tries again every 15 s until accepted, and not after it is stopped', async () => {
    vi.useFakeTimers();
    try {
      const answers = [false, false, true, true];
      const markCovered = vi.fn(async () => answers.shift()!);
      const accepted = vi.fn();
      keepCovering({ start: () => {}, stop: async () => {}, markCovered }, accepted);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(markCovered).toHaveBeenCalledTimes(2);
      expect(accepted).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(markCovered).toHaveBeenCalledTimes(3);
      expect(accepted).toHaveBeenCalledTimes(1);

      const refused = vi.fn(async () => false);
      keepCovering({ start: () => {}, stop: async () => {}, markCovered: refused }, accepted)();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refused).toHaveBeenCalledTimes(1);

      const waiting = keepCovering({ start: () => {}, stop: async () => {}, markCovered: refused }, accepted);
      await vi.advanceTimersByTimeAsync(5_000);
      waiting();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refused).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop() removes visibilitychange listener', async () => {
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const t = createCoverageTracker(42, { now: () => now, postTrack });
    t.start();
    await t.stop();
    expect(removeSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });
});
