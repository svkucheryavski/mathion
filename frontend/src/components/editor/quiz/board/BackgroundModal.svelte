<script lang="ts">
  // The board's picture and its description: pick a course picture or upload one; Save sends both.
  import { getContext, onMount, tick, untrack } from 'svelte';
  import Modal, { isTopModal } from '../../../ui/Modal.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { DISCARD_ASK, firstUsable, focusAfter, focusIsFree, modalClose, modalPanel, useModalAsk, type Ask } from '../../../../lib/askInPlace.svelte';
  import { FORBIDDEN_TITLE, WAIT_TITLE, type EditHandle } from '../../../../lib/quizEdits.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import type { AuthorBoard, Background } from '../../../../lib/dnd/authoring';
  import { STALE_BOARD, type BoardSave, type BoardSaveResult } from '../../../../lib/dnd/boardSave';
  import type { AuthoringQuestion } from '../../../../lib/quizAuthoring';
  import { ApiError, failureText } from '../../../../lib/api';
  import { tooLargeSentence } from '../../../../lib/uploadLimit.svelte';
  import { assetDropRefusal } from '../../../../lib/assetDrop';
  import { pushToast } from '../../../../stores/toasts.svelte';
  import { scrollIntoSight } from '../../../../lib/panelForms/scrollIntoSight';

  const PICTURE = /\.(png|jpe?g|gif)$/i;
  const NOT_PICTURE = 'Choose a png, jpg, jpeg or gif picture.';
  const UPLOAD_WAIT = 'Wait for the upload to finish';
  const PICK_FIRST = 'Choose a picture first';

  let { q, n, board, busy, save, onClose }: {
    q: AuthoringQuestion; n: number; board: AuthorBoard;
    busy: boolean;   // the card is saving something
    save: BoardSave; onClose: (refocus: boolean) => void;
  } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const uid = $props.id();
  const labelId = `${uid}-title`;
  const hintId = `${uid}-hint`;
  const qid = untrack(() => q.id);

  // The background as last loaded: the "before" of the next Save.
  let loaded = $state<Background | null>(untrack(() => (board.background ? { ...board.background } : null)));
  let picked = $state<string | null>(untrack(() => board.background?.file ?? null));
  let desc = $state(untrack(() => board.background?.description ?? ''));
  let files = $state<string[] | null>(null);   // null while loading
  let listError = $state<string | null>(null);
  let uploading = $state(false);
  // The current picture was uploaded again: Save sends, so the card takes its frame and tries it again.
  let again = $state(false);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let mounted = true;
  const alive = () => mounted && ctx.live();

  const value = $derived<Background | null>(picked === null ? null : { file: picked, description: desc.trim() });
  const dirty = $derived(again || picked !== (loaded?.file ?? null) || desc.trim() !== (loaded?.description ?? '').trim());
  const saveReason = $derived(
    !ctx.canText ? FORBIDDEN_TITLE : busy && !saving ? WAIT_TITLE : uploading ? UPLOAD_WAIT : picked === null ? PICK_FIRST : null,
  );
  const missing = $derived(files !== null && listError === null && loaded !== null && !files.includes(loaded.file) ? loaded.file : null);

  const handle: EditHandle = {
    id: `qbackground-${qid}`,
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
  let fileEl = $state<HTMLInputElement>();
  let uploadEl = $state<HTMLButtonElement>();
  const panel = () => modalPanel(labelId);
  const descEl = () => panel()?.querySelector<HTMLTextAreaElement>('textarea[name="description"]');
  const pictureEl = () => panel()?.querySelector<HTMLInputElement>('input[name="picture"]:checked')
    ?? panel()?.querySelector<HTMLInputElement>('input[name="picture"]');
  const firstEl = () => pictureEl() ?? descEl();

  onMount(() => {
    void (async () => {
      try {
        const list = await ctx.assetContext.list();
        if (!mounted) return;
        const names = list.map((a) => a.filename).filter((f) => PICTURE.test(f));
        // A picture uploaded while the list was loading stays.
        files = [...names, ...(files ?? []).filter((f) => !names.includes(f))];
      } catch (e) {
        // A picture uploaded meanwhile stays listed.
        if (mounted) { files = files ?? []; listError = failureText(e, "Couldn't load the course files"); }
        return;
      }
      // The list came after the dialog opened: focus moves to it only if still on the description, untouched.
      await tick();
      if (mounted && document.activeElement === descEl() && desc === (loaded?.description ?? '')) pictureEl()?.focus();
    })();
  });

  // R10: before a lost right disables Save or takes Remove picture away, focus moves to the first field.
  $effect.pre(() => {
    if (ctx.canText && ctx.canStruct) return;
    const a = document.activeElement;
    if (!(a instanceof HTMLElement) || asking || !panel()?.contains(a)) return;
    if (ctx.canText ? a === removeEl : a !== cancelEl && !!a.closest('footer.modal-foot')) (firstEl() ?? cancelEl)?.focus();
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

  // What every save does with its result.
  function after(r: BoardSaveResult) {
    if (!mounted) {
      // The dialog went: the author must still learn it was not saved.
      if (r.kind === 'failed') pushToast(r.message, 'error');
      if (r.kind === 'reloaded') pushToast(STALE_BOARD, 'error');
      return;
    }
    if (r.kind === 'saved') { if (alive()) onClose(true); return; }
    if (r.kind === 'reloaded') {
      loaded = board.background ? { ...board.background } : null;
      error = STALE_BOARD;
    } else if (r.kind === 'failed') {
      error = r.message;
    }
    void focusAfter(() => firstUsable(firstEl(), cancelEl, modalClose(labelId)));
  }

  async function submit() {
    if (saving || saveReason !== null || asking || value === null) return;
    if (!dirty) { onClose(true); return; }
    error = null;
    // Cancel, × and Remove picture are disabled while saving: focus leaves them first (never <body>).
    const a = document.activeElement;
    if (a !== null && (a === cancelEl || a === removeEl || a === modalClose(labelId))) firstEl()?.focus();
    saving = true;
    const r = await save({ part: 'background', before: loaded, value }, { ask: footAsk, still: () => mounted });
    saving = false;
    after(r);
  }

  async function removePicture() {
    if (saving || uploading || asking || loaded === null || !ctx.canStruct || (busy && !saving)) return;
    const rq: Ask = { warning: 'Remove the background picture?', confirmLabel: 'Remove', tone: 'danger', confirmDataAction: 'confirm-remove-picture' };
    const a = await footAsk.ask(rq);
    if (a === 'cancel') { void focusAfter(() => firstUsable(removeEl, cancelEl)); return; }
    if (a !== 'confirm') return;
    // R49: the block may have been published while it asked.
    if (!mounted || !ctx.canStruct) {
      footAsk.settle();
      void focusAfter(() => firstUsable(removeEl, cancelEl, modalClose(labelId)));
      return;
    }
    error = null;
    saving = true;
    let r: BoardSaveResult;
    try {
      r = await save({ part: 'background', before: loaded, value: null }, { ask: footAsk, own: rq, still: () => mounted });
    } finally {
      saving = false;
      if (footAsk.current === rq) footAsk.settle();
    }
    after(r);
  }
  let removeEl = $state<HTMLButtonElement>();

  async function onFile() {
    const f = fileEl?.files?.[0];
    if (fileEl) fileEl.value = '';
    if (!f || uploading || saving) return;
    error = null;
    if (!PICTURE.test(f.name)) { error = NOT_PICTURE; return; }
    const refused = assetDropRefusal([f]);
    if (refused !== null) { error = refused; return; }
    uploading = true;
    // A picture the author chooses while it uploads wins.
    const pickedBefore = picked;
    try {
      const a = await ctx.assetContext.upload(f);
      if (!mounted) return;
      files = [...(files ?? []).filter((x) => x !== a.filename), a.filename];
      if (a.filename === loaded?.file) again = true;
      if (picked !== pickedBefore) return;
      picked = a.filename;
      // The new picture is last in the list: show it; focus follows from the button or from nowhere.
      await tick();
      const el = mounted ? pictureEl() : null;
      if (el && focusIsFree(uploadEl)) el.focus();
      else el?.scrollIntoView?.({ block: 'nearest' });
    } catch (e) {
      const message = e instanceof ApiError && e.status === 413 ? tooLargeSentence(e) : failureText(e, 'Upload failed');
      // The dialog went: the author must still learn it was not uploaded.
      if (mounted) error = message;
      else pushToast(message, 'error');
    } finally {
      uploading = false;
    }
  }

  // Not disabled while saving: a disabled field would drop its focus.
  const hold = (e: Event) => { if (saving) e.preventDefault(); };

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (!(e.target instanceof Element)) return;
    const loose = (e.target === document.body || e.target === document.documentElement) && isTopModal(panel());
    if (!loose && e.target.closest('section.modal-panel')?.getAttribute('aria-labelledby') !== labelId) return;
    e.preventDefault();
    void submit();
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet head()}
  <h2 id={labelId} class="bd-title">Background · question {n}</h2>
{/snippet}

{#snippet foot()}
  {#if footAsk.open}
    <span class="bd-gap"></span>
    <AskSlot ask={footAsk} />
  {:else if here()}
    <span class="bd-gap"></span>
    <AskSlot ask={page!.ask} />
  {:else}
    {#if ctx.canStruct && loaded !== null}
      <Button variant="danger" disabled={saving || uploading || (busy && !saving)} title={busy && !saving ? WAIT_TITLE : undefined}
              bind:element={removeEl} onclick={() => void removePicture()}>Remove picture</Button>
    {/if}
    <span class="bd-gap"></span>
    <Button variant="ghost" disabled={saving} bind:element={cancelEl} onclick={() => void requestClose('cancel')}>Cancel</Button>
    <Button variant="primary" loading={saving} disabled={saveReason !== null} title={saveReason ?? undefined}
            onclick={() => void submit()}>Save</Button>
  {/if}
{/snippet}

<Modal
  labelledby={labelId}
  width={520}
  onRequestClose={() => void requestClose('x')}
  bodyInert={asking}
  closeDisabled={saving}
  autofocusSelector='input[name="picture"]:checked, input[name="picture"], textarea[name="description"]'
  header={head}
  footer={foot}
>
  <div class="board-dialog">
    {#if error}<p class="bd-err" role="alert" {@attach scrollIntoSight(error)}>{error}</p>{/if}
    <fieldset class="bd-group">
      <legend class="bd-label">Picture</legend>
      {#if missing}<p class="bd-note">The current picture {missing} is not among the course files.</p>{/if}
      {#if listError}<p class="bd-err" role="alert">{listError}</p>{/if}
      {#if files === null}
        <p class="bd-note">Loading pictures…</p>
      {:else if files.length === 0}
        {#if !listError}<p class="bd-note">No pictures among the course files yet.</p>{/if}
      {:else}
        <div class="bd-pics">
          {#each files as f (f)}
            <label class="bd-pic">
              <input type="radio" name="picture" value={f} checked={picked === f} aria-disabled={saving ? 'true' : undefined}
                     onclick={hold} onchange={() => (picked = f)} />
              <img class="bd-thumb" src={ctx.assetContext.fileSrc(f)} alt="" loading="lazy" />
              <span class="bd-name">{f}</span>
            </label>
          {/each}
        </div>
      {/if}
      <span class="bd-upload">
        <Button variant="secondary" loading={uploading} aria-disabled={saving} bind:element={uploadEl}
                onclick={() => { if (!saving && !uploading) fileEl?.click(); }}>Upload new picture</Button>
        <input class="bd-file" type="file" name="upload" accept=".png,.jpg,.jpeg,.gif" tabindex="-1" aria-hidden="true"
               bind:this={fileEl} onchange={() => void onFile()} />
      </span>
    </fieldset>
    <label class="bd-field">
      <span class="bd-label">Description</span>
      <textarea class="bd-input" name="description" rows="3" maxlength="1000" readonly={saving}
                aria-describedby={hintId} bind:value={desc}></textarea>
      <span class="bd-note" id={hintId}>Read aloud to screen-reader users instead of the picture.</span>
    </label>
  </div>
</Modal>

<style>
  .bd-title { margin: 0; margin-right: auto; font-size: 15px; font-weight: 600; color: var(--text); }
  .bd-gap { flex: 1; }
  .board-dialog { display: flex; flex-direction: column; gap: 10px; }
  .bd-group { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; border: 0; min-width: 0; }
  .bd-group legend { padding: 0; }
  .bd-label { font-size: 12.5px; font-weight: 500; color: var(--text-3); }
  /* A long list scrolls inside the dialog. */
  .bd-pics { display: flex; flex-direction: column; gap: 2px; max-height: 240px; overflow-y: auto; }
  /* A focused radio brings its whole row into view. */
  .bd-pic input { scroll-margin-block: 16px; }
  .bd-pic { display: flex; align-items: center; gap: 8px; padding: 2px 0; font-size: 13.5px; color: var(--text-2); }
  .bd-thumb { flex: none; width: 48px; height: 36px; object-fit: contain; image-orientation: none; background: var(--surface-2); border-radius: 3px; }
  .bd-name { min-width: 0; overflow-wrap: anywhere; }
  .bd-upload { align-self: flex-start; }
  .bd-file { display: none; }
  .bd-field { display: flex; flex-direction: column; gap: 4px; }
  .bd-input { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 1px solid var(--border-strong); border-radius: var(--radius);
              background: var(--surface); font: inherit; font-size: 13.5px; color: var(--text); resize: vertical; }
  .bd-note { margin: 0; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  .bd-err { margin: 0; font-size: 12px; color: var(--danger); scroll-margin-top: 100px; }
</style>
