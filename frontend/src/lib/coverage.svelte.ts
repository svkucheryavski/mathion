// Per-item coverage tracker factory.
// - Accrues active time from performance.now() deltas while document is visible
// - Posts incremental time_spent every 15s (clamped to 60s per post)
// - markCovered() sends is_covered=true with the current accumulated delta
// - 403 from /track => silently stop (admin disabled the version)
// - 404 from /track => stop and call onGone once (its block was unpublished)
// - 409 run_changed => stop and call onMoved once (the student is in another run)
// - start() is idempotent; stop() removes listeners + cancels interval + flushes

import { studentSource } from './studentSource';

const POST_INTERVAL_MS = 15_000;
const MAX_POST_SECONDS = 60;

export type TrackPayload = { time_spent: number; is_covered?: boolean };
export type PostTrack = (itemId: number, payload: TrackPayload, runId: number | null) => Promise<void>;

export type CoverageOpts = {
  /** The run the item was opened in; every post names it. */
  runId?: number | null;
  /** Test seam — defaults to performance.now. */
  now?: () => number;
  /** Test seam — defaults to the student source's track. */
  postTrack?: PostTrack;
  /** Called once when the item is gone (404). */
  onGone?: () => void;
  /** Called once when the student is no longer in that run. */
  onMoved?: () => void;
};

export type CoverageTracker = {
  start: () => void;
  stop: () => Promise<void>;
  /** True only when the server accepted it. */
  markCovered: () => Promise<boolean>;
};

export function createCoverageTracker(
  itemId: number,
  opts: CoverageOpts = {},
): CoverageTracker {
  const now = opts.now ?? (() => performance.now());
  const postTrack = opts.postTrack ?? defaultPostTrack;

  let started = false;
  let stopped = false;
  let killed = false; // 403/404/moved latch: stop accruing + posting forever
  let lastSampleMs: number | null = null;
  let pendingMs = 0;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  function visibilityHandler(): void {
    if (killed) return;
    if (document.visibilityState === 'visible') {
      lastSampleMs = now();
    } else {
      sample();
      lastSampleMs = null;
    }
  }

  function sample(): void {
    if (killed) return;
    if (lastSampleMs === null) return;
    if (document.visibilityState !== 'visible') return;
    const t = now();
    pendingMs += t - lastSampleMs;
    lastSampleMs = t;
  }

  async function flush(extra: { is_covered?: boolean } = {}): Promise<boolean> {
    if (killed) return false;
    sample();
    const seconds = Math.min(MAX_POST_SECONDS, Math.floor(pendingMs / 1000));
    if (seconds <= 0 && !extra.is_covered) return false;
    pendingMs = Math.max(0, pendingMs - seconds * 1000);
    try {
      await postTrack(itemId, { time_spent: seconds, ...extra }, opts.runId ?? null);
      return true;
    } catch (e: unknown) {
      const { status, errorCode } = (e ?? {}) as { status?: number; errorCode?: string };
      const moved = status === 409 && errorCode === 'run_changed';
      if (status === 403 || status === 404 || moved) {
        const first = !killed;
        killed = true;
        if (first && status === 404) opts.onGone?.();
        if (first && moved) opts.onMoved?.();
      }
      // Other errors are swallowed: tracking time is best-effort.
      return false;
    }
  }

  return {
    start(): void {
      if (started) return; // idempotent
      started = true;
      stopped = false;
      lastSampleMs = document.visibilityState === 'visible' ? now() : null;
      document.addEventListener('visibilitychange', visibilityHandler);
      intervalId = setInterval(() => {
        void flush();
      }, POST_INTERVAL_MS);
    },

    async stop(): Promise<void> {
      if (!started || stopped) return;
      stopped = true;
      document.removeEventListener('visibilitychange', visibilityHandler);
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      await flush();
    },

    markCovered: () => flush({ is_covered: true }),
  };
}

const defaultPostTrack: PostTrack = (itemId, payload, runId) => studentSource().track(itemId, payload, runId);

/** Marks the item as covered, trying again every 15 s until the server accepts it. Returns what stops it. */
export function keepCovering(tracker: CoverageTracker, accepted: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const attempt = async (): Promise<void> => {
    if (await tracker.markCovered()) accepted();
    else if (!stopped) timer = setTimeout(() => void attempt(), POST_INTERVAL_MS);
  };
  void attempt();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
