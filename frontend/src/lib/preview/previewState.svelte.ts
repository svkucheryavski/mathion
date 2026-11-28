// The preview tab's own state: saved in sessionStorage, never on the server.
import { currentCourse } from '../../stores/currentCourse.svelte';
import { clearAllDrafts } from '../../stores/quizDrafts.svelte';
import type { ItemStateEntry } from '../types';
import { fullLoad } from './pageNav';

export const previewMeta = $state<{ value: { versionId: number; userId: number; label: string } | null }>({ value: null });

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
  if (currentCourse.value?.slug === `preview:${versionId}`) currentCourse.value.state.items = {};
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Blocked storage held nothing to remove.
  }
  fullLoad(`/preview/v/${versionId}`);
}
