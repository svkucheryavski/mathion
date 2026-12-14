<script lang="ts">
  // The board's three settings; Save sends them as one part.
  import { getContext, untrack } from 'svelte';
  import Modal, { isTopModal } from '../../../ui/Modal.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { DISCARD_ASK, firstUsable, focusAfter, modalClose, modalPanel, useModalAsk } from '../../../../lib/askInPlace.svelte';
  import { FORBIDDEN_TITLE, WAIT_TITLE, type EditHandle } from '../../../../lib/quizEdits.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import { settingsOf, type AuthorBoard, type BoardSettings } from '../../../../lib/dnd/authoring';
  import { STALE_BOARD, type BoardSave } from '../../../../lib/dnd/boardSave';
  import type { AuthoringQuestion } from '../../../../lib/quizAuthoring';
  import { pushToast } from '../../../../stores/toasts.svelte';
  import { scrollIntoSight } from '../../../../lib/panelForms/scrollIntoSight';

  let { q, n, board, busy, save, onClose }: {
    q: AuthoringQuestion; n: number; board: AuthorBoard;
    busy: boolean;   // the card is saving something
    save: BoardSave; onClose: (refocus: boolean) => void;
  } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const uid = $props.id();
  const labelId = `${uid}-title`;
  const qid = untrack(() => q.id);

  // The settings as last loaded: the "before" of the next Save.
  let loaded = $state<BoardSettings>(untrack(() => settingsOf(board)));
  let onePer = $state(untrack(() => board.one_per_zone));
  let labels = $state(untrack(() => board.show_labels));
  let borders = $state(untrack(() => board.show_borders));
  let saving = $state(false);
  let error = $state<string | null>(null);
  let mounted = true;
  const alive = () => mounted && ctx.live();

  // A published block keeps its stored items per zone.
  const value = $derived<BoardSettings>({ one_per_zone: ctx.canStruct ? onePer : loaded.one_per_zone, show_labels: labels, show_borders: borders });
  const dirty = $derived(JSON.stringify(value) !== JSON.stringify(loaded));
  const saveReason = $derived(!ctx.canText ? FORBIDDEN_TITLE : busy && !saving ? WAIT_TITLE : null);

  const handle: EditHandle = {
    id: `qsettings-${qid}`,
    get dirty() { return dirty; },
    get saving() { return saving; },
    get waiting() { return saving && footAsk.open && !footAsk.busy; },
    close: (refocus) => onClose(refocus),
  };
  $effect(() => {
    untrack(() => ctx.edits.open(handle));
    return () => { mounted = false; ctx.edits.release(handle); };
  });

  const { own: footAsk, page, here } = useModalAsk(labelId);
  const asking = $derived(footAsk.open || here());
  let cancelEl = $state<HTMLButtonElement>();
  const FIRST = 'input[name="per_zone"]:checked, input[name="show_labels"]';
  const firstEl = () => modalPanel(labelId)?.querySelector<HTMLInputElement>(FIRST);

  // R10: before a lost right disables Save or takes the radios away, focus moves to a box that stays.
  $effect.pre(() => {
    if (ctx.canText && ctx.canStruct) return;
    const a = document.activeElement;
    const p = modalPanel(labelId);
    if (!(a instanceof HTMLElement) || asking || !p?.contains(a)) return;
    const goes = a.matches('input[name="per_zone"]') || (!ctx.canText && a !== cancelEl && !!a.closest('footer.modal-foot'));
    if (goes) (p.querySelector<HTMLElement>('input[name="show_labels"]') ?? cancelEl)?.focus();
  });

  async function requestClose(from: 'x' | 'cancel') {
    if (saving) return;
    if (footAsk.open) { footAsk.focusCancel(); return; }
    if (here()) { page!.ask.focusCancel(); return; }
    if (!dirty) { onClose(true); return; }
    const a = await footAsk.ask(DISCARD_ASK);
    if (a === 'confirm') {
      footAsk.settle();
      if (mounted) onClose(true);
      return;
    }
    if (a === 'cancel') void focusAfter(() => (from === 'cancel' ? cancelEl : modalClose(labelId)));
  }

  async function submit() {
    if (saving || saveReason !== null || asking) return;
    if (!dirty) { onClose(true); return; }
    error = null;
    // Cancel and × are disabled while saving: focus leaves them first (never <body>).
    const a = document.activeElement;
    if (a !== null && (a === cancelEl || a === modalClose(labelId))) firstEl()?.focus();
    saving = true;
    const r = await save({ part: 'settings', before: loaded, value }, { ask: footAsk, still: () => mounted });
    saving = false;
    if (!mounted) {
      // The dialog went: the author must still learn it was not saved.
      if (r.kind === 'failed') pushToast(r.message, 'error');
      if (r.kind === 'reloaded') pushToast(STALE_BOARD, 'error');
      return;
    }
    if (r.kind === 'saved') { if (alive()) onClose(true); return; }
    if (r.kind === 'reloaded') {
      loaded = settingsOf(board);
      error = STALE_BOARD;
    } else if (r.kind === 'failed') {
      error = r.message;
    }
    void focusAfter(() => firstUsable(firstEl(), cancelEl, modalClose(labelId)));
  }

  // Not disabled while saving: a disabled field would drop its focus.
  const hold = (e: Event) => { if (saving) e.preventDefault(); };

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (!(e.target instanceof Element)) return;
    const loose = (e.target === document.body || e.target === document.documentElement) && isTopModal(modalPanel(labelId));
    if (!loose && e.target.closest('section.modal-panel')?.getAttribute('aria-labelledby') !== labelId) return;
    e.preventDefault();
    void submit();
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet head()}
  <h2 id={labelId} class="bd-title">Board settings · question {n}</h2>
{/snippet}

{#snippet foot()}
  <span class="bd-gap"></span>
  {#if footAsk.open}
    <AskSlot ask={footAsk} />
  {:else if here()}
    <AskSlot ask={page!.ask} />
  {:else}
    <Button variant="ghost" disabled={saving} bind:element={cancelEl} onclick={() => void requestClose('cancel')}>Cancel</Button>
    <Button variant="primary" loading={saving} disabled={saveReason !== null} title={saveReason ?? undefined}
            onclick={() => void submit()}>Save</Button>
  {/if}
{/snippet}

<Modal
  labelledby={labelId}
  width={440}
  onRequestClose={() => void requestClose('x')}
  bodyInert={asking}
  closeDisabled={saving}
  autofocusSelector={FIRST}
  header={head}
  footer={foot}
>
  <div class="board-dialog">
    {#if error}<p class="bd-err" role="alert" {@attach scrollIntoSight(error)}>{error}</p>{/if}
    {#if ctx.canStruct}
      <fieldset class="bd-group">
        <legend class="bd-label">Items per zone</legend>
        <label class="bd-choice">
          <input type="radio" name="per_zone" value="one" checked={onePer} aria-disabled={saving ? 'true' : undefined}
                 onclick={hold} onchange={() => (onePer = true)} /> One
        </label>
        <label class="bd-choice">
          <input type="radio" name="per_zone" value="any" checked={!onePer} aria-disabled={saving ? 'true' : undefined}
                 onclick={hold} onchange={() => (onePer = false)} /> Any number
        </label>
      </fieldset>
    {:else}
      <p class="bd-fixed">Items per zone: {value.one_per_zone ? 'One' : 'Any number'} <span class="bd-note">(changed only in a draft block)</span></p>
    {/if}
    <label class="bd-choice">
      <input type="checkbox" name="show_labels" checked={labels} aria-disabled={saving ? 'true' : undefined}
             onclick={hold} onchange={() => (labels = !labels)} /> Show zone labels
    </label>
    <label class="bd-choice">
      <input type="checkbox" name="show_borders" checked={borders} aria-disabled={saving ? 'true' : undefined}
             onclick={hold} onchange={() => (borders = !borders)} /> Show zone borders
    </label>
    <p class="bd-note">Zone labels are always read aloud to screen-reader users, even when hidden.</p>
  </div>
</Modal>

<style>
  .bd-title { margin: 0; margin-right: auto; font-size: 15px; font-weight: 600; color: var(--text); }
  .bd-gap { flex: 1; }
  .board-dialog { display: flex; flex-direction: column; gap: 8px; }
  .bd-group { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; border: 0; min-width: 0; }
  .bd-group legend { padding: 0; }
  .bd-label { font-size: 12.5px; font-weight: 500; color: var(--text-3); }
  .bd-choice { display: flex; align-items: center; gap: 6px; font-size: 13.5px; color: var(--text-2); }
  .bd-fixed { margin: 0; font-size: 13.5px; color: var(--text-2); }
  .bd-note { margin: 0; font-size: 12px; color: var(--muted); }
  .bd-err { margin: 0; font-size: 12px; color: var(--danger); scroll-margin-top: 100px; }
</style>
