// The preview tab's own state: saved in sessionStorage, never on the server.
import { SvelteSet } from 'svelte/reactivity';
import { currentCourse } from '../../stores/currentCourse.svelte';
import { clearAllDrafts } from '../../stores/quizDrafts.svelte';
import type { ItemStateEntry } from '../types';
import { fullLoad } from './pageNav';

export const previewMeta = $state<{ value: { versionId: number; userId: number; label: string } | null }>({ value: null });

// Quiz checks running in this tab, by `${userId}:${itemId}`; kept when the quiz is left.
export const previewChecking = new SvelteSet<string>();
const checks = new Map<string, Promise<unknown>>();

/** Marks a check as running until it settles. */
export function runCheck<T>(slot: string, check: Promise<T>): Promise<T> {
  previewChecking.add(slot);
  checks.set(slot, check);
  const done = () => {
    if (checks.get(slot) !== check) return;
    checks.delete(slot);
    previewChecking.delete(slot);
  };
  check.then(done, done);
  return check;
}

/** Resolves once the check running for this slot, if any, has settled. */
export function checkSettled(slot: string): Promise<void> {
  const check = checks.get(slot);
  // A slot marked busy with no check behind it is stale: clear it, so a waiter never spins.
  if (!check) previewChecking.delete(slot);
  return check ? check.then(() => undefined, () => undefined) : Promise.resolve();
}

let gen = 0;
let disposeSaving: (() => void) | null = null;

export function previewKey(userId: number, versionId: number): string {
  return `mathion.preview.${userId}.${versionId}`;
}

export function readSaved(key: string): Record<string, ItemStateEntry> | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, ItemStateEntry>) : null;
  } catch {
    return null;
  }
}

// Saves under the user of the latest cold load, so another admin signing in gets their own key.
export function startSaving(versionId: number): void {
  stopSaving();
  disposeSaving = $effect.root(() => {
    $effect(() => {
      const snap = currentCourse.value;
      const meta = previewMeta.value;
      if (snap?.slug !== `preview:${versionId}` || meta?.versionId !== versionId) return;
      const text = JSON.stringify(snap.state.items);
      try {
        sessionStorage.setItem(previewKey(meta.userId, versionId), text);
      } catch {
        // Blocked or full storage: the preview keeps working, unsaved.
      }
    });
  });
}

export function stopSaving(): void {
  disposeSaving?.();
  disposeSaving = null;
}

export function generation(): number {
  return gen;
}

export function startOver(key: string, versionId: number): void {
  stopSaving();
  gen += 1;
  clearAllDrafts();
  checks.clear();
  previewChecking.clear();
  if (currentCourse.value?.slug === `preview:${versionId}`) currentCourse.value.state.items = {};
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Blocked storage held nothing to remove.
  }
  fullLoad(`/preview/v/${versionId}`);
}
