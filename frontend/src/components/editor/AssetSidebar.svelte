<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import IconButton from '../ui/IconButton.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { ApiError, failureText } from '../../lib/api';
  import { formatRef } from '../../lib/assets';
  import { ASSET_CAP, shownAssets } from '../../lib/assetList';
  import type { AssetContext, AssetItem } from '../../lib/assetContext';
  import { assetDropRefusal } from '../../lib/assetDrop';
  import { formatFileSize } from '../../lib/format';
  import { repairFocus } from '../../lib/askInPlace.svelte';

  type UploadProgress = { current: number; total: number; filename: string } | null;
  type UploadError = { detail: string; stoppedAt?: { n: number; m: number } } | null;

  let {
    assetContext,
    disabled = false,
    refreshKey = 0,
    cursorReady = false,
    onInsert,
    onUploadFile,
    onRefused = undefined,
    uploading = $bindable<boolean>(false),
    uploadProgress = $bindable<UploadProgress>(null),
    uploadError = $bindable<UploadError>(null),
  }: {
    assetContext: AssetContext;
    disabled?: boolean;
    refreshKey?: number;
    cursorReady?: boolean;
    onInsert: (snippet: string) => void;
    onUploadFile: (file: File, batch?: { current: number; total: number }) => Promise<AssetItem | null>;
    // Told about a failed delete.
    onRefused?: (e: unknown) => void;
    uploading?: boolean;
    uploadProgress?: UploadProgress;
    uploadError?: UploadError;
  } = $props();

  let assets = $state<AssetItem[]>([]);
  let query = $state('');
  let searchEl = $state<HTMLInputElement | null>(null);
  // The rows on screen: the 6 newest, or every match while searching.
  const shown = $derived(shownAssets(assets, query));
  // Ids of the last loaded list; a reload with a new one (an upload) clears the search. Plain `let`, as below.
  let seenIds: Set<number> | null = null;
  let listError = $state<string | null>(null);
  let loading = $state(true);
  let fileInputEl = $state<HTMLInputElement | null>(null);
  let asideEl = $state<HTMLElement | null>(null);
  let dropZoneEl = $state<HTMLElement | null>(null);
  // Plain `let`, NOT $state — used as a gate inside $effect to skip the
  // pre-mount tick. Making it reactive would cause the $effect to re-run
  // when onMount flips it, triggering a spurious second fetchAssets.
  let mountDone = false;
  let confirmId = $state<number | null>(null);
  let deleteErrorMsg = $state<string | null>(null);
  const deletingIds = new SvelteSet<number>();

  // Plain `let`, NOT $state — fetchAssets is called from a $effect and a
  // reactive token would re-trigger that effect on every increment,
  // creating a refetch loop.
  let loadToken = 0;

  // The search field shows only while there are assets: focus in it moves on when the list empties.
  function setAssets(list: AssetItem[]) {
    const inSearch = !!searchEl && document.activeElement === searchEl;
    assets = list;
    if (inSearch && list.length === 0) void repairFocus(dropZoneEl, asideEl?.closest('section.modal-panel'));
  }

  async function fetchAssets() {
    loadToken += 1;
    const myToken = loadToken;
    loading = true;
    listError = null;
    try {
      const list = await assetContext.list();
      if (myToken === loadToken) {
        const gone = idleQuestionGone(list);
        const held = gone ? null : focusInRows();
        if (seenIds && list.some((a) => !seenIds!.has(a.id))) query = '';
        seenIds = new Set(list.map((a) => a.id));
        setAssets(list);
        if (gone) void refocusAfterDelete(gone.id, gone.idx);
        else if (held) void keepRowFocus(held);
      }
    } catch (e) {
      if (myToken === loadToken) {
        // F11: the error line takes the rows' place, with any focus in them.
        const hadFocus = asideEl?.querySelector('ul.list')?.contains(document.activeElement) ?? false;
        // An idle question goes with its row, or a later reload would re-open it
        // and take focus (R57); a busy one waits for its DELETE (R54).
        if (confirmId !== null && !deletingIds.has(confirmId)) confirmId = null;
        listError = e instanceof ApiError ? e.displayMessage : 'Could not load assets.';
        if (hadFocus) void repairFocus(dropZoneEl, asideEl?.closest('section.modal-panel'));
      }
    } finally {
      if (myToken === loadToken) loading = false;
    }
  }

  // Refetch on either signal: external refreshKey bump (post-upload sync from
  // MarkdownEditor / parent) OR a fresh assetContext identity (same-page
  // version/run swap by the router — codex T5a finding). Both reads are
  // unguarded so $effect tracks them as dependencies; mountDone gate skips
  // the pre-onMount tick.
  $effect(() => {
    void refreshKey;
    const ctx = assetContext;
    if (!mountDone) return;
    // A new context: the old rows (and a question about one) go at once, so
    // nothing of the previous version or run can be clicked while its list loads.
    if (ctx !== shownCtx) {
      const hadFocus = !!asideEl?.contains(document.activeElement) && document.activeElement !== dropZoneEl;
      shownCtx = ctx; assets = []; confirmId = null; seenIds = null; query = '';
      if (hadFocus) void repairFocus(dropZoneEl, asideEl?.closest('section.modal-panel'));
    }
    void fetchAssets();
  });
  // The context the list shows (plain `let`, as above).
  let shownCtx: AssetContext | null = null;
  onMount(() => { mountDone = true; shownCtx = assetContext; void fetchAssets(); });

  // R2: `is_referenced` counts references across the whole version (course) or
  // the whole run, never one item — the reason says so.
  const inUseReason = $derived(
    assetContext.kind === 'run'
      ? 'Remove asset — referenced by a mini-project'
      : 'Remove asset — still referenced in this version',
  );
  // R7: the question (InlineConfirm, takeFocus) puts focus on its Cancel, so
  // Escape reaches it (default-prevented, so an enclosing modal stays open), and
  // Cancel gives it back to the row's trash.
  const trashEls = $state<Record<number, HTMLButtonElement | undefined>>({});
  function askDelete(id: number) {
    if (disabled) return;
    confirmId = id;
  }
  async function cancelDelete() {
    const id = confirmId;
    confirmId = null;
    await tick();
    if (id !== null) trashEls[id]?.focus();
  }
  // An idle question closes when the sidebar turns disabled (a save or another
  // request froze the editor); a busy one stays until its DELETE settles (R54).
  $effect(() => {
    if (!disabled || confirmId === null || deletingIds.has(confirmId)) return;
    const id = confirmId;
    const idx = untrack(() => shown.rows.findIndex((a) => a.id === id));
    // This row's question: another row's busy one may be on screen too (P60).
    const inside = asideEl?.querySelector(`[data-testid="asset-row-${id}"] .inline-confirm`)?.contains(document.activeElement) ?? false;
    confirmId = null;
    if (inside) void refocusAfterDelete(id, idx);
  });
  // A row that leaves the screen (search, cap) closes its idle question; runs before the DOM drops the row.
  $effect.pre(() => {
    const id = confirmId;
    if (id === null || deletingIds.has(id) || shown.rows.some((a) => a.id === id)) return;
    const row = asideEl?.querySelector(`[data-testid="asset-row-${id}"]`);
    const inside = row?.querySelector('.inline-confirm')?.contains(document.activeElement) ?? false;
    const idx = row?.parentElement ? Array.from(row.parentElement.children).indexOf(row) : -1;
    confirmId = null;
    if (inside) void refocusAfterDelete(id, idx);
  });
  // Escape clears a non-empty search and keeps the modal open.
  function onSearchKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || query === '') return;
    e.preventDefault();
    query = '';
  }
  // Call 7: while a row asks, Escape anywhere on it cancels (a busy question just holds), and the modal stays open.
  function onRowKeydown(e: KeyboardEvent, id: number) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (confirmId !== id && !deletingIds.has(id)) return;
    e.preventDefault();
    if (!deletingIds.has(id)) void cancelDelete();
  }
  function questionHasFocus(): boolean {
    return confirmId !== null
      && (asideEl?.querySelector(`[data-testid="asset-row-${confirmId}"] .inline-confirm`)?.contains(document.activeElement) ?? false);
  }
  // A reload without the asked-about row (another tab deleted it) closes its
  // idle question without acting. Read while the row is still on screen: if
  // focus is in the question, the caller moves it on (§Focus, never <body>).
  function idleQuestionGone(list: AssetItem[]): { id: number; idx: number } | null {
    const id = confirmId;
    if (id === null || deletingIds.has(id) || list.some((a) => a.id === id)) return null;
    const idx = shown.rows.findIndex((a) => a.id === id);
    const hadFocus = questionHasFocus();
    confirmId = null;
    return hadFocus ? { id, idx } : null;
  }
  async function confirmDelete(id: number) {
    if (disabled) return;
    if (deletingIds.has(id)) return;
    deletingIds.add(id);
    deleteErrorMsg = null;
    let ok = false;
    try {
      await assetContext.remove(id);
      ok = true;
    } catch (e) {
      deleteErrorMsg = failureText(e, 'Delete failed');
      onRefused?.(e);
    } finally {
      // Focus in this row (its question or insert button) is lost when the question or the row goes.
      const row = asideEl?.querySelector(`[data-testid="asset-row-${id}"]`);
      const closing = confirmId === id;
      const repair = closing || !!row?.contains(document.activeElement); // Safari leaves a clicked Delete unfocused
      const idx = row?.parentElement ? Array.from(row.parentElement.children).indexOf(row) : -1;
      if (closing) confirmId = null;
      deletingIds.delete(id);
      // The reload keeps the list on screen: a deleted row leaves at once, so
      // it cannot be clicked meanwhile; focus moves on now, and again only if
      // the reload took its target away.
      if (ok) setAssets(assets.filter((a) => a.id !== id));
      const reload = fetchAssets();
      if (repair) await refocusAfterDelete(id, idx);
      await reload;
      if (repair) await refocusAfterDelete(id, idx);
    }
  }
  // R7, the Delete path: the question is gone (and the list re-rendered), so
  // focus would fall to <body>. Land on this row's trash (failed delete), else
  // the trash now at its position, the one before it, the drop zone, else the
  // modal panel. Only while focus is lost (on <body> or the panel): never moves focus someone put elsewhere.
  async function refocusAfterDelete(id: number, idx: number) {
    await tick();
    const active = document.activeElement;
    if (active && active !== document.body && active !== asideEl?.closest('section.modal-panel')) return;
    const near: (HTMLElement | null | undefined)[] = [
      trashEls[id], trashEls[shown.rows[idx]?.id ?? -1], trashEls[shown.rows[idx - 1]?.id ?? -1], dropZoneEl,
    ];
    const target = near.find(usable) ?? asideEl?.closest<HTMLElement>('section.modal-panel');
    target?.focus();
  }
  // Which row button holds focus, read before a reload re-renders the list.
  function focusInRows(): { idx: number; trash: boolean } | null {
    const active = document.activeElement;
    const row = active?.closest('ul.list > li.row');
    if (!row || !asideEl?.contains(row)) return null;
    const idle = confirmId !== null && !deletingIds.has(confirmId) && row.getAttribute('data-testid') === `asset-row-${confirmId}`;
    if (idle && active!.closest('.inline-confirm')) return null; // the $effect.pre owns this row's idle question
    return { idx: Array.from(row.parentElement!.children).indexOf(row), trash: !active!.closest('button.row-click') };
  }
  // A reload that dropped the focused row (cap, cleared search): the same button on the row now there, else nearby.
  async function keepRowFocus(held: { idx: number; trash: boolean }) {
    await tick();
    const rows = asideEl?.querySelectorAll<HTMLElement>('ul.list > li.row') ?? [];
    const at = (i: number, trash: boolean) =>
      rows[i]?.querySelector<HTMLElement>(trash ? '[data-testid="delete-trash"] button' : 'button.row-click');
    const i = Math.min(held.idx, rows.length - 1);
    await repairFocus(at(i, held.trash), at(i, !held.trash), at(i - 1, held.trash), dropZoneEl, asideEl?.closest('section.modal-panel'));
  }
  // A focus target counts only if it is connected, enabled (natively and by
  // aria) and not inert (Polish 1 §Focus).
  function usable(el: HTMLElement | null | undefined): el is HTMLElement {
    return !!el && el.isConnected && !(el as HTMLButtonElement).disabled
      && el.getAttribute('aria-disabled') !== 'true' && !el.closest('[inert]');
  }

  function pickFile() { if (disabled || uploading) return; fileInputEl?.click(); }

  // Stop-on-any-invalid pre-pass: validate ALL files BEFORE invoking onUploadFile.
  // If any file fails, write a single uploadError summarizing them and call
  // nothing. Rationale: uploadOne clears uploadError at its start, so per-file
  // validation messages would get wiped by the next file's upload start.
  async function handleDrop(files: File[]) {
    if (disabled || uploading) return;
    const refused = assetDropRefusal(files);
    if (refused !== null) { uploadError = { detail: refused }; return; }
    for (let i = 0; i < files.length; i++) {
      const result = await onUploadFile(files[i], { current: i + 1, total: files.length });
      if (result === null) break;
      await fetchAssets();
    }
  }

  function handleDropZone(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    void handleDrop(files);
  }

  function handleAsideRootDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    void handleDrop(files);
  }

  function handleDragOver(e: DragEvent) { e.preventDefault(); e.stopPropagation(); }

  function handleFileInput(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;
    void handleDrop(files);
  }

  function extChip(a: AssetItem): string {
    const dot = a.filename.lastIndexOf('.');
    return dot === -1 ? '?' : a.filename.slice(dot + 1).toUpperCase();
  }
  function isImage(mime: string) {
    return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif';
  }
  function displayName(filename: string): string {
    const MAX = 24;
    if (filename.length <= MAX) return filename;
    const dot = filename.lastIndexOf('.');
    if (dot <= 0) return filename.slice(0, MAX - 3) + '...';
    const ext = filename.slice(dot);
    const stem = filename.slice(0, dot);
    const reserve = 3 + 1 + ext.length;
    if (reserve >= MAX) return filename.slice(0, MAX - 3) + '...';
    const prefixLen = MAX - reserve;
    return stem.slice(0, prefixLen) + '...' + stem.slice(-1) + ext;
  }
</script>

<aside
  bind:this={asideEl}
  class="asset-sidebar"
  data-testid="asset-sidebar"
  ondragover={handleDragOver}
  ondrop={handleAsideRootDrop}
>
  <h3>{assetContext.kind === 'run' ? 'Run assets — shared across all MPs in this run' : 'Course assets'}</h3>

  {#if assets.length > 0}
    <input
      type="text"
      class="search"
      data-testid="asset-search"
      placeholder="Find an asset"
      aria-label="Find an asset"
      autocomplete="off"
      spellcheck="false"
      bind:this={searchEl}
      bind:value={query}
      onkeydown={onSearchKeydown}
    />
  {/if}

  {#if !cursorReady}
    <p class="hint" data-testid="cursor-banner">
      Click in the editor to position the cursor, or new assets will be appended to the end.
    </p>
  {/if}

  {#if uploadError}
    <div class="error" data-testid="upload-error">
      <span class="msg">
        {#if uploadError.stoppedAt}
          Upload stopped at file {uploadError.stoppedAt.n} of {uploadError.stoppedAt.m}: {uploadError.detail}
        {:else}
          {uploadError.detail}
        {/if}
      </span>
      <span data-testid="upload-error-dismiss">
        <IconButton glyph="close" size="sm" borderless title="Dismiss error" onclick={() => (uploadError = null)} />
      </span>
    </div>
  {/if}

  {#if uploadProgress}
    <div class="progress" data-testid="upload-progress">
      {#if uploadProgress.total > 1}
        Uploading file {uploadProgress.current} of {uploadProgress.total}: {uploadProgress.filename}…
      {:else}
        Uploading {uploadProgress.filename}…
      {/if}
    </div>
  {/if}

  {#if deleteErrorMsg}
    <div class="error" data-testid="delete-error">
      <span class="msg">{deleteErrorMsg}</span>
      <IconButton glyph="close" size="sm" borderless title="Dismiss error" onclick={() => (deleteErrorMsg = null)} />
    </div>
  {/if}

  <!-- "Loading…" only on the first load: a reload keeps the list, so an open
       question stays put and never takes focus back (R57). -->
  {#if loading && assets.length === 0}
    <p class="muted" data-testid="loading-indicator">Loading…</p>
  {:else if listError}
    <p class="error-inline">{listError}</p>
  {:else if assets.length === 0}
    <p class="muted">No assets yet. Drop a file in the zone below or click it to pick.</p>
  {:else}
    <div class="rows" class:full={assets.length > ASSET_CAP}>
      {#if shown.rows.length > 0}
        <ul class="list">
          {#each shown.rows as a (a.id)}
            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <li class="row" data-testid={`asset-row-${a.id}`} onkeydown={(e) => onRowKeydown(e, a.id)}>
              <button
                type="button"
                class="row-click"
                aria-label={`Insert ${a.filename}, ${formatFileSize(a.file_size)}`}
                disabled={disabled}
                onclick={() => onInsert(formatRef(a.filename, a.mime_type))}
              >
                <span class="thumb">
                  {#if isImage(a.mime_type)}
                    <img loading="lazy" src={assetContext.imgSrc(a)} alt="" />
                  {:else}
                    <span class="chip mono">{extChip(a)}</span>
                  {/if}
                </span>
                <span class="meta">
                  <span class="name" title={a.filename}>{displayName(a.filename)}</span>
                  <span class="size mono">{formatFileSize(a.file_size)}</span>
                </span>
              </button>
              {#if a.is_referenced}
                <span
                  class="used"
                  data-testid="used-badge"
                  title="Remove this reference from content and save to enable delete."
                >used</span>
              {/if}
              {#if confirmId === a.id || deletingIds.has(a.id)}
                <!-- The row's own click (insert) must not run under the question. -->
                <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                <span onclick={(e) => e.stopPropagation()}>
                  <!-- A busy question that remounts (after a failed reload) leaves focus where it is. -->
                  <InlineConfirm takeFocus={!deletingIds.has(a.id)} label="Delete {a.filename}?" confirmLabel="Delete"
                                 busy={deletingIds.has(a.id)}
                                 onConfirm={() => void confirmDelete(a.id)} onCancel={() => void cancelDelete()} />
                </span>
              {:else}
                <span data-testid="delete-trash">
                  <IconButton
                    glyph="trash"
                    size="sm"
                    danger
                    title={a.is_referenced ? inUseReason : 'Remove asset'}
                    aria-label={a.is_referenced ? `${inUseReason}: ${a.filename}` : `Delete ${a.filename}`}
                    disabled={disabled || a.is_referenced}
                    bind:element={trashEls[a.id]}
                    onclick={() => void askDelete(a.id)}
                  />
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      <!-- One live region, always present, so a screen reader hears its change. -->
      <p class="muted" role="status" data-testid="asset-no-match">{shown.rows.length === 0 ? 'No assets match' : ''}</p>
    </div>
    {#if shown.more > 0}
      <p class="muted" data-testid="asset-more">{shown.more} more, type to find them</p>
    {:else if assets.length > ASSET_CAP}
      <!-- The line's room while searching, so the panel does not shift. -->
      <p class="muted" aria-hidden="true" data-testid="asset-more-room">&nbsp;</p>
    {/if}
  {/if}

  <div
    bind:this={dropZoneEl}
    class="drop-zone"
    data-testid="drop-zone"
    ondragover={handleDragOver}
    ondrop={handleDropZone}
    role="button"
    tabindex="0"
    onclick={pickFile}
    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFile(); } }}
    class:disabled={disabled || uploading}
    aria-disabled={disabled || uploading ? 'true' : undefined}
    title={uploading ? 'Wait for the upload to finish' : disabled ? 'Wait for the request to finish' : undefined}
  >
    Drop here or click to pick
  </div>
  <input
    type="file"
    hidden
    multiple
    data-testid="file-picker"
    bind:this={fileInputEl}
    disabled={disabled || uploading}
    onchange={handleFileInput}
  />
</aside>

<style>
  .asset-sidebar {
    flex: 0 0 260px;
    min-width: 0;
    padding: 12px;
    border-left: 1px solid var(--border);
    background: var(--surface-3);
    display: flex;
    flex-direction: column;
    gap: 8px; /* ref 1717 */
  }
  /* Stacked under 880px (MarkdownEditor): a full-width block, not a 260px-tall one. */
  @media (max-width: 880px) {
    .asset-sidebar { flex: 0 0 auto; border-left: 0; border-top: 1px solid var(--border); }
  }
  h3 { font-size: 12.5px; font-weight: 600; color: var(--text); /* ref 1718 */ }
  /* D11: the information-banner colour treatment at sidebar size (ref 1719 geometry). */
  .hint {
    margin: 0;
    padding: 8px 10px;
    background: var(--surface-2);
    border-left: 3px solid var(--primary);
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--text-3);
  }
  .error {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    padding: 8px 10px;
    background: var(--surface-2);
    border-left: 3px solid var(--danger);
    font-size: 11.5px;
    color: var(--danger); /* D11 treatment, error form */
  }
  .msg { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .progress {
    padding: 8px 10px;
    background: var(--surface-2);
    border-left: 3px solid var(--primary);
    font-size: 11.5px;
    color: var(--text-3); /* D11 treatment */
  }
  .muted { margin: 0; font-size: 12px; color: var(--muted); }
  .error-inline { margin: 0; font-size: 12px; color: var(--danger); }
  .search {
    height: 28px;
    padding: 0 8px;
    font-size: 12px;
    background: var(--surface);
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
    width: 100%;
  }
  .search::placeholder { color: var(--placeholder); }
  /* With more assets than shown, the list's full room: the panel keeps its height while searching. */
  .rows.full { min-height: 312px; }
  /* Six and a half rows (about 47.5px each): a cut row shows that more matches scroll. */
  .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; max-height: 312px; overflow-y: auto; }
  .row { display: flex; align-items: center; gap: 9px; padding: 6px 7px; border-radius: var(--radius); /* ref 1720 */ }
  .row:hover { background: var(--surface-2); }
  .row-click {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 9px; /* ref 1720 */
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .row-click:disabled { cursor: not-allowed; }
  .row-click:disabled .name { color: var(--faint); }
  .thumb {
    flex: 0 0 32px;
    width: 32px;
    height: 28px;
    border-radius: 4px; /* the 4px tile radius (ref 1721) */
    background: var(--border-soft); /* ref 1721 — no fill token; --border-soft is the same value */
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .chip { font-size: 9.5px; font-weight: 600; color: var(--muted); /* ref 1721 */ }
  .meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; /* ref 1722 */ }
  .name { font-size: 12.5px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; /* ref 1723 */ }
  .size { font-size: 10.5px; color: var(--muted); /* ref 1724 */ }
  .used {
    padding: 3px 8px;
    border-radius: 3px;
    background: var(--status-accepted-bg);
    color: var(--status-accepted-fg);
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap; /* ref 1726 */
  }
  .drop-zone {
    margin-top: 2px;
    padding: 11px 10px;
    border: 2px dashed var(--border-strong);
    border-radius: var(--radius);
    text-align: center;
    font-size: 12px;
    color: var(--muted);
    cursor: pointer; /* ref 1744 */
  }
  .drop-zone:hover { background: var(--surface-2); }
  .drop-zone.disabled { color: var(--faint); border-color: var(--border-faint); cursor: not-allowed; }
</style>
