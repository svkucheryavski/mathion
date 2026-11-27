<script lang="ts">
  // The Mathion archive import (spec: Upload): pick → reading → check → importing → done | failed | running.
  import { onDestroy, onMount, tick } from 'svelte';
  import Modal from '../ui/Modal.svelte';
  import Button from '../ui/Button.svelte';
  import AskSlot from '../ui/AskSlot.svelte';
  import { failureText } from '../../lib/api';
  import { getAuthConfig } from '../../lib/auth.svelte';
  import { navigate } from '../../lib/router.svelte';
  import { pushToast } from '../../stores/toasts.svelte';
  import {
    focusAfter, InPlaceAsk, modalClose, modalPanel, refused, repairFocus, type Ask, type GuardAsk,
  } from '../../lib/askInPlace.svelte';
  import { ReadError } from '../../lib/olx/readExport';
  import { readArchive, type ArchiveRead } from '../../lib/archive/readArchive';
  import {
    ARCHIVE_UNFINISHED, buildArchiveImport, checkArchiveImport, plannedUploads, unfinishedLabel, uploadArchive, type ArchiveCheck,
  } from '../../lib/archive/importRun';
  import { buildStatus, createDraft, discardDraft, markPresent, type BuildOutcome, type UploadProgress } from '../../lib/olx/run';
  import type { CheckSummary, ImportLimits } from '../../lib/olx/types';
  import type { Version } from '../../lib/types';

  let { courseId, courseSlug, versions, onClose, onBusyChange, registerAsk }: {
    courseId: number;
    courseSlug: string;
    versions: Version[];
    onClose: () => void;
    onBusyChange: (busy: boolean) => void;
    registerAsk: (guard: (() => GuardAsk) | null) => void;
  } = $props();

  type Stage = 'pick' | 'reading' | 'check' | 'importing' | 'running' | 'done' | 'failed';
  type Failure = { message: string; canDiscard: boolean; retry: boolean };

  const MB = 1024 * 1024;
  const LIMITS_SENTENCE = "Could not read the site's file limits. Try again.";
  const TRUST = "Import archives only from people you trust: interactive apps in them run in your students' browsers.";
  const UNKNOWN_LABEL = 'The draft was built, but its name could not be loaded.';
  const KEPT = 'The draft was built or changed meanwhile, so it was kept.';
  const IMPORT_NAV_ASK: Ask = {
    warning: 'An import is running. Leaving stops it and leaves an unfinished draft.',
    confirmLabel: 'Leave', tone: 'danger', layout: 'row', confirmDataAction: 'confirm-leave-import',
  };
  const STOPPED = new Error('stopped');

  const uid = $props.id();
  const titleId = `${uid}-title`;
  const navAsk = new InPlaceAsk();

  let stage = $state<Stage>('pick');
  let limits = $state.raw<ImportLimits | null>(null);
  let configFailed = $state(false);
  let archiveFile = $state.raw<File | null>(null);
  let readError = $state<string | null>(null);
  let read = $state.raw<ArchiveRead | null>(null);
  let check = $state.raw<ArchiveCheck | null>(null);
  let phase = $state<'create' | 'upload' | 'build'>('create');
  let done = $state(0);
  let total = $state(0);
  let failure = $state.raw<Failure | null>(null);
  let deleteError = $state<string | null>(null);
  let deleting = $state(false);
  let checking = $state(false);
  let builtLabel = $state<string | null>(null);
  let doneNote = $state(UNKNOWN_LABEL);
  // follows the page's list, which reloads after the window closes
  let removed = $state.raw(new Set<number>());
  const drafts = $derived(versions.filter((v) => v.state === 'created' && !v.is_disabled && v.label.startsWith(ARCHIVE_UNFINISHED) && !removed.has(v.id)));
  let draftsNote = $state('');
  let listBusy = $state<number | null>(null);
  let footEl = $state<HTMLElement>();
  let archiveEl = $state<HTMLInputElement>();

  // Not reactive: the runner mutates it, and Retry must pass the same object.
  let vid: number | null = null;
  let progress: UploadProgress | null = null;
  let gone = false;

  const isBusy = (s: Stage) => s === 'reading' || s === 'importing';
  const busy = $derived(isBusy(stage));
  // Closing also waits for a Delete in flight.
  const locked = $derived(busy || deleting || listBusy !== null);
  const closeTitle = $derived(stage === 'reading' ? 'Wait until the archive is checked'
    : busy ? 'Wait until the import finishes' : 'Wait until the draft is deleted');

  /** The site's file limits, read fresh each time. */
  async function loadLimits(): Promise<ImportLimits | null> {
    const c = await getAuthConfig();
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
    return ok(c.max_file_mb) && ok(c.max_total_mb) ? { maxFileBytes: c.max_file_mb * MB, maxTotalBytes: c.max_total_mb * MB } : null;
  }

  onMount(async () => {
    try {
      const l = await loadLimits();
      if (gone) return;
      if (!l) { configFailed = true; return; }
      limits = l;
      await tick();
      // The field appears after the config, so the modal's autofocus went to ×.
      const a = document.activeElement;
      if (!gone && archiveEl && (a === document.body || a === modalPanel(titleId) || a === modalClose(titleId))) archiveEl.focus();
    } catch {
      if (!gone) configFailed = true;
    }
  });

  onDestroy(() => {
    gone = true;
    if (isBusy(stage)) onBusyChange(false);
    registerAsk(null);
    navAsk.dismiss();
  });

  /** The page guard's question, drawn in this footer while an import runs. */
  function guard(): GuardAsk {
    if (navAsk.open) { navAsk.focusCancel(); return refused(); }
    const promise = navAsk.ask(IMPORT_NAV_ASK).then((a) => {
      if (a === 'confirm') { navAsk.settle(); gone = true; onClose(); } // stop even if the page stays mounted
      else if (a === 'cancel') void focusAfter(() => modalPanel(titleId));
      return a === 'confirm';
    });
    return { promise, dismiss: () => navAsk.dismiss(), focusCancel: () => navAsk.focusCancel() };
  }

  function go(next: Stage) {
    const prev = stage;
    stage = next;
    if (isBusy(prev) !== isBusy(next)) onBusyChange(isBusy(next));
    if (next === 'importing' && prev !== 'importing') registerAsk(guard);
    if (prev === 'importing' && next !== 'importing') { registerAsk(null); navAsk.dismiss(); }
    void tick().then(() => {
      const first = next === 'check' ? footEl?.querySelector('[data-action="import"]') : next === 'pick' ? archiveEl : null;
      return repairFocus(first, ...(footEl?.querySelectorAll('button') ?? []), archiveEl);
    });
  }

  function fail(f: Failure) {
    failure = f;
    deleteError = null;
    go('failed');
  }

  function requestClose() {
    if (!locked) onClose();
  }

  function pickAgain() {
    if (stage !== 'check') return;
    archiveFile = null;
    read = null;
    check = null;
    go('pick');
  }

  function onArchive(e: Event) {
    archiveFile = (e.currentTarget as HTMLInputElement).files?.[0] ?? null;
    readError = null;
  }

  async function runCheck() {
    if (stage !== 'pick' || !archiveFile) return;
    readError = null;
    go('reading');
    try {
      let fresh: ImportLimits | null;
      try {
        fresh = await loadLimits(); // the site's limits may have changed since the window opened
      } catch {
        fresh = null;
      }
      if (!fresh) throw new ReadError(LIMITS_SENTENCE);
      if (gone) return;
      limits = fresh;
      const r = await readArchive(archiveFile, fresh);
      if (gone) return;
      const c = await checkArchiveImport(courseId, r.body);
      if (gone) return;
      read = r;
      check = c;
      go('check');
    } catch (e) {
      if (gone) return;
      readError = e instanceof ReadError ? e.message : failureText(e, 'The archive could not be checked.');
      go('pick');
    }
  }

  async function startImport() {
    if (stage !== 'check' || !check || !read || check.blocking) return;
    phase = 'create';
    go('importing');
    try {
      const v = await createDraft(courseId, unfinishedLabel(check.label), check.max_quiz_attempts);
      if (gone) return;
      vid = v.id;
      progress = { outcome: new Map(), lines: [], uncertain: new Set() };
      await uploadAndBuild();
    } catch (e) {
      stopped(e);
    }
  }

  async function retry() {
    if (stage !== 'failed' || !failure?.retry || vid === null || !progress || !read) return;
    go('importing');
    try {
      await markPresent(vid, plannedUploads(read.body.files), progress);
    } catch {
      if (!gone) fail({ message: 'Could not check which files are already in the draft. Press Retry.', canDiscard: true, retry: true });
      return;
    }
    try {
      await uploadAndBuild();
    } catch (e) {
      stopped(e);
    }
  }

  function stopped(e: unknown) {
    if (gone || e === STOPPED) return;
    fail({ message: failureText(e, 'The import stopped.'), canDiscard: vid !== null, retry: false });
  }

  async function uploadAndBuild() {
    if (vid === null || !progress || !read) return;
    phase = 'upload';
    const halt = () => { if (gone) throw STOPPED; }; // a confirmed Leave sends no further request
    const res = await uploadArchive(vid, read.body.files, read.blobs, progress, (d, t) => {
      halt();
      done = d;
      total = t;
    }, halt);
    if (gone) return;
    if (res.kind !== 'done') { fail({ message: res.message, canDiscard: true, retry: res.kind === 'retry' }); return; }
    phase = 'build';
    const out = await buildArchiveImport(vid, read.body);
    if (!gone) apply(out);
  }

  function apply(out: BuildOutcome) {
    if (out.kind === 'done') { builtLabel = out.label; go('done'); }
    else if (out.kind === 'committed-unknown') { builtLabel = null; doneNote = UNKNOWN_LABEL; go('done'); }
    else if (out.kind === 'running') go('running');
    else fail({ message: out.message, canDiscard: out.canDiscard, retry: false });
  }

  async function checkAgain() {
    if (stage !== 'running' || vid === null || checking) return;
    checking = true;
    const out = await buildStatus(vid);
    checking = false;
    if (!gone) apply(out);
  }

  async function deleteDraft() {
    if (stage !== 'failed' || vid === null || deleting) return;
    deleting = true;
    deleteError = null;
    const r = await discardDraft(vid);
    deleting = false;
    if (gone) return;
    if (r === 'deleted') { pushToast('The unfinished draft was deleted.', 'success'); onClose(); }
    else if (r === 'built') { builtLabel = null; doneNote = KEPT; go('done'); } // built meanwhile, or someone added content
    else deleteError = 'Could not delete the draft. Try again.';
  }

  async function deleteListed(v: Version) {
    if (listBusy !== null || busy) return;
    listBusy = v.id;
    const r = await discardDraft(v.id);
    listBusy = null;
    if (gone) return;
    const at = drafts.findIndex((x) => x.id === v.id);
    if (r === 'failed') { draftsNote = `Could not delete “${v.label}”. Try again.`; return; }
    removed = new Set([...removed, v.id]);
    draftsNote = r === 'built' ? `“${v.label}” was built meanwhile, so it was kept.` : `“${v.label}” was deleted.`;
    const next = drafts[at] ?? drafts[at - 1];
    void repairFocus(next ? document.getElementById(`${uid}-draft-${next.id}`)?.closest('button') : null, archiveEl);
  }

  function openDraft() {
    if (vid !== null) navigate(`/courses/${courseSlug}/edit/v/${vid}`);
  }

  function fromLine(c: ArchiveCheck): string {
    const release = c.made_by && c.made_by !== 'unknown' ? `, made by Mathion ${c.made_by}` : ''; // dev builds say unknown
    return `From “${c.course_name}”, label “${c.label}”${release}.`;
  }

  const count = (n: number | undefined, one: string, many: string) => `${n ?? 0} ${n === 1 ? one : many}`;
  // The Open edX import's summary wording.
  function summaryLine(s: CheckSummary): string {
    const bytes = s.bytes ?? 0;
    const kb = Math.round(bytes / 1024);
    const size = kb < 1024 ? `${bytes > 0 ? Math.max(1, kb) : 0} KB` : `${Math.round(bytes / MB)} MB`;
    return `${count(s.blocks, 'block', 'blocks')}, ${count(s.sequences, 'sequence', 'sequences')}, ${count(s.items, 'item', 'items')}: `
      + `${count(s.videos, 'video', 'videos')}, ${count(s.pages, 'page', 'pages')}, ${count(s.apps, 'app', 'apps')}, `
      + `${count(s.quizzes, 'quiz', 'quizzes')}; ${count(s.files, 'file', 'files')}, ${size}`;
  }
</script>

{#snippet head()}
  <h2 id={titleId} class="arc-heading">Import a Mathion archive</h2>
{/snippet}

{#snippet foot()}
  <div class="arc-foot" bind:this={footEl}>
    {#if navAsk.open}
      <AskSlot ask={navAsk} />
    {:else if stage === 'pick' || stage === 'reading'}
      <span class="arc-foot-note">Nothing is sent until you press Check.</span>
      <Button variant="ghost" data-action="cancel" disabled={locked} onclick={requestClose}>Cancel</Button>
      {#if limits}
        <Button data-action="check" loading={stage === 'reading'} disabled={!archiveFile && stage === 'pick'} onclick={() => void runCheck()}>Check</Button>
      {/if}
    {:else if stage === 'check'}
      <span class="arc-foot-note"></span>
      <Button variant="ghost" data-action="cancel" onclick={requestClose}>Cancel</Button>
      <Button variant="secondary" data-action="pick-again" onclick={pickAgain}>Pick another file</Button>
      <Button data-action="import" disabled={!!check?.blocking} onclick={() => void startImport()}>Import</Button>
    {:else if stage === 'importing'}
      <span class="arc-foot-note">Keep this tab open until the import finishes.</span>
    {:else if stage === 'running'}
      <span class="arc-foot-note"></span>
      <Button variant="ghost" data-action="close" onclick={requestClose}>Close</Button>
      <Button data-action="check-again" loading={checking} onclick={() => void checkAgain()}>Check again</Button>
    {:else if stage === 'done'}
      <span class="arc-foot-note"></span>
      <Button data-action="open-draft" onclick={openDraft}>Open the draft</Button>
    {:else if stage === 'failed' && failure}
      <span class="arc-foot-note"></span>
      {#if failure.retry}<Button variant="secondary" data-action="retry" disabled={deleting} onclick={() => void retry()}>Retry</Button>{/if}
      {#if failure.canDiscard}
        <Button variant="ghost" data-action="keep" disabled={deleting} onclick={onClose}>Keep it</Button>
        <Button variant="danger" data-action="delete-draft" loading={deleting} onclick={() => void deleteDraft()}>Delete the unfinished draft</Button>
      {:else}
        <Button variant="ghost" data-action="close" onclick={onClose}>Close</Button>
      {/if}
    {/if}
  </div>
{/snippet}

<Modal
  labelledby={titleId}
  width={640}
  maxHeight={720}
  onRequestClose={requestClose}
  closeDisabled={locked}
  closeOnBackdrop={false}
  {closeTitle}
  header={head}
  footer={foot}
>
  {#if stage === 'pick' || stage === 'reading'}
    {#if drafts.length}
      <section class="arc-drafts" aria-label="Unfinished imports">
        <h3 class="arc-group-title">Unfinished imports</h3>
        <p class="arc-muted">An import still running in another tab shows here too; deleting it stops that import.</p>
        <ul class="arc-draft-list">
          {#each drafts as v (v.id)}
            <li class="arc-draft">
              <span class="arc-draft-label">{v.label}</span>
              <Button variant="ghost" aria-label={`Delete ${v.label}`} disabled={busy || listBusy !== null} loading={listBusy === v.id}
                onclick={() => void deleteListed(v)}><span id={`${uid}-draft-${v.id}`}>Delete</span></Button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
    {#if draftsNote}<p class="arc-drafts-note arc-muted" role="status">{draftsNote}</p>{/if}
    {#if configFailed}
      <p class="arc-error" role="alert">{LIMITS_SENTENCE}</p>
    {:else if limits}
      <label class="arc-field">Mathion archive (.tar.gz, .tgz or .tar)
        <input bind:this={archiveEl} class="arc-file" type="file" data-role="archive" data-autofocus accept=".tar.gz,.tgz,.tar,.gz"
          disabled={busy} onchange={onArchive} />
      </label>
      <p class="arc-muted">{TRUST}</p>
      {#if stage === 'reading'}<p class="arc-status" role="status">Reading the archive and checking it…</p>{/if}
      {#if readError}<p class="arc-error" role="alert">{readError}</p>{/if}
    {:else}
      <p class="arc-status" role="status">Reading the site's file limits…</p>
    {/if}
  {:else if stage === 'check' && check}
    {#if check.blocking}
      <!-- an unreadable archive has no summary to show -->
      <section class="arc-blockers" role="alert">
        <h3 class="arc-group-title">This archive cannot be imported.</h3>
        <ul class="arc-reasons">
          {#each check.reasons as r, i (i)}<li>{r}</li>{/each}
        </ul>
      </section>
    {:else}
      <p class="arc-summary">{summaryLine(check.summary)}</p>
      <p class="arc-from">{fromLine(check)}</p>
    {/if}
  {:else if stage === 'importing'}
    <p class="arc-status" role="status">
      {#if phase === 'create'}Creating the draft…{:else if phase === 'upload'}Uploading files: {done} of {total}{:else}Building the course…{/if}
    </p>
  {:else if stage === 'running'}
    <p class="arc-status" role="status">The import is still being built. Check again in a moment.</p>
  {:else if stage === 'done'}
    {#if builtLabel !== null}
      <p class="arc-done" role="status">Created the draft “{builtLabel}”.</p>
    {:else}
      <p class="arc-done-note" role="status">{doneNote}</p>
    {/if}
  {:else if stage === 'failed' && failure}
    <p class="arc-failed" role="alert">{failure.message}</p>
    {#if failure.canDiscard}
      <p class="arc-muted">Keep it leaves the draft in the list, but this import cannot be resumed.</p>
    {/if}
    {#if deleteError}<p class="arc-error" role="alert">{deleteError}</p>{/if}
  {/if}
</Modal>

<style>
  .arc-heading { font-size: 15px; font-weight: 600; color: var(--text); }
  .arc-foot { display: contents; }
  .arc-foot-note { flex: 1; font-size: 12.5px; color: var(--muted); }
  .arc-field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--muted); }
  .arc-file { font-size: 13px; color: var(--text); }
  .arc-muted { margin: 0; font-size: 12.5px; color: var(--muted); }
  .arc-status { margin: 0; font-size: 13px; color: var(--text-2); }
  .arc-summary {
    margin: 0;
    padding: 9px 11px;
    background: var(--surface-2);
    border-radius: var(--radius);
    font-size: 13px;
    color: var(--text);
  }
  .arc-from { margin: 0; font-size: 13px; color: var(--text-2); overflow-wrap: anywhere; }
  .arc-error,
  .arc-failed {
    margin: 0;
    padding: 8px 12px;
    background: var(--danger-panel-bg);
    border-left: 3px solid var(--danger);
    border-radius: var(--radius);
    font-size: 13px;
    color: var(--danger-panel-fg);
    overflow-wrap: anywhere;
  }
  .arc-blockers {
    padding: 8px 12px;
    background: var(--danger-panel-bg);
    border-left: 3px solid var(--danger);
    border-radius: var(--radius);
    color: var(--danger-panel-fg);
  }
  .arc-blockers .arc-group-title { color: inherit; }
  .arc-reasons { margin: 0; padding: 0 0 0 16px; font-size: 12.5px; line-height: 1.5; overflow-wrap: anywhere; }
  .arc-done { margin: 0; font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
  .arc-done-note { margin: 0; font-size: 13px; color: var(--text-2); }
  .arc-group-title { margin: 0 0 4px; font-size: 12.5px; font-weight: 600; color: var(--text-3); }
  .arc-drafts { padding: 9px 11px; border: 1px solid var(--border); border-radius: var(--radius); }
  .arc-draft-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
  .arc-draft { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text); }
  .arc-draft-label { flex: 1; min-width: 0; overflow-wrap: anywhere; }
</style>
