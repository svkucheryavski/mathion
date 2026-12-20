import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { onUnauthorized, sessionNumber, bumpSession, setSessionBusy } from '../lib/events';
import { api } from '../lib/api';
import { uploadAsset, fetchAssetSource } from '../lib/assets';
import { uploadRunAsset, replaceRunAsset } from '../lib/runAssets';
import { createEvaluation } from '../lib/evaluations';
import { submit } from '../lib/studentMiniProjects';
import { clearSession } from '../stores/session.svelte';
import { verifyPin } from '../lib/auth.svelte';

// One rule for late answers: a "signed out" signal counts only for the session it started in.
const originalFetch = globalThis.fetch;
let handler: ReturnType<typeof vi.fn>;
let answer: (r: Response) => void;

const r401 = () => new Response('{"detail":"Not authenticated"}', { status: 401 });

beforeEach(() => {
  handler = vi.fn();
  onUnauthorized(handler);
  globalThis.fetch = vi.fn(() => new Promise<Response>((res) => { answer = res; })) as unknown as typeof fetch;
});
afterEach(() => {
  setSessionBusy(false);
  globalThis.fetch = originalFetch;
});

const file = () => new File(['x'], 'a.pdf', { type: 'application/pdf' });
const senders: [string, () => Promise<unknown>][] = [
  ['api.post (a quiz answer)', () => api.post('/api/items/1/submit', { answers: [] })],
  ['uploadAsset', () => uploadAsset(1, file())],
  ['fetchAssetSource', () => fetchAssetSource(1, 'app.js')],
  ['uploadRunAsset', () => uploadRunAsset(1, file())],
  ['replaceRunAsset', () => replaceRunAsset(1, 2, file())],
  ['createEvaluation', () => createEvaluation({ submission_id: 1, result: 'accepted' })],
  ['studentMiniProjects.submit', () => submit(1, file(), 2, 7)],
];

describe('the session number', () => {
  it('goes up at every sign-out and sign-in', async () => {
    const n = sessionNumber();
    clearSession();
    expect(sessionNumber()).toBe(n + 1);
    const pin = verifyPin('a@x', '123456', 1);
    answer(new Response(JSON.stringify({ user: { id: 1, email: 'a@x' } }), { status: 200 }));
    await pin;
    expect(sessionNumber()).toBe(n + 2);
    clearSession();
  });

  it.each(senders)('%s: a 401 from the same session signs out', async (_name, send) => {
    const p = send().catch(() => {});
    await Promise.resolve();
    answer(r401());
    await p;
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each(senders)('%s: a 401 that comes back after a new session is dropped', async (_name, send) => {
    const p = send().catch(() => {});
    await Promise.resolve();
    bumpSession();
    answer(r401());
    await p;
    expect(handler).not.toHaveBeenCalled();
  });

  it('a 401 while a Log out or account switch runs is dropped', async () => {
    const p = api.post('/api/items/1/submit', { answers: [] }).catch(() => {});
    await Promise.resolve();
    setSessionBusy(true);
    answer(r401());
    await p;
    expect(handler).not.toHaveBeenCalled();
  });
});
