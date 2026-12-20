import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { tick } from 'svelte';
import { ApiError } from '../lib/api';
import { onUnauthorized, bumpSession, sessionNumber, setSessionBusy, emitUnauthorized } from '../lib/events';
import {
  saveName, savePhoto, removePhoto, openGate, still, handleAuthError, switchAccount, pageReload,
} from '../lib/profile';
import { session } from '../stores/session.svelte';
import { draftKey, setDraft, getDraft, clearAllDrafts, takeDraft, restoreDraft, endSend } from '../stores/quizDrafts.svelte';

const originalFetch = globalThis.fetch;
let calls: { url: string; init: RequestInit }[];
let reply: Response;
const signedOut = vi.fn();
const USER = { id: 7, email: 'a@x', full_name: 'A', photo: null };

beforeEach(() => {
  calls = [];
  reply = new Response(JSON.stringify(USER), { status: 200 });
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return reply;
  }) as unknown as typeof fetch;
  signedOut.mockReset();
  onUnauthorized(signedOut);
  vi.spyOn(pageReload, 'reload').mockImplementation(() => {});
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  session.switching = false;
  setSessionBusy(false);
  clearAllDrafts();
  session.user = null;
});

describe('profile requests', () => {
  it('saveName patches the named account', async () => {
    expect(await saveName(7, 'Ann')).toEqual(USER);
    expect(calls[0].url).toBe('/api/auth/me?for=7');
    expect(calls[0].init.method).toBe('PATCH');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ full_name: 'Ann' });
  });

  it('savePhoto posts the JPEG bytes as the body', async () => {
    const blob = new Blob(['jpeg'], { type: 'image/jpeg' });
    await savePhoto(7, blob);
    expect(calls[0].url).toBe('/api/auth/me/photo?for=7');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe(blob);
    expect(new Headers(calls[0].init.headers).get('Content-Type')).toBe('image/jpeg');
  });

  it('removePhoto deletes and answers the updated person', async () => {
    expect(await removePhoto(7)).toEqual(USER);
    expect(calls[0].url).toBe('/api/auth/me/photo?for=7');
    expect(calls[0].init.method).toBe('DELETE');
  });

  it.each([
    ['saveName', () => saveName(7, 'Ann')],
    ['savePhoto', () => savePhoto(7, new Blob(['x'], { type: 'image/jpeg' }))],
    ['removePhoto', () => removePhoto(7)],
  ])('%s leaves a 401 to its caller (no sign-in redirect of its own)', async (_n, send) => {
    reply = new Response('{}', { status: 401 });
    await expect(send()).rejects.toMatchObject({ status: 401 });
    expect(signedOut).not.toHaveBeenCalled();
  });
});

describe('the gate', () => {
  it('holds while the page is up and the session unchanged', () => {
    const gate = openGate();
    expect(gate.startNo).toBe(sessionNumber());
    expect(still(gate)).toBe(true);
    bumpSession();
    expect(still(gate)).toBe(false);
    const other = openGate();
    other.alive = false;
    expect(still(other)).toBe(false);
  });
});

describe('handleAuthError', () => {
  const other = () => new ApiError(409, 'You are signed in as someone else now.', 'other_account');

  it('a 401 goes to sign-in while the gate holds', () => {
    expect(handleAuthError(new ApiError(401, 'x'), openGate())).toBe(true);
    expect(signedOut).toHaveBeenCalledTimes(1);
  });

  it('a 401 from an older session is dropped', () => {
    const gate = openGate();
    bumpSession();
    expect(handleAuthError(new ApiError(401, 'x'), gate)).toBe(true);
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('a 401 after the page closed is dropped', () => {
    const gate = openGate();
    gate.alive = false;
    expect(handleAuthError(new ApiError(401, 'x'), gate)).toBe(true);
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('a 409 other_account switches accounts while the gate holds', async () => {
    expect(handleAuthError(other(), openGate())).toBe(true);
    await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
  });

  it('a late 409 other_account does not reload', async () => {
    const gate = openGate();
    bumpSession();
    expect(handleAuthError(other(), gate)).toBe(true);
    expect(session.switching).toBe(false);
    await tick();
    await tick();
    expect(pageReload.reload).not.toHaveBeenCalled();
  });

  it('any other error is left to the caller', () => {
    expect(handleAuthError(new ApiError(409, 'busy', 'something_else'), openGate())).toBe(false);
    expect(handleAuthError(new ApiError(422, 'bad'), openGate())).toBe(false);
    expect(handleAuthError(new Error('net'), openGate())).toBe(false);
    expect(pageReload.reload).not.toHaveBeenCalled();
  });
});

describe('switchAccount', () => {
  it('blocks the app, drops quiz drafts and ignores 401s, then reloads with no leave question', async () => {
    session.user = { ...USER } as typeof session.user;
    setDraft(draftKey(null, 1), { q5: [2] });
    expect(getDraft(draftKey(null, 1))).toBeDefined();
    const reloaded = new Promise<void>((res) => {
      vi.mocked(pageReload.reload).mockImplementation(() => {
        expect(session.switching).toBe(true);
        expect(getDraft(draftKey(null, 1))).toBeUndefined();
        const unload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(unload);
        expect(unload.defaultPrevented).toBe(false);
        emitUnauthorized('/courses', sessionNumber());
        expect(signedOut).not.toHaveBeenCalled();
        res();
      });
    });
    const switching = switchAccount();
    expect(session.switching).toBe(true);
    await switching;
    await reloaded;
    // Left as it was: clearing it would start the sign-in redirect.
    expect(session.user?.id).toBe(7);
  });

  it('a quiz answer still being sent cannot put its draft back during the switch', async () => {
    session.user = { ...USER } as typeof session.user;
    setDraft(draftKey(null, 2), { q1: [1] });
    const held = takeDraft(draftKey(null, 2));
    vi.mocked(pageReload.reload).mockImplementation(() => {
      restoreDraft(draftKey(null, 2), held);      // the send failed late
      endSend(held);
      expect(getDraft(draftKey(null, 2))).toBeUndefined();
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(false);
    });
    await switchAccount();
    expect(pageReload.reload).toHaveBeenCalledTimes(1);
  });
});
