<script lang="ts">
  // The board's three settings; Save sends them as one part.
  import { getContext, untrack } from 'svelte';
  import Modal from '../../../ui/Modal.svelte';
  import { useBoardDialog } from '../../../../lib/dnd/boardDialog.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { firstUsable, focusAfter, modalClose, modalPanel } from '../../../../lib/askInPlace.svelte';
  import { FORBIDDEN_TITLE, WAIT_TITLE } from '../../../../lib/quizEdits.svelte';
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
  // Boxes a failed Save tried to change: it may be stored, so the next reload shows them as stored.
  const KEYS = ['one_per_zone', 'show_labels', 'show_borders'] as const;
  const touched = new Set<keyof BoardSettings>();
  let saving = $state(false);
  let error = $state<string | null>(null);

  // A published block keeps its stored items per zone.
  const value = $derived<BoardSettings>({ one_per_zone: ctx.canStruct ? onePer : loaded.one_per_zone, show_labels: labels, show_borders: borders });
  const dirty = $derived(JSON.stringify(value) !== JSON.stringify(loaded));
  const saveReason = $derived(!ctx.canText ? FORBIDDEN_TITLE : busy && !saving ? WAIT_TITLE : null);

  const d = useBoardDialog({
    labelId, ctx, id: `qsettings-${qid}`,
    dirty: () => dirty, saving: () => saving, close: (refocus) => onClose(refocus),
    cancelEl: () => cancelEl, submit: () => void submit(),
  });
  const { footAsk, page, here, alive, requestClose, hold } = d;
  const asking = $derived(d.asking);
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

  async function submit() {
    if (saving || saveReason !== null || asking) return;
    if (!dirty) { onClose(true); return; }
    error = null;
    // Cancel and × are disabled while saving: focus leaves them first (never <body>).
    const a = document.activeElement;
    if (a !== null && (a === cancelEl || a === modalClose(labelId))) firstEl()?.focus();
    saving = true;
    const sent = value;
    const from = loaded;
    const r = await save({ part: 'settings', before: from, value: sent }, { ask: footAsk, still: () => d.mounted });
    saving = false;
    if (r.kind === 'failed') for (const k of KEYS) if (sent[k] !== from[k]) touched.add(k);
    if (!d.mounted) {
      // The dialog went: the author must still learn it was not saved.
      if (r.kind === 'failed') pushToast(r.message, 'error');
      if (r.kind === 'reloaded') pushToast(STALE_BOARD, 'error');
      return;
    }
    if (r.kind === 'saved') { if (alive()) onClose(true); return; }
    if (r.kind === 'reloaded') {
      const now = settingsOf(board);
      // A box changed since the dialog loaded, or touched, shows the stored setting; the others keep the author's choice.
      const shows = (k: keyof BoardSettings) => now[k] !== loaded[k] || touched.has(k);
      if (shows('one_per_zone')) onePer = now.one_per_zone;
      if (shows('show_labels')) labels = now.show_labels;
      if (shows('show_borders')) borders = now.show_borders;
      touched.clear();
      loaded = now;
      error = STALE_BOARD;
    } else if (r.kind === 'failed') {
      error = r.message;
    }
    void focusAfter(() => firstUsable(firstEl(), cancelEl, modalClose(labelId)));
  }
</script>

<svelte:window onkeydown={d.onKeydown} />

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
