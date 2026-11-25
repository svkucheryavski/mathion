import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tipHover } from '../lib/tipHover';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('leaveAnchor closes after the delay', () => {
  const close = vi.fn();
  const h = tipHover(close);
  h.leaveAnchor();
  vi.advanceTimersByTime(149);
  expect(close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it('enterTip within the delay keeps it open', () => {
  const close = vi.fn();
  const h = tipHover(close);
  h.leaveAnchor();
  vi.advanceTimersByTime(100);
  h.enterTip();
  vi.advanceTimersByTime(500);
  expect(close).not.toHaveBeenCalled();
});

it('leaveTip closes at once', () => {
  const close = vi.fn();
  const h = tipHover(close);
  h.leaveAnchor();
  h.enterTip();
  h.leaveTip();
  expect(close).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(500);
  expect(close).toHaveBeenCalledTimes(1);
});

it('cancel drops a pending close', () => {
  const close = vi.fn();
  const h = tipHover(close, 300);
  h.leaveAnchor();
  h.cancel();
  vi.advanceTimersByTime(1000);
  expect(close).not.toHaveBeenCalled();
});
