<script lang="ts">
  // The board part of a drag-and-drop card: preview, background, zones, items and settings.
  import { getContext, onDestroy, tick } from 'svelte';
  import BoardPicture from './BoardPicture.svelte';
  import ItemModal from './ItemModal.svelte';
  import BoardSettingsModal from './BoardSettingsModal.svelte';
  import BackgroundModal from './BackgroundModal.svelte';
  import ZonesModal from './ZonesModal.svelte';
  import IconButton from '../../../ui/IconButton.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { InPlaceAsk, firstUsable, focusAfter, withdraw, type Ask } from '../../../../lib/askInPlace.svelte';
  import { MAX_ZONES, itemCore, itemZones, newZone, zoneName, type AuthorZone, type BoardWrite } from '../../../../lib/dnd/authoring';
  import { BOARD_UNLOADED, STALE_BOARD, STALE_CLOSED, STALE_UNLOADED, staleBoard, type BoardSaveOpts, type BoardSaveResult } from '../../../../lib/dnd/boardSave';
  import { scrollStop } from '../../../../lib/scrollStop';
  import { cutName } from '../../../../lib/quizFormat';
  import { ANSWER_FIRST, WAIT_TITLE, whenFree } from '../../../../lib/quizEdits.svelte';
  import { writeBoard } from '../../../../lib/checkedWrites';
  import { listQuestions, type AuthoringQuestion } from '../../../../lib/quizAuthoring';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import { pushToast } from '../../../../stores/toasts.svelte';

  const MAX_ITEMS = 40;

  let { q, n }: { q: AuthoringQuestion; n: number } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const board = $derived(q.board);
  // At most 320 px wide and 320 px tall.
  const previewWidth = $derived(board ? Math.min(320, (320 * board.frame.width) / board.frame.height) : 320);
  let mounted = true;
  const alive = () => mounted && ctx.live();
  const rowAsk = new InPlaceAsk();
  onDestroy(() => { mounted = false; rowAsk.dismiss(); });
  let listEl = $state<HTMLElement>();
  let partsEl = $state<HTMLElement>();

  // ---- The one save path (spec "Saving"): one save at a time per card ----
  let saving = $state(false);
  // The item being deleted: its 🗑 stays enabled, so focus can go back to it (never <body>).
  let deletingKey = $state<string | null>(null);
  // A delete waiting on its "Delete anyway?" question asks to be answered first.
  const deleteWaits = $derived(rowAsk.open && !rowAsk.busy);
  const waitReason = $derived(saving ? (deleteWaits ? ANSWER_FIRST : WAIT_TITLE) : null);

  // True when the latest board is shown.
  async function reloadBoard(): Promise<boolean> {
    if (!alive()) return false;
    try {
      const mark = ctx.readMark();
      const row = (await listQuestions(ctx.itemId)).find((x) => x.id === q.id);
      if (!row || !alive()) return false;
      // A newer read or save already shown wins over this one.
      ctx.patchRead(q.id, { board: row.board }, mark);
      return true;
    } catch {
      return false;
    }
  }

  async function save(w: BoardWrite, o: BoardSaveOpts): Promise<BoardSaveResult> {
    if (saving) return { kind: 'failed', message: WAIT_TITLE };
    saving = true;
    try {
      const r = await ctx.checked({
        ask: o.ask, own: o.own, kind: o.kind, settle: false, back: o.back ?? (() => null), still: () => o.still() && alive(),
        // Cancel on "Delete anyway?" shows the latest.
        refresh: async () => { if (!(await reloadBoard()) && alive()) pushToast(BOARD_UNLOADED, 'info'); },
        send: async (b) => {
          // A resend waits for another write of this question started meanwhile.
          await whenFree(() => ctx.busyQuestions.has(q.id), () => mounted);
          ctx.busyQuestions.add(q.id);
          try { return await ctx.edits.track(writeBoard(q.id, w, b)); } finally { ctx.busyQuestions.delete(q.id); }
        },
      });
      // Reload: the window rebuilds itself; Cancel keeps the dialog as it is.
      if (r.kind !== 'done') return { kind: 'kept' };
      if (r.asked && o.ask.current === r.asked) o.ask.settle();
      ctx.patch(q.id, { board: r.value.board });
      if (alive()) ctx.say('Saved');
      return { kind: 'saved' };
    } catch (e) {
      if (staleBoard(e)) {
        const shown = await reloadBoard();
        // The window may have closed while it reloaded.
        if (!alive()) return { kind: 'failed', message: STALE_CLOSED };
        return shown ? { kind: 'reloaded' } : { kind: 'failed', message: STALE_UNLOADED };
      }
      return { kind: 'failed', message: ctx.failed(e, q.id) };
    } finally {
      saving = false;
    }
  }

  // ---- The dialogs: one at a time ----
  type Dialog = { kind: 'item'; key: string | null } | { kind: 'settings' } | { kind: 'background' }
    | { kind: 'zones'; select: string | null; added: AuthorZone | null };
  let dialog = $state<Dialog | null>(null);
  // A delete being sent keeps dialogs shut, so its "Delete anyway?" never hides behind one.
  const openReason = $derived(ctx.edits.lockReason ?? (saving && !deleteWaits ? WAIT_TITLE : null));
  const addReason = $derived(openReason ?? ((board?.items.length ?? 0) >= MAX_ITEMS ? `At most ${MAX_ITEMS} items` : null));
  const addZoneReason = $derived(openReason ?? ((board?.zones.length ?? 0) >= MAX_ZONES ? `At most ${MAX_ZONES} zones` : null));
  const rowOf = (key: string) => listEl?.querySelector<HTMLElement>(`li[data-key="${key}"]`) ?? null;
  const addBtn = () => partsEl?.querySelector<HTMLButtonElement>('button.board-add-item') ?? null;

  const settingsBtn = () => partsEl?.querySelector<HTMLElement>('.board-settings button') ?? null;
  const bgBtn = () => partsEl?.querySelector<HTMLElement>('button.board-bg-btn') ?? null;
  const arrangeBtn = () => partsEl?.querySelector<HTMLElement>('button.board-arrange') ?? null;
  const addZoneBtn = () => partsEl?.querySelector<HTMLElement>('button.board-add-zone') ?? null;
  const zoneEdit = (key: string) => partsEl?.querySelector<HTMLElement>(`li[data-zone="${key}"] button[data-glyph="pencil"]`) ?? null;

  async function openDialog(d: Dialog) {
    const reason = d.kind === 'item' && d.key === null ? addReason : d.kind === 'zones' && d.added ? addZoneReason : openReason;
    if (dialog !== null || reason !== null) return;
    // An open delete question is answered first.
    if (deleteWaits) { rowAsk.focusCancel(); return; }
    if (!(await ctx.edits.request())) return;
    // R49: re-checked after the D10 question.
    if (dialog !== null || openReason !== null || !alive()) return;
    if (deleteWaits) { rowAsk.focusCancel(); return; }
    dialog = d;
  }
  async function closeDialog(refocus: boolean, d: Dialog, saved = false) {
    dialog = null;
    if (!refocus) return;
    await tick();
    if (!alive()) return;
    const own = d.kind === 'settings' ? settingsBtn() : d.kind === 'background' ? bgBtn()
      : d.kind === 'zones' ? (d.select ? zoneEdit(d.select) : d.added && saved ? zoneEdit(d.added.key) : d.added ? addZoneBtn() : arrangeBtn())
      : d.key ? rowOf(d.key)?.querySelector<HTMLElement>('button[data-glyph="pencil"]') : null;
    const target = firstUsable(own, d.kind === 'item' ? addBtn() : d.kind === 'zones' ? arrangeBtn() : null);
    if (target) target.focus();
    else ctx.focusFallback(q.id);
  }

  // ---- Delete: asks under the list, then sends the item as shown ----
  async function removeItem(key: string) {
    // A waiting "Delete anyway?" is answered first (its own 🗑 stays enabled).
    if (deleteWaits) { rowAsk.focusCancel(); return; }
    if (saving || !ctx.canStruct || !board) return;
    if (rowAsk.open) { rowAsk.focusCancel(); return; }
    if (!(await ctx.edits.requestStructure())) return;
    const shown = board?.items.find((i) => i.key === key);
    if (!shown || saving || !alive()) return;
    const items = board!.items.map((i) => i.key);
    const back = () => firstUsable(rowOf(key)?.querySelector('button[data-glyph="trash"]'), addBtn(), ctx.fallbackTarget(q.id));
    const rq: Ask = {
      warning: `Delete the item "${cutName(shown.text)}"?`,
      confirmLabel: 'Delete', tone: 'danger', layout: 'row', confirmDataAction: 'confirm-delete-item',
    };
    const a = await ctx.counted(rowAsk.ask(rq));
    if (a === 'cancel') { void focusAfter(back); return; }
    if (a !== 'confirm') return;
    // R49: the right to delete, or the card, may have gone while it asked.
    if (!alive() || saving || !ctx.canStruct) { withdraw(rowAsk, rq, back); return; }
    let r: BoardSaveResult;
    // R57: focus moves on afterwards only if it stayed in the question or this list.
    let free = false;
    deletingKey = key;
    try {
      r = await save({ part: 'delete_item', key, before: itemCore(shown) }, { ask: rowAsk, own: rq, kind: 'delete', still: alive, back });
    } finally {
      free = rowAsk.focusFree || !!partsEl?.contains(document.activeElement);
      deletingKey = null;
      if (rowAsk.current === rq) rowAsk.settle();
    }
    // Said even after the window closed: the author must learn it was not saved.
    if (r.kind === 'reloaded') pushToast(STALE_BOARD, 'error');
    if (r.kind === 'failed') pushToast(r.message, 'error');
    if (!alive()) return;
    if (r.kind !== 'saved') { void focusAfter(back); return; }
    if (!free) return;
    await tick();
    const i = items.indexOf(key);
    const next = items[i + 1] ?? items[i - 1];
    const target = firstUsable(next ? rowOf(next)?.querySelector('button[data-glyph="pencil"]') : null, addBtn());
    if (target) target.focus();
    else ctx.focusFallback(q.id);
  }
</script>

{#if board}
  <div class="board-answers">
    <div class="board-preview" style="max-width: {previewWidth}px">
      <BoardPicture {board} src={ctx.assetContext.fileSrc} />
    </div>
    <div class="board-parts" bind:this={partsEl}>
      <p class="board-bg">
        Background: {board.background?.file ?? 'none'}
        {#if ctx.canText}
          · <button type="button" class="board-link board-bg-btn" title={openReason ?? undefined} disabled={openReason !== null}
                    aria-label={board.background ? `Change background of question ${n}` : `Choose background for question ${n}`}
                    onclick={() => void openDialog({ kind: 'background' })}>{board.background ? 'Change' : 'Choose'}</button>
        {/if}
      </p>
      {#if board.background?.description.trim()}<p class="board-bg-desc">{board.background.description}</p>{/if}

      <div class="board-head">
        Zones
        {#if ctx.canText}
          · <button type="button" class="board-link board-arrange" title={openReason ?? undefined} disabled={openReason !== null}
                    aria-label={`Arrange zones of question ${n}`}
                    onclick={() => void openDialog({ kind: 'zones', select: null, added: null })}>Arrange zones…</button>
        {/if}
      </div>
      {#if board.zones.length > 0}
        <ol class="board-zones">
          {#each board.zones as z, i (z.key)}
            <li data-zone={z.key}>
              <span class="board-name">{zoneName(board, z.key)}</span> <span class="board-desc">{z.description}</span>
              {#if ctx.canText}
                <span class="board-acts">
                  <IconButton glyph="pencil" size="sm" borderless title={openReason ?? 'Edit zone'}
                              aria-label={`Edit zone ${i + 1}`} disabled={openReason !== null}
                              onclick={() => void openDialog({ kind: 'zones', select: z.key, added: null })} />
                </span>
              {/if}
            </li>
          {/each}
        </ol>
      {:else}
        <p class="board-none">None yet</p>
      {/if}
      {#if ctx.canStruct}
        <button type="button" class="board-add board-add-zone" aria-label={`Add zone to question ${n}`}
                title={addZoneReason ?? 'Add zone'} disabled={addZoneReason !== null}
                onclick={() => void openDialog({ kind: 'zones', select: null, added: newZone(board.zones.map((z) => z.key)) })}><span aria-hidden="true">+</span> Add zone</button>
      {/if}

      <div class="board-head">Items</div>
      {#if board.items.length > 0}
        <ul class="board-items" bind:this={listEl}>
          {#each board.items as it, i (it.key)}
            {@const name = cutName(it.text)}
            <li data-key={it.key}>
              <span class="board-text" {@attach scrollStop(`Item ${i + 1}`, it.text_html, 'x')}>{@html it.text_html}</span>
              <span class="board-to">→ {itemZones(board, it)}</span>
              {#if ctx.canText || ctx.canStruct}
                <span class="board-acts">
                  {#if ctx.canText}
                    <IconButton glyph="pencil" size="sm" borderless title={openReason ?? 'Edit item'}
                                aria-label={`Edit item "${name}"`} disabled={openReason !== null} onclick={() => void openDialog({ kind: 'item', key: it.key })} />
                  {/if}
                  {#if ctx.canStruct}
                    <IconButton glyph="trash" size="sm" borderless danger title={(it.key !== deletingKey && waitReason) || 'Delete item'}
                                aria-label={`Delete item "${name}"`} disabled={waitReason !== null && it.key !== deletingKey} onclick={() => void removeItem(it.key)} />
                  {/if}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      {:else}
        <p class="board-none">None yet</p>
      {/if}
      {#if rowAsk.open}<div class="board-ask"><AskSlot ask={rowAsk} /></div>{/if}
      {#if ctx.canStruct}
        <button type="button" class="board-add board-add-item" aria-label={`Add item to question ${n}`}
                title={addReason ?? 'Add item'} disabled={addReason !== null} onclick={() => void openDialog({ kind: 'item', key: null })}><span aria-hidden="true">+</span> Add item</button>
      {/if}

      <p class="board-settings">
        <span>
          {board.one_per_zone ? 'One item per zone' : 'Any number per zone'}
          · labels {board.show_labels ? 'shown' : 'hidden'}
          · borders {board.show_borders ? 'shown' : 'hidden'}
        </span>
        {#if ctx.canText}
          <IconButton glyph="pencil" size="sm" borderless title={openReason ?? 'Edit board settings'}
                      aria-label={`Edit board settings of question ${n}`} disabled={openReason !== null}
                      onclick={() => void openDialog({ kind: 'settings' })} />
        {/if}
      </p>
    </div>
  </div>
  {#if dialog?.kind === 'item'}
    {@const d = dialog}
    <!-- A new item hands back its key, so focus goes to its ✎. -->
    <ItemModal {q} {n} {board} item={d.key ? board.items.find((i) => i.key === d.key) ?? null : null}
               busy={saving} {save} onClose={(r, key) => void closeDialog(r, { kind: 'item', key })} />
  {:else if dialog?.kind === 'settings'}
    {@const d = dialog}
    <BoardSettingsModal {q} {n} {board} busy={saving} {save} onClose={(r) => void closeDialog(r, d)} />
  {:else if dialog?.kind === 'background'}
    {@const d = dialog}
    <BackgroundModal {q} {n} {board} busy={saving} {save} onClose={(r) => void closeDialog(r, d)} />
  {:else if dialog?.kind === 'zones'}
    {@const d = dialog}
    <ZonesModal {q} {n} {board} select={d.select} added={d.added} busy={saving} {save}
                onClose={(r, saved) => void closeDialog(r, d, saved)} />
  {/if}
{/if}

<style>
  .board-answers { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; font-size: 13px; color: var(--text-2); }
  .board-preview { flex: 0 1 320px; min-width: 0; }
  .board-parts { flex: 1 1 240px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .board-bg, .board-settings, .board-none, .board-bg-desc { margin: 0; overflow-wrap: anywhere; }
  .board-bg-desc { color: var(--muted); }
  .board-settings { display: flex; flex-wrap: wrap; align-items: center; column-gap: 4px; }
  .board-link { border: 0; padding: 0; background: transparent; font: inherit; color: var(--primary); cursor: pointer; }
  .board-link:disabled { color: var(--faint); cursor: default; }
  /* A link in the heading reads as the other links. */
  .board-head .board-link { font-size: 13px; font-weight: 400; }
  .board-link:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  .board-none { color: var(--muted); }
  .board-head { margin-top: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
  .board-zones, .board-items { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
  .board-zones li, .board-items li { overflow-wrap: anywhere; }
  .board-zones li { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.3em; }
  /* A wide formula scrolls in its text, never widens the page. */
  .board-items li { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.3em; }
  .board-text { min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; color: var(--text); }
  .board-text:focus-visible { outline-offset: -2px; }
  .board-to { min-width: 0; }
  .board-acts { display: flex; align-items: center; gap: 2px; margin-left: auto; }
  .board-ask { margin-top: 4px; }
  .board-add { align-self: flex-start; margin-top: 2px; border: 0; padding: 2px 0; background: transparent; font: inherit; font-size: 12.5px; color: var(--primary); cursor: pointer; }
  .board-add:disabled { color: var(--faint); cursor: default; }
  .board-add:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  .board-name { color: var(--text); }
  .board-desc { color: var(--muted); }
</style>
