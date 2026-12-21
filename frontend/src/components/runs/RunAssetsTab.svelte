<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type {
    BlockResponse,
    Course,
    MiniProjectResponse,
    RunAssetResponse,
  } from '../../lib/types';
  import { formatFileSize } from '../../lib/format';
  import { formatLocalWithTz } from '../../lib/datetime';
  import {
    uploadRunAsset,
    replaceRunAsset,
    deleteRunAsset,
  } from '../../lib/runAssets';
  import { overUploadLimit, overLimitSentence, tooLargeSentence } from '../../lib/uploadLimit.svelte';
  import { assetDropRefusal } from '../../lib/assetDrop';
  import { blockPositions } from '../../lib/blockNumbers';
  import { focusFirst } from '../../lib/focusFirst';
  import { pushToast } from '../../stores/toasts.svelte';
  import { failureText } from '../../lib/api';
  import { VERSION_OFF, isVersionOffError } from '../../lib/runReasons';
  import { repairFocus } from '../../lib/askInPlace.svelte';
  // "Delete N selected" and each row's ↻ and 🗑 wait while a bulk delete runs.
  import { WAIT_TITLE as BULK_WAIT } from '../../lib/runTabs';
  import Button from '../ui/Button.svelte';
  import DangerConfirm from '../ui/DangerConfirm.svelte';
  import FilterPills from '../ui/FilterPills.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';
  import SortMark from '../ui/SortMark.svelte';

  let {
    runId,
    assets,
    miniProjects,
    course,
    versionIsDisabled,
    onRefetchAssets,
    onRefetchMiniProjects,
    onEditMiniProject,
    onRefetchCourse,
    blocks = [],
    onVersionOff = () => false,
  }: {
    runId: number;
    assets: RunAssetResponse[];
    miniProjects: MiniProjectResponse[] | null;
    course: Course;
    versionIsDisabled: boolean;
    onRefetchAssets: () => Promise<void>;
    onRefetchMiniProjects: () => Promise<void>;
    onEditMiniProject: (mp: MiniProjectResponse) => void;
    onRefetchCourse: () => Promise<void>;
    blocks?: BlockResponse[];
    // True when the page still shows that run.
    onVersionOff?: (runId: number) => boolean;
  } = $props();

  type FilterPill = 'all' | 'orphan' | 'referenced';
  type SortField = 'filename' | 'size' | 'uploaded';
  type SortDir = 'ascending' | 'descending' | 'none';

  let activeFilter = $state<FilterPill>('all');
  let sortField = $state<SortField>('filename');
  let sortDir = $state<SortDir>('ascending');
  let openSubPanelAssetId = $state<number | null>(null);

  let uploadInputEl: HTMLInputElement | null = $state(null);
  let uploadProgress = $state<{ current: number; total: number } | null>(null);
  let dragOver = $state(false);

  // Single banner slot (spec line 138): newer banners replace older. All
  // upload + replace + (future) delete + bulk error paths write to this.
  let banner = $state<string | null>(null);

  // Shared confirm slot (spec line 150): mutual exclusion across replace,
  // delete, and bulk-delete confirms.
  type OpenConfirm =
    | { kind: 'replace'; assetId: number; file: File }
    | { kind: 'delete'; assetId: number; isReferenced: boolean }
    | { kind: 'bulk-delete'; orphanCount: number; referencedCount: number };
  let openConfirm = $state<OpenConfirm | null>(null);

  let rootEl = $state<HTMLElement>();
  let headingEl = $state<HTMLElement>();
  let uploadEl = $state<HTMLButtonElement>();
  let bulkBtnEl = $state<HTMLButtonElement>();
  const trashEls: Record<number, HTMLButtonElement | undefined> = $state({});
  const replaceEls: Record<number, HTMLButtonElement | undefined> = $state({});

  // The replace or single-delete confirm open on this row, if any.
  function confirmFor(assetId: number) {
    const c = openConfirm;
    return c && c.kind !== 'bulk-delete' && c.assetId === assetId ? c : null;
  }

  async function focusRow(els: Record<number, HTMLButtonElement | undefined>, assetId: number) {
    await tick();
    focusFirst([els[assetId], uploadEl, headingEl]);
  }

  // A refetch that removed or moved the focused row drops focus to <body> (§Focus).
  async function rescueFocus(first?: HTMLElement) {
    await tick();
    if (document.activeElement === document.body) focusFirst([first, uploadEl, headingEl]);
  }

  // Bulk selection (filter-aware). Filter changes clear it; single source of
  // truth for the action strip + bulk-delete loop.
  let selectedIds = $state<Set<number>>(new Set());
  // Bulk summary banner (informational; separate from the single `banner`
  // error slot so a partial-fail summary persists alongside any newer error).
  let summaryBanner = $state<string | null>(null);
  let bulkController = $state.raw<AbortController | null>(null);

  // 404 storm coalescer (spec L213): first 404 starts a 500ms timer;
  // subsequent 404s within the window are coalesced into ONE banner +
  // ONE refetch on flush.
  let storm404Timer: ReturnType<typeof setTimeout> | null = null;
  let storm404Seen = 0;

  // Plain let (not $state): only read inside async callbacks + $effect cleanup,
  // never in reactive/template positions.
  let mounted = true;
  // Single-upload / single-replace design: each entry point creates its own
  // controller; the active one is tracked so $effect cleanup can abort.
  let activeUploadController: AbortController | null = null;
  let activeReplaceController: AbortController | null = null;

  // Unmount + runId-change cleanup. Svelte 5 footgun: cleanup runs on a tracked
  // dep change OR on unmount, but only if the dep is READ inside the effect.
  // Aborts every in-flight controller and clears UI state so navigating between
  // runs (tab stays mounted) doesn't leave stale confirms/banners visible.
  // Declared BEFORE the mounted-only effect so on unmount its cleanup fires
  // first: state clears run while `mounted` is still true, then `mounted` flips.
  $effect(() => {
    runId;
    return () => {
      activeUploadController?.abort();
      activeUploadController = null;
      activeReplaceController?.abort();
      activeReplaceController = null;
      bulkController?.abort();
      bulkController = null;
      if (storm404Timer != null) {
        clearTimeout(storm404Timer);
        storm404Timer = null;
        storm404Seen = 0;
      }
      openConfirm = null;
      banner = null;
      summaryBanner = null;
      uploadProgress = null;
      pendingReplaceAssetId = null;
      dragOver = false;
      selectedIds = new Set();
    };
  });

  // Filter change clears the selection (spec L179: "simplest invariant").
  // Only `activeFilter` is tracked; the openConfirm read is wrapped in
  // untrack() so opening a bulk-confirm doesn't re-fire this effect and
  // clobber its own state.
  $effect(() => {
    activeFilter;
    untrack(() => {
      selectedIds = new Set();
      if (openConfirm?.kind === 'bulk-delete') openConfirm = null;
      banner = null;
      summaryBanner = null;
    });
  });

  // Auto-dismiss banners after 30s so transient errors / summaries don't
  // linger forever when the user moves on. Each banner has its own effect
  // so setting one doesn't reset the other's timer.
  $effect(() => {
    if (!banner) return;
    const t = setTimeout(() => { if (mounted) banner = null; }, 30_000);
    return () => clearTimeout(t);
  });
  $effect(() => {
    if (!summaryBanner) return;
    const t = setTimeout(() => { if (mounted) summaryBanner = null; }, 30_000);
    return () => clearTimeout(t);
  });

  // Unmount-only cleanup: pins `mounted` to false so post-await state writes
  // are skipped. No tracked deps → only runs on component teardown.
  $effect(() => () => {
    mounted = false;
  });

  async function performUpload(files: File[]): Promise<void> {
    if (versionIsDisabled) return;
    const rid = runId;
    banner = null;
    // The editor's check (lib/assetDrop): one refused file stops them all.
    const refused = assetDropRefusal(files);
    if (refused !== null) { banner = refused; return; }
    uploadProgress = { current: 0, total: files.length };
    const controller = new AbortController();
    activeUploadController = controller;
    const bannerAtStart = banner;
    let anySuccess = false;
    try {
      for (let i = 0; i < files.length; i++) {
        // Gone, or now showing another run: the rest is not sent.
        if (!mounted || runId !== rid) return;
        // The version turned off meanwhile: the rest is not sent.
        if (versionIsDisabled) {
          banner = VERSION_OFF;
          if (anySuccess) await onRefetchAssets();
          return;
        }
        try {
          await uploadRunAsset(rid, files[i]!, controller.signal);
          if (!mounted || runId !== rid) return;
          anySuccess = true;
          if (activeUploadController === controller) uploadProgress = { current: i + 1, total: files.length };
        } catch (e: unknown) {
          const err = e as { name?: string; status?: number } | null;
          // Reported even if the tab is gone: the page turns read-only.
          const shown = isVersionOffError(e) && onVersionOff(rid);
          // Gone, but the page shows that run: its words go to a toast.
          if (!mounted && shown) pushToast(`Could not upload '${files[i]!.name}': ${failureText(e, '')}`, 'error');
          if (!mounted || runId !== rid) return;
          if (err?.name === 'AbortError') {
            if (anySuccess) await onRefetchAssets();
            return;
          }
          // The version is off: its banner stays, other advice cannot be followed now.
          if (versionIsDisabled && banner !== null && !isVersionOffError(e)) {
            if (anySuccess) await onRefetchAssets();
            return;
          }
          if (err?.status === 409) {
            banner = `An asset named '${files[i]!.name}' already exists. Use Replace on the existing row, or rename your file.`;
          } else if (err?.status === 413) {
            // D11a: the server's sentence (a file or the run's total over the
            // saved limit), or the proxy sentence for a 413 without one.
            banner = `Couldn't upload '${files[i]!.name}': ${tooLargeSentence(e)}`;
          } else {
            banner = failureText(e, `Failed to upload '${files[i]!.name}'.`);
          }
          if (anySuccess && mounted) await onRefetchAssets();
          return;
        }
      }
      if (!mounted || runId !== rid) return;
      await onRefetchAssets();
      if (mounted && banner === bannerAtStart) banner = null;
    } finally {
      // Only the upload that owns the bar clears it.
      if (activeUploadController === controller) {
        activeUploadController = null;
        if (mounted) uploadProgress = null;
      }
    }
  }

  function handleUploadPicker(): void {
    uploadInputEl?.click();
  }

  async function onUploadInputChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;
    await performUpload(files);
  }

  let replaceInputEl: HTMLInputElement | null = $state(null);
  let pendingReplaceAssetId = $state<number | null>(null);

  function fileExt(name: string): string {
    const idx = name.lastIndexOf('.');
    return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
  }

  function handleReplaceClick(assetId: number): void {
    if (versionIsDisabled || bulkController) return;
    pendingReplaceAssetId = assetId;
    banner = null;
    openConfirm = null;
    replaceInputEl?.click();
  }

  function onReplaceInputChange(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    const aid = pendingReplaceAssetId;
    pendingReplaceAssetId = null;
    if (!file || aid == null) return;
    const asset = assets.find((a) => a.id === aid);
    if (!asset) { banner = 'This asset is no longer in the list.'; return; }
    if (fileExt(file.name) !== fileExt(asset.filename)) {
      banner = `New file must have the same extension as the original (.${fileExt(asset.filename)}).`;
      return;
    }
    if (overUploadLimit(file.size)) {
      banner = overLimitSentence(file.name);
      return;
    }
    // One panel under a row (R14): the replace confirm closes "used by".
    if (openSubPanelAssetId === aid) openSubPanelAssetId = null;
    openConfirm = { kind: 'replace', assetId: aid, file };
  }

  function onReplaceCancel(assetId: number): void {
    pendingReplaceAssetId = null;
    openConfirm = null;
    void focusRow(replaceEls, assetId);
  }

  // The version turned off: open confirms close; focus lost with them goes to the heading.
  $effect.pre(() => {
    if (!versionIsDisabled) return;
    untrack(() => {
      const a = document.activeElement;
      const had = rootEl !== undefined && (a === document.body || rootEl.contains(a));
      openConfirm = null;
      pendingReplaceAssetId = null;
      dragOver = false;
      if (had) void repairFocus(headingEl);
    });
  });

  function toggleSelectAll(): void {
    if (versionIsDisabled) return;
    const visible = sortedAssets;
    if (visible.length === 0) return;
    const allSelected = visible.every((a) => selectedIds.has(a.id));
    selectedIds = allSelected ? new Set() : new Set(visible.map((a) => a.id));
  }

  function toggleRow(id: number): void {
    if (versionIsDisabled) return;
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedIds = next;
  }

  function openBulkConfirm(): void {
    if (versionIsDisabled || selectedIds.size === 0 || bulkController) return;
    let orphanCount = 0;
    let referencedCount = 0;
    for (const a of assets) {
      if (!selectedIds.has(a.id)) continue;
      if (a.is_referenced) referencedCount++;
      else orphanCount++;
    }
    banner = null;
    openConfirm = { kind: 'bulk-delete', orphanCount, referencedCount };
  }

  async function cancelBulk(): Promise<void> {
    if (openConfirm?.kind !== 'bulk-delete') return;
    openConfirm = null;
    await tick();
    bulkBtnEl?.focus();
  }

  // Storm coalescer (spec L213). Idempotent across single-delete + bulk-loop
  // 404s. First 404 schedules the 500ms timer; subsequent 404s in the window
  // increment the counter. On flush: one banner + one onRefetchAssets().
  function note404(): void {
    storm404Seen++;
    if (storm404Timer != null) return;
    storm404Timer = setTimeout(async () => {
      const seen = storm404Seen;
      storm404Timer = null;
      storm404Seen = 0;
      if (!mounted) return;
      // On a disabled version the banner holds the refusal: keep it.
      if (!(versionIsDisabled && banner)) {
        banner = seen > 1
          ? 'Some assets were deleted by another user.'
          : 'This asset was deleted by another user.';
      }
      await onRefetchAssets();
      await rescueFocus();
    }, 500);
  }

  async function performBulkDelete(): Promise<void> {
    if (openConfirm?.kind !== 'bulk-delete' || selectedIds.size === 0 || versionIsDisabled) return;
    const myRunId = runId;
    const ids = Array.from(selectedIds);
    const bannerAtStart = banner;
    openConfirm = null;
    // The confirm unmounts under the focus: wait on the strip button (focusFirst skips a waiting one).
    void tick().then(() => {
      bulkBtnEl?.focus();
      if (document.activeElement !== bulkBtnEl) focusFirst([uploadEl, headingEl]);
    });
    const controller = new AbortController();
    bulkController = controller;
    const failed: string[] = [];
    let done = 0;
    let had404 = false;
    // Set when the version refuses: the rest is not sent and stays selected.
    let stopped: string | null = null;
    let unsent: number[] = [];
    const total = ids.length;
    try {
      for (const aid of ids) {
        if (!mounted || runId !== myRunId) {
          controller.abort();
          if (mounted) await onRefetchAssets();
          return;
        }
        if (versionIsDisabled) { stopped = VERSION_OFF; unsent = ids.slice(ids.indexOf(aid)); break; }
        const asset = assets.find((x) => x.id === aid);
        if (!asset) { failed.push(`#${aid}`); continue; }
        try {
          await deleteRunAsset(myRunId, aid, {
            force: asset.is_referenced,
            signal: controller.signal,
          });
          done++;
        } catch (e: unknown) {
          const err = e as { name?: string; status?: number } | null;
          if (err?.name === 'AbortError') {
            if (mounted) await onRefetchAssets();
            return;
          }
          if (err?.status === 404) {
            note404();
            had404 = true;
            done++;
            continue;
          }
          if (isVersionOffError(e)) {
            stopped = failureText(e, 'Delete failed.');
            unsent = ids.slice(ids.indexOf(aid));
            onVersionOff(myRunId);
            break;
          }
          failed.push(asset.filename);
        }
      }
      if (!mounted) return;
      if (banner === bannerAtStart) banner = null;
      if (stopped) banner = stopped;
      // Spec L213: if any 404 fired note404(), the storm timer owns the assets
      // refetch — skip the bulk's own to avoid a duplicate. miniProjects is
      // never refetched by the storm coalescer, so it still runs when needed.
      const anyReferenced = ids.some((id) => assets.find((a) => a.id === id)?.is_referenced);
      if (had404) {
        if (anyReferenced) await onRefetchMiniProjects();
      } else if (anyReferenced) {
        await Promise.all([onRefetchAssets(), onRefetchMiniProjects()]);
      } else {
        await onRefetchAssets();
      }
      summaryBanner = failed.length === 0
        ? `Deleted ${done} of ${total}.`
        : `Deleted ${done} of ${total}. Failed: ${failed.join(', ')}.`;
      // A selection made during the run stays; focus moves only if it fell to <body>.
      selectedIds = new Set([...selectedIds].filter((id) => !ids.includes(id) || unsent.includes(id)));
      await repairFocus(uploadEl, headingEl);
    } finally {
      // Identity guard: only clear if no newer bulk has reassigned.
      if (bulkController === controller) bulkController = null;
    }
  }

  function handleDeleteClick(assetId: number, isReferenced: boolean): void {
    if (versionIsDisabled || bulkController) return;
    banner = null;
    // One panel under a row (R14): either delete confirm closes "used by".
    if (openSubPanelAssetId === assetId) openSubPanelAssetId = null;
    openConfirm = { kind: 'delete', assetId, isReferenced };
  }

  function cancelDelete(assetId: number): void {
    openConfirm = null;
    void focusRow(trashEls, assetId);
  }

  async function performDelete(): Promise<void> {
    if (openConfirm?.kind !== 'delete' || versionIsDisabled) return;
    const rid = runId;
    const { assetId, isReferenced } = openConfirm;
    const force = isReferenced;
    const idx = sortedAssets.findIndex((a) => a.id === assetId);
    // Clear the confirm slot BEFORE awaiting so the user can't double-submit
    // and a slow request can't clobber state set by newer interactions.
    openConfirm = null;
    void focusRow(trashEls, assetId);
    // Snapshot the banner: on success we only clear it if no newer banner
    // (e.g., from an in-flight upload validation) replaced ours during await.
    const bannerAtStart = banner;
    try {
      await deleteRunAsset(rid, assetId, { force });
    } catch (e: unknown) {
      const err = e as { name?: string; status?: number } | null;
      if (err?.name === 'AbortError') return;
      const off = isVersionOffError(e);
      // Reported even if the tab is gone: the page turns read-only.
      if (off) {
        // No toast once the tab shows another run, or the page is gone.
        if (onVersionOff(rid) && runId === rid) pushToast(failureText(e, 'Delete failed.'), 'error');
      }
      if (!mounted) return;
      if (off) {
        // The toast above says it.
      } else if (err?.status === 403) {
        // The page stays: a toast, and the course's rights again (Force delete greys out).
        pushToast(force ? 'You no longer have permission to force-delete.' : failureText(e, 'Delete failed.'), 'error');
        try { await onRefetchCourse(); } catch { /* the toast already said it */ }
      } else if (err?.status === 404) {
        // Route through the storm coalescer (spec L212/213) — banner +
        // refetch happen at the 500ms flush.
        note404();
      } else {
        banner = failureText(e, 'Delete failed.');
      }
      // Only if focus fell to <body>: the user may have moved on (or a bulk holds it).
      await repairFocus(trashEls[assetId], uploadEl, headingEl);
      return;
    }
    if (!mounted) return;
    if (banner === bannerAtStart) banner = null;
    if (force) {
      await Promise.all([onRefetchAssets(), onRefetchMiniProjects()]);
    } else {
      await onRefetchAssets();
    }
    // §Focus: the next row's Delete, the previous row's, + Upload, the h2; only from <body>.
    await tick();
    const next = sortedAssets[idx];
    const prev = idx > 0 ? sortedAssets[idx - 1] : undefined;
    await repairFocus(next && trashEls[next.id], prev && trashEls[prev.id], uploadEl, headingEl);
  }

  async function performReplace(): Promise<void> {
    if (openConfirm?.kind !== 'replace' || versionIsDisabled) return;
    const rid = runId;
    const { assetId, file } = openConfirm;
    const name = assets.find((a) => a.id === assetId)?.filename ?? file.name;
    // Clear the confirm slot BEFORE awaiting so the user can't double-submit
    // and a slow request can't clobber state set by newer interactions.
    openConfirm = null;
    void focusRow(replaceEls, assetId);
    // Snapshot the banner: on success we only clear it if no newer banner
    // (e.g., from an in-flight upload validation) replaced ours during await.
    const bannerAtStart = banner;
    const controller = new AbortController();
    activeReplaceController = controller;
    try {
      await replaceRunAsset(rid, assetId, file, controller.signal);
    } catch (e: unknown) {
      const err = e as { name?: string; status?: number } | null;
      const shown = isVersionOffError(e) && onVersionOff(rid);
      // Gone, but the page shows that run: its words go to a toast.
      if (!mounted && shown) pushToast(`Could not replace '${name}': ${failureText(e, '')}`, 'error');
      if (err?.name === 'AbortError' || !mounted || runId !== rid) return;
      if (err?.status === 404) {
        banner = 'This asset was deleted by another user.';
        await onRefetchAssets();
        if (!mounted || runId !== rid) return;
        await rescueFocus();
      } else if (err?.status === 422) {
        banner = 'New file must have the same extension as the original.';
      } else if (err?.status === 413) {
        banner = tooLargeSentence(e);
      } else {
        banner = failureText(e, 'Replace failed.');
      }
      return;
    } finally {
      if (activeReplaceController === controller) activeReplaceController = null;
    }
    if (!mounted || runId !== rid) return;
    if (banner === bannerAtStart) banner = null;
    await onRefetchAssets();
    if (!mounted || runId !== rid) return;
    // A new size or date can move the row under that sort, which blurs its ↻.
    await rescueFocus(replaceEls[assetId]);
  }

  // The server's usage, kept to the mini-projects this tab lists, in their order.
  function referencingMpIds(asset: RunAssetResponse): number[] {
    if (miniProjects == null) return [];
    const used = new Set(asset.referenced_by);
    return miniProjects.filter((mp) => used.has(mp.id)).map((mp) => mp.id);
  }

  // Used only by mini-projects this tab does not list (e.g. of an unpublished block): not an orphan (Task 18).
  function hiddenUse(asset: RunAssetResponse): boolean {
    return miniProjects != null && asset.is_referenced && referencingMpIds(asset).length === 0;
  }

  // D87: a reload can drop a chip to 0 uses, and a 0-uses chip is a label. Its
  // "used by" panel closes (so it does not reopen when uses come back), and
  // focus on the chip or in its panel goes to the row's ↻, else the heading.
  // .pre: this runs before the DOM update, while both are still there.
  $effect.pre(() => {
    const used = new Set(assets.filter((a) => referencingMpIds(a).length > 0).map((a) => a.id));
    untrack(() => {
      if (openSubPanelAssetId !== null && !used.has(openSubPanelAssetId)) openSubPanelAssetId = null;
      const a = document.activeElement;
      if (!(a instanceof HTMLElement)) return;
      const panel = a.closest('tr.sub-panel-row');
      const id = a.matches('button.uses-chip') ? Number(a.closest('tr')?.dataset.assetId)
        : panel ? Number(panel.id.replace('uses-', '')) : NaN;
      if (!Number.isNaN(id) && !used.has(id)) void repairFocus(replaceEls[id], headingEl);
      else if (panel && a.dataset.mpId) {
        // Only the focused entry goes: the panel's next Edit, else the chip.
        const asset = assets.find((x) => x.id === id);
        if (!asset || referencingMpIds(asset).includes(Number(a.dataset.mpId))) return;
        const edits = Array.from(panel.querySelectorAll<HTMLElement>('button[data-mp-id]'));
        const chip = panel.closest('tbody')?.querySelector(`tr[data-asset-id="${id}"] button.uses-chip`);
        void repairFocus(...edits.slice(edits.indexOf(a) + 1), chip, replaceEls[id], headingEl);
      }
    });
  });

  const counts = $derived.by(() => {
    let orphan = 0;
    let referenced = 0;
    for (const a of assets) {
      if (referencingMpIds(a).length === 0 && !hiddenUse(a)) orphan++;
      else referenced++;
    }
    return { all: assets.length, orphan, referenced };
  });

  const filteredAssets = $derived.by(() => {
    if (activeFilter === 'all') return assets;
    return assets.filter((a) => {
      const isOrphan = referencingMpIds(a).length === 0 && !hiddenUse(a);
      return activeFilter === 'orphan' ? isOrphan : !isOrphan;
    });
  });

  const sortedAssets = $derived.by(() => {
    const out = filteredAssets.slice();
    if (sortDir === 'none') return out;
    const dir = sortDir === 'ascending' ? 1 : -1;
    out.sort((a, b) => {
      const ka = sortKey(a, sortField);
      const kb = sortKey(b, sortField);
      if (ka < kb) return -1 * dir;
      if (ka > kb) return 1 * dir;
      return 0;
    });
    return out;
  });

  function sortKey(a: RunAssetResponse, field: SortField): string | number {
    if (field === 'filename') return a.filename;
    if (field === 'size') return a.file_size;
    return a.uploaded_at;
  }

  function cycleSort(field: SortField): void {
    if (sortField !== field) {
      sortField = field;
      sortDir = 'ascending';
      return;
    }
    if (sortDir === 'ascending') sortDir = 'descending';
    else if (sortDir === 'descending') sortDir = 'none';
    else sortDir = 'ascending';
  }

  function toggleSubPanel(assetId: number): void {
    const opening = openSubPanelAssetId !== assetId;
    openSubPanelAssetId = opening ? assetId : null;
    const c = confirmFor(assetId);
    // One panel under a row (R14): "used by" closes either delete confirm and
    // the replace confirm.
    if (opening && c?.kind === 'delete') openConfirm = null;
    if (opening && c?.kind === 'replace') { openConfirm = null; pendingReplaceAssetId = null; }
  }

  function mpById(id: number): MiniProjectResponse | undefined {
    if (miniProjects == null) return undefined;
    return miniProjects.find((m) => m.id === id);
  }

  // A disabled version opens the mini-project read-only.
  const mpVerb = $derived(versionIsDisabled ? 'View' : 'Edit');
  const positions = $derived(blockPositions(blocks));
  function mpLabel(mp: MiniProjectResponse): string {
    const n = positions.get(mp.block_id);
    const block = blocks.find((b) => b.id === mp.block_id);
    return n !== undefined && block ? `Block ${n} — ${block.title}` : mp.title;
  }

  function serveUrl(filename: string): string {
    return `/api/runs/${runId}/assets/${encodeURIComponent(filename)}`;
  }
</script>

{#snippet sortTh(field: SortField, label: string)}
  <th scope="col" aria-sort={sortField === field ? sortDir : 'none'}>
    <button type="button" class="sort-btn" onclick={() => cycleSort(field)}>{label}{#if sortField === field && sortDir !== 'none'}<SortMark dir={sortDir === 'ascending' ? 'asc' : 'desc'} />{/if}</button>
  </th>
{/snippet}

<section
  class="run-assets-tab"
  bind:this={rootEl}
  class:drag-over={dragOver}
  aria-label="Run assets"
  ondragover={(e) => {
    e.preventDefault();
    dragOver = !versionIsDisabled;
  }}
  ondragleave={() => (dragOver = false)}
  ondrop={async (e) => {
    e.preventDefault();
    dragOver = false;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) await performUpload(files);
  }}
>
  <div class="sec-head">
    <h2 tabindex="-1" bind:this={headingEl}>Assets <span class="sec-count">{assets.length}</span></h2>
    <div class="upload-area">
      <Button variant="primary" data-action="upload" disabled={versionIsDisabled}
              title={versionIsDisabled ? VERSION_OFF : undefined} bind:element={uploadEl}
              onclick={handleUploadPicker}><span aria-hidden="true">+</span> Upload</Button>
      <input
        type="file"
        multiple
        bind:this={uploadInputEl}
        onchange={onUploadInputChange}
        style="display:none"
        aria-hidden="true"
      />
      <input
        type="file"
        data-role="replace"
        bind:this={replaceInputEl}
        oncancel={() => { pendingReplaceAssetId = null; }}
        onchange={onReplaceInputChange}
        style="display:none"
        aria-hidden="true"
      />
    </div>
  </div>

  {#if banner}
    <div role="alert" class="banner banner-error">{banner}</div>
  {/if}
  {#if summaryBanner}
    <div role="status" class="banner banner-info">{summaryBanner}</div>
  {/if}

  <FilterPills
    label="Filter assets"
    value={activeFilter}
    onchange={(k) => (activeFilter = k as FilterPill)}
    options={[
      { key: 'all', label: 'All', count: counts.all },
      { key: 'orphan', label: 'Orphan', count: counts.orphan },
      { key: 'referenced', label: 'Referenced', count: counts.referenced },
    ]}
  />

  {#if selectedIds.size > 0}
    <div class="bulk-strip">
      <span class="bulk-n">{selectedIds.size} selected</span>
      {#if openConfirm?.kind === 'bulk-delete'}
        {@const bc = openConfirm}
        {@const total = bc.orphanCount + bc.referencedCount}
        {#if bc.referencedCount > 0}
          {#snippet bulkMessage()}
            Delete {total} selected ({bc.orphanCount} orphan, {bc.referencedCount} referenced)?
            This will break <code>![ref]</code> markdown in {bc.referencedCount} mini-project{bc.referencedCount === 1 ? '' : 's'}.
            This cannot be undone.
          {/snippet}
          <div class="bulk-panel">
            <DangerConfirm
              message={bulkMessage}
              disabledReason={course.is_main_admin ? undefined : 'Only the main admin can force-delete a referenced asset.'}
              onConfirm={performBulkDelete}
              onCancel={() => void cancelBulk()}
            />
          </div>
        {:else}
          <InlineConfirm takeFocus warning="Delete {total} selected ({bc.orphanCount} orphan, {bc.referencedCount} referenced)?"
                         confirmLabel="Delete" onConfirm={performBulkDelete} onCancel={() => void cancelBulk()} />
        {/if}
      {:else}
        <Button variant="danger" disabled={versionIsDisabled} aria-disabled={bulkController !== null}
                title={versionIsDisabled ? VERSION_OFF : bulkController ? BULK_WAIT : undefined}
                bind:element={bulkBtnEl} onclick={openBulkConfirm}>Delete {selectedIds.size} selected</Button>
      {/if}
    </div>
  {/if}
  {#if uploadProgress}
    <div role="status" aria-live="polite" class="upload-progress">
      Uploading {uploadProgress.current} of {uploadProgress.total}…
    </div>
  {/if}

  {#if assets.length === 0}
    <div class="empty-state">
      <p>No assets yet.{#if !versionIsDisabled} Drop files here or click + Upload.{/if}</p>
    </div>
  {:else if sortedAssets.length === 0}
    <div class="empty-state">
      <p>No {activeFilter} assets.</p>
    </div>
  {:else}
    <div class="table-scroll">
      <table class="assets-table">
        <thead>
          <tr>
            <th scope="col" class="col-check">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={sortedAssets.length > 0 && sortedAssets.every((a) => selectedIds.has(a.id))}
                disabled={versionIsDisabled}
                onclick={toggleSelectAll}
              />
            </th>
            {@render sortTh('filename', 'Filename')}
            {@render sortTh('size', 'Size')}
            {@render sortTh('uploaded', 'Uploaded')}
            <th scope="col">Uploaded by</th>
            <th scope="col">Uses</th>
            <th scope="col"><span class="vh">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#each sortedAssets as a (a.id)}
            {@const refIds = referencingMpIds(a)}
            {@const subOpen = openSubPanelAssetId === a.id && miniProjects != null}
            {@const rc = confirmFor(a.id)}
            <tr data-asset-id={a.id}>
              <td class="col-check">
                <input
                  type="checkbox"
                  aria-label="Select {a.filename}"
                  checked={selectedIds.has(a.id)}
                  disabled={versionIsDisabled}
                  onclick={() => toggleRow(a.id)}
                />
              </td>
              <td class="a-name">
                <a class="text-action" href={serveUrl(a.filename)} target="_blank" rel="noopener noreferrer">{a.filename}</a>
              </td>
              <td class="num">{formatFileSize(a.file_size)}</td>
              <td class="num">{formatLocalWithTz(a.uploaded_at)}</td>
              <td class="num a-by">{a.uploaded_by_email ?? '—'}</td>
              <td>
                {#if miniProjects == null}
                  —
                {:else if refIds.length === 0}
                  <!-- D87: nothing to list, so a label, not a button. -->
                  <span class="uses-chip uses-off">{hiddenUse(a) ? 'Used, not listed here' : '0 uses'}</span>
                {:else}
                  <button
                    type="button"
                    class="uses-chip uses-on"
                    aria-expanded={subOpen}
                    aria-controls="uses-{a.id}"
                    onclick={() => toggleSubPanel(a.id)}
                    onkeydown={(e) => {
                      if (e.key === 'Escape' && subOpen) openSubPanelAssetId = null;
                    }}
                  >{refIds.length} use{refIds.length === 1 ? '' : 's'}</button>
                {/if}
              </td>
              <td class="actions-cell">
                <span class="row-icons">
                  <IconButton glyph="refresh" size="sm" aria-label="Replace {a.filename}"
                              title={versionIsDisabled ? VERSION_OFF : bulkController ? BULK_WAIT : 'Replace'}
                              disabled={versionIsDisabled} aria-disabled={bulkController !== null}
                              data-action="replace" bind:element={replaceEls[a.id]}
                              onclick={() => handleReplaceClick(a.id)} />
                  <IconButton glyph="trash" size="sm" danger aria-label="Delete {a.filename}"
                              title={versionIsDisabled ? VERSION_OFF : bulkController ? BULK_WAIT : 'Delete'}
                              disabled={versionIsDisabled} aria-disabled={bulkController !== null}
                              data-action="delete-asset" bind:element={trashEls[a.id]}
                              onclick={() => handleDeleteClick(a.id, a.is_referenced)} />
                </span>
              </td>
            </tr>
            {#if rc?.kind === 'delete' && !rc.isReferenced}
              <!-- A one-line full-width row under its row, like the replace confirm
                   and the danger panel (Safari pass). -->
              <tr class="delete-row">
                <td colspan="7">
                  <InlineConfirm row align="end" takeFocus warning={`Delete "${a.filename}"?`} confirmLabel="Delete" onConfirm={performDelete} onCancel={() => cancelDelete(a.id)} />
                </td>
              </tr>
            {/if}
            {#if rc?.kind === 'replace'}
              <tr class="replace-row">
                <td colspan="7">
                  <!-- A full-width row under its row (browser pass): in the 1%-wide
                       actions cell the text squeezed to a narrow column. -->
                  {#snippet replaceMessage()}
                    Replace <code>{a.filename}</code> (new size: {formatFileSize(rc.file.size)})?
                    The current content will be overwritten and cannot be recovered.
                    {#if refIds.length > 0}
                      {refIds.length} mini-project{refIds.length === 1 ? '' : 's'} that reference this file will continue to point at the new content.
                    {:else if hiddenUse(a)}
                      Mini-projects that reference this file will continue to point at the new content.
                    {/if}
                  {/snippet}
                  <InlineConfirm takeFocus layout="column" label="Replace {a.filename}?" message={replaceMessage}
                                 confirmLabel="Replace" onConfirm={performReplace} onCancel={() => onReplaceCancel(a.id)} />
                </td>
              </tr>
            {/if}
            {#if rc?.kind === 'delete' && rc.isReferenced}
              {#snippet rowMessage()}
                {#if miniProjects == null || refIds.length === 0}
                  This asset is referenced by other mini-projects.
                {:else}
                  This asset is referenced by {refIds.length} mini-project{refIds.length === 1 ? '' : 's'}.
                {/if}
                Deleting it will leave their <code>![ref]</code> markdown broken. This cannot be undone.
              {/snippet}
              <tr class="danger-row">
                <td colspan="7">
                  <DangerConfirm
                    message={rowMessage}
                    disabledReason={course.is_main_admin ? undefined : 'Only the main admin can force-delete a referenced asset.'}
                    onConfirm={performDelete}
                    onCancel={() => cancelDelete(a.id)}
                  />
                </td>
              </tr>
            {:else if subOpen}
              <tr id="uses-{a.id}" class="sub-panel-row">
                <td colspan="7">
                  <div class="sub-panel">
                    <p class="sp-head"><code>{a.filename}</code> — used by</p>
                    <ul>
                      {#each refIds as mpId (mpId)}
                        {@const mp = mpById(mpId)}
                        {#if mp}
                          <li>
                            <span class="sp-mp">{mpLabel(mp)}</span>
                            <button
                              type="button"
                              class="linklike text-action"
                              data-mp-id={mpId}
                              onclick={() => {
                                openSubPanelAssetId = null;
                                onEditMiniProject(mp);
                              }}
                            >{mpVerb}</button>
                          </li>
                        {/if}
                      {/each}
                    </ul>
                  </div>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

<style>
  .run-assets-tab { display: flex; flex-direction: column; gap: 10px; }
  .run-assets-tab.drag-over .table-scroll,
  .run-assets-tab.drag-over .empty-state { outline: 2px dashed var(--primary); outline-offset: 2px; }

  .banner { margin: 0; padding: 8px 12px; border-left: 3px solid; border-radius: var(--radius); font-size: 13px; }
  .banner-error { background: var(--danger-panel-bg); border-left-color: var(--danger); color: var(--danger-panel-fg); }
  .banner-info { background: var(--surface-2); border-left-color: var(--primary); color: var(--text-2); }

  .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .sec-head h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .sec-head h2:focus { outline: none; }
  .sec-count { font-family: var(--font-mono); font-size: 12px; font-weight: 400; color: var(--muted); }
  .upload-area { display: flex; align-items: center; gap: 8px; }
  .upload-progress { font-family: var(--font-mono); font-size: 12px; color: var(--muted); }

  .bulk-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 8px 12px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .bulk-n { font-family: var(--font-mono); font-size: 12.5px; color: var(--text-2); }
  .bulk-panel { flex: 1 1 100%; }

  .empty-state {
    padding: 24px 12px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius);
    text-align: center;
    font-size: 13px;
    color: var(--muted);
  }
  .empty-state p { margin: 0; }

  /* Polish 3 (table corners): the outer border and radius sit on a scroll wrapper,
     as on Progress and Submissions. It clips the grey header corners, which a
     table's own radius does not, and scrolls a table wider than its container. */
  /* Positioned, so the hidden .vh spans stay inside its clip. */
  .table-scroll { position: relative; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
  .assets-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
  .assets-table th {
    padding: 8px 10px;
    text-align: left;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
  }
  .assets-table td { padding: 6px 10px; border-top: 1px solid var(--border-soft); color: var(--text); vertical-align: middle; }
  /* Separate borders: the header's line draws once, not again as the first row's top. */
  .assets-table tbody tr:first-child td { border-top: 0; }
  .col-check { width: 1%; }
  .sort-btn { display: inline-flex; align-items: center; gap: 4px; padding: 0; background: none; border: 0; font: inherit; color: inherit; cursor: pointer; }
  /* A long name and a long email share the row; the name keeps 12rem, the email 11rem. */
  .a-name { min-width: 12rem; overflow-wrap: anywhere; }
  .a-name a { color: var(--primary); }
  .num { font-family: var(--font-mono); font-size: 12px; color: var(--text-2); white-space: nowrap; }
  .num.a-by { min-width: 11rem; white-space: normal; overflow-wrap: anywhere; }

  .uses-chip { padding: 1px 8px; border: 0; border-radius: var(--radius-pill); font-family: var(--font-mono); font-size: 11.5px; white-space: nowrap; cursor: pointer; }
  .uses-on { background: var(--status-accepted-bg); color: var(--status-accepted-fg); }
  .uses-off { display: inline-block; background: var(--status-not-submitted-bg); color: var(--status-not-submitted-fg); cursor: default; }
  .uses-chip[aria-expanded='true'] { box-shadow: 0 0 0 1px var(--border-strong); }

  .actions-cell { width: 1%; white-space: nowrap; text-align: right; }
  .row-icons { display: inline-flex; gap: 4px; }
  .sp-head code { font-family: var(--font-mono); }

  .danger-row td, .sub-panel-row td, .replace-row td, .delete-row td { padding: 4px 10px 10px; border-top: 0; }
  .sub-panel { padding: 8px 12px; background: var(--surface-2); border-radius: var(--radius); }
  .sp-head { margin: 0 0 6px; font-size: 12px; color: var(--muted); }
  .sub-panel ul { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
  .sub-panel li { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .linklike { background: none; border: 0; padding: 0; font: inherit; color: var(--primary); cursor: pointer; }
  .vh { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
</style>
