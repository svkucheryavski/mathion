// The card's one save path for board dialogs and deletes (spec "Saving").
import { ApiError } from '../api';
import type { Ask, InPlaceAsk } from '../askInPlace.svelte';
import type { BoardWrite } from './authoring';

export const STALE_BOARD =
  'Someone else changed this board meanwhile. It now shows the latest; check your change and save again.';
export const STALE_CLOSED = 'Not saved: someone else changed this board meanwhile.';
export const BOARD_UNLOADED = "Couldn't load the latest board. Close the quiz and open it again.";
export const STALE_UNLOADED =
  'Someone else changed this board meanwhile, and the latest could not be loaded. Close the quiz and open it again.';
// The server's 409 sentence for a stale "before" (change_marks.py).
const CHANGED_ELSEWHERE = 'Someone else changed this meanwhile.';

export type BoardSaveResult =
  | { kind: 'saved' }
  | { kind: 'reloaded' }   // the board was reloaded after a stale part
  | { kind: 'kept' }       // the stamp question was cancelled, or Reload rebuilds the window
  | { kind: 'failed'; message: string };

export type BoardSaveOpts = {
  ask: InPlaceAsk; own?: Ask; kind?: 'save' | 'delete'; still: () => boolean;
  back?: () => HTMLElement | null;   // focus after Cancel or Reload
};
export type BoardSave = (w: BoardWrite, o: BoardSaveOpts) => Promise<BoardSaveResult>;

/** A part changed elsewhere (409), or an item names a zone deleted meanwhile (422). */
export function staleBoard(e: unknown): boolean {
  if (!(e instanceof ApiError) || typeof e.detail !== 'string') return false;
  return (e.status === 409 && e.detail === CHANGED_ELSEWHERE)
    || (e.status === 422 && e.detail.includes('no longer exists'));
}
