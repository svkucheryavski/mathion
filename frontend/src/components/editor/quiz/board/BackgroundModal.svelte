<script lang="ts">
  // The board's picture and its description: pick a course picture or upload one; Save sends both.
  import { getContext, onMount, tick, untrack } from 'svelte';
  import Modal from '../../../ui/Modal.svelte';
  import { useBoardDialog } from '../../../../lib/dnd/boardDialog.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import { firstUsable, focusAfter, focusIsFree, modalClose, modalPanel, type Ask } from '../../../../lib/askInPlace.svelte';
  import { FORBIDDEN_TITLE, WAIT_TITLE } from '../../../../lib/quizEdits.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import { removalOf, type AuthorBoard, type Background } from '../../../../lib/dnd/authoring';
  import { STALE_BOARD, STALE_REMOVE, type BoardSave, type BoardSaveResult } from '../../../../lib/dnd/boardSave';
  import type { AuthoringQuestion } from '../../../../lib/quizAuthoring';
  import { ApiError, failureText } from '../../../../lib/api';
  import { tooLargeSentence } from '../../../../lib/uploadLimit.svelte';
  import { assetDropRefusal } from '../../../../lib/assetDrop';
  import { pushToast } from '../../../../stores/toasts.svelte';
  import { scrollIntoSight } from '../../../../lib/panelForms/scrollIntoSight';

  const PICTURE = /\.(png|jpe?g|gif)$/i;
  const NOT_PICTURE = 'Choose a png, jpg, jpeg or gif picture.';
  const UPLOAD_WAIT = 'Wait for the upload to finish';
  const LIST_WAIT = 'Wait for the pictures to load';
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
  // Fields a failed Save tried to change: it may be stored, so the next reload shows them as stored.
  const touched = new Set<'file' | 'text'>();
  let files = $state<string[] | null>(null);   // null while loading
  let listError = $state<string | null>(null);
  let uploading = $state(false);
  // The current picture was uploaded again: Save sends, so the card takes its frame and tries it again.
  let again = $state(false);
  let saving = $state(false);
  let error = $state<string | null>(null);

  const value = $derived<Background | null>(picked === null ? null : { file: picked, description: desc.trim() });
  const dirty = $derived(again || picked !== (loaded?.file ?? null) || desc.trim() !== (loaded?.description ?? '').trim());
  const saveReason = $derived(
    !ctx.canText ? FORBIDDEN_TITLE : busy && !saving ? WAIT_TITLE : uploading ? UPLOAD_WAIT : picked === null ? PICK_FIRST
      // A chosen picture the list cannot show yet may be gone.
      : files === null && picked !== (loaded?.file ?? null) ? LIST_WAIT : null,
  );
  // The stored picture is called missing only from a list read to the end.
  let listRead = $state(false);
  const missing = $derived(listRead && files !== null && listError === null && loaded !== null && !files.includes(loaded.file) ? loaded.file : null);

  const d = useBoardDialog({
    labelId, ctx, id: `qbackground-${qid}`,
    dirty: () => dirty, saving: () => saving, close: (refocus) => onClose(refocus),
    cancelEl: () => cancelEl, submit: () => void submit(),
  });
  const { footAsk, page, here, alive, requestClose, hold } = d;
  const asking = $derived(d.asking);
  let cancelEl = $state<HTMLButtonElement>();
  let fileEl = $state<HTMLInputElement>();
  let uploadEl = $state<HTMLButtonElement>();
  const panel = () => modalPanel(labelId);
  const descEl = () => panel()?.querySelector<HTMLTextAreaElement>('textarea[name="description"]');
  const pictureEl = () => panel()?.querySelector<HTMLInputElement>('input[name="picture"]:checked')
    ?? panel()?.querySelector<HTMLInputElement>('input[name="picture"]');
  const firstEl = () => pictureEl() ?? descEl();

  // Only the newest read sets the list; pictures uploaded since it began stay.
  let reads = 0;
  let uploadedSince: string[] = [];
  // Every picture uploaded in this dialog: a failed read still lists them.
  let uploadedHere: string[] = [];
  // A chosen picture not in the list (deleted meanwhile, or the list unread) gives way to the stored one.
  function unlisted() {
    // An upload under way chooses its own picture, and an unread list proves nothing: both check again when they end.
    if (uploading || files === null) return;
    if (picked !== null && picked !== (loaded?.file ?? null) && !(files ?? []).includes(picked)) picked = loaded?.file ?? null;
  }

  async function loadFiles(fresh: boolean) {
    const mine = ++reads;
    uploadedSince = [];
    listRead = false;
    // A fresh read starts empty: no file deleted meanwhile can be picked.
    if (fresh) { files = null; listError = null; }
    try {
      const list = await ctx.assetContext.list();
      if (!d.mounted || mine !== reads) return;
      const names = list.map((a) => a.filename).filter((f) => PICTURE.test(f));
      files = [...names, ...uploadedSince.filter((f) => !names.includes(f))];
      // An own upload the server no longer lists is gone.
      uploadedHere = uploadedHere.filter((f) => files!.includes(f));
      unlisted();
      listRead = true;
    } catch (e) {
      if (d.mounted && mine === reads) { files = [...new Set([...(files ?? []), ...uploadedHere])]; listError = failureText(e, "Couldn't load the course files"); unlisted(); }
      return;
    }
    // A late list takes focus only from an untouched description.
    await tick();
    if (d.mounted && document.activeElement === descEl() && desc === (loaded?.description ?? '')) pictureEl()?.focus();
  }
  onMount(() => { void loadFiles(false); });

  // R10: before a lost right disables Save or takes Remove picture away, focus moves to the first field.
  $effect.pre(() => {
    if (ctx.canText && ctx.canStruct) return;
    const a = document.activeElement;
    if (!(a instanceof HTMLElement) || asking || !panel()?.contains(a)) return;
    if (ctx.canText ? a === removeEl : a !== cancelEl && !!a.closest('footer.modal-foot')) (firstEl() ?? cancelEl)?.focus();
  });

  // What every save does with its result; a refused removal reloads all.
  function after(r: BoardSaveResult, removal = false) {
    if (!d.mounted) {
      // The dialog went: the author must still learn it was not saved.
      if (r.kind === 'failed') pushToast(r.message, 'error');
      if (r.kind === 'reloaded') pushToast(removal ? STALE_REMOVE : STALE_BOARD, 'error');
      return;
    }
    if (r.kind === 'saved') { if (alive()) onClose(true); return; }
    if (r.kind === 'reloaded') {
      const prev = loaded;
      loaded = board.background ? { ...board.background } : null;
      // A refused removal finds the picture still there (removing none is no change).
      error = removal ? STALE_REMOVE : STALE_BOARD;
      const file = (b: Background | null) => b?.file ?? null;
      const text = (b: Background | null) => b?.description.trim() ?? '';
      // A field changed since the dialog loaded, or touched, shows the stored value; the other keeps the author's.
      const newFile = file(loaded) !== file(prev);
      const fileShown = removal || newFile || touched.has('file');
      if (fileShown) picked = file(loaded);
      // The reload brought the board after the upload, so a re-upload is nothing left to save.
      again = false;
      // A picture removed elsewhere takes its description with it.
      if (removal || text(loaded) !== text(prev) || touched.has('text') || (newFile && loaded === null)) desc = loaded?.description ?? '';
      touched.clear();
      // A picture from elsewhere may be a new upload, or a missing one uploaded again.
      // A kept choice other than the stored picture may have been deleted meanwhile.
      if (fileShown || (picked !== null && picked !== file(loaded))
        || (loaded !== null && (files === null || !files.includes(loaded.file)))) void loadFiles(true);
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
    const sent = value;
    const from = loaded;
    const r = await save({ part: 'background', before: from, value: sent }, { ask: footAsk, still: () => d.mounted });
    saving = false;
    if (r.kind === 'failed') {
      if (sent?.file !== from?.file) touched.add('file');
      if ((sent?.description ?? '') !== (from?.description.trim() ?? '')) touched.add('text');
    }
    after(r);
  }

  // The question names the picture the question has now, and what goes with it.
  function removeWarning(file: string, zones: number): string {
    const what = zones === 0 ? '' : ` Its ${zones} ${zones === 1 ? 'zone is' : 'zones are'} removed too, and the items lose their zones.`;
    return `Remove the picture ${file}?${what}`;
  }

  async function removePicture() {
    if (saving || uploading || asking || loaded === null || !ctx.canStruct || (busy && !saving)) return;
    // One snapshot: the question and the write name the same picture and zones.
    const gone = removalOf(board);
    if (gone.before === null) {
      // Removed elsewhere meanwhile: show that, with focus on a field that stays.
      (panel()?.querySelector<HTMLInputElement>('input[name="picture"]') ?? descEl() ?? cancelEl)?.focus();
      loaded = null;
      picked = null;
      desc = '';
      again = false;
      error = null;
      touched.clear();
      return;
    }
    const rq: Ask = { warning: removeWarning(gone.before.file, gone.zones.length), confirmLabel: 'Remove', tone: 'danger', confirmDataAction: 'confirm-remove-picture' };
    const a = await footAsk.ask(rq);
    if (a === 'cancel') { void focusAfter(() => firstUsable(removeEl, cancelEl)); return; }
    if (a !== 'confirm') return;
    // R49: the block may have been published while it asked.
    if (!d.mounted || !ctx.canStruct) {
      footAsk.settle();
      void focusAfter(() => firstUsable(removeEl, cancelEl, modalClose(labelId)));
      return;
    }
    error = null;
    saving = true;
    let r: BoardSaveResult;
    try {
      r = await save({ part: 'background', value: null, ...gone }, { ask: footAsk, own: rq, still: () => d.mounted });
    } finally {
      saving = false;
      if (footAsk.current === rq) footAsk.settle();
    }
    if (r.kind === 'failed') { touched.add('file'); touched.add('text'); }
    after(r, true);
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
      if (!d.mounted) return;
      files = [...(files ?? []).filter((x) => x !== a.filename), a.filename];
      uploadedSince = [...uploadedSince.filter((x) => x !== a.filename), a.filename];
      if (!uploadedHere.includes(a.filename)) uploadedHere = [...uploadedHere, a.filename];
      if (a.filename === loaded?.file) again = true;
      if (picked !== pickedBefore) return;
      picked = a.filename;
      // The new picture is last in the list: show it; focus follows from the button or from nowhere.
      await tick();
      const el = d.mounted ? pictureEl() : null;
      if (el && focusIsFree(uploadEl)) el.focus();
      else el?.scrollIntoView?.({ block: 'nearest' });
    } catch (e) {
      const message = e instanceof ApiError && e.status === 413 ? tooLargeSentence(e) : failureText(e, 'Upload failed');
      // The dialog went: the author must still learn it was not uploaded.
      if (d.mounted) error = message;
      else pushToast(message, 'error');
    } finally {
      uploading = false;
      if (d.mounted) unlisted();
    }
  }
</script>

<svelte:window onkeydown={d.onKeydown} />

{#snippet head()}
  <h2 id={labelId} class="bd-title">Picture · question {n}</h2>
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
