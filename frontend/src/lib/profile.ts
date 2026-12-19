// Own-profile writes (spec §4): each names its account, and every answer is checked against the gate.
import { tick } from 'svelte';
import { api, ApiError, failureText } from './api';
import { emitUnauthorized, sessionNumber, setSessionBusy } from './events';
import { session } from '../stores/session.svelte';
import { clearAllDrafts } from '../stores/quizDrafts.svelte';
import type { User } from './types';

const own = { skipAuthRedirect: true };

export function saveName(forId: number, name: string): Promise<User> {
  return api.patch<User>(`/api/auth/me?for=${forId}`, { full_name: name }, own);
}

export function savePhoto(forId: number, blob: Blob): Promise<User> {
  return api.postBlob<User>(`/api/auth/me/photo?for=${forId}`, blob, own);
}

export function removePhoto(forId: number): Promise<User> {
  return api.delete<User>(`/api/auth/me/photo?for=${forId}`, own);
}

/** A refused name's sentence: the 422's first message, else the usual failure text. */
export function nameRefusal(e: unknown): string {
  const first = e instanceof ApiError ? e.validationErrors()?.[0]?.msg : undefined;
  return first ? first.replace(/^Value error, /, '') : failureText(e, 'Could not save your name.');
}

/** What a page or dialog opened with: the session number, and whether it is still on screen. */
export type ProfileGate = { startNo: number; alive: boolean };

export function openGate(): ProfileGate {
  return { startNo: sessionNumber(), alive: true };
}

/** Whether an answer may still act: the page is up and no sign-in or sign-out came since it opened. */
export function still(gate: ProfileGate): boolean {
  return gate.alive && gate.startNo === sessionNumber();
}

/** A 401 or a 409 other_account; true when handled (acted on only while the gate holds). */
export function handleAuthError(e: unknown, gate: ProfileGate): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 401) {
    if (still(gate)) emitUnauthorized(location.pathname + location.search + location.hash, gate.startNo);
    return true;
  }
  if (e.status === 409 && e.errorCode === 'other_account') {
    if (still(gate)) void switchAccount();
    return true;
  }
  return false;
}

/** The reload, kept apart so tests can watch it. */
export const pageReload = { reload: (): void => location.reload() };

/** Someone else signed in: reload the whole app, with no "leave this page?" question. */
export async function switchAccount(): Promise<void> {
  if (session.switching) return;
  session.switching = true;          // the app shows only its loading state; editors unmount
  setSessionBusy(true);              // no 401 may navigate before the reload
  clearAllDrafts();                  // quiz drafts would ask on beforeunload
  await tick();
  pageReload.reload();
}
