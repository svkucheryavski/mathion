<script lang="ts">
  // One item of a board: its text, correct zones (none = decoy) and messages; Save sends that item only.
  import { getContext, untrack } from 'svelte';
  import Modal from '../../../ui/Modal.svelte';
  import { useBoardDialog } from '../../../../lib/dnd/boardDialog.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { firstUsable, focusAfter, modalClose, modalPanel, withdraw, type Ask } from '../../../../lib/askInPlace.svelte';
  import { keyAsk } from '../KeyQuestion.svelte';
  import ZoneName from './ZoneName.svelte';
  import { FORBIDDEN_TITLE, WAIT_TITLE } from '../../../../lib/quizEdits.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import { blankText, itemCore, newKey, type AuthorBoard, type AuthorItem, type ItemCore } from '../../../../lib/dnd/authoring';
  import { STALE_BOARD, type BoardSave, type BoardSaveResult } from '../../../../lib/dnd/boardSave';
  import type { AuthoringQuestion } from '../../../../lib/quizAuthoring';
  import { pushToast } from '../../../../stores/toasts.svelte';
  import { scrollIntoSight } from '../../../../lib/panelForms/scrollIntoSight';

  let { q, n, board, item, busy, save, onClose }: {
    q: AuthoringQuestion; n: number; board: AuthorBoard; item: AuthorItem | null;
    busy: boolean;   // the card is saving something
    save: BoardSave; onClose: (refocus: boolean, key: string | null) => void;
  } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const uid = $props.id();
  const labelId = `${uid}-title`;
  const errId = `${uid}-err`;
  const qid = untrack(() => q.id);
  const key = untrack(() => item?.key ?? newKey('i', board.items.map((i) => i.key)));
  const isNew = untrack(() => item === null);

  // The item as last loaded: the "before" of the next Save.
  let loaded = $state<ItemCore | null>(untrack(() => (item ? itemCore(item) : null)));
  // Seen stored by this dialog: if it is deleted and comes back, everything shows as stored.
  let seen = untrack(() => loaded !== null);
  // The item was stored once: a later absence means it was deleted.
  let stored = $state(untrack(() => item !== null));
  let text = $state(untrack(() => item?.text ?? ''));
  let picked = $state<string[]>(untrack(() => [...(item?.zones ?? [])]));
  let right = $state(untrack(() => item?.right ?? ''));
  let wrong = $state(untrack(() => item?.wrong ?? ''));
  // Fields a failed Save tried to change: it may be stored, so the next reload shows them as stored.
  const touched = new Set<keyof ItemCore>();
  let saving = $state(false);
  let error = $state<string | null>(null);

  // Trimmed, zones in board order (a zone deleted meanwhile drops out).
  const tidy = (i: ItemCore): ItemCore => ({
    key, text: i.text.trim(), zones: board.zones.filter((z) => i.zones.includes(z.key)).map((z) => z.key),
    right: i.right.trim(), wrong: i.wrong.trim(),
  });
  const value = $derived(tidy({ key, text, zones: picked, right, wrong }));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const empty: ItemCore = { key, text: '', zones: [], right: '', wrong: '' };
  const ITEM_KEYS = ['text', 'zones', 'right', 'wrong'] as const;
  // A stored item that only differs from its tidy form is unchanged.
  const dirty = $derived(JSON.stringify(value) !== JSON.stringify(tidy(loaded ?? empty)));
  // A published item's zones are its answer key.
  const keyChanged = $derived(loaded !== null && JSON.stringify(value.zones) !== JSON.stringify(tidy(loaded).zones));
  const waitReason = $derived(busy && !saving ? WAIT_TITLE : null);
  // Seen on the board once: from a reload or a card refresh.
  $effect.pre(() => { if (!stored && board.items.some((i) => i.key === key)) stored = true; });
  // An item not on the board cannot be added once the picture is gone.
  const pictureGone = $derived(board.background === null && !board.items.some((i) => i.key === key)
    ? (!stored ? 'The picture was removed meanwhile. Choose a picture first.' : 'This item was deleted meanwhile. Choose a picture first to add it back.')
    : null);
  const saveReason = $derived(!ctx.canText ? FORBIDDEN_TITLE : waitReason ?? pictureGone);
  const shownError = $derived(pictureGone ?? error);

  const d = useBoardDialog({
    labelId, ctx, id: `qitem-${qid}-${key}`,
    dirty: () => dirty, saving: () => saving, close: (refocus) => onClose(refocus, isNew ? null : key),
    cancelEl: () => cancelEl, submit: () => void submit(),
  });
  const { footAsk, page, here, alive, requestClose } = d;
  const asking = $derived(d.asking);
  let cancelEl = $state<HTMLButtonElement>();
  let saveEl = $state<HTMLButtonElement>();
  const textEl = () => modalPanel(labelId)?.querySelector<HTMLInputElement>('input[name="text"]');

  // R10: before a lost right disables Save, focus moves to the text.
  $effect.pre(() => {
    if (ctx.canText) return;
    const a = document.activeElement;
    if (a instanceof HTMLElement && a !== cancelEl && !asking && a.closest('footer.modal-foot') && modalPanel(labelId)?.contains(a)) {
      (textEl() ?? cancelEl)?.focus();
    }
  });

  // Before the picture's going disables Save, focus moves to the text.
  $effect.pre(() => {
    if (pictureGone !== null && saveEl && document.activeElement === saveEl) (textEl() ?? cancelEl)?.focus();
  });

  async function submit() {
    if (saving || saveReason !== null || blankText(value.text) || asking) return;
    if (!dirty) { onClose(true, isNew ? null : key); return; }
    // A published key change asks first, as a multiple-choice mark does.
    let kq: Ask | undefined;
    if (ctx.published && keyChanged) {
      kq = keyAsk();
      // Back to where Save came from: Save, the text field or a zone box.
      const opener = document.activeElement;
      const panel = modalPanel(labelId);
      // The panel itself is no opener: Safari leaves focus there after a click on Save.
      const from = opener && opener !== panel && panel?.contains(opener) ? opener : null;
      const back = () => firstUsable(from, saveEl, textEl(), cancelEl, modalClose(labelId));
      const ans = await ctx.counted(footAsk.ask(kq));
      if (ans === 'cancel') { void focusAfter(back); return; }
      if (ans !== 'confirm') return;
      // R49: the right to save, or the dialog, may have gone while it asked.
      if (!alive() || saving || saveReason !== null) { withdraw(footAsk, kq, back); return; }
    }
    error = null;
    // Cancel and × are disabled while saving: focus leaves them first (never <body>).
    const a = document.activeElement;
    if (a !== null && (a === cancelEl || a === modalClose(labelId))) textEl()?.focus();
    saving = true;
    const sent = tidy(value);
    const from = tidy(loaded ?? empty);
    let r: BoardSaveResult;
    try {
      r = await save({ part: 'item', before: loaded, value }, { ask: footAsk, own: kq, still: () => d.mounted });
    } finally {
      saving = false;
      if (kq && footAsk.current === kq) footAsk.settle();
    }
    if (r.kind === 'failed') for (const k of ITEM_KEYS) if (!same(sent[k], from[k])) touched.add(k);
    if (!d.mounted) {
      // The dialog went: the author must still learn it was not saved.
      if (r.kind === 'failed') pushToast(r.message, 'error');
      if (r.kind === 'reloaded') pushToast(STALE_BOARD, 'error');
      return;
    }
    if (r.kind === 'saved') { if (alive()) onClose(true, key); return; }
    if (r.kind === 'reloaded') {
      const fresh = board.items.find((x) => x.key === key);
      const now = fresh ? itemCore(fresh) : null;
      if (now !== null) {
        // A field changed since the dialog loaded, or touched, shows the stored value; the others keep the typing. A deleted item stays typed.
        const was = tidy(loaded ?? empty);
        const got = tidy(now);
        // Zones as loaded: a zone deleted since must still count as a change.
        const sorted = (z: string[]) => [...z].sort();
        // An item deleted and then back shows all it has stored; a new one compares with empty fields.
        const changed = (k: keyof ItemCore) =>
          (seen && loaded === null) || (k === 'zones' ? !same(sorted(loaded?.zones ?? []), sorted(now.zones)) : !same(got[k], was[k]));
        for (const k of ITEM_KEYS) {
          if (!changed(k) && !touched.has(k)) continue;
          if (k === 'text') text = now.text;
          if (k === 'zones') picked = [...now.zones];
          if (k === 'right') right = now.right;
          if (k === 'wrong') wrong = now.wrong;
        }
      }
      // Missing, but a failed Save may have stored it: if it comes back, it shows as stored.
      if (now !== null || touched.size > 0) seen = true;
      touched.clear();
      loaded = now;
      error = STALE_BOARD;
    } else if (r.kind === 'failed') {
      error = r.message;
    }
    void focusAfter(() => firstUsable(textEl(), cancelEl, modalClose(labelId)));
  }

  function toggle(zone: string) {
    picked = picked.includes(zone) ? picked.filter((z) => z !== zone) : [...picked, zone];
  }
</script>

<svelte:window onkeydown={d.onKeydown} />

{#snippet head()}
  <h2 id={labelId} class="item-title">{isNew ? 'New item' : 'Edit item'} · question {n}</h2>
{/snippet}

{#snippet foot()}
  <span class="item-gap"></span>
  {#if footAsk.open}
    <AskSlot ask={footAsk} />
  {:else if here()}
    <AskSlot ask={page!.ask} />
  {:else}
    <Button variant="ghost" disabled={saving} bind:element={cancelEl} onclick={() => void requestClose('cancel')}>Cancel</Button>
    <Button variant="primary" loading={saving} disabled={saveReason !== null || blankText(value.text)} bind:element={saveEl}
            title={saveReason ?? undefined} onclick={() => void submit()}>Save</Button>
  {/if}
{/snippet}

<Modal
  labelledby={labelId}
  width={520}
  onRequestClose={() => void requestClose('x')}
  bodyInert={asking}
  closeDisabled={saving}
  autofocusSelector={'input[name="text"]'}
  header={head}
  footer={foot}
>
  <label class="item-field">
    <span class="item-label">Text</span>
    <input class="item-input" type="text" name="text" maxlength="500" readonly={saving}
           aria-describedby={shownError ? errId : undefined} bind:value={text}
           onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void submit(); } }} />
  </label>
  <!-- Under the text field, where focus goes after a failed save. -->
  {#if shownError}<p class="item-err" id={errId} role="alert" {@attach scrollIntoSight(shownError)}>{shownError}</p>{/if}
  <fieldset class="item-zones">
    <legend class="item-label">Correct zones</legend>
    {#each board.zones as z, i (z.key)}
      <label class="item-zone">
        <!-- Not disabled while saving: a disabled box would drop its focus. -->
        <input type="checkbox" name="zone" value={z.key} checked={picked.includes(z.key)} aria-disabled={saving ? 'true' : undefined}
               onclick={(e) => { if (saving) e.preventDefault(); }} onchange={() => toggle(z.key)} />
        <ZoneName number={i + 1} label={z.label} />
      </label>
    {:else}
      <p class="item-note">No zones yet.</p>
    {/each}
    {#if value.zones.length === 0}<p class="item-note item-decoy">No zone: this item is a decoy.</p>{/if}
  </fieldset>
  <label class="item-field">
    <span class="item-label">Message when right</span>
    <textarea class="item-input" name="right" rows="2" maxlength="1000" readonly={saving} bind:value={right}></textarea>
  </label>
  <label class="item-field">
    <span class="item-label">Message when wrong</span>
    <textarea class="item-input" name="wrong" rows="2" maxlength="1000" readonly={saving} bind:value={wrong}></textarea>
  </label>
</Modal>

<style>
  .item-title { margin: 0; margin-right: auto; font-size: 15px; font-weight: 600; color: var(--text); }
  .item-gap { flex: 1; }
  .item-field { display: flex; flex-direction: column; gap: 4px; }
  .item-label { font-size: 12.5px; font-weight: 500; color: var(--text-3); }
  .item-input { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 1px solid var(--border-strong); border-radius: var(--radius);
                background: var(--surface); font: inherit; font-size: 13.5px; color: var(--text); }
  textarea.item-input { resize: vertical; }
  .item-zones legend { padding: 0; }
  .item-zones { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; border: 0; min-width: 0; }
  .item-zone { display: flex; align-items: baseline; gap: 6px; font-size: 13.5px; color: var(--text-2); overflow-wrap: anywhere; }
  .item-note { margin: 0; font-size: 12px; color: var(--muted); }
  /* Scrolled into view with the Text field above it. */
  .item-err { margin: 0; font-size: 12px; color: var(--danger); scroll-margin-top: 100px; }
</style>
