<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ApiError, api, failureText } from '../../lib/api';
  import { NEW_RUN_REASON, NO_RUNS_ACCESS, listRuns, listRunVersions, listVersions, deleteRun, teachesNothingHere, withVersions } from '../../lib/runs';
  import { listTeachingRuns, type TeachingRunRow } from '../../lib/teaching';
  import { runStatus } from '../../lib/runStatus';
  import { formatShortDate } from '../../lib/datetime';
  import { focusFirst } from '../../lib/focusFirst';
  import { focusIsFree } from '../../lib/askInPlace.svelte';
  import { routeClick } from '../../lib/routeClick';
  import { pushToast } from '../../stores/toasts.svelte';
  import { VERSION_OFF, isVersionOffError } from '../../lib/runReasons';
  import Skeleton from '../../components/ui/Skeleton.svelte';
  import NewRunModal from '../../components/runs/NewRunModal.svelte';
  import InlineConfirm from '../../components/ui/InlineConfirm.svelte';
  import IconButton from '../../components/ui/IconButton.svelte';
  import Button from '../../components/ui/Button.svelte';
  import EmptyState from '../../components/ui/EmptyState.svelte';
  import ErrorState from '../../components/ui/ErrorState.svelte';
  import RunStatusChip from '../../components/runs/RunStatusChip.svelte';
  import TeachingCrumbs from '../../components/runs/TeachingCrumbs.svelte';
  import type { Course, Version, RunResponse } from '../../lib/types';

  let { courseSlug }: { courseSlug: string } = $props();

  let course = $state<Course | null>(null);
  // The main admin: the course's runs and versions. Anyone else (R5): the runs they teach here.
  let runs = $state<RunResponse[] | null>(null);
  let versions = $state<Version[] | null>(null);
  // The versions New run offers (the server's list).
  let runVersions = $state<Version[] | null>(null);
  let teacherRows = $state<TeachingRunRow[] | null>(null);
  let loadError = $state<{ title: string; page: boolean } | null>(null);
  let showNewRun = $state(false);
  let pendingDelete = $state<number | null>(null);

  let headingEl = $state<HTMLElement>();
  let newRunEl = $state<HTMLButtonElement>();
  const trashEls: Record<number, HTMLButtonElement | undefined> = $state({});

  const versionById = $derived(new Map((versions ?? []).map((v) => [v.id, v])));
  const hasPublishedVersion = $derived((runVersions ?? []).length > 0);
  // The last offered version turned out disabled here: say that, not the first-block advice.
  let goneVersion = $state<number | null>(null);
  const newRunReason = $derived(goneVersion !== null
    ? `v. ${goneVersion} is now disabled: no version is left to choose.` : NEW_RUN_REASON);
  const count = $derived(course?.is_main_admin ? (runs?.length ?? 0) : (teacherRows?.length ?? 0));
  const runHref = (id: number) => `/teaching/${course!.slug}/runs/${id}`;

  async function load() {
    loadError = null;
    course = null; runs = null; versions = null; runVersions = null; teacherRows = null;
    try {
      const c = await api.get<Course>(`/api/courses/by-slug/${courseSlug}`);
      if (c.is_main_admin) {
        const [rs, firstVs, rvs] = await Promise.all([listRuns(c.id), listVersions(c.id), listRunVersions(c.id)]);
        const vs = await withVersions(c.id, rs.map((r) => r.version_id), firstVs);
        runs = rs; versions = vs; runVersions = rvs;
      } else {
        const rows = await listTeachingRuns();
        // A co-admin sees a run only as its teacher.
        if (teachesNothingHere(c, rows)) { loadError = { title: NO_RUNS_ACCESS, page: true }; return; }
        teacherRows = rows.filter((r) => r.course_id === c.id);
      }
      course = c;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        loadError = { title: 'Course not found.', page: true };
      } else if (e instanceof ApiError && e.status === 403) {
        loadError = { title: NO_RUNS_ACCESS, page: true };
      } else {
        loadError = { title: e instanceof ApiError ? e.displayMessage : 'Failed to load runs.', page: false };
      }
    }
  }

  async function cancelDelete(runId: number) {
    pendingDelete = null;
    await tick();
    trashEls[runId]?.focus();
  }

  // §Focus: on success the next row's trash, then the previous row's, then +,
  // then the h1; on failure back to this row's trash; only while focus is free.
  // R54: the confirm stays busy while its DELETE runs, so Cancel cannot start a second one.
  let deletingId = $state<number | null>(null);
  // R44: the other rows' 🗑 wait while it runs; cleared before the focus move (focusFirst skips a waiting 🗑).
  const WAIT_TITLE = 'Wait for the request to finish';
  async function confirmDelete(runId: number) {
    deletingId = runId;
    const before = runs ?? [];
    const idx = before.findIndex((r) => r.id === runId);
    try {
      await deleteRun(runId);
      runs = before.filter((r) => r.id !== runId);
      pendingDelete = null;
      deletingId = null;
      pushToast('Run deleted.', 'success');
      await tick();
      const next = runs[idx];
      const prev = idx > 0 ? runs[idx - 1] : undefined;
      if (focusIsFree()) focusFirst([next && trashEls[next.id], prev && trashEls[prev.id], newRunEl, headingEl]);
    } catch (e) {
      pendingDelete = null;
      deletingId = null;
      pushToast(failureText(e, 'Could not delete the run.'), 'error');
      // Refused for the version: this page marks it disabled and leaves it out of New run.
      const vid = before[idx]?.version_id;
      if (isVersionOffError(e)) {
        if (versions) versions = versions.map((v) => (v.id === vid ? { ...v, is_disabled: true } : v));
        if (runVersions) {
          const left = runVersions.filter((v) => v.id !== vid);
          if (left.length === 0 && runVersions.length > 0 && vid !== undefined) goneVersion = vid;
          runVersions = left;
        }
      }
      await tick();
      if (focusIsFree()) focusFirst([trashEls[runId], newRunEl, headingEl]);
    }
  }

  // The dialog returns focus to New run; if that turned off meanwhile, the heading takes it.
  async function closeNewRun() {
    showNewRun = false;
    await tick();
    if (focusIsFree()) focusFirst([newRunEl, headingEl]);
  }

  onMount(load);
</script>

{#snippet backToTeaching()}
  <a class="text-action" href="/teaching" onclick={(e) => routeClick(e, '/teaching')}>Back to Teaching</a>
{/snippet}

{#snippet firstRun()}
  <Button variant="primary" data-action="create-first-run" disabled={!hasPublishedVersion}
          title={hasPublishedVersion ? undefined : newRunReason} onclick={() => (showNewRun = true)}>Create the first run</Button>
{/snippet}

<div class="runs-page">
  {#if loadError?.page}
    <ErrorState variant="page" title={loadError.title} action={backToTeaching} />
  {:else if loadError}
    <ErrorState title={loadError.title} onretry={load} retryLabel="Try again" />
  {:else if course === null || (course.is_main_admin ? runs === null || versions === null || runVersions === null : teacherRows === null)}
    <Skeleton rows={3} label="Loading runs…" />
  {:else}
    <TeachingCrumbs course={course} />
    <div class="runs-head">
      <h1 tabindex="-1" bind:this={headingEl}>Runs <span class="runs-count">{count}</span></h1>
      {#if course.is_main_admin}
        <IconButton glyph="plus" primary size="md" aria-label="New run" data-action="new-run"
                    title={hasPublishedVersion ? 'New run' : newRunReason}
                    disabled={!hasPublishedVersion} bind:element={newRunEl}
                    onclick={() => (showNewRun = true)} />
      {/if}
    </div>

    {#if runs}
      {#if runs.length === 0}
        <EmptyState title="No runs yet" action={firstRun} />
      {:else}
        <div class="table-scroll">
          <table class="runs-table">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Status</th>
                <th scope="col">Version</th>
                <th scope="col">Start</th>
                <th scope="col">End</th>
                <th scope="col"><span class="vh">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {#each runs as run (run.id)}
                {@const status = runStatus(run)}
                {@const v = versionById.get(run.version_id)}
                <tr>
                  <td><a class="text-action" href={runHref(run.id)} onclick={(e) => routeClick(e, runHref(run.id))}>{run.title}</a></td>
                  <td><RunStatusChip {status} /></td>
                  <td>{#if v?.label}{v.label}{' '}·{' '}{/if}<span class="ver-id">v. {run.version_id}</span></td>
                  <td class="num">{formatShortDate(run.start_date)}</td>
                  <td class="num">{formatShortDate(run.end_date)}</td>
                  <td class="row-actions">
                    {#if pendingDelete === run.id}
                      <InlineConfirm takeFocus label="Delete run {run.title}?" confirmLabel="Delete"
                                     warning="Also deletes students' progress in this run."
                                     busy={deletingId === run.id}
                                     onConfirm={() => confirmDelete(run.id)}
                                     onCancel={() => cancelDelete(run.id)} />
                    {:else}
                      <IconButton glyph="trash" size="sm" danger data-action="delete-run"
                                  aria-label="Delete run {run.title}"
                                  title={v?.is_disabled ? VERSION_OFF : status !== 'draft' ? 'Only a draft run can be deleted' : deletingId !== null ? WAIT_TITLE : 'Delete'}
                                  disabled={v?.is_disabled || status !== 'draft'} aria-disabled={deletingId !== null}
                                  bind:element={trashEls[run.id]}
                                  onclick={() => { if (deletingId === null) pendingDelete = run.id; }} />
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {:else if teacherRows}
      {#if teacherRows.length === 0}
        <EmptyState title="No runs yet" />
      {:else}
        <div class="table-scroll">
          <table class="runs-table">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Status</th>
                <th scope="col">Students</th>
                <th scope="col">Start</th>
                <th scope="col">End</th>
              </tr>
            </thead>
            <tbody>
              {#each teacherRows as row (row.run.id)}
                <tr>
                  <td><a class="text-action" href={runHref(row.run.id)} onclick={(e) => routeClick(e, runHref(row.run.id))}>{row.run.title}</a></td>
                  <td><RunStatusChip status={runStatus(row.run)} /></td>
                  <td class="num">{row.student_count}</td>
                  <td class="num">{formatShortDate(row.run.start_date)}</td>
                  <td class="num">{formatShortDate(row.run.end_date)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {/if}

    {#if showNewRun && runVersions}
      <NewRunModal course={course} versions={runVersions} onClose={closeNewRun} />
    {/if}
  {/if}
</div>

<style>
  .runs-page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3) var(--space-3) var(--space-4); }
  .runs-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 8px 0 14px; }
  .runs-head h1 { margin: 0; font-size: 22px; font-weight: 600; color: var(--text); }
  .runs-head h1:focus { outline: none; }
  .runs-count { font-family: var(--font-mono); font-size: 13px; font-weight: 400; color: var(--muted); }
  /* Polish 3 (table corners): the outer border and radius sit on a scroll wrapper,
     as on Progress and Submissions. It clips the grey header corners, which a
     table's own radius does not, and scrolls a table wider than its container. */
  .table-scroll { position: relative; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
  .runs-table { width: 100%; border-collapse: separate; border-spacing: 0; }
  .runs-table th {
    text-align: left;
    padding: 8px 12px;
    background: var(--surface-2);
    color: var(--text-3);
    font-size: 12px;
    font-weight: 600;
  }
  .runs-table td { padding: 8px 12px; border-top: 1px solid var(--border-soft); font-size: 13px; color: var(--text-2); vertical-align: middle; }
  .runs-table td a { color: var(--primary); }
  .ver-id, .num { font-family: var(--font-mono); font-size: 12px; color: var(--muted); }
  .row-actions { text-align: right; white-space: nowrap; }
</style>
