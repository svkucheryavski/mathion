<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { api, ApiError, OFFLINE_MESSAGE, failureText } from '../../lib/api';
  import { NO_RUNS_ACCESS, NO_THIS_RUN_ACCESS, deleteRun, getRun, listVersions, publishRun, runClashes, unpublishRun, withVersions } from '../../lib/runs';
  import { listRunTeachers } from '../../lib/runTeachers';
  import { listGroups } from '../../lib/runGroups';
  import { listRunStudents } from '../../lib/runRoster';
  import { runStatus } from '../../lib/runStatus';
  import { currentRoute, navigate } from '../../lib/router.svelte';
  import { routeClick } from '../../lib/routeClick';
  import { pushToast } from '../../stores/toasts.svelte';
  import { isVersionOffError } from '../../lib/runReasons';
  import { session } from '../../stores/session.svelte';
  import Skeleton from '../../components/ui/Skeleton.svelte';
  import RunOverviewTab, {
    type DeleteOutcome, type PublishOutcome, type Readiness, type ReadinessRow, type UnpublishOutcome,
  } from '../../components/runs/RunOverviewTab.svelte';
  import RunTeachersTab from '../../components/runs/RunTeachersTab.svelte';
  import RunGroupsTab from '../../components/runs/RunGroupsTab.svelte';
  import RunRosterTab from '../../components/runs/RunRosterTab.svelte';
  import RosterImportModal from '../../components/runs/RosterImportModal.svelte';
  import RunMiniProjectsTab from '../../components/runs/RunMiniProjectsTab.svelte';
  import RunAssetsTab from '../../components/runs/RunAssetsTab.svelte';
  import RunProgressTab from '../../components/runs/RunProgressTab.svelte';
  import RunSubmissionTab from '../../components/runs/RunSubmissionTab.svelte';
  import PublishConflictsModal from '../../components/runs/PublishConflictsModal.svelte';
  import { listBlocks } from '../../lib/blocks';
  import { listMiniProjects } from '../../lib/miniProjects';
  import { listRunAssets } from '../../lib/runAssets';
  import { RUN_TABS, isRunPath, isTabKey, parseTab, rawTab, withTab, withoutTab, type ActiveTab } from '../../lib/runTabs';
  import ErrorState from '../../components/ui/ErrorState.svelte';
  import RunStatusChip from '../../components/runs/RunStatusChip.svelte';
  import TeachingCrumbs from '../../components/runs/TeachingCrumbs.svelte';
  import type {
    Course, Version, RunResponse, RunTeacherResponse, GroupResponse, RunStudentResponse,
    BlockResponse, MiniProjectResponse, RunAssetResponse, PublishConflict,
  } from '../../lib/types';

  let { courseSlug, runId }: { courseSlug: string; runId: string } = $props();

  const runIdInt = $derived.by(() => {
    const n = Number(runId);
    return Number.isInteger(n) && n > 0 ? n : null;
  });

  let course = $state<Course | null>(null);
  let run = $state<RunResponse | null>(null);
  let versions = $state<Version[] | null>(null);
  let teachers = $state<RunTeacherResponse[] | null>(null);
  let groups = $state<GroupResponse[] | null>(null);
  let students = $state<RunStudentResponse[] | null>(null);
  let blocks = $state<BlockResponse[] | null>(null);
  let miniProjects = $state<MiniProjectResponse[] | null>(null);
  let assets = $state<RunAssetResponse[] | null>(null);
  let pendingEditTarget = $state<MiniProjectResponse | null>(null);
  let loadError = $state<ApiError | null>(null);
  // The server refused a write for a disabled version this page had not seen yet.
  let versionOff = $state(false);

  // R1/R10: the address is the one source of truth for the open tab.
  const activeTab = $derived(parseTab(currentRoute.search));
  const tabEls: Partial<Record<ActiveTab, HTMLButtonElement>> = {};

  // An unknown ?tab is rewritten once, dropping only `tab` (P11: force, since
  // nothing can be open on a tab that was never shown). A missing one is left.
  $effect(() => {
    const path = currentRoute.path;
    const search = currentRoute.search;
    if (!isRunPath(path)) return;
    const raw = rawTab(search);
    if (raw === null || isTabKey(raw)) return;
    untrack(() => {
      void navigate(path + withoutTab(search) + currentRoute.hash, { replace: true, force: true });
    });
  });

  // Every tab switch. The registered unsaved-changes guards may cancel the
  // navigate; the extras apply only when the address really shows `tab`.
  // focusTab is for jumps from inside a panel (the clicked control unmounts);
  // a tab-button click keeps its own focus. P10: focus first, then the edit
  // target, so the modal's FocusTrap returns focus to the tab.
  async function setTab(
    tab: ActiveTab,
    opts: { prefilter?: 'unassigned' | null; editTarget?: MiniProjectResponse; focusTab?: boolean } = {},
  ): Promise<void> {
    await navigate(currentRoute.path + withTab(currentRoute.search, tab) + currentRoute.hash, { replace: true });
    if (parseTab(currentRoute.search) !== tab) return;
    if (opts.prefilter !== undefined) rosterPrefilter = opts.prefilter;
    if (!opts.focusTab && !opts.editTarget) return;
    await tick();
    if (opts.focusTab) tabEls[tab]?.focus();
    if (opts.editTarget) pendingEditTarget = opts.editTarget;
  }
  const isAdmin = $derived(course?.is_main_admin === true);
  const isThisRunTeacher = $derived(
    session.user != null && (teachers ?? []).some((t) => t.user_id === session.user!.id),
  );
  let rosterPrefilter = $state<'unassigned' | null>(null);
  let showImportModal = $state(false);

  function onPrefilterClear() {
    rosterPrefilter = null;
  }

  let loadToken = 0;
  // A delete that lands after the page is gone navigates nowhere.
  let gone = false;
  onDestroy(() => { gone = true; });

  async function loadAll(slug: string, rid: number) {
    const myToken = ++loadToken;
    // R33: a run change or a course change frees a stuck publish.
    publishing = false; unpublishing = false;
    course = null; run = null; versions = null; teachers = null;
    groups = null; students = null; blocks = null; miniProjects = null;
    assets = null; pendingEditTarget = null;
    loadError = null; versionOff = false;
    // The course answered: a later 403 is about this run.
    let courseOpen = false;
    try {
      const c = await api.get<Course>(`/api/courses/by-slug/${slug}`);
      if (myToken !== loadToken) return;
      courseOpen = true;
      const [r, firstVs, ts, gs, ss, as] = await Promise.all([
        getRun(rid),
        listVersions(c.id),
        listRunTeachers(rid),
        listGroups(rid),
        listRunStudents(rid),
        listRunAssets(rid),
      ]);
      if (myToken !== loadToken) return;
      const vs = await withVersions(c.id, [r.version_id], firstVs);
      if (myToken !== loadToken) return;
      // Compute pinned from LOCAL destructured values, NOT the `pinned` $derived
      // (which reads `versions`/`run` $state, still null at this point).
      const pinnedVersion = vs.find((v) => v.id === r.version_id) ?? null;
      let blocksResult: BlockResponse[] = [];
      let mpsResult: MiniProjectResponse[] = [];
      if (pinnedVersion != null) {
        [blocksResult, mpsResult] = await Promise.all([
          listBlocks(pinnedVersion.id),
          listMiniProjects(rid),
        ]);
        if (myToken !== loadToken) return;
      }
      course = c; run = r; versions = vs; teachers = ts; groups = gs; students = ss;
      // A run shows published blocks only, for the main admin too.
      blocks = blocksResult.filter((b) => b.published_at !== null);
      miniProjects = mpsResult;
      assets = as;
    } catch (e) {
      if (myToken !== loadToken) return;
      if (e instanceof ApiError && e.status === 401) return;
      // A 403 gets the page's own sentence, not the server's.
      loadError = !(e instanceof ApiError) ? new ApiError(500, 'Failed to load run.')
        : e.status === 403 ? new ApiError(403, courseOpen ? NO_THIS_RUN_ACCESS : NO_RUNS_ACCESS) : e;
    }
  }

  async function refetchMiniProjects(): Promise<void> {
    if (runIdInt === null || !pinnedAvailable) return;
    const rid = runIdInt;
    const myToken = loadToken;
    const fetched = await listMiniProjects(rid);
    // Drop if a runId change or loadAll fired while we were in flight:
    // writing here would overwrite the new run's miniProjects with stale data.
    if (myToken !== loadToken || rid !== runIdInt || !pinnedAvailable) return;
    miniProjects = fetched;
  }

  // Run-scoped (no pinnedAvailable gate). Token + rid guards mirror
  // refetchMiniProjects so a runId change mid-fetch drops the stale write.
  async function refetchAssets(): Promise<void> {
    if (runIdInt === null) return;
    const rid = runIdInt;
    const myToken = loadToken;
    const fetched = await listRunAssets(rid);
    if (myToken !== loadToken || rid !== runIdInt) return;
    assets = fetched;
  }

  // Assets' 403: the course's rights again, without reloading the page.
  async function refetchCourse(): Promise<void> {
    const slug = courseSlug;
    const myToken = loadToken;
    const c = await api.get<Course>(`/api/courses/by-slug/${slug}`);
    if (myToken !== loadToken || slug !== courseSlug) return;
    course = c;
  }

  // The refetches below write only while the page still shows the run they read.
  const stillOn = (rid: number, myToken: number) => myToken === loadToken && rid === runIdInt;

  async function refetchRosterData(): Promise<{ students: RunStudentResponse[]; groups: GroupResponse[] }> {
    if (runIdInt === null) return { students: [], groups: [] };
    const rid = runIdInt, myToken = loadToken;
    const [ss, gs] = await Promise.all([listRunStudents(rid), listGroups(rid)]);
    if (stillOn(rid, myToken)) { students = ss; groups = gs; }
    return { students: ss, groups: gs };
  }

  async function refetchTeachers(): Promise<void> {
    if (runIdInt === null) return;
    const rid = runIdInt, myToken = loadToken;
    const ts = await listRunTeachers(rid);
    if (stillOn(rid, myToken)) teachers = ts;
  }

  async function refetchGroups(): Promise<void> {
    if (runIdInt === null) return;
    const rid = runIdInt, myToken = loadToken;
    const gs = await listGroups(rid);
    if (stillOn(rid, myToken)) groups = gs;
  }

  async function refetchGroupsAndStudents(): Promise<void> {
    if (runIdInt === null) return;
    const rid = runIdInt, myToken = loadToken;
    const [gs, ss] = await Promise.all([listGroups(rid), listRunStudents(rid)]);
    if (stillOn(rid, myToken)) { groups = gs; students = ss; }
  }

  // R39: the import modal outlives a tab change. Closed while another tab is
  // open, its opener is gone and focus would fall to <body>: take the tab.
  async function closeImport(): Promise<void> {
    showImportModal = false;
    await tick();
    const active = document.activeElement;
    if (!active || active === document.body) tabEls[activeTab]?.focus();
  }

  $effect(() => {
    void courseSlug;
    if (runIdInt === null) return;
    loadAll(courseSlug, runIdInt);
  });

  $effect(() => {
    void runIdInt;
    rosterPrefilter = null;
    showImportModal = false;
    publishModalOpen = false;
    publishConflicts = [];
  });

  function gotoTab(tab: ActiveTab, prefilter?: 'unassigned' | null) {
    void setTab(tab, { prefilter: prefilter ?? null, focusTab: true });
  }

  const pinned = $derived(versions?.find((v) => v.id === run?.version_id));
  const versionIsDisabled = $derived(pinned?.is_disabled === true || versionOff);

  // A write refused for the version: read-only at once, then the versions again.
  // True when this page shows that run.
  let offSeq = 0;
  function markVersionOff(rid: number): boolean {
    if (gone || rid !== runIdInt || !course || !run) return false;
    versionOff = true;
    const mySeq = ++offSeq;
    const myToken = loadToken;
    const courseId = course.id;
    const versionId = run.version_id;
    void (async () => {
      try {
        const vs = await withVersions(courseId, [versionId], await listVersions(courseId));
        // Only the latest refusal's list counts: an older one is stale.
        if (myToken !== loadToken || rid !== runIdInt || mySeq !== offSeq) return;
        versions = vs;
        if (vs.some((v) => v.id === versionId && !v.is_disabled)) versionOff = false;
      } catch { /* the page stays read-only with what it has */ }
    })();
    return true;
  }
  const pinnedAvailable = $derived(versions == null || pinned != null);

  const metaLine = $derived.by(() => {
    if (!run || !students || !groups) return '';
    const parts = [`${students.length} ${students.length === 1 ? 'student' : 'students'}`];
    if (run.groups_enabled) parts.push(`${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`);
    parts.push(`v. ${run.version_id}`);
    return parts.join(' · ');
  });

  // R34: the rows in the order of the server's publish checks (api/runs.py
  // publish_run): a teacher, an enabled version, a published block, no unassigned
  // student, no oversized group. No students and no groups are fine.
  const readiness = $derived.by((): Readiness => {
    if (!run || teachers === null || groups === null || students === null || blocks === null) return { checks: [] };
    const checks: ReadinessRow[] = [];
    const teacherLabel = 'At least one teacher assigned';
    checks.push(teachers.length > 0
      ? { id: 'teacher', label: teacherLabel, state: 'ok' }
      : { id: 'teacher', label: teacherLabel, state: 'violated', hint: 'Add a teacher — open Teachers', hintTab: 'teachers', reason: 'No teacher is assigned yet' });
    const versionLabel = 'Course version enabled';
    if (!pinned) checks.push({ id: 'version', label: versionLabel, state: 'na' });
    else if (versionIsDisabled) {
      checks.push({
        id: 'version', label: versionLabel, state: 'violated',
        hint: isAdmin ? 'Re-enable it in the course editor' : 'Ask the main admin to re-enable it',
        reason: 'The course version is disabled',
      });
    } else checks.push({ id: 'version', label: versionLabel, state: 'ok' });
    // `blocks` holds published blocks only.
    const publishedLabel = 'At least one block published';
    if (!pinned) checks.push({ id: 'published', label: publishedLabel, state: 'na' });
    else checks.push(blocks.length > 0
      ? { id: 'published', label: publishedLabel, state: 'ok' }
      : {
          id: 'published', label: publishedLabel, state: 'violated',
          // A disabled version: no pointer to a step it refuses.
          hint: versionIsDisabled ? undefined : isAdmin ? 'Publish its first block in the course editor' : 'Ask the main admin to publish a block',
          reason: "No block of this run's version is published yet",
        });
    const assignedLabel = 'Every student assigned to a group';
    const sizesLabel = 'No group over 10 students';
    if (!run.groups_enabled) {
      checks.push({ id: 'assigned', label: assignedLabel, state: 'na' }, { id: 'sizes', label: sizesLabel, state: 'na' });
      return { checks };
    }
    const unassigned = students.filter((s: RunStudentResponse) => s.group_id === null).length;
    if (unassigned === 0) checks.push({ id: 'assigned', label: assignedLabel, state: 'ok' });
    else {
      checks.push({
        id: 'assigned', label: assignedLabel, state: 'violated',
        hint: versionIsDisabled ? undefined : groups.length === 0 ? 'No groups yet — open Groups' : `${unassigned} unassigned — open Roster`,
        hintTab: versionIsDisabled ? undefined : groups.length === 0 ? 'groups' : 'roster',
        reason: unassigned === 1 ? '1 student is still unassigned to a group' : `${unassigned} students are still unassigned to a group`,
      });
    }
    const oversized = groups.filter((g: GroupResponse) => g.student_count > 10);
    if (oversized.length === 0) checks.push({ id: 'sizes', label: sizesLabel, state: 'ok' });
    else {
      const list = oversized.map((g: GroupResponse) => `${g.name} (${g.student_count})`).join(', ');
      checks.push({ id: 'sizes', label: sizesLabel, state: 'violated', hint: list, reason: `Groups over 10 students: ${list}` });
    }
    return { checks };
  });

  let publishConflicts: PublishConflict[] = $state([]);
  let refusedKind = $state<'publish' | 'dates'>('publish');
  let publishModalOpen = $state(false);
  function showClashes(kind: 'publish' | 'dates', clashes: PublishConflict[]) {
    refusedKind = kind;
    publishConflicts = clashes;
    publishModalOpen = true;
  }
  // R33: one publish / unpublish request at a time. Each flag clears only on
  // its own load token; loadAll resets both.
  let publishing = $state(false);
  let unpublishing = $state(false);
  // The runs with a save from the Overview on its way; the tab or the run may be left and opened again meanwhile.
  const writes: Record<number, boolean> = $state({});
  const writing = $derived(runIdInt !== null && writes[runIdInt] === true);
  function startWrite(runId: number): () => void {
    writes[runId] = true;
    return () => { writes[runId] = false; };
  }

  // After a publish 409 the page may be stale: read back what the rows use.
  // `seq`: the refusal count when the write began; a refusal since then owns the versions.
  async function refetchReadiness(rid: number, myToken: number, seq: number): Promise<void> {
    if (!course) return;
    try {
      const [r, firstVs, ts, gs, ss] = await Promise.all([
        getRun(rid), listVersions(course.id), listRunTeachers(rid), listGroups(rid), listRunStudents(rid),
      ]);
      if (myToken !== loadToken) return;
      const vs = await withVersions(course.id, [r.version_id], firstVs);
      if (myToken !== loadToken) return;
      // A block may have been unpublished meanwhile.
      const pv = vs.find((v) => v.id === r.version_id);
      const bs = pv ? await listBlocks(pv.id) : [];
      if (myToken !== loadToken) return;
      run = r; teachers = ts; groups = gs; students = ss;
      // A refusal meanwhile reads the versions itself: this list is older.
      if (seq === offSeq) versions = vs;
      blocks = bs.filter((b) => b.published_at !== null);
    } catch { /* the toast already said why; the page keeps what it had */ }
  }

  async function doPublish(): Promise<PublishOutcome> {
    if (runIdInt === null || publishing || unpublishing) return 'failed';
    const myToken = loadToken;
    const rid = runIdInt;
    const seq = offSeq;
    publishing = true;
    try {
      const r = await publishRun(rid);
      if (myToken !== loadToken) return 'failed';
      run = r;
      return 'published';
    } catch (e) {
      if (myToken !== loadToken) return 'failed';
      const clashes = runClashes(e);
      if (clashes.length > 0) {
        showClashes('publish', clashes);
        return 'conflicts';
      }
      // A version refusal for a run the page no longer shows: no toast.
      if (isVersionOffError(e) && !markVersionOff(rid)) return 'failed';
      if (e instanceof ApiError) {
        pushToast(e.displayMessage, 'error');
        // Published elsewhere, or a check this page missed: read the run back.
        // A version refusal reads the versions through markVersionOff only.
        if (e.status === 409 && !isVersionOffError(e)) {
          await refetchReadiness(rid, myToken, seq);
          if (myToken === loadToken && run?.is_published) return 'published';
        }
      } else {
        pushToast(OFFLINE_MESSAGE, 'error');
      }
      return 'failed';
    } finally {
      if (myToken === loadToken) publishing = false;
    }
  }

  async function doUnpublish(): Promise<UnpublishOutcome> {
    if (runIdInt === null || publishing || unpublishing) return 'failed';
    const myToken = loadToken;
    const rid = runIdInt;
    unpublishing = true;
    try {
      const r = await unpublishRun(rid);
      if (myToken !== loadToken) return 'failed';
      run = r;
      return 'unpublished';
    } catch (e) {
      if (myToken !== loadToken) return 'failed';
      if (e instanceof ApiError) {
        pushToast(e.displayMessage, 'error');
        // 409 "Run is not published": another tab unpublished first.
        if (e.status === 409) {
          try {
            const r = await getRun(rid);
            if (myToken !== loadToken) return 'failed';
            run = r;
            if (!r.is_published) return 'draft-now';
          } catch { /* refetch failed; toast already shown */ }
        }
      } else {
        pushToast(OFFLINE_MESSAGE, 'error');
      }
      return 'failed';
    } finally {
      if (myToken === loadToken) unpublishing = false;
    }
  }

  // A second Delete of the same run while one runs (a remounted Overview) waits for the first.
  type InFlight = { p: Promise<DeleteOutcome>; callers: (() => boolean)[] };
  const deletesInFlight: Record<number, InFlight | undefined> = {};
  async function onDeleteRun(isAlive: () => boolean = () => true): Promise<DeleteOutcome> {
    const rid = runIdInt;
    if (rid === null) return { kind: 'failed', message: 'Invalid run.' };
    const running = deletesInFlight[rid];
    const entry: InFlight = running ?? { p: deleteRunOnce(rid), callers: [] };
    if (!running) deletesInFlight[rid] = entry;
    entry.callers.push(isAlive);
    try {
      const out = await entry.p;
      // A failure shows once: in a live Overview, else as the first caller's toast.
      if (out.kind === 'failed' && !isAlive() && (running || entry.callers.some((a) => a()))) return { ...out, quiet: true };
      return out;
    } finally {
      if (deletesInFlight[rid] === entry) delete deletesInFlight[rid];
    }
  }

  // D24 / D28 / P24: a forced delete; a 409 means the run was published meanwhile.
  async function deleteRunOnce(rid: number): Promise<DeleteOutcome> {
    const myToken = loadToken;
    const deleted = (): DeleteOutcome => {
      pushToast('Run deleted.', 'success');
      // Only while the page still shows this run (a reload of it counts).
      if (!gone && rid === runIdInt) void navigate(`/teaching/${encodeURIComponent(courseSlug)}`);
      return { kind: 'deleted' };
    };
    try {
      await deleteRun(rid, { force: true });
      return deleted();
    } catch (e) {
      // Deleted elsewhere meanwhile: the same end.
      if (e instanceof ApiError && e.status === 404) return deleted();
      if (isVersionOffError(e)) markVersionOff(rid);
      if (e instanceof ApiError && e.status === 409) {
        try {
          const r = await getRun(rid);
          if (myToken === loadToken) run = r;
        } catch { /* keep the page as it is; the toast explains */ }
        pushToast('This run was published in the meantime. Unpublish it before deleting.', 'error');
        return { kind: 'published-now' };
      }
      return { kind: 'failed', message: failureText(e, 'Could not delete the run.') };
    }
  }
</script>

{#snippet backToTeaching()}
  <a class="text-action" href="/teaching" onclick={(e) => routeClick(e, '/teaching')}>Back to Teaching</a>
{/snippet}

<div class="run-page">
  {#if runIdInt === null}
    <ErrorState variant="page" title="Invalid run." action={backToTeaching} />
  {:else if loadError}
    <ErrorState variant="page" title={loadError.displayMessage} action={backToTeaching} />
  {:else if course === null || run === null || versions === null || teachers === null || groups === null || students === null || blocks === null || miniProjects === null || assets === null}
    <Skeleton rows={3} label="Loading run…" />
  {:else}
    <header class="run-head">
      <TeachingCrumbs course={course} runTitle={run.title} />
      <div class="run-title-row">
        <h1>{run.title}</h1>
        <RunStatusChip status={runStatus(run)} />
        <p class="run-meta">{metaLine}</p>
      </div>
    </header>

    {#if versionIsDisabled}
      {@const editorHref = `/courses/${encodeURIComponent(courseSlug)}/edit`}
      <div class="run-banner-warn">
        This run's course version is disabled: its settings, students, groups, mini-projects, files and grades are read-only until
        {#if course.is_main_admin}
          you enable it in the <a class="text-action" href={editorHref} onclick={(e) => routeClick(e, editorHref)}>course editor</a>.
        {:else}
          the main admin enables it again.
        {/if}
      </div>
    {/if}

    <div class="run-tabs" role="tablist" aria-label="Run sections">
      {#each RUN_TABS as t (t.key)}
        <button
          type="button"
          class="run-tab"
          role="tab"
          id="run-tab-{t.key}"
          aria-selected={activeTab === t.key}
          aria-controls="run-panel"
          bind:this={tabEls[t.key]}
          onclick={() => void setTab(t.key)}
        >{t.label}</button>
      {/each}
    </div>

    <div class="run-panel" id="run-panel" role="tabpanel" aria-labelledby="run-tab-{activeTab}">
      {#if activeTab === 'overview'}
        <RunOverviewTab
          {run}
          setRun={(r) => { if (r.id === runIdInt) run = r; }}
          {pinned}
          {isAdmin}
          {readiness}
          publishing={publishing || unpublishing}
          {writing}
          {startWrite}
          onNavigateTab={gotoTab}
          onPublish={doPublish}
          onUnpublish={doUnpublish}
          onDatesRefused={(id, clashes) => {
            if (gone || id !== runIdInt) return false;
            showClashes('dates', clashes);
            return true;
          }}
          {onDeleteRun}
          {versionIsDisabled}
          onVersionOff={markVersionOff}
        />
      {:else if activeTab === 'progress'}
        <RunProgressTab runId={run.id} {isAdmin} isTeacher={isThisRunTeacher} blocks={blocks ?? []} />
      {:else if activeTab === 'submissions'}
        <RunSubmissionTab runId={run.id} {isAdmin} isTeacher={isThisRunTeacher} blocks={blocks ?? []}
                          {versionIsDisabled} onVersionOff={markVersionOff} />
      {:else if activeTab === 'roster'}
        <RunRosterTab
          runId={runIdInt!}
          runIsPublished={run.is_published}
          {isAdmin}
          {courseSlug}
          onNavigateToTab={(t) => void setTab(t, { focusTab: true })}
          {students}
          {groups}
          groupsEnabled={run.groups_enabled}
          {rosterPrefilter}
          {onPrefilterClear}
          onRefetchRosterData={refetchRosterData}
          onRefetchGroupsOnly={refetchGroups}
          onOpenImport={() => (showImportModal = true)}
          importOpen={showImportModal}
          {versionIsDisabled}
          onVersionOff={markVersionOff}
        />
      {:else if activeTab === 'groups'}
        <RunGroupsTab
          runId={runIdInt!}
          {groups}
          groupsEnabled={run.groups_enabled}
          onRefetchGroups={refetchGroups}
          onRefetchGroupsAndStudents={refetchGroupsAndStudents}
          course={course!}
          runIsPublished={run.is_published}
          onGotoOverview={() => void setTab('overview', { focusTab: true })}
          {versionIsDisabled}
          onVersionOff={markVersionOff}
        />
      {:else if activeTab === 'mini-projects'}
        <RunMiniProjectsTab
          runId={runIdInt!}
          runIsPublished={run.is_published}
          runGroupsEnabled={run.groups_enabled}
          runEndDate={run.end_date}
          {versionIsDisabled}
          {pinnedAvailable}
          blocks={blocks ?? []}
          miniProjects={miniProjects ?? []}
          onRefetchMiniProjects={refetchMiniProjects}
          onRefetchAssets={refetchAssets}
          onNavigateToTab={(t) => void setTab(t, { focusTab: true })}
          pendingEditTarget={pendingEditTarget}
          onPendingEditConsumed={() => (pendingEditTarget = null)}
          course={course!}
          onVersionOff={markVersionOff}
        />
      {:else if activeTab === 'assets'}
        <RunAssetsTab
          runId={runIdInt!}
          assets={assets ?? []}
          miniProjects={miniProjects ?? []}
          course={course!}
          {versionIsDisabled}
          onVersionOff={markVersionOff}
          onRefetchAssets={refetchAssets}
          onRefetchMiniProjects={refetchMiniProjects}
          onEditMiniProject={(mp) => void setTab('mini-projects', { editTarget: mp, focusTab: true })}
          onRefetchCourse={refetchCourse}
          blocks={blocks ?? []}
        />
      {:else if activeTab === 'teachers'}
        <RunTeachersTab runId={runIdInt!} {teachers} onRefetch={refetchTeachers} course={course!} />
      {/if}
    </div>
    {#if showImportModal}
      <RosterImportModal
        runId={runIdInt!}
        existingRoster={students}
        existingGroups={groups}
        onRefetchBeforeSubmit={refetchRosterData}
        onClose={closeImport}
        {versionIsDisabled}
        onVersionOff={markVersionOff}
      />
    {/if}
  {/if}
</div>

<PublishConflictsModal
  open={publishModalOpen}
  kind={refusedKind}
  conflicts={publishConflicts}
  onClose={() => { publishModalOpen = false; publishConflicts = []; }}
/>

<style>
  /* Lines up with the header's own side padding (AppHeader: 0 var(--space-3)). */
  .run-page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3) var(--space-3) var(--space-4); }
  .run-head { display: flex; flex-direction: column; gap: 8px; }
  .run-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .run-title-row h1 { margin: 0; font-size: 18px; font-weight: 600; color: var(--text); }
  .run-meta { margin: 0; font-family: var(--font-mono); font-size: 12px; color: var(--muted); }
  .run-banner-warn {
    margin: 12px 0 0;
    padding: 10px 12px;
    background: var(--status-needs-revision-bg);
    color: var(--status-needs-revision-fg);
    border-left: 3px solid var(--gold);
    border-radius: var(--radius);
    font-size: 13px;
  }
  .run-tabs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 16px; border-bottom: 1px solid var(--border-ground); /* D71: drawn on the page ground */ }
  .run-tab {
    padding: 9px 12px;
    background: transparent;
    border: 0;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    color: var(--muted);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }
  /* D72: a hovered tab shows its 2px line in the hairline's colour; only the selected
     tab's line is dark. The selected rule below must stay after this one. */
  .run-tab:hover { color: var(--text); border-bottom-color: var(--border-ground); }
  .run-tab[aria-selected='true'] { color: var(--text); border-bottom-color: var(--primary); }
  /* Forced colours paint every transparent line: at rest only the selected tab keeps one, over the row's line. */
  @media (forced-colors: active) {
    .run-tab { border-bottom-color: Canvas; margin-bottom: 0; }
    .run-tab[aria-selected='true'] { border-bottom-color: Highlight; margin-bottom: -1px; }
  }
  .run-panel { padding: 16px 0; }
</style>
