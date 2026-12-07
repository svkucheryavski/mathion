<script lang="ts">
  // Interactive-app body (D4; no artboard, so it borrows 3e). Implements
  // ItemBodyApi (§2). The App script row acts immediately (files, not drafts);
  // its Remove asks in place of the row's buttons (Polish 1 #9). The footer
  // Save sends only the title. Previews the stored app in the real
  // strict-sandboxed frame (fetch → inline). NEVER renders a stored filename as
  // a link (security §6/§9).
  import { getContext, onDestroy, tick, untrack } from 'svelte';
  import AskSlot from '../../ui/AskSlot.svelte';
  import { InPlaceAsk, firstUsable, focusAfter, repairFocus, settleTo, withdraw, type Ask } from '../../../lib/askInPlace.svelte';
  import InteractiveFrame from '../../items/InteractiveFrame.svelte';
  import Button from '../../ui/Button.svelte';
  import { fetchAssetSource, uploadAsset, deleteAsset, type AssetResponse } from '../../../lib/assets';
  import { scanAppSource } from '../../../lib/appSourceScan';
  import { ApiError, DRAFT_BUSY, failureText } from '../../../lib/api';
  import { overUploadLimit, overLimitSentence, tooLargeSentence } from '../../../lib/uploadLimit.svelte';
  import { reportSaveFailure, sendOnce, type SaveOutcome, type WindowChecked } from '../../../lib/itemBody';
  import { changedElsewhere } from '../../../lib/changeMarks';
  import { CHANGE_WINDOW_KEY, type ChangeWindow } from '../../../lib/changedElsewhere.svelte';
  import { saveItem } from '../../../lib/checkedWrites';
  import { loadAdminTree } from '../../../stores/currentEditorVersion.svelte';
  import { pushToast } from '../../../stores/toasts.svelte';
  import type { AdminTreeItem } from '../../../lib/types';

  // `item` tolerates undefined: if a tree reload drops the item, a dying branch
  // may re-run this component's effect once with the new prop before teardown.
  let {
    item, base, vid, editable, versionDisabled, frozen, stillOnVid, checked, busy = $bindable(false),
  }: {
    item: AdminTreeItem | undefined; base: number; vid: number; editable: boolean; versionDisabled: boolean;
    frozen: boolean; stillOnVid: (v: number) => boolean; checked?: WindowChecked; busy?: boolean;
  } = $props();
  const write: WindowChecked = (o) => (checked ?? sendOnce(base))(o);

  let alive = true;
  // #9: the remove asks in place of Replace / Remove (R48: only they freeze).
  const removeAsk = new InPlaceAsk();
  let askedFor: { id: number; vid: number } | null = null;
  let rowEl = $state<HTMLElement>();
  const rowBtn = (a: 'app-upload' | 'app-remove') => rowEl?.querySelector<HTMLElement>(`[data-action="${a}"]`) ?? null;
  // §Focus: the first usable of `els`, else the modal's ×, else its panel (× is
  // disabled while the modal saves) — never <body>.
  const orModal = (...els: (Element | null)[]) => {
    const panel = rowEl?.closest<HTMLElement>('section.modal-panel') ?? null;
    return firstUsable(...els, panel?.querySelector('header.modal-head button[aria-label="Close"]')) ?? panel;
  };
  onDestroy(() => { alive = false; removeAsk.dismiss(); });
  // R49: another item or version, the script gone (a tree reload) or the
  // right to edit gone withdraws an idle question — for good, so it never
  // comes back with the row; focus that was in it goes to Upload.
  $effect(() => {
    const id = item?.id;
    const v = vid;
    const has = !!item?.script_url;
    const can = editable;
    untrack(() => {
      if (!removeAsk.open || removeAsk.busy || !askedFor) return;
      if (id === askedFor.id && v === askedFor.vid && has && can) return;
      const free = removeAsk.focusFree;
      removeAsk.dismiss();
      if (free) void focusAfter(() => orModal(rowBtn('app-upload')));
    });
  });

  let source = $state<string | null>(null);
  let status = $state<'empty' | 'loading' | 'ready' | 'error'>('empty');

  // Re-previews on Replace/Remove (the item prop follows the reloaded tree).
  // A derived, not `item?.script_url`: every tree reload (a title Save) hands
  // in a fresh item, and the same script must not restart the preview (C18).
  // AbortController + `stale` stop an out-of-order fetch flashing old source.
  // D6/R5: a disabled version fetches nothing (the asset route is a 403).
  const scriptUrl = $derived(item?.script_url ?? null);
  $effect(() => {
    const filename = scriptUrl;
    if (versionDisabled || !filename) { status = 'empty'; source = null; return; }
    status = 'loading';
    source = null;
    const controller = new AbortController();
    let stale = false;
    void fetchAssetSource(vid, filename, controller.signal)
      .then((text) => { if (!stale) { source = text; status = 'ready'; } })
      .catch((e: unknown) => {
        if (stale || (e as { name?: string })?.name === 'AbortError') return;
        status = 'error';
        source = null;
      });
    return () => { stale = true; controller.abort(); };
  });

  let uploadBusy = $state(false);
  let stranded: number | null = null; // an uploaded asset whose clean-up failed; retried before the next upload
  // Set by this body's own refused request: its sentence outlives the read-only flip the reload brings.
  let keepError = $state(false);
  let warnings = $state<string[]>([]);
  let uploadError = $state<string | null>(null);
  let fileEl = $state<HTMLInputElement>();
  $effect(() => { busy = uploadBusy; });

  // FileReader, not File.prototype.text(): this project's jsdom lacks text().
  function readText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsText(file);
    });
  }

  // The last clean-up failed (e.g. the version was busy): retry it so this upload does not hit "already exists".
  async function clearStranded() {
    if (stranded === null) return;
    try { await deleteAsset(stranded); stranded = null; } catch (e) {
      // only a busy version or an unreachable server is worth another try
      if (e instanceof ApiError && e.status < 500 && e.detail !== DRAFT_BUSY) stranded = null;
    }
  }

  // P4: the window's rebuild after Keep mine.
  const win = getContext<ChangeWindow | undefined>(CHANGE_WINDOW_KEY);
  // Load the tree after a write, unless Keep mine's rebuild is loading it now.
  const needsLoad = (kept: boolean) => !kept || !win || win.held;

  async function onFileChosen(e: Event) {
    if (uploadBusy || frozen || !item) return;
    // Pin before any await: `item` is live and `vid` can change under us.
    const itemId = item.id;
    const savedVid = vid;
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-choosing the same filename
    if (!file) return;
    uploadError = null;
    keepError = false;
    warnings = [];
    // Settings D11b: the browser's check, before reading or sending the file;
    // the server's sentence still covers a limit this tab doesn't know.
    if (overUploadLimit(file.size)) { uploadError = overLimitSentence(); return; }
    uploadBusy = true;
    // uploadAsset commits the Asset independently of the PATCH that references
    // it, so a failed PATCH would strand an orphan that also blocks a retry
    // with a 409. On failure BEFORE linking, delete it. A reload failure AFTER
    // the link is not an orphan, so clean-up is gated on `linked`.
    let uploaded = null as AssetResponse | null;   // set inside the checked send
    let linked = false;
    try {
      const text = await readText(file);
      if (text.trim() === '') {
        if (alive) uploadError = 'The file is empty — choose a non-empty .js file.';
        return;
      }
      if (alive) warnings = scanAppSource(text); // advisory, non-blocking
      // A link refused as changed elsewhere removes the upload; Keep mine repeats both steps.
      const sent = await write({
        top: true,
        back: () => null,   // Upload is disabled now; the finally below focuses it
        send: async (b) => {
          await clearStranded();   // also before Keep mine's second upload
          const up = await uploadAsset(savedVid, file);
          uploaded = up;
          try {
            await saveItem(itemId, { script_url: up.filename }, b);
          } catch (e) {
            if (changedElsewhere(e)) {
              uploaded = null;
              try { await deleteAsset(up.id); } catch { stranded = up.id; }
            }
            throw e;
          }
        },
      });
      if (sent.kind !== 'done') return;   // Cancel or Reload: nothing linked
      linked = true;
      const r = stillOnVid(savedVid) && needsLoad(sent.kept) ? await loadAdminTree(savedVid, { force: true }) : 'ok';
      if (r === 'error') pushToast('Uploaded (refresh failed — reload to see latest)', 'info');
      else pushToast('App uploaded', 'success');
    } catch (err) {
      if (uploaded && !linked) {
        // Best-effort and silent; a failed clean-up is retried before the next upload.
        try { await deleteAsset(uploaded.id); } catch { stranded = uploaded.id; }
      }
      // VR-B: a 403, or a 409 on the link PATCH, means rights changed elsewhere; the reload catches up.
      if (err instanceof ApiError && (err.status === 403 || (uploaded && err.status === 409)) && stillOnVid(savedVid)) {
        keepError = true;
        await loadAdminTree(savedVid, { force: true });
      }
      if (!alive) return;
      if (!uploaded && err instanceof ApiError && err.status === 409) {
        uploadError = 'A file with that name already exists. Rename it or remove the old one first.';
      } else if (err instanceof ApiError && err.status === 413) {
        uploadError = tooLargeSentence(err); // Settings D11a
      } else {
        uploadError = failureText(err, 'Upload failed.');
      }
    } finally {
      if (alive) {
        uploadBusy = false;
        // Upload was disabled under focus (and a reload may have taken it away): never <body>.
        void tick().then(() => { if (alive) void repairFocus(orModal(rowBtn('app-upload'))); });
      }
    }
  }

  async function removeApp() {
    if (uploadBusy || frozen || !item?.script_url) return;
    const itemId = item.id;
    const savedVid = vid;
    const q: Ask = {
      warning: 'Remove the app script? Students will see an empty app.',
      confirmLabel: 'Remove', tone: 'danger', layout: 'row', confirmDataAction: 'confirm-remove-app',
    };
    askedFor = { id: itemId, vid: savedVid };
    const a = await removeAsk.ask(q);
    if (a === 'cancel') { void focusAfter(() => orModal(rowBtn('app-remove'), rowBtn('app-upload'))); return; }
    if (a !== 'confirm') return;
    // R49: re-checked after the question.
    if (!alive || uploadBusy || frozen || item?.id !== itemId || vid !== savedVid || !item.script_url) {
      withdraw(removeAsk, q, () => orModal(rowBtn('app-remove'), rowBtn('app-upload')));
      return;
    }
    uploadBusy = true;
    uploadError = null;
    keepError = false;
    try {
      const sent = await write({
        ask: removeAsk, own: q, back: () => null,   // the row is disabled now; the finally focuses it
        send: (b) => saveItem(itemId, { script_url: null }, b),
      });
      if (sent.kind !== 'done') return;   // Cancel or Reload
      const r = stillOnVid(savedVid) && needsLoad(sent.kept) ? await loadAdminTree(savedVid, { force: true }) : 'ok';
      if (alive) warnings = [];
      if (r === 'error') pushToast('Removed (refresh failed — reload to see latest)', 'info');
      else pushToast('App removed', 'success');
    } catch (err) {
      // Awaited while busy, so the settle below sees the row the reload left.
      if (err instanceof ApiError && (err.status === 403 || err.status === 409) && stillOnVid(savedVid)) {
        keepError = true;
        await loadAdminTree(savedVid, { force: true });
      }
      if (alive) uploadError = failureText(err, 'Remove failed.');
    } finally {
      if (alive) uploadBusy = false;
      // R54: the question leaves once the request settles; then the first
      // button — Upload, or Replace after a failure.
      await settleTo(removeAsk, q, () => orModal(rowBtn('app-upload')));
      // A refusal's question settled to nothing: back to the row, once enabled.
      if (alive) await focusAfter(() => orModal(rowBtn('app-remove'), rowBtn('app-upload')));
    }
  }

  // ---- ItemBodyApi. No drafts here: the title is the modal's. ----
  export function validate(): boolean { return true; }
  export function discard(): void {}
  export function discardAll(): void {}
  export async function save(titleDraft: string | undefined): Promise<SaveOutcome> {
    if (titleDraft === undefined) return { outcome: 'ok' };
    if (!item) return { outcome: 'failed' };
    const savedVid = vid;
    const itemId = item.id;
    try {
      const r = await write({ send: (b) => saveItem(itemId, { title: titleDraft }, b) });
      if (r.kind !== 'done') return { outcome: 'failed' };
      const echo = r.value;
      return { outcome: 'ok', savedTitle: echo.title };
    } catch (e) {
      reportSaveFailure(e, savedVid, stillOnVid);
      return { outcome: 'failed' };
    }
  }
</script>

{#if item}
  <div class="field-row">
    <span class="field-label">App script</span>
    <!-- The error sits under the value, as VideoBody's (D12). -->
    <div class="field">
      <div class="script-row" bind:this={rowEl}>
        <span class="mono script-name" class:none={!item.script_url}>{item.script_url ?? 'No script'}</span>
        {#if editable}
          <input
            bind:this={fileEl}
            type="file"
            accept=".js,application/javascript"
            hidden
            disabled={uploadBusy || frozen}
            onchange={onFileChosen}
          />
          {#if removeAsk.open}
            <AskSlot ask={removeAsk} />
          {:else}
            <Button variant="secondary" data-action="app-upload" disabled={uploadBusy || frozen} onclick={() => fileEl?.click()}>
              {item.script_url ? 'Replace' : 'Upload'}
            </Button>
            {#if item.script_url}
              <Button variant="ghost" data-action="app-remove" disabled={uploadBusy || frozen} onclick={() => void removeApp()}>Remove</Button>
            {/if}
          {/if}
        {/if}
      </div>
      <!-- Read-only, only a refusal's own sentence shows: it says why the change did not land. -->
      {#if uploadError && (editable || keepError)}<p class="field-err" role="alert">{uploadError}</p>{/if}
    </div>
  </div>
  {#if editable && warnings.length}
    <ul class="warnings">
      {#each warnings as w}<li>{w}</li>{/each}
    </ul>
  {/if}

  {#if !versionDisabled}
    <div class="app-preview">
      <div class="preview-head">
        <span class="preview-title">Preview</span>
        <span class="mono preview-meta">interactive app</span>
      </div>
      {#if status === 'ready' && source !== null}
        <div class="preview-area">
          <InteractiveFrame scriptSource={source} title={item.title || 'Interactive app'} />
        </div>
        {#if editable}
          <!-- Spec §8/§10: a blank render can't be detected from JS (opaque
               origin), so a static hint sits beside a rendered preview only. -->
          <div class="preview-foot">
            <span class="blank-hint">Blank preview? The most common cause is an ES-module build instead of a single classic/IIFE bundle — see the tutorial.</span>
          </div>
        {/if}
      {:else if status === 'loading'}
        <div class="preview-area" aria-busy="true"></div>
      {:else if status === 'error'}
        <p class="app-hint">This app couldn't be loaded.</p>
      {:else}
        <p class="app-hint">{editable ? 'No app uploaded yet. Choose a .js file to upload.' : 'No app.'}</p>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .field-row {
    display: grid;
    grid-template-columns: 132px 1fr; /* ref 1808 — D4 borrows 3e's row; D2 drops the pencil slot */
    align-items: baseline;
    gap: 12px;
  }
  .field-label { font-size: 12.5px; color: var(--muted); }
  .field { display: flex; flex-direction: column; gap: 4px; /* the 4px step */ min-width: 0; }
  .script-row { display: flex; align-items: center; gap: 9px; min-width: 0; /* ref 1750 — the dense button gap */ }
  .script-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
    color: var(--text); /* ref 1810 — the mono value */
  }
  .script-name.none { color: var(--muted); }
  .field-err { margin: 0; font-size: 12px; color: var(--danger); /* D12 */ }
  /* D11: the information-banner colour treatment at sidebar size. */
  .warnings {
    margin: 0;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: var(--surface-2);
    border-left: 3px solid var(--primary);
    font-size: 11.5px;
    color: var(--text-3);
  }
  .app-preview { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; /* ref 1813 */ }
  .preview-head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--border); /* ref 1814 — #E9EBEF → --border */
  }
  .preview-title { flex: 1; font-size: 12.5px; font-weight: 600; color: var(--text); /* ref 1815 */ }
  .preview-meta { font-size: 11.5px; color: var(--muted); /* ref 1816 */ }
  /* 16:9, as wide as the window height allows (872px = 820 + Modal margins; 356px = the rest), at least 800 screen px (800px / zoom) */
  .preview-area { aspect-ratio: 16 / 9; background: var(--surface-2); width: min(100%, max(calc(800px / var(--app-zoom, 1)), (min(calc(100vh / var(--app-zoom, 1)), 872px) - 356px) * 16 / 9)); margin-inline: auto; }
  .app-hint {
    margin: 0;
    padding: 8px 10px;
    background: var(--surface-2);
    border-left: 3px solid var(--primary);
    font-size: 11.5px;
    color: var(--text-3); /* D11 — was .notice */
  }
  .preview-foot {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px;
    border-top: 1px solid var(--border-soft);
    background: var(--surface-3); /* ref 1821 — #F0F1F4 → --border-soft */
  }
  .blank-hint { font-size: 12px; color: var(--muted); }
</style>
