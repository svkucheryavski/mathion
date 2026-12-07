// The item-body contract (Slice-5b §2). ItemEditorModal owns the Title and the
// footer; each type body (PageBody, VideoBody, AppBody, quiz/QuizBody) implements
// this API, exported from the component and reached via bind:this.
import { ApiError, failureText } from './api';
import { loadAdminTree } from '../stores/currentEditorVersion.svelte';
import { pushToast } from '../stores/toasts.svelte';
import type { QuizEdits } from './quizEdits.svelte';
import type { Ask, InPlaceAsk } from './askInPlace.svelte';
import type { CheckedResult } from './changedElsewhere.svelte';

export type SaveOutcome = {
  outcome: 'ok' | 'partial' | 'failed';
  // The server's echo of the title, when this save sent it and that part succeeded.
  savedTitle?: string;
};

export type ItemBodyApi = {
  // Send everything dirty (the title too, when titleDraft is defined). Never throws.
  save(titleDraft: string | undefined): Promise<SaveOutcome>;
  // Reset save drafts only (footer Discard).
  discard(): void;
  // Reset save drafts AND collapse typed create forms (a confirmed close, D5).
  discardAll(): void;
  // D10: check only what this Save would send; show inline errors; focus the first.
  validate(): boolean;
  // Slice-5d (R3): the quiz body's one open-edit slot. The modal's inline title
  // takes it too. Page, Video and App leave it out.
  edits?: QuizEdits;
};

// Overwrite protection P4: a write from the item window, sent with the window's
// number; a refusal asks in `ask` (default: the footer, or the body-top row without one). Keep mine
// rebuilds the window, Reload rebuilds it at once.
export type WindowCheckedOpts<T> = {
  send: (base: number) => Promise<T>;
  ask?: InPlaceAsk;
  // The window's body-top row, not the footer: a write started inside the body.
  top?: boolean;
  own?: Ask;
  // Focus after Cancel, Reload or a failed resend; default Save, Title or ×.
  back?: () => HTMLElement | null;
  onAsk?: (q: Ask) => void;
  // False: the caller settles the question Keep mine leaves busy (an InlineEdit does).
  settle?: boolean;
};
export type WindowChecked = <T>(o: WindowCheckedOpts<T>) => Promise<CheckedResult<T>>;

/** Outside a window (a body mounted alone): sends once with `base`, asks nothing. */
export const sendOnce = (base: number): WindowChecked =>
  async (o) => ({ kind: 'done', value: await o.send(base), kept: false, asked: null });

// PATCH /api/items/{id} → ItemResponse (the fields the editor reads back).
export type ItemEcho = {
  id: number;
  title: string;
  content_md: string | null;
  video_url: string | null;
  script_url: string | null;
};

// The failure half of every body's save: toast the server's message; on 403/409
// (the version changed state under us) force a tree reload so perms catch up. A 412 is not one of them.
export function reportSaveFailure(e: unknown, vid: number, stillOnVid: (v: number) => boolean): void {
  pushToast(failureText(e, 'Save failed'), 'error');
  if (e instanceof ApiError && (e.status === 403 || e.status === 409) && stillOnVid(vid)) {
    void loadAdminTree(vid, { force: true });
  }
}
