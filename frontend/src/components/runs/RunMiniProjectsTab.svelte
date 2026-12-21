<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { ApiError, failureText } from '../../lib/api';
  import { deadlinesHeader, formatLocalWithTz, formatShortDeadline } from '../../lib/datetime';
  import { deleteMiniProject } from '../../lib/miniProjects';
  import { blockPositions } from '../../lib/blockNumbers';
  import { focusFirst } from '../../lib/focusFirst';
  import { focusIsFree, repairFocus } from '../../lib/askInPlace.svelte';
  import { VERSION_OFF, isVersionOffError } from '../../lib/runReasons';
  import { routeClick } from '../../lib/routeClick';
  import { WAIT_TITLE as WAIT } from '../../lib/runTabs';
  import { pushToast } from '../../stores/toasts.svelte';
  import MiniProjectModal from './MiniProjectModal.svelte';
  import Button from '../ui/Button.svelte';
  import DangerConfirm from '../ui/DangerConfirm.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';
  import type { Course, MiniProjectResponse, BlockResponse } from '../../lib/types';

  let {
    runId,
    runIsPublished,
    runGroupsEnabled,
    runEndDate,
    versionIsDisabled,
    pinnedAvailable,
    blocks,
    miniProjects,
    onRefetchMiniProjects,
    onRefetchAssets,
    onNavigateToTab,
    pendingEditTarget,
    onPendingEditConsumed,
    course,
    onVersionOff = () => false,
  }: {
    runId: number;
    runIsPublished: boolean;
    runGroupsEnabled: boolean;
    runEndDate: string | null;
    versionIsDisabled: boolean;
    pinnedAvailable: boolean;
    blocks: BlockResponse[];
    miniProjects: MiniProjectResponse[];
    onRefetchMiniProjects: () => Promise<void>;
    onRefetchAssets: () => Promise<void>;
    onNavigateToTab: (tab: 'overview' | 'teachers' | 'groups' | 'roster' | 'assets') => void;
    pendingEditTarget?: MiniProjectResponse | null;
    onPendingEditConsumed?: () => void;
    course: Course;
    onVersionOff?: (runId: number) => boolean;
  } = $props();

  async function refetchAll(): Promise<void> {
    await Promise.all([
      onRefetchMiniProjects(),
      onRefetchAssets(),
    ]);
  }

  type Status = 'draft' | 'published' | 'locked';
  type Row = { mp: MiniProjectResponse; n: number; label: string; aria: string };

  const usedBlockIds = $derived(new Set(miniProjects.map((mp) => mp.block_id)));
  const availableBlocks = $derived(blocks.filter((b) => !usedBlockIds.has(b.id)));
  // R13: "Block {n}" is the block's position in the pinned version. A
  // mini-project whose block is not in the list is not shown (as before).
  const rows = $derived.by((): Row[] => {
    const pos = blockPositions(blocks);
    const out: Row[] = [];
    for (const mp of miniProjects) {
      const block = blocks.find((b) => b.id === mp.block_id);
      const n = pos.get(mp.block_id);
      if (block && n !== undefined) {
        out.push({ mp, n, label: `Block ${n} — ${block.title}`, aria: `mini-project for Block ${n}` });
      }
    }
    return out.sort((a, b) => a.n - b.n);
  });

  function rowStatus(mp: MiniProjectResponse): Status {
    if (mp.first_submitted_at) return 'locked';
    if (mp.is_published) return 'published';
    return 'draft';
  }

  function deadlineParts(mp: MiniProjectResponse): { kind: string; iso: string }[] {
    const parts: { kind: string; iso: string }[] = [];
    if (mp.soft_deadline) parts.push({ kind: 'soft', iso: mp.soft_deadline });
    if (mp.hard_deadline) parts.push({ kind: 'hard', iso: mp.hard_deadline });
    if (mp.resubmission_deadline) parts.push({ kind: 'resub', iso: mp.resubmission_deadline });
    return parts;
  }

  // R12: one zone in the header when every shown deadline shares it.
  const dlHeader = $derived(deadlinesHeader(rows.flatMap((r) => deadlineParts(r.mp).map((p) => p.iso))));

  // A disabled version opens every row read-only, so it blocks nothing here.
  function editReason(mp: MiniProjectResponse): string | undefined {
    if (versionIsDisabled) return undefined;
    if (rowStatus(mp) === 'locked') return 'Has submissions — editing is off';
    return undefined;
  }
  const verb = $derived(versionIsDisabled ? 'View' : 'Edit');
  const editorHref = $derived(`/courses/${encodeURIComponent(course.slug)}/edit`);

  let modalMode = $state<'create' | 'edit' | null>(null);
  let editTarget = $state<MiniProjectResponse | null>(null);
  let deleteConfirmId = $state<number | null>(null);
  let forceBusy = $state(false);
  // A plain delete in flight: its confirm shows busy and the other 🗑 wait.
  let deleteBusy = $state(false);
  // The row a delete runs on: its ✎ waits too.
  const deletingMpId = $derived(deleteBusy || forceBusy ? deleteConfirmId : null);
  let deleteError = $state<string | null>(null);

  let headingEl = $state<HTMLElement>();
  let rootEl = $state<HTMLElement>();
  let newEl = $state<HTMLButtonElement>();
  const trashEls: Record<number, HTMLButtonElement | undefined> = $state({});
  const pencilEls: Record<number, HTMLButtonElement | undefined> = $state({});
  let createdId: number | null = null;

  // §Focus › After Create: "+" may now be disabled, so focus the new row's
  // pencil, or else the h2. Wait a tick so FocusTrap's restore has run.
  async function closeModal() {
    modalMode = null;
    editTarget = null;
    const id = createdId;
    createdId = null;
    // The opener may now be disabled (a frozen create): fall back to the heading.
    if (id === null) {
      void repairFocus(headingEl);
      return;
    }
    await tick();
    focusFirst([pencilEls[id], headingEl]);
  }

  // Parent (RunDetailPage) hands us a MP to open in edit mode when the
  // Assets tab's [Edit] action navigates here. P17: open the tab's own row
  // (fresh from miniProjects), not the parent's copy. A locked row opens
  // nothing and toasts the reason its pencil shows; a disabled version opens it read-only.
  // A row that is gone (refetch dropped it) opens nothing. In every case
  // onPendingEditConsumed fires so the parent clears the reference; the
  // early-return on null prevents re-entry once it has. Only the target is
  // tracked: pushToast writes the toast list (a read-then-write of its length),
  // so running the body tracked would re-run the effect without end.
  $effect(() => {
    const target = pendingEditTarget;
    if (!target) return;
    untrack(() => {
      const row = miniProjects.find((mp) => mp.id === target.id);
      if (row) {
        const reason = editReason(row);
        if (reason) {
          pushToast(reason, 'info');
        } else {
          editTarget = row;
          modalMode = 'edit';
        }
      }
      onPendingEditConsumed?.();
    });
  });

  const newDisabled = $derived(
    !runGroupsEnabled || versionIsDisabled || availableBlocks.length === 0,
  );
  // A published run without groups: only the main admin can change that, so the tip sends anyone else to them.
  const newDisabledTitle = $derived.by(() => {
    if (versionIsDisabled) return VERSION_OFF;
    if (!runGroupsEnabled) {
      return (!runIsPublished || course.is_main_admin)
        ? 'Mini-projects require groups. Enable groups on Overview.'
        : 'Mini-projects require groups. Ask the main admin to unpublish the run and enable groups.';
    }
    if (availableBlocks.length === 0)
      return 'All blocks in this course version already have a mini-project.';
    return '';
  });

  // Only while focus is free (the user may have moved on); a disabled trash falls back to the heading.
  async function focusTrash(mpId: number) {
    await tick();
    if (focusIsFree()) focusFirst([trashEls[mpId], headingEl]);
  }

  // §Focus after a removal: the next row's trash, the previous row's, +, the h2.
  // A failed refetch leaves the removed row listed: skip it.
  async function focusAfterRemoval(idx: number, removedId: number) {
    await tick();
    if (!focusIsFree()) return;
    const rest = rows.filter((r) => r.mp.id !== removedId);
    const next = rest[idx];
    const prev = idx > 0 ? rest[idx - 1] : undefined;
    focusFirst([next && trashEls[next.mp.id], prev && trashEls[prev.mp.id], newEl, headingEl]);
  }

  // The delete stands even when the refetch fails.
  async function refetchAfterDelete() {
    try { await refetchAll(); } catch { pushToast('Deleted (refresh failed — reload to see latest)', 'info'); }
  }

  let mounted = true;
  $effect(() => () => { mounted = false; });

  // A version refusal after the tab closed: its words go to a toast while the page shows the run.
  function refusedGone(rid: number, e: unknown, what: string): boolean {
    const shown = isVersionOffError(e) && onVersionOff(rid);
    if (mounted) return false;
    if (shown) pushToast(`${what}: ${failureText(e, '')}`, 'error');
    return true;
  }

  // Delete notes that ask for a step a disabled version refuses.
  const LOCKED_NOTE = 'This mini-project now has submissions and cannot be deleted. Ask the main admin to force-delete.';
  const REFRESH_NOTE = 'Could not refresh. Please retry.';

  // The server's words for a version refusal, so re-enabling clears them too.
  let offNote: string | null = null;

  // Enabled again: the version note goes with the lock.
  $effect.pre(() => {
    if (versionIsDisabled) return;
    untrack(() => {
      if (deleteError === null || (deleteError !== VERSION_OFF && deleteError !== offNote)) return;
      const a = document.activeElement;
      const had = !!a && !!rootEl?.querySelector('[data-role="delete-error-banner"]')?.contains(a);
      deleteError = null;
      // Its Dismiss goes with it.
      if (had) void repairFocus(headingEl);
    });
  });

  // The version turning off closes an open delete question and clears those notes.
  $effect.pre(() => {
    if (!versionIsDisabled) return;
    untrack(() => {
      if (!deleteBusy && !forceBusy) deleteConfirmId = null;
      if (deleteError === LOCKED_NOTE || deleteError === REFRESH_NOTE) deleteError = null;
      // An open dialog repairs its own focus.
      if (modalMode != null) return;
      const a = document.activeElement;
      const had = rootEl !== undefined && (a === document.body || rootEl.contains(a));
      if (had) void repairFocus(headingEl);
    });
  });

  function askDelete(mpId: number) {
    if (deleteBusy || forceBusy || versionIsDisabled) return;
    deleteConfirmId = mpId;
  }

  function cancelDelete(mpId: number) {
    deleteConfirmId = null;
    void focusTrash(mpId);
  }

  async function handleForceDelete(mpId: number) {
    if (deleteBusy || forceBusy || versionIsDisabled) return;
    const rid = runId;
    const idx = rows.findIndex((r) => r.mp.id === mpId);
    deleteError = null;
    forceBusy = true;
    try {
      await deleteMiniProject(mpId, { force: true });
      await refetchAfterDelete();
      deleteConfirmId = null;
      forceBusy = false;
      await focusAfterRemoval(idx, mpId);
    } catch (e) {
      if (refusedGone(rid, e, 'Could not force-delete the mini-project')) return;
      deleteError = failureText(e, 'Could not force-delete the mini-project.');
      if (isVersionOffError(e)) offNote = deleteError;
      // The panel stays; DangerConfirm puts focus back on its box (R45).
      forceBusy = false;
    }
  }

  async function handleDeleteConfirm(mp: MiniProjectResponse) {
    if (deleteBusy || forceBusy || versionIsDisabled) return;
    const rid = runId;
    const idx = rows.findIndex((r) => r.mp.id === mp.id);
    deleteError = null;
    deleteBusy = true;
    try {
      await deleteMiniProject(mp.id);
      await refetchAfterDelete();
      deleteConfirmId = null;
      deleteBusy = false;
      await focusAfterRemoval(idx, mp.id);
    } catch (e) {
      if (refusedGone(rid, e, 'Could not delete the mini-project')) return;
      if (e instanceof ApiError && e.status === 409) {
        let refetched = true;
        try { await onRefetchMiniProjects(); } catch { refetched = false; }
        try { await onRefetchAssets(); } catch { /* the chips catch up on the next load */ }
        deleteBusy = false;
        if (refetched) {
          const row = miniProjects.find((m) => m.id === mp.id);
          if (!row) {
            // Someone else deleted it: the row is gone, focus moves on.
            deleteConfirmId = null;
            await focusAfterRemoval(idx, mp.id);
          } else if (versionIsDisabled) {
            // The version now refuses any delete: say that, not the 409's reason.
            deleteConfirmId = null;
            deleteError = VERSION_OFF;
            void repairFocus(headingEl);
          } else if (!row.first_submitted_at) {
            // Still not locked: no danger panel comes, so say the server's reason.
            pushToast(e.displayMessage, 'error');
            deleteConfirmId = null;
            await focusTrash(mp.id);
          } else if (!course.is_main_admin) {
            // Locked: a teacher gets a banner; the main admin's row stays open for the danger panel.
            deleteConfirmId = null;
            deleteError = LOCKED_NOTE;
            await focusTrash(mp.id);
          }
        } else if (versionIsDisabled) {
          // No retry is possible now: name the version, not the refresh.
          deleteConfirmId = null;
          deleteError = VERSION_OFF;
          void repairFocus(headingEl);
        } else {
          deleteError = REFRESH_NOTE;
          deleteConfirmId = null;
          await focusTrash(mp.id);
        }
      } else {
        deleteBusy = false;
        deleteError = failureText(e, 'Could not delete the mini-project.');
        if (isVersionOffError(e)) offNote = deleteError;
        deleteConfirmId = null;
        await focusTrash(mp.id);
      }
    }
  }
</script>

{#snippet forceMessage()}Force delete will permanently remove all submissions and evaluations for this mini-project. This cannot be undone.{/snippet}

{#if !pinnedAvailable}
  <div class="mp-banner mp-banner-err" role="alert">Cannot load — pinned version not found.</div>
{:else}
  <section class="mp-tab" bind:this={rootEl}>
    <div class="sec-head">
      <h2 tabindex="-1" bind:this={headingEl}>Mini-projects <span class="sec-count">{rows.length} of {blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}</span></h2>
      <IconButton glyph="plus" primary size="md" aria-label="New mini-project"
                  title={newDisabled ? newDisabledTitle : 'New mini-project'} disabled={newDisabled}
                  data-action="new-mp" bind:element={newEl} onclick={() => (modalMode = 'create')} />
    </div>

    {#if versionIsDisabled && course.is_main_admin}
      <p class="mp-note">
        <a class="text-action" data-action="nav-editor-version" href={editorHref} onclick={(e) => routeClick(e, editorHref)}>Enable it in the course editor</a>
      </p>
    {/if}
    <!-- The version comes first: no pointers to steps it refuses. -->
    {#if !runGroupsEnabled && !versionIsDisabled}
      <div class="mp-banner">
        Mini-projects require groups.
        {#if !runIsPublished || course.is_main_admin}
          <button type="button" class="linklike text-action" data-action="nav-overview-groups" onclick={() => onNavigateToTab('overview')}>Enable on Overview</button>
        {/if}
      </div>
    {/if}
    {#if !runIsPublished && !versionIsDisabled}
      <div class="mp-banner">
        Run is not yet published.
        {#if course.is_main_admin}
          <button type="button" class="linklike text-action" data-action="nav-overview-publish" onclick={() => onNavigateToTab('overview')}>Publish on Overview</button>
        {/if}
      </div>
    {/if}
    {#if deleteError}
      <div class="mp-banner mp-banner-err" role="alert" data-role="delete-error-banner">
        <span>{deleteError}</span>
        <Button variant="ghost" data-action="dismiss-delete-error" onclick={() => (deleteError = null)}>Dismiss</Button>
      </div>
    {/if}

    {#if rows.length === 0}
      <p class="mp-empty">
        No mini-projects yet. A mini-project is a PDF assignment that each group submits and you grade.
        {#if !versionIsDisabled}<strong>Click + New mini-project to assign one to a block.</strong>{/if}
      </p>
    {:else}
      <div class="table-scroll">
        <table class="mp-table">
          <thead>
            <tr>
              <th scope="col">Block</th>
              <th scope="col">{dlHeader}</th>
              <th scope="col">State</th>
              <th scope="col"><span class="vh">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {#each rows as r (r.mp.id)}
              {@const status = rowStatus(r.mp)}
              {@const reason = editReason(r.mp)}
              <tr data-role="mp-row">
                <td class="mp-block">{r.label}</td>
                <td class="mp-dl">
                  {#each deadlineParts(r.mp) as p, i (p.kind)}
                    {#if i > 0}<span class="mp-sep" aria-hidden="true">·</span>{/if}
                    <span class="dl" title={formatLocalWithTz(p.iso)}><span class="dl-kind">{p.kind}</span> {formatShortDeadline(p.iso)}</span>
                  {/each}
                </td>
                <td><span class="mp-chip chip-{status}">{status}</span></td>
                <td class="mp-actions">
                  <span class="row-icons">
                    <IconButton glyph="pencil" size="sm" aria-label="{verb} {r.aria}" title={reason ?? (deletingMpId === r.mp.id ? WAIT : verb)}
                                disabled={reason !== undefined} aria-disabled={deletingMpId === r.mp.id} data-action="edit" bind:element={pencilEls[r.mp.id]}
                                onclick={() => { if (deletingMpId !== r.mp.id) { editTarget = r.mp; modalMode = 'edit'; } }} />
                    <IconButton glyph="trash" size="sm" danger aria-label="Delete {r.aria}"
                                title={versionIsDisabled ? VERSION_OFF : deleteBusy || forceBusy ? WAIT : 'Delete'}
                                disabled={versionIsDisabled} aria-disabled={deleteBusy || forceBusy}
                                data-action="delete" bind:element={trashEls[r.mp.id]}
                                onclick={() => askDelete(r.mp.id)} />
                  </span>
                </td>
              </tr>
              {#if deleteConfirmId === r.mp.id}
                <!-- Both confirms open as a full-width row under their row (Safari
                     pass): the plain one on one line, the danger panel for a locked row. -->
                <tr class="mp-panel-row">
                  <td colspan="4">
                    {#if status === 'locked'}
                      <DangerConfirm message={forceMessage} busy={forceBusy || deleteBusy}
                                     disabledReason={versionIsDisabled ? VERSION_OFF : course.is_main_admin ? undefined : 'Only the main admin can force delete.'}
                                     onConfirm={() => handleForceDelete(r.mp.id)} onCancel={() => cancelDelete(r.mp.id)} />
                    {:else}
                      <InlineConfirm row align="end" takeFocus warning={`Delete "${r.label}"?`} confirmLabel="Delete"
                                     confirmDataAction="confirm-delete" busy={deleteBusy || forceBusy}
                                     onCancel={() => cancelDelete(r.mp.id)} onConfirm={() => handleDeleteConfirm(r.mp)} />
                    {/if}
                  </td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  {#if modalMode != null}
    <MiniProjectModal
      {runId}
      mode={modalMode}
      initial={editTarget}
      availableBlocks={modalMode === 'create' ? availableBlocks : []}
      currentBlock={editTarget ? (blocks.find((b) => b.id === editTarget!.block_id) ?? null) : null}
      {runIsPublished}
      {versionIsDisabled}
      view={versionIsDisabled && modalMode === 'edit'}
      onVersionOff={(rid) => onVersionOff(rid)}
      {runEndDate}
      {course}
      {blocks}
      onClose={() => void closeModal()}
      onCreated={(mp) => (createdId = mp.id)}
      onSaved={refetchAll}
      {onNavigateToTab}
    />
  {/if}
{/if}

<style>
  .mp-tab { display: flex; flex-direction: column; gap: 10px; }
  .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .sec-head h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .sec-head h2:focus { outline: none; }
  .sec-count { font-family: var(--font-mono); font-size: 12px; font-weight: 400; color: var(--muted); }

  .mp-note { margin: 0; font-size: 12.5px; color: var(--muted); }
  .mp-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    background: var(--surface-2);
    border-left: 3px solid var(--primary);
    border-radius: var(--radius);
    font-size: 13px;
    color: var(--text-2);
  }
  .mp-banner-err {
    justify-content: space-between;
    background: var(--danger-panel-bg);
    border-left-color: var(--danger);
    color: var(--danger-panel-fg);
  }
  .linklike { background: none; border: 0; padding: 0; font: inherit; color: var(--primary); cursor: pointer; }
  .mp-empty { margin: 0; font-size: 13px; color: var(--muted); }

  /* Polish 3 (table corners): the outer border and radius sit on a scroll wrapper,
     as on Progress and Submissions. It clips the grey header corners, which a
     table's own radius does not, and scrolls a table wider than its container. */
  /* Positioned, so the hidden .vh spans stay inside its clip. */
  .table-scroll { position: relative; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
  .mp-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
  .mp-table th {
    padding: 8px 12px;
    text-align: left;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
  }
  .mp-table td { padding: 6px 12px; border-top: 1px solid var(--border-soft); color: var(--text); vertical-align: middle; }
  /* Separate borders: the header's line draws once, not again as the first row's top. */
  .mp-table tbody tr:first-child td { border-top: 0; }
  .mp-dl { font-family: var(--font-mono); font-size: 11.5px; color: var(--text-2); white-space: nowrap; }
  .mp-sep { margin: 0 6px; color: var(--faint); }
  .mp-actions { width: 1%; white-space: nowrap; text-align: right; }
  .row-icons { display: inline-flex; gap: 4px; }
  .mp-panel-row td { padding: 4px 12px 10px; border-top: 0; }

  .mp-chip { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); font-size: 11.5px; }
  .chip-draft { background: var(--state-created-bg); color: var(--state-created-fg); }
  .chip-published { background: var(--state-published-bg); color: var(--state-published-fg); }
  .chip-locked { background: var(--state-archived-bg); color: var(--state-archived-fg); }
  /* The label stands apart from its date (Safari pass). */
  .dl-kind { font-weight: 600; color: var(--text); }

  .vh { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
</style>
