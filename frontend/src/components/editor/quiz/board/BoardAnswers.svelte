<script lang="ts">
  // The board part of a drag-and-drop card: preview and picture, zones, items and settings.
  import { getContext, onDestroy, tick } from 'svelte';
  import BoardPicture from './BoardPicture.svelte';
  import ItemModal from './ItemModal.svelte';
  import ZoneName from './ZoneName.svelte';
  import BoardSettingsModal from './BoardSettingsModal.svelte';
  import BackgroundModal from './BackgroundModal.svelte';
  import ZonesModal from './ZonesModal.svelte';
  import IconButton from '../../../ui/IconButton.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { InPlaceAsk, firstUsable, focusAfter, withdraw, type Ask } from '../../../../lib/askInPlace.svelte';
  import { MAX_ZONES, blankText, decoysIfDeleted, itemCore, itemZones, newZone, shownFrame, shownText, zoneCore, type AuthorZone, type BoardWrite } from '../../../../lib/dnd/authoring';
  import { BOARD_UNLOADED, DELETE_CLOSED, REMOVE_CLOSED, STALE_CLOSED, STALE_DELETE, STALE_UNLOADED, staleBoard, type BoardSaveOpts, type BoardSaveResult } from '../../../../lib/dnd/boardSave';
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
  const frame = $derived(board ? shownFrame(board) : null);
  const previewWidth = $derived(frame ? Math.min(320, (320 * frame.width) / frame.height) : 320);
  // Zones and items are added on a picture only; imported ones stay editable.
  const hasPicture = $derived(!!board?.background);
  let mounted = true;
  const alive = () => mounted && ctx.live();
  const rowAsk = new InPlaceAsk();
  onDestroy(() => { mounted = false; rowAsk.dismiss(); });
  let listEl = $state<HTMLElement>();
  let partsEl = $state<HTMLElement>();
  let rootEl = $state<HTMLElement>();

  // ---- The one save path (spec "Saving"): one save at a time per card ----
  let saving = $state(false);
  // The item or zone being deleted (keys differ by prefix): its 🗑 stays enabled, so focus can go back to it (never <body>).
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
        if (!alive()) {
          const removal = w.part === 'background' && w.value === null;
          return { kind: 'failed', message: o.kind === 'delete' ? DELETE_CLOSED : removal ? REMOVE_CLOSED : STALE_CLOSED };
        }
        return shown ? { kind: 'reloaded' } : { kind: 'failed', message: STALE_UNLOADED };
      }
      // A 422 can mean the block was published meanwhile: the tree reloads, so the dialogs learn it.
      return { kind: 'failed', message: ctx.failed(e, q.id, true) };
    } finally {
      saving = false;
    }
  }

  // ---- The dialogs: one at a time ----
  type Dialog = { kind: 'item'; key: string | null } | { kind: 'settings' } | { kind: 'background'; from: 'box' | 'change' }
    | { kind: 'zones'; select: string | null; added: AuthorZone | null };
  let dialog = $state<Dialog | null>(null);
  // A delete being sent keeps dialogs shut, so its "Delete anyway?" never hides behind one.
  const openReason = $derived(ctx.edits.lockReason ?? (saving && !deleteWaits ? WAIT_TITLE : null));
  const addReason = $derived(openReason ?? ((board?.items.length ?? 0) >= MAX_ITEMS ? `At most ${MAX_ITEMS} items` : null));
  const addZoneReason = $derived(openReason ?? ((board?.zones.length ?? 0) >= MAX_ZONES ? `At most ${MAX_ZONES} zones` : null));
  const rowOf = (key: string) => listEl?.querySelector<HTMLElement>(`li[data-key="${key}"]`) ?? null;
  const addBtn = () => partsEl?.querySelector<HTMLButtonElement>('button.board-add-item') ?? null;

  const settingsBtn = () => partsEl?.querySelector<HTMLElement>('.board-settings button') ?? null;
  // Both picture buttons sit by the preview, outside the parts column.
  const changeBtn = () => rootEl?.querySelector<HTMLElement>('button.board-change') ?? null;
  const boxBtn = () => rootEl?.querySelector<HTMLElement>('[data-action="board-pick"]') ?? null;
  // A focused control that a refresh removes hands focus to `to`.
  const keepFocus = (to: () => HTMLElement | null) => (node: HTMLElement) => {
    let had = false;
    const on = () => { had = true; };
    // Focus that went nowhere from a button still shown (a click on blank space) has left it too.
    const off = (e: FocusEvent) => {
      if (e.relatedTarget) had = false;
      else queueMicrotask(() => { if (node.isConnected && !node.contains(document.activeElement)) had = false; });
    };
    node.addEventListener('focusin', on);
    node.addEventListener('focusout', off);
    return () => {
      node.removeEventListener('focusin', on);
      node.removeEventListener('focusout', off);
      if (had) void tick().then(() => {
        const a = document.activeElement;
        if (alive() && (a === null || a === document.body)) to()?.focus();
      });
    };
  };
  const keepPickFocus = keepFocus(changeBtn);
  const keepBoxFocus = keepFocus(boxBtn);
  const arrangeBtn = () => partsEl?.querySelector<HTMLElement>('button.board-arrange') ?? null;
  const addZoneBtn = () => partsEl?.querySelector<HTMLElement>('button.board-add-zone') ?? null;
  const zoneRow = (key: string) => partsEl?.querySelector<HTMLElement>(`li[data-zone="${key}"]`) ?? null;
  const zoneEdit = (key: string) => zoneRow(key)?.querySelector<HTMLElement>('button[data-glyph="pencil"]') ?? null;
  // The list the delete question shows under.
  let askAt = $state<'zones' | 'items'>('items');

  async function openDialog(d: Dialog) {
    const reason = d.kind === 'item' && d.key === null ? addReason : d.kind === 'zones' && d.added ? addZoneReason : openReason;
    if (dialog !== null || reason !== null) return;
    // An open delete question is answered first.
    if (deleteWaits) { rowAsk.focusCancel(); return; }
    // The item or zone it edits must still be on the board; adding and Arrange need what showed them.
    const there = () => d.kind === 'item' ? (d.key === null ? hasPicture : (board?.items ?? []).some((x) => x.key === d.key))
      : d.kind === 'zones' ? (d.select !== null ? (board?.zones ?? []).some((z) => z.key === d.select)
        : d.added ? hasPicture : hasPicture || (board?.zones.length ?? 0) > 0) : true;
    const reasonNow = () => d.kind === 'item' && d.key === null ? addReason : d.kind === 'zones' && d.added ? addZoneReason : openReason;
    const still = () => dialog === null && reasonNow() === null && !deleteWaits && alive() && there();
    if (!(await ctx.edits.requestDialog({ still, back: () => void focusAfter(() => ctx.fallbackTarget(q.id)) }))) return;
    // R49: re-checked after the D10 question.
    if (dialog !== null || openReason !== null || !alive() || !there()) return;
    if (deleteWaits) { rowAsk.focusCancel(); return; }
    dialog = d;
  }
  async function closeDialog(refocus: boolean, d: Dialog, saved = false) {
    dialog = null;
    if (!refocus) return;
    await tick();
    if (!alive()) return;
    const own = d.kind === 'settings' ? settingsBtn() : d.kind === 'background' ? (d.from === 'box' ? firstUsable(boxBtn(), changeBtn()) : firstUsable(changeBtn(), boxBtn()))
      : d.kind === 'zones' ? (d.select ? zoneEdit(d.select) : d.added && saved ? zoneEdit(d.added.key) : d.added ? addZoneBtn() : arrangeBtn())
      : d.key ? rowOf(d.key)?.querySelector<HTMLElement>('button[data-glyph="pencil"]') : null;
    const target = firstUsable(own, d.kind === 'item' ? addBtn() : d.kind === 'zones' ? arrangeBtn() : null, d.kind === 'settings' ? null : boxBtn());
    if (target) target.focus();
    else ctx.focusFallback(q.id);
  }

  // ---- Delete: asks under its list, then sends the item or zone as shown ----
  // The question and the write for an item or zone as shown now, or null when it is gone.
  function deletion(kind: 'item' | 'zone', key: string): { warning: string; w: BoardWrite; keys: string[] } | null {
    if (!board) return null;
    if (kind === 'item') {
      const shown = board.items.find((i) => i.key === key);
      return shown ? { warning: `Delete the item "${cutName(shown.text)}"?`, w: { part: 'delete_item', key, before: itemCore(shown) }, keys: board.items.map((i) => i.key) } : null;
    }
    const n = board.zones.findIndex((z) => z.key === key);
    if (n < 0) return null;
    const decoys = decoysIfDeleted(board, key);
    const names = decoys.map((k) => cutName(board!.items.find((i) => i.key === k)!.text));
    return {
      warning: `Delete Zone ${n + 1}?` + (names.length > 0 ? ` These items then become decoys: ${names.join(', ')}.` : ''),
      w: { part: 'delete_zone', key, before: zoneCore(board.zones[n]!), decoys }, keys: board.zones.map((z) => z.key),
    };
  }

  async function remove(kind: 'item' | 'zone', key: string) {
    // A waiting "Delete anyway?" is answered first (its own 🗑 stays enabled).
    if (deleteWaits) { rowAsk.focusCancel(); return; }
    if (saving || !ctx.canStruct || !board) return;
    if (rowAsk.open) { rowAsk.focusCancel(); return; }
    if (!(await ctx.edits.requestStructure())) return;
    const d = deletion(kind, key);
    if (!d || saving || !alive()) return;
    const row = (k: string) => (kind === 'item' ? rowOf(k) : zoneRow(k));
    const add = () => (kind === 'item' ? addBtn() : addZoneBtn());
    const back = () => firstUsable(row(key)?.querySelector('button[data-glyph="trash"]'), add(), ctx.fallbackTarget(q.id));
    const rq: Ask = {
      warning: d.warning, confirmLabel: 'Delete', tone: 'danger', layout: 'row', confirmDataAction: `confirm-delete-${kind}`,
    };
    // A question opened meanwhile keeps its place.
    if (rowAsk.open) { rowAsk.focusCancel(); return; }
    askAt = kind === 'item' ? 'items' : 'zones';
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
      r = await save(d.w, { ask: rowAsk, own: rq, kind: 'delete', still: alive, back });
    } finally {
      free = rowAsk.focusFree || !!partsEl?.contains(document.activeElement);
      deletingKey = null;
      if (rowAsk.current === rq) rowAsk.settle();
    }
    // Said even after the window closed: the author must learn it was not saved.
    if (r.kind === 'reloaded') pushToast(STALE_DELETE, 'error');
    if (r.kind === 'failed') pushToast(r.message, 'error');
    if (!alive()) return;
    if (r.kind !== 'saved') { void focusAfter(back); return; }
    if (!free) return;
    await tick();
    const i = d.keys.indexOf(key);
    const next = d.keys[i + 1] ?? d.keys[i - 1];
    const target = firstUsable(next ? row(next)?.querySelector('button[data-glyph="pencil"]') : null, add(), boxBtn());
    if (target) target.focus();
    else ctx.focusFallback(q.id);
  }
</script>

{#if board}
  {#snippet pickButton()}
    <span class="board-pick" {@attach keepPickFocus}>
      <Button variant="secondary" data-action="board-pick" disabled={openReason !== null} title={openReason ?? undefined}
              aria-label={`Choose picture for question ${n}`}
              onclick={() => void openDialog({ kind: 'background', from: 'box' })}>Choose picture…</Button>
    </span>
  {/snippet}
  <div class="board-answers" bind:this={rootEl}>
    <!-- The column keeps room for the picture line; the picture keeps its own width cap. -->
    <div class="board-preview" style="max-width: {Math.max(200, previewWidth)}px">
      <div class="board-pic-box" style="max-width: {previewWidth}px">
        <BoardPicture {board} src={ctx.assetContext.fileSrc} empty={ctx.canText ? pickButton : undefined} />
      </div>
      {#if board.background}
        <p class="board-pic-line">
          {board.background.file}
          {#if ctx.canText}
            · <button type="button" class="board-link board-change text-action" title={openReason ?? undefined} disabled={openReason !== null} {@attach keepBoxFocus}
                      aria-label={`Change picture of question ${n}`}
                      onclick={() => void openDialog({ kind: 'background', from: 'change' })}>Change picture…</button>
          {/if}
        </p>
        {#if board.background.description.trim()}<p class="board-pic-desc">{board.background.description}</p>{/if}
      {/if}
    </div>
    <div class="board-parts" bind:this={partsEl}>
      <div class="board-head">
        Zones
        {#if ctx.canText && (hasPicture || board.zones.length > 0)}
          · <button type="button" class="board-link board-arrange text-action" title={openReason ?? undefined} disabled={openReason !== null} {@attach keepBoxFocus}
                    aria-label={`Arrange zones of question ${n}`}
                    onclick={() => void openDialog({ kind: 'zones', select: null, added: null })}>Arrange zones…</button>
        {/if}
      </div>
      {#if board.zones.length > 0}
        <ol class="board-zones" role="list">
          {#each board.zones as z, i (z.key)}
            <li data-zone={z.key}>
              <span class="board-main">
                <span class="board-name"><ZoneName number={i + 1} label={z.label} /></span>
                {#if !blankText(z.description)}<span class="board-desc">·&nbsp;{shownText(z.description)}</span>{/if}
              </span>
              {#if ctx.canText || ctx.canStruct}
                <span class="board-acts">
                  {#if ctx.canText}
                    <IconButton glyph="pencil" size="sm" borderless title={openReason ?? 'Edit zone'}
                                aria-label={`Edit zone ${i + 1}`} disabled={openReason !== null}
                                onclick={() => void openDialog({ kind: 'zones', select: z.key, added: null })} />
                  {/if}
                  {#if ctx.canStruct}
                    <IconButton glyph="trash" size="sm" borderless danger title={(z.key !== deletingKey && waitReason) || 'Delete zone'}
                                aria-label={`Delete zone ${i + 1}`} disabled={waitReason !== null && z.key !== deletingKey} onclick={() => void remove('zone', z.key)} />
                  {/if}
                </span>
              {/if}
            </li>
          {/each}
        </ol>
      {:else}
        <div class="board-empty"><p class="board-none">{hasPicture || !ctx.canText ? 'None yet' : 'Choose a picture first'}</p></div>
      {/if}
      {#if rowAsk.open && askAt === 'zones'}<div class="board-ask"><AskSlot ask={rowAsk} /></div>{/if}
      {#if ctx.canStruct && hasPicture}
        <button type="button" class="board-add board-add-zone" aria-label={`Add zone to question ${n}`} {@attach keepBoxFocus}
                title={addZoneReason ?? 'Add zone'} disabled={addZoneReason !== null}
                onclick={() => void openDialog({ kind: 'zones', select: null, added: newZone(board.zones.map((z) => z.key)) })}><span aria-hidden="true">+</span> <span class="text-action-label">Add zone</span></button>
      {/if}

      <div class="board-head">Items</div>
      {#if board.items.length > 0}
        <ul class="board-items" bind:this={listEl}>
          {#each board.items as it, i (it.key)}
            {@const name = cutName(it.text)}
            <li data-key={it.key}>
              <span class="board-main">
                <span class="board-text" {@attach scrollStop(`Item ${i + 1}`, it.text_html, 'x')}>{@html it.text_html}</span>
                <span class="board-to">→ {itemZones(board, it)}</span>
              </span>
              {#if ctx.canText || ctx.canStruct}
                <span class="board-acts">
                  {#if ctx.canText}
                    <IconButton glyph="pencil" size="sm" borderless title={openReason ?? 'Edit item'}
                                aria-label={`Edit item "${name}"`} disabled={openReason !== null} onclick={() => void openDialog({ kind: 'item', key: it.key })} />
                  {/if}
                  {#if ctx.canStruct}
                    <IconButton glyph="trash" size="sm" borderless danger title={(it.key !== deletingKey && waitReason) || 'Delete item'}
                                aria-label={`Delete item "${name}"`} disabled={waitReason !== null && it.key !== deletingKey} onclick={() => void remove('item', it.key)} />
                  {/if}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      {:else}
        <div class="board-empty"><p class="board-none">{hasPicture || !ctx.canText ? 'None yet' : 'Choose a picture first'}</p></div>
      {/if}
      {#if rowAsk.open && askAt === 'items'}<div class="board-ask"><AskSlot ask={rowAsk} /></div>{/if}
      {#if ctx.canStruct && hasPicture}
        <button type="button" class="board-add board-add-item" aria-label={`Add item to question ${n}`} {@attach keepBoxFocus}
                title={addReason ?? 'Add item'} disabled={addReason !== null} onclick={() => void openDialog({ kind: 'item', key: null })}><span aria-hidden="true">+</span> <span class="text-action-label">Add item</span></button>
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
  .board-pic-line, .board-settings, .board-none, .board-pic-desc { margin: 0; overflow-wrap: anywhere; }
  .board-pic-line { margin-top: 4px; }
  .board-pic-desc { color: var(--muted); }
  .board-settings { display: flex; flex-wrap: wrap; align-items: center; column-gap: 4px; }
  .board-link { border: 0; padding: 0; background: transparent; font: inherit; color: var(--primary); cursor: pointer; }
  .board-link:disabled { color: var(--faint); cursor: default; }
  /* A link in the heading reads as the other links. */
  .board-head .board-link { font-size: 13px; font-weight: 400; }
  .board-link:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  /* An empty list's line is one row high, its text where a row's text starts. */
  .board-none { display: flex; align-items: center; min-height: calc(var(--control-h) + 2px); padding: 0 8px; color: var(--muted); }
  .board-head { margin-top: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
  .board-zones, .board-items, .board-empty { margin: 0; padding: 3px; list-style: none; display: flex; flex-direction: column; gap: 2px; border: 1px solid var(--border); border-radius: var(--radius); }
  /* Rows look like quiz answer rows (ChoiceRow .ans-row). */
  .board-zones li, .board-items li { display: flex; align-items: center; gap: 8px; min-height: calc(var(--control-h) + 2px); padding: 0 8px; border-radius: var(--radius); font-size: 13.5px; overflow-wrap: anywhere; }
  /* The text part wraps on its own, so the buttons stay on the row. */
  .board-main { flex: 1 1 auto; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.3em; padding-block: 0.35em; }
  .board-zones li:hover, .board-items li:hover { background: var(--focus-row); }
  /* A wide formula scrolls; a tall one has room inside the clip, row height unchanged. */
  .board-text { min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; padding-block: 0.35em; margin-block: -0.35em; }
  .board-items .board-main { row-gap: 0.35em; }
  .board-text:focus-visible { outline-offset: -2px; }
  .board-to { min-width: 0; }
  .board-acts { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; margin-left: auto; opacity: 0; }
  li:hover > .board-acts, li:focus-within > .board-acts { opacity: 1; }
  @media (hover: none) { .board-acts { opacity: 1; } }
  .board-ask { margin-top: 4px; }
  .board-add { align-self: flex-start; margin-top: 2px; border: 0; padding: 2px 0; background: transparent; font: inherit; font-size: 12.5px; color: var(--primary); cursor: pointer; }
  .board-add:disabled { color: var(--faint); cursor: default; }
  .board-add:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  .board-name, .board-desc { min-width: 0; }
  .board-desc { color: var(--muted); }
  .board-add, .board-ask { margin-left: 12px; }
  .board-pick { display: contents; }
</style>
