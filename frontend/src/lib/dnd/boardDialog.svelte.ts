// What the four board dialogs share: the edit claim, the close question and Ctrl+S.
import { untrack } from 'svelte';
import { isTopModal } from '../../components/ui/Modal.svelte';
import { DISCARD_ASK, focusAfter, modalClose, modalPanel, useModalAsk } from '../askInPlace.svelte';
import type { EditHandle } from '../quizEdits.svelte';
import type { QuizCtx } from '../quizContext';

/** Cmd/Ctrl+S meant for this dialog: inside its panel, or from loose focus while it is on top. */
export function isSaveKey(e: KeyboardEvent, labelId: string): boolean {
  if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return false;
  if (!(e.target instanceof Element)) return false;
  const loose = (e.target === document.body || e.target === document.documentElement) && isTopModal(modalPanel(labelId));
  return loose || e.target.closest('section.modal-panel')?.getAttribute('aria-labelledby') === labelId;
}

export type BoardDialogOptions = {
  labelId: string;
  ctx: QuizCtx;
  id: string;
  dirty: () => boolean;
  saving: () => boolean;
  close: (refocus: boolean) => void;
  cancelEl: () => HTMLElement | undefined;
  submit: () => void;
  start?: () => void;      // first step of a close (Zones: end a drag)
  flush?: () => void;      // just before the dirty check (Zones: apply a field being typed)
  released?: () => void;   // on destroy, before the claim goes (Zones: drop window listeners)
};

/** Call once during component init, where the edit handle was built. */
export function useBoardDialog(o: BoardDialogOptions) {
  let mounted = true;
  const handle: EditHandle = {
    id: o.id,
    get dirty() { return o.dirty(); },
    get saving() { return o.saving(); },
    get waiting() { return o.saving() && own.open && !own.busy; },
    close: (refocus) => o.close(refocus),
  };
  $effect(() => {
    untrack(() => o.ctx.edits.open(handle));
    return () => { mounted = false; o.released?.(); o.ctx.edits.release(handle); };
  });
  const { own, page, here } = useModalAsk(o.labelId);

  async function requestClose(from: 'x' | 'cancel') {
    if (o.saving()) return;
    o.start?.();
    if (own.open) { own.focusCancel(); return; }
    if (here()) { page!.ask.focusCancel(); return; }
    o.flush?.();
    if (!o.dirty()) { o.close(true); return; }
    const a = await own.ask(DISCARD_ASK);
    if (a === 'confirm') {
      own.settle();
      if (mounted) o.close(true);
      return;
    }
    if (a === 'cancel') void focusAfter(() => (from === 'cancel' ? o.cancelEl() : modalClose(o.labelId)));
  }

  return {
    footAsk: own, page, here,
    get asking() { return own.open || here(); },
    get mounted() { return mounted; },
    alive: () => mounted && o.ctx.live(),
    requestClose,
    // Not disabled while saving: a disabled field would drop its focus.
    hold: (e: Event) => { if (o.saving()) e.preventDefault(); },
    onKeydown: (e: KeyboardEvent) => {
      if (!isSaveKey(e, o.labelId)) return;
      e.preventDefault();
      // A held key's repeats are no second, deliberate Save.
      if (!e.repeat) o.submit();
    },
  };
}
