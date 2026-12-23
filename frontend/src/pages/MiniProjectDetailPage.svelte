<script lang="ts">
  // MiniProjectDetailPage — student-facing detail page (Tasks D5 + D6).
  //
  // D5 owns: page-mount sequencing (parallel loadCourse + fetchDetail),
  // header (breadcrumb + H1 + StatusPill + deadline summary), assignment
  // {@html} block with the externalLinks attachment (D58/D59), group context
  // (3 branches per spec §6 step 3 — D4 + F10), submission history block
  // (DESC, D15 Late-pill sibling-of-h3), and fetch-error full-page banner
  // (spec §6 step 7 — 403 / 404 / generic); Slice-4 (2026-09-06) restyled
  // every D5 block to artboard 9c.
  //
  // D6 owns: submit / resubmit section, the 4-state submit machine (C15),
  // client-side guard rails (.pdf + the saved size limit), error mapping per status
  // (400 / 401 / 403 / 409 / 503 / network), visibilitychange refetch with
  // single-flight gate (spec §6 step 6), write-back into
  // currentCourse.miniProjectsByBlockId guarded by the slug snapshot (F6),
  // and the sr-only aria-live status announcer rendered OUTSIDE the
  // {#if isLoading}/{#if data} branching for stable DOM identity (C16).
  //
  // Spec: docs/superpowers/specs/2026-06-15-mp-in-blocks-design.md §6.

  import Avatar from '../components/ui/Avatar.svelte';
  import { ApiError } from '../lib/api';
  import {
    submit,
    LATEST_STATUS_META,
    REASON_LABELS,
  } from '../lib/studentMiniProjects';
  import { overUploadLimit, overLimitSentence, tooLargeSentence } from '../lib/uploadLimit.svelte';
  import { externalLinks } from '../lib/externalLinks';
  import type { StudentMiniProjectDetail } from '../lib/types';
  import StatusPill from '../components/course/StatusPill.svelte';
  import Skeleton from '../components/ui/Skeleton.svelte';
  import ErrorState from '../components/ui/ErrorState.svelte';
  import Button from '../components/ui/Button.svelte';
  import { currentCourse } from '../stores/currentCourse.svelte';
  import { isOtherAccount, own, useStudentSource } from '../lib/studentSource';
  import { pushToast } from '../stores/toasts.svelte';
  import { navigate } from '../lib/router.svelte';
  import { routeClick } from '../lib/routeClick';
  import { formatLocalWithTz } from '../lib/datetime';
  import { formatFileSize } from '../lib/format';

  let { courseSlug, blockSlug }: { courseSlug: string; blockSlug: string } = $props();

  const source = useStudentSource();
  // Only this page's course: the store may still hold another page's.
  const course = $derived(currentCourse.value?.key === source.key(courseSlug) ? currentCourse.value : null);

  let data: StudentMiniProjectDetail | null = $state(null);
  // Bound to the native <input type="file"> so the success path can reset
  // its value — browsers ignore re-picking an identical filename when the
  // input's stored value isn't cleared.
  let fileInputEl: HTMLInputElement | undefined = $state();
  // VoiceOver skips the wrapping label of a file field: the drop line names it.
  const uid = $props.id();
  const dropLabelId = `${uid}-drop`;
  let fetchError: ApiError | null = $state(null);
  let isLoading = $state(true);

  // D6 — submit-flow state machine (decision C15). 4 explicit states:
  // 'idle' (default), 'submitting' (POST in flight; controls disabled),
  // 'error' (banner shown; file kept for retry-without-re-pick),
  // 'success' (no banner; next file pick → 'idle').
  type SubmitState = 'idle' | 'submitting' | 'error' | 'success';
  let submitState: SubmitState = $state('idle');
  let selectedFile: File | null = $state(null);
  let submitErrorMessage: string | null = $state(null);
  // Drives the Retry button on network/503 banners.
  let submitErrorIsNetwork = $state(false);
  // Slice-4 D5 — drop-zone highlight. Drag handlers below cancel the browser's
  // default FIRST and unconditionally (an uncancelled drop opens the file and
  // navigates away), then gate everything else on not submitting.
  let isDragOver = $state(false);
  // The chosen file was dropped because the student is in another group now.
  let movedNotice = $state(false);

  // Goes up when a mini-project is opened or left, so a late upload knows its page is gone.
  let visit = 0;

  // What a chosen file is for: the run, mini-project and group shown.
  function place(d: StudentMiniProjectDetail): string {
    return `${d.run_id}/${d.mp_id}/${d.group?.id ?? ''}`;
  }

  // The place the chosen file was picked for.
  let filePlace = '';
  // The place shown when the file chooser was opened.
  let chooserPlace = '';

  // Counts the tries, so a late reload knows a newer one has started.
  let tries = 0;

  function dropFile(): void {
    selectedFile = null;
    // Without this the browser fires no `change` when the same file is picked again.
    if (fileInputEl) fileInputEl.value = '';
  }

  function dropForMove(): void {
    dropFile();
    movedNotice = true;
    submitErrorMessage = null;
    submitState = 'idle';
  }

  // Single-flight guard shared by initial load + visibility-driven refetches.
  // The spec mandates "skip if already fetching" (line 805) — using one flag
  // means an in-flight visibility refetch can't race the initial mount fetch,
  // and a focus burst can't fan out to multiple requests.
  let refetchInFlight = false;

  // Monotonic sequence number — guards the data / fetchError writes inside
  // refetchDetail so an older response can't overwrite a newer one when
  // post-submit + visibility refetches interleave. Plain `let` (not $state):
  // pure internal bookkeeping, never read from reactive scope.
  let lastRefetchId = 0;

  // Shared refetch helper — used by the initial-load $effect AND by the
  // submit handler's success/409 paths AND by the visibilitychange listener.
  // Stale-write guarded against slug changes and the AbortController. Sets
  // the shared `refetchInFlight` single-flight gate so a second visibility
  // event mid-fetch is a no-op. Writes are gated by `lastRefetchId` so an
  // older overlapping refetch can never clobber a newer one's result.
  function refetchDetail(
    startedCourseSlug: string,
    startedBlockSlug: string,
    controller: AbortController,
    options: { onLoadingDone?: boolean } = {},
  ): Promise<void> {
    refetchInFlight = true;
    const id = ++lastRefetchId;
    return source.fetchDetail(startedCourseSlug, startedBlockSlug)
      .then((res) => {
        if (id !== lastRefetchId) return;
        if (startedCourseSlug !== courseSlug || startedBlockSlug !== blockSlug) return;
        if (controller.signal.aborted) return;
        data = res;
        fetchError = null;
        // An upload on its way decides itself what to say.
        if (selectedFile !== null && filePlace !== place(res) && submitState !== 'submitting') dropForMove();
      })
      .catch((e: unknown) => {
        if (id !== lastRefetchId) return;
        if (controller.signal.aborted) return;
        if (startedCourseSlug !== courseSlug || startedBlockSlug !== blockSlug) return;
        if (e instanceof DOMException && e.name === 'AbortError') return;
        if (e instanceof ApiError) {
          if (e.status === 401) return; // emitUnauthorized handled by api.ts
          fetchError = e;
          return;
        }
        // Network / unexpected — surface as a synthetic 0 so the banner falls
        // through to the generic copy.
        fetchError = new ApiError(0, 'Network error');
      })
      .finally(() => {
        // Only the LATEST refetch may reopen the single-flight gate. If a
        // newer refetch has started, leave `refetchInFlight=true` — that
        // newer call will clear it in its own `.finally`.
        if (id === lastRefetchId) refetchInFlight = false;
        if (!options.onLoadingDone) return;
        if (controller.signal.aborted) return;
        if (startedCourseSlug !== courseSlug || startedBlockSlug !== blockSlug) return;
        isLoading = false;
      });
  }

  // Prop-reactive load: `$effect` re-runs whenever `courseSlug` or `blockSlug`
  // changes (router preserves the component instance across same-page route
  // changes — onMount would only fire once and miss the new slugs). Plan
  // line 1541 mandates `$effect` for this initial-load wiring.
  $effect(() => {
    // Snapshot BOTH slugs at effect start — stale-write guard for any
    // in-flight response that lands after a navigation. Mirrors
    // stores/currentCourse.svelte.ts:53.
    const startedCourseSlug = courseSlug;
    const startedBlockSlug = blockSlug;
    const controller = new AbortController();

    // Reset loading flag on every run so a navigation between MP pages
    // shows the loading state again.
    isLoading = true;
    data = null;
    fetchError = null;

    // A file is for the mini-project it was chosen on.
    visit += 1;
    selectedFile = null;
    submitState = 'idle';
    submitErrorMessage = null;
    movedNotice = false;

    // Fire both fetches in parallel; they're independent.
    // - loadCourse: breadcrumb context only. Non-fatal — toast on hard errors,
    //   silent on AbortError, let auth-bounce propagate via emitUnauthorized.
    // - fetchDetail: page body. Hard error → fetchError full-page banner.
    void source.load(startedCourseSlug).catch((e: unknown) => {
      // Drop stale toast: navigation past this fetch (slug change or unmount).
      // Without this guard, same-course block navigation attaches a second
      // .catch to the shared in-flight promise → duplicate toasts on failure.
      if (controller.signal.aborted) return;
      if (startedCourseSlug !== courseSlug || startedBlockSlug !== blockSlug) return;
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (e instanceof ApiError && e.status === 401) return; // auth bounce
      pushToast("Couldn't load course details.", 'error');
    });

    void refetchDetail(startedCourseSlug, startedBlockSlug, controller, { onLoadingDone: true });

    // D6 — visibilitychange refetch (spec §6 step 6). When the tab is
    // brought back into focus, re-pull the detail so a stale page doesn't
    // miss a teacher's just-pushed evaluation. Single-flight via
    // `refetchInFlight` (the shared gate the initial fetch above already
    // toggled).
    const onVisChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (refetchInFlight) return;
      if (startedCourseSlug !== courseSlug || startedBlockSlug !== blockSlug) return;
      void refetchDetail(startedCourseSlug, startedBlockSlug, controller);
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      controller.abort();
      visit += 1;
    };
  });

  // D70: the block's crumb, numbered by its place in the course as the player
  // and the course page number it.
  const currentBlock = $derived(
    data ? (course?.blocks.find((b) => b.id === data!.block_id) ?? null) : null,
  );
  const blockNo = $derived(currentBlock ? (course?.blocks.indexOf(currentBlock) ?? -1) + 1 : 0);

  // D16 — empty/whitespace block_title falls back to "Untitled block".
  const titleForHeading = $derived.by(() => {
    if (!data) return '';
    return data.block_title.trim() || 'Untitled block';
  });

  // Deadline row. D80 (user): ONE deadline -- the soft one, or the hard one
  // only when no soft one is set (the hard deadline is a hidden grace window);
  // D81: the server picks it and sends `deadline`, `deadline_kind`,
  // `deadline_open`, never the hard one. In a revision it is the resubmission
  // deadline, in the page's one amber. Past it while the window is still open
  // and with work to submit, the line reads "Overdue since" in crimson. The
  // row renders only when there is a deadline.
  //
  // `$derived.by` and not a bare `$derived(expr)`: `data` is declared
  // `let data: StudentMiniProjectDetail | null = $state(null)`, so TS narrows it
  // to `null` at the declaration site and every later assignment happens inside
  // a closure it does not follow -- a top-level `data !== null && data.x` then
  // narrows to `never`. Reading `data` inside a closure restores the
  // annotation, which is why every other derived in this file uses `.by`.
  const deadline = $derived.by(() => {
    if (data === null || data.deadline === null || data.deadline_kind === null) return null;
    const at = data.deadline;
    const toSubmit = data.latest_status === 'not_submitted' || data.latest_status === 'rejected'
      || data.latest_status === 'pending_group_assignment';
    const overdue = data.deadline_kind === 'due' && toSubmit && data.deadline_open
      && new Date(at).getTime() < Date.now();
    return { kind: data.deadline_kind, at, overdue };
  });

  // The deadline line's relative text (forward/passed), for the one deadline
  // the row shows (D80).
  //
  // IMPORTANT: branch on the RAW millisecond diff sign BEFORE rounding —
  // `Math.round(-1h / 24h)` is `-0` which compares `>= 0` and would
  // mislabel a deadline 1 hour ago as "0 days remaining" instead of
  // "passed 0 days ago".
  function formatRelativeDeadline(iso: string): string {
    const formatted = formatLocalWithTz(iso);
    const diffMs = new Date(iso).getTime() - Date.now();
    const dayMs = 86_400_000;
    if (diffMs >= 0) {
      const days = Math.round(diffMs / dayMs);
      return `${formatted} — ${days} day${days === 1 ? '' : 's'} remaining`;
    }
    const passed = Math.round(-diffMs / dayMs);
    return `${formatted} — passed ${passed} day${passed === 1 ? '' : 's'} ago`;
  }

  // Fetch-error banner copy — spec §6 step 7.
  const fetchErrorMessage = $derived.by(() => {
    if (!fetchError) return null;
    if (fetchError.status === 403) {
      return 'This mini-project is no longer accessible. The run may have been closed.';
    }
    if (fetchError.status === 404) {
      return "This mini-project doesn't exist or has been unpublished.";
    }
    return "Couldn't load mini-project.";
  });

  // Group member ordering: current user always first, labelled "(you)".
  const orderedMembers = $derived.by(() => {
    if (!data?.group) return [];
    const members = data.group.members;
    const me = members.find((m) => m.is_me);
    const others = members.filter((m) => !m.is_me);
    return me ? [me, ...others] : [...members];
  });

  // Maps the 4-value evaluation `result` literal to its student-facing
  // label. LATEST_STATUS_META is the single source of truth for status copy
  // (rejected / major_revision / minor_revision / accepted keys all exist
  // in the meta map).
  type EvalResult = 'rejected' | 'major_revision' | 'minor_revision' | 'accepted';
  function evaluationResultLabel(result: EvalResult): string {
    return LATEST_STATUS_META[result].label;
  }

  // ---- D6 — submit flow ----

  // Heading copy switches when the student is in a revision state — the
  // existing submissions are still in history, so "Submit revision" reads
  // more honestly than "Submit".
  const submitHeading = $derived.by(() => {
    if (!data) return 'Submit';
    if (data.latest_status === 'major_revision' || data.latest_status === 'minor_revision') {
      return 'Submit revision';
    }
    return 'Submit';
  });

  // Click-eligibility: only enable in {idle, error}. Excluding 'success'
  // blocks the double-submit window between state-set and the next user
  // file pick (which transitions back to 'idle' via handleFileChange).
  const canSubmitClick = $derived.by(() => {
    return selectedFile !== null && (submitState === 'idle' || submitState === 'error');
  });

  // Single entry point for a picked OR dropped file (D5): selectedFile is the
  // one source of truth for what gets submitted; the .pdf / size guards run
  // in handleSubmit, so both paths get them identically.
  function acceptFile(f: File | null): void {
    selectedFile = f;
    if (f !== null && data !== null) {
      filePlace = place(data);
      movedNotice = false;
    }
    // Spec line 781: picking a new file in 'error' does NOT clear the banner
    // or change state — the student may want to retry with the same file
    // after seeing the error. Only the transition out of 'success' is here.
    if (submitState === 'success') submitState = 'idle';
  }

  function handleFileChange(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    acceptFile(input.files && input.files.length > 0 ? input.files[0] : null);
    if (selectedFile !== null && chooserPlace !== '' && chooserPlace !== filePlace) dropForMove();
  }

  // While submitting the zone does not accept the drag: the window's
  // cancelFileDrag then shows the no-drop cursor and keeps the file from opening.
  function handleDragOver(e: DragEvent): void {
    if (submitState === 'submitting') return;
    e.preventDefault();
    isDragOver = true;
  }

  // A file dropped beside the zone would make the browser open it in place of
  // the page. While the page is mounted, a drag carrying files is cancelled
  // anywhere on the window; the zone's own handlers run first and pick the file.
  // Beside the zone (nothing has accepted the drag yet) the cursor shows that a
  // drop does nothing.
  function cancelFileDrag(e: DragEvent): void {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    if (e.type === 'dragover' && !e.defaultPrevented) e.dataTransfer.dropEffect = 'none';
    e.preventDefault();
  }

  function handleDragLeave(): void {
    isDragOver = false;
  }

  function handleDrop(e: DragEvent): void {
    e.preventDefault();
    isDragOver = false;
    if (submitState === 'submitting') return;
    const f = e.dataTransfer?.files?.[0] ?? null;
    if (f === null) return;   // a fileless drop (text, a URL) changes nothing
    // An ACCEPTED drop clears the native input: after pick A → drop B, re-picking
    // A must fire `change` (browsers suppress it for an identical stored value),
    // else Submit would silently send B. Programmatic `.value = ''` fires no
    // `change`, so this cannot re-enter acceptFile.
    if (fileInputEl) fileInputEl.value = '';
    acceptFile(f);
  }

  async function handleSubmit(): Promise<void> {
    if (!data || data.group === null) return;
    if (selectedFile === null) return;
    const thisTry = ++tries;

    // Client-side guard rails. Backend is the source of truth; these checks
    // simply avoid a round-trip for the obvious cases.
    const file = selectedFile;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      submitErrorMessage = 'Only PDF files are accepted.';
      submitErrorIsNetwork = false;
      submitState = 'error';
      return;
    }
    if (overUploadLimit(file.size)) {
      submitErrorMessage = overLimitSentence(file.name);
      submitErrorIsNetwork = false;
      submitState = 'error';
      return;
    }

    submitState = 'submitting';
    submitErrorMessage = null;
    submitErrorIsNetwork = false;

    const startedCourseSlug = courseSlug;
    const startedBlockSlug = blockSlug;
    const startedVisit = visit;

    try {
      const { mp_id: mpId, group: { id: groupId } } = data;
      await own((userId) => submit(mpId, file, groupId, userId));
    } catch (e: unknown) {
      if (isOtherAccount(e)) return;                 // the app reloads for them
      if (startedVisit !== visit) {
        if (!(e instanceof ApiError && e.status === 401)) {
          pushToast("Your file wasn't handed in. Open the mini-project and try again.", 'error');
        }
        return;
      }
      if (e instanceof ApiError && e.errorCode === 'group_changed') {
        dropForMove();
        void refetchDetail(startedCourseSlug, startedBlockSlug, new AbortController());
        return;
      }
      if (data && place(data) !== filePlace) {       // a refresh during the upload brought the new group
        dropForMove();
        return;
      }
      if (e instanceof ApiError) {
        if (e.status === 401) {
          // Auth bounce already emitted by the wire layer; no banner.
          return;
        }
        if (e.status === 409) {
          // Spec line 794 — race: refetch detail, transition to idle so the
          // freshly-loaded state drives the next decision.
          submitErrorMessage = 'Submission state changed — refreshing.';
          submitErrorIsNetwork = false;
          submitState = 'error';
          // Kick a refetch; on success, drop back to idle so the banner clears.
          const controller = new AbortController();
          void refetchDetail(startedCourseSlug, startedBlockSlug, controller).then(() => {
            if (startedVisit !== visit || thisTry !== tries) return;
            submitErrorMessage = null;
            submitState = 'idle';
          });
          return;
        }
        if (e.status === 403) {
          submitErrorMessage = 'Permission lost — refresh.';
          submitErrorIsNetwork = false;
          submitState = 'error';
          void refetchDetail(startedCourseSlug, startedBlockSlug, new AbortController());   // moved to another run?
          return;
        }
        if (e.status === 400) {
          submitErrorMessage = typeof e.detail === 'string' ? e.detail : e.displayMessage;
          submitErrorIsNetwork = false;
          submitState = 'error';
          return;
        }
        if (e.status === 503) {
          submitErrorMessage = "The upload didn't go through. Nothing has been lost — retrying sends the same file.";
          submitErrorIsNetwork = true;
          submitState = 'error';
          return;
        }
        if (e.status === 413) {
          // Settings D11a: the server's sentence, or the proxy's limit.
          submitErrorMessage = tooLargeSentence(e);
          submitErrorIsNetwork = false;
          submitState = 'error';
          return;
        }
        // Other 4xx/5xx — backend copy.
        submitErrorMessage = e.displayMessage;
        submitErrorIsNetwork = false;
        submitState = 'error';
        return;
      }
      // Non-ApiError (network / AbortError / unexpected).
      if (e instanceof DOMException && e.name === 'AbortError') {
        // Page tearing down — leave state alone, the unmount cleanup handles it.
        return;
      }
      submitErrorMessage = "The upload didn't go through. Nothing has been lost — retrying sends the same file.";
      submitErrorIsNetwork = true;
      submitState = 'error';
      return;
    }

    // 201 — success. Order matters here:
    //  1. Refetch the detail FIRST (state stays 'submitting' → button stays
    //     disabled while the network call is in flight).
    //  2. Write-back into the course snapshot for the block-link cache.
    //  3. Clear selectedFile + native input value so the same file can be
    //     re-picked after success.
    //  4. Flip submitState → 'success' LAST — only after everything has
    //     quiesced. canSubmitClick keeps the button disabled in 'success',
    //     so the user can't double-submit during the window before they
    //     pick a new file (which transitions back to 'idle').
    if (startedVisit !== visit) return;
    const controller = new AbortController();
    await refetchDetail(startedCourseSlug, startedBlockSlug, controller);
    if (startedVisit !== visit) return;
    if (data && place(data) !== filePlace) pushToast('Your file was handed in for your previous group.');
    const fresh = data;
    if (fresh !== null) {
      // F6: only write back when the visible store still matches the course
      // the page was mounted on; the user may have switched courses mid-flight.
      if (course !== null) {
        const item = course.miniProjectsByBlockId[String(fresh.block_id)];
        if (item) item.latest_status = fresh.latest_status;
      }
    }
    dropFile();
    submitState = 'success';
  }

  // Status label used by the sr-only aria-live region. Reads from
  // LATEST_STATUS_META so the single source of truth is shared with the
  // visible StatusPill. When data is null (loading), report a stable
  // placeholder so the live region's text changes only on real state changes.
  const statusLiveLabel = $derived.by(() => {
    if (!data) return 'Loading';
    return LATEST_STATUS_META[data.latest_status].label;
  });
</script>

<svelte:window ondragover={cancelFileDrag} ondrop={cancelFileDrag} />

<div class="page">
  <div class="mp-col">
    <!--
      C16 — sr-only aria-live status announcer. MUST live OUTSIDE the
      {#if isLoading}/{#if data} branching so its DOM node identity stays
      stable across state transitions (the AT shouldn't re-read the whole
      region just because data flipped from loading→loaded). The text reads
      from `statusLiveLabel`, which is a pure derived view of data.latest_status.
    -->
    <div class="sr-only" aria-live="polite" data-testid="sr-live">Status: {statusLiveLabel}</div>

    {#if isLoading}
      <Skeleton rows={4} />
    {:else if fetchErrorMessage !== null}
      <div data-testid="fetch-error-banner">
        <ErrorState variant="page" title="Mini-project unavailable" message={fetchErrorMessage}>
          {#snippet action()}
            <Button variant="secondary" onclick={() => navigate(source.courseBase(courseSlug))}>Back to course</Button>
          {/snippet}
        </ErrorState>
      </div>
    {:else if data}
      <!-- D70: the player's breadcrumb (SequencePlayer `crumbs`), ending in the page:
           course / "{n}. {block}" / Mini-project. -->
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <!-- The course crumb waits for its own course: while it loads, after a
             failed load or a move from another course, no empty or stale link. -->
        {#if course}
          <a href={source.courseBase(courseSlug)}
            onclick={(e) => routeClick(e, source.courseBase(courseSlug))}>{course.course.name}</a>
          <span class="sep" aria-hidden="true">/</span>
        {/if}
        {#if currentBlock}
          <span class="crumb">{blockNo}. {currentBlock.title}</span>
          <span class="sep" aria-hidden="true">/</span>
        {/if}
        <span class="current" aria-current="page">Mini-project</span>
      </nav>
      <!-- D56: the white reading sheet; the crumbs stay on the ground, as the player's do. -->
      <div class="sheet">
        <header>
          <div class="title-row">
            <h1>Mini-project — {titleForHeading}</h1>
            <StatusPill status={data.latest_status} />
          </div>
          {#if deadline}
            <div class="deadlines">
              {#if deadline.kind === 'resubmit'}
                <p class="deadline deadline-resub"><strong>Resubmission deadline</strong> · {formatRelativeDeadline(deadline.at)}</p>
              {:else if deadline.overdue}
                <p class="deadline deadline-overdue"><strong>Overdue since</strong> {formatLocalWithTz(deadline.at)}</p>
              {:else}
                <p class="deadline"><strong>Deadline</strong> · {formatRelativeDeadline(deadline.at)}</p>
              {/if}
            </div>
          {/if}
        </header>

        <!-- D69: one body grid. Wide windows put the group and submit cards in a
             right column beside the assignment and the history; narrow ones keep
             this DOM order, which is also the reading order. -->
        <div class="mp-body" class:has-history={data.submission_history.length > 0}>
          <section class="assignment">
            <h2>Assignment</h2>
            <!-- D58/D59: the attachment and {@html} on the SAME div, so the links follow a content change; data-testid is the test seam. -->
            <div class="assignment-html prose" data-testid="assignment-html" {@attach externalLinks(data.assignment_html)}>
              {@html data.assignment_html}
            </div>
          </section>

          <div class="mp-side">
            <section class="group-block">
              <h2>Your group</h2>
              {#if data.group === null && source.readOnly}
                <p class="members">You were not in a group.</p>
              {:else if data.group === null}
                <!-- D4 friendly banner. -->
                <p class="members">You're not yet assigned to a group. Once your teacher assigns you, you'll be able to submit.</p>
              {:else if data.group.members.length === 1}
                {@const me = data.group.members[0]}
                <p class="members">Group {data.group.name} — <span class="person-inline"><Avatar src={me.photo} size={20} /><strong>{me.full_name} (you)</strong></span> — you're the only member so far.</p>
              {:else}
                <p class="members">
                  Group {data.group.name} —
                  {#each orderedMembers as m, i (m.user_id)}{#if i > 0}{' '}{/if}<!-- The comma stays with its name. --><span class="person-inline"><Avatar src={m.photo} size={20} /><span>{#if m.is_me}<strong>{m.full_name} (you)</strong>{:else}{m.full_name}{/if}{i < orderedMembers.length - 1 ? ',' : ''}</span></span>{/each}
                </p>
              {/if}
              {#if data.group?.is_disabled && !source.readOnly}
                <!-- The disabled meaning is carried by this line alone (Constraint 2: no opacity dim). -->
                <p class="group-notice">This group is disabled — contact your teacher.</p>
              {/if}
            </section>

            {#if movedNotice && data.group !== null}
              <div data-testid="mp-moved">
                <ErrorState title="You have been moved to another group." message="Check the page and hand in again." />
              </div>
            {/if}

            <!-- D6 — submit / resubmit section. Renders ONLY when the group is
                 assigned. When can_submit=false, render the reason banner only —
                 no file picker, no submit button. A past run has no section. -->
            {#if data.group !== null && !source.readOnly}
              <section class="submit-block" class:can={data.can_submit === true} data-testid="mp-submit-section">
                {#if data.can_submit === true}
                  <h2>{submitHeading}</h2>
                  <div class="submit-row">
                    <label
                      class="drop"
                      class:dragover={isDragOver}
                      class:has-file={selectedFile !== null}
                      ondragover={handleDragOver}
                      ondragleave={handleDragLeave}
                      ondrop={handleDrop}
                    >
                      <input
                        type="file"
                        accept="application/pdf"
                        data-testid="mp-file-input"
                        aria-labelledby={dropLabelId}
                        disabled={submitState === 'submitting'}
                        onclick={() => { chooserPlace = data ? place(data) : ''; }}
                        onchange={handleFileChange}
                        bind:this={fileInputEl}
                      />
                      <span class="drop-label" id={dropLabelId}>{selectedFile !== null ? selectedFile.name : 'Drop a PDF or click to pick'}</span>
                    </label>
                    <Button
                      variant="primary"
                      disabled={!canSubmitClick}
                      loading={submitState === 'submitting'}
                      onclick={handleSubmit}
                      title={selectedFile === null && submitState !== 'submitting' ? 'Pick a PDF first' : undefined}
                    >
                      {submitState === 'submitting' ? 'Submitting…' : 'Submit'}
                    </Button>
                  </div>
                  {#if submitState === 'error' && submitErrorMessage !== null}
                    <div class="submit-error" data-testid="mp-submit-error">
                      <ErrorState title="Couldn't submit" message={submitErrorMessage} onretry={submitErrorIsNetwork ? handleSubmit : undefined} />
                    </div>
                  {/if}
                {:else if data.can_submit_reason_if_not !== null}
                  <div class="precondition" data-testid="mp-cannot-submit">{REASON_LABELS[data.can_submit_reason_if_not]}</div>
                {/if}
              </section>
            {/if}
          </div>

          {#if data.submission_history.length > 0}
            <section class="history">
              <h2>Submission history</h2>
              {#each data.submission_history as entry (entry.submission_id)}
                <section class="history-entry">
                  <!-- D15 (restated in Slice-4 enumerated 19): the Late pill is never inside <h3>;
                       its parent is .pills, the h3's sibling. -->
                  <div class="history-entry-header">
                    <h3>Submission <span class="mono">{entry.submission_number}</span></h3>
                    <span class="entry-meta mono">{formatLocalWithTz(entry.submitted_at)} · <span class="person-inline"><Avatar src={entry.submitted_by_photo} size={20} /><span>{entry.submitted_by_full_name}{entry.submitter_is_me ? ' (you)' : ''}</span></span></span>
                    <span class="pills">
                      <!-- D80 (user): a resubmission is bound only by its resubmission
                           deadline, past which the server refuses it, so it is never late
                           (D81: the server no longer marks it; kept for safety). The title
                           names no date: the page knows only the one deadline. -->
                      {#if entry.is_late && !entry.is_resubmission}
                        <span class="pill pill-late" title="Submitted late">Late</span>
                      {/if}
                      {#if entry.evaluation}
                        <StatusPill status={entry.evaluation.result} />
                      {/if}
                    </span>
                  </div>
                  <div class="history-entry-body">
                    <div class="file">
                      <span class="file-kind mono" aria-hidden="true">PDF</span>
                      <span class="file-name">
                        <span class="name">{entry.filename}</span>
                        <span class="size mono">{formatFileSize(entry.file_size)}</span>
                      </span>
                      <a class="dl" href="/api/submissions/{entry.submission_id}/file" download title="Download" aria-label="Download {entry.filename}">
                        <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="3" x2="8" y2="10.6"/><polyline points="4.8,7.6 8,10.8 11.2,7.6"/><line x1="3.4" y1="13" x2="12.6" y2="13"/></svg>
                      </a>
                    </div>
                    {#if entry.evaluation}
                      {@const ev = entry.evaluation}
                      <div class="feedback {ev.result === 'rejected' ? 'rejected' : ev.result === 'accepted' ? 'accepted' : 'needs-revision'}">
                        <!-- Separators as string expressions: Svelte trims whitespace at block edges, and a
                             bare " · score " as the first node of the {#if} would lose its leading space. -->
                        <p class="feedback-meta">{evaluationResultLabel(ev.result)}{#if ev.score !== null}{' · score '}<span class="mono">{ev.score}/100</span>{/if}{' · '}<span class="person-inline"><Avatar src={ev.evaluated_by_photo} size={20} /><span>{ev.evaluated_by_full_name},</span></span>{' '}<span class="mono">{formatLocalWithTz(ev.evaluated_at)}</span></p>
                        <p class="feedback-text">{ev.feedback_text || 'No written feedback'}</p>
                        {#if ev.has_feedback_file}
                          <a class="feedback-file text-action" href="/api/evaluations/{ev.eval_id}/feedback-file" download>Download feedback</a>
                        {/if}
                      </div>
                    {/if}
                  </div>
                </section>
              {/each}
            </section>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  /* The shared page column (--page-max), so the content starts under the logo
     (6a Safari pass). D68: .mp-col sets no width, so the sheet is as wide as the
     player's; the assignment text keeps the player's 652px measure (below).
     Vertical padding is ref 1265's. */
  .page { max-width: var(--page-max); margin: 0 auto; padding: 18px var(--space-3) 24px; }
  /* D56: the player's sheet declarations (with D62's 2px border). The cards
     inside keep their own border and fill and read as bordered sections. */
  .sheet { background: var(--surface); border: 2px solid var(--border); border-radius: var(--radius-lg); padding: 16px 20px 20px; min-height: 200px; }
  /* The last card's own margin would add to the sheet's bottom padding. */
  .sheet > :last-child { margin-bottom: 0; }
  header { display: flex; flex-direction: column; }
  /* Breadcrumb — ref 1267. base.css paints links --primary; the crumbs read as chrome. */
  .breadcrumb { display: flex; align-items: baseline; /* D70: the player's; the bold last crumb is 14px */ gap: 8px; font-size: 12.5px; color: var(--muted); margin-bottom: 10px; /* ref 1267 */ flex-wrap: wrap; }
  /* 5(c): the crumbs are flex items, and `min-width:auto` refuses to shrink below their
     content — min-width:0 lets the cell shrink under a long unbroken course or block title
     and overflow-wrap:anywhere lets the token itself break. Without the pair a 320px viewport
     scrolls horizontally; the `.title-row h1` rule below is the same pairing for its sibling row. */
  .breadcrumb a { color: var(--muted); min-width: 0; overflow-wrap: anywhere; }
  .breadcrumb a:hover { color: var(--text); text-decoration: underline; /* the player's crumb hover (SequencePlayer .crumbs a:hover) */ }
  .breadcrumb .sep { color: var(--faint); /* ref 1267 — separators are the token's documented role */ }
  .breadcrumb .crumb { min-width: 0; overflow-wrap: anywhere; /* 5(c): same pairing as `.breadcrumb a` */ }
  .breadcrumb .current { color: var(--text); font-size: 14px; font-weight: 600; /* D70: the player's last crumb */ min-width: 0; overflow-wrap: anywhere; /* 5(c): same pairing as `.breadcrumb a` */ }
  .title-row { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; /* ref 1268 */ flex-wrap: wrap; /* 320px viewports: a long block title + the nowrap pill need it */ }
  .title-row h1 { flex: 1; min-width: 0; overflow-wrap: anywhere; /* 5(c): a long unbreakable title shrinks instead of pushing the pill out (PageItem.svelte:80 precedent) */ }
  .title-row:only-child { margin-bottom: 18px; /* no deadline row: the header keeps the space .deadlines would give */ }
  .deadlines { display: flex; align-items: center; gap: 14px; margin-bottom: 18px; /* ref 1272 */ flex-wrap: wrap; /* 5(b); D80 left one line in the row */ }
  .deadline { font-size: 12.5px; color: var(--muted); margin: 0; /* ref 1273 */ }
  .deadline strong { font-weight: 600; }
  .deadline-resub { color: var(--status-needs-revision-fg); /* ref 1273 — the one amber: names the revision the student must act on */ }
  .deadline-overdue { color: var(--danger); /* D80: past the one deadline, a submission still possible */ }
  /* Assignment card — ref 1277-1280. Its content is styled by content.css
     (`.prose`, Polish 2 D51); the box keeps ref 1279's metrics, so lists,
     quotes and headings inherit them. */
  /* D69 (Polish 2 Safari pass): the body grid. The group and submit cards stand in a
     300px column on the right, beside the assignment and the history below it; the
     1fr history row takes any height the side column adds. The gap spaces the cards,
     so they keep no margins. Without a history there is no second row (and no gap
     below the assignment). At 880px and under it is one column in DOM order. */
  .mp-body { display: grid; grid-template-columns: minmax(0, 1fr) 300px; grid-template-areas: "main side" "hist side"; grid-template-rows: auto 1fr; gap: 14px; align-items: start; }
  .mp-body:not(.has-history) { grid-template-areas: "main side"; grid-template-rows: auto; }
  @media (max-width: 880px) {
    .mp-body { display: flex; flex-direction: column; align-items: stretch; /* the grid's start would shrink each card to its content */ }
  }
  .assignment { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); padding: 16px 18px; /* ref 1277 */ grid-area: main; }
  .assignment h2 { font-size: 14px; margin: 0 0 8px; /* ref 1278 */ }
  .assignment-html { overflow-wrap: anywhere; font-size: 14px; line-height: 1.65; color: var(--text-2); /* ref 1279 */ max-width: 652px; /* D68: the player's reading measure */ }
  /* Group + submit cards — ref 1284-1285, stacked in the side column (D69). */
  .mp-side { grid-area: side; display: flex; flex-direction: column; gap: 14px; }
  .group-block, .submit-block { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); padding: 14px 16px; /* ref 1284 */ }
  .group-block h2, .submit-block h2 { font-size: 13px; margin: 0 0 8px; /* ref 1285 */ }
  .members { font-size: 13px; line-height: 1.7; color: var(--text-2); margin: 0; /* ref 1286 */ overflow-wrap: anywhere; /* a long unbroken name wraps */ }
  .group-notice { font-size: 12.5px; color: var(--text-3); margin: 6px 0 0; /* 5(b): the hint scale; `.notice` is scoped in InteractiveAppItem, hence the name */ }
  /* Submit card, can submit — ref 1288-1293. The only card with an emphasised border: it is the one action on the page. */
  .submit-block.can { border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); /* ref 1288 */ }
  .submit-block.can h2 { margin-bottom: 9px; /* ref 1289 */ }
  .submit-row { display: flex; align-items: center; gap: 9px; /* ref 1290 */ }
  .drop { position: relative; /* anchors the absolutely-positioned hidden input (Login.svelte:134) */ flex: 1; display: flex; align-items: center; gap: 8px; min-width: 0; border: 2px dashed var(--border-strong); border-radius: var(--radius); padding: 4px 9px; font-size: 12.5px; color: var(--muted); /* ref 1291 */ cursor: pointer; }
  .drop > * { pointer-events: none; /* 5(c): dragleave fires when the pointer crosses onto a child, which would blink the highlight between dragover ticks; with the children inert the label is the only drag target. Click-to-pick is unaffected — label activation reaches the input through label semantics, not hit-testing */ }
  .drop input { position: absolute; width: 1px; height: 1px; opacity: 0; margin: -1px; }        /* visually-hidden file input (sr-only, not a disabled treatment — Login.svelte:137 idiom) */
  .drop.has-file .drop-label { color: var(--text); overflow-wrap: anywhere; /* a picked filename is content, not a hint */ }
  .drop.dragover { border-color: var(--primary); background: var(--primary-soft); /* 5(b): the affordance the artboard cannot show */ }
  .drop input:focus-visible { box-shadow: none; }                                                /* a no-op since Polish 2 (the field rule skips this input); kept for Polish 3 */
  .drop:has(input:focus-visible) { box-shadow: inset 0 0 0 2px var(--primary); }                 /* redraw it on the label */
  /* Forced-colors drops background-color AND box-shadow: restore the focus ring and the
     drag highlight with outlines (forced-colors keeps outlines). Highlight is a system colour
     under Constraint 1's forced-colors exemption. */
  @media (forced-colors: active) {
    .drop:has(input:focus-visible) { outline: 2px solid Highlight; outline-offset: -2px; }
    .drop.dragover { outline: 2px dashed; }
  }
  .drop:has(input:disabled) { background: var(--disabled-bg); border-color: var(--border-faint); cursor: not-allowed; /* mathion-visual-spec.md:159 disabled recipe — tokens, no opacity */ }
  /* The label carries the disabled colour: `.drop.has-file .drop-label` (a file is always picked while submitting) would win over a colour on .drop. */
  .drop:has(input:disabled) .drop-label { color: var(--faint); }
  /* Forced colours drop the disabled fill: the frame and label grey instead. */
  @media (forced-colors: active) {
    .drop:has(input:disabled) { border-color: GrayText; }
    .drop:has(input:disabled) .drop-label { color: GrayText; }
  }
  .submit-error { margin-top: 10px; /* 5(b): the history body gap */ }
  /* Precondition banner — mathion-visual-spec.md:289-293. */
  .precondition { border-left: 3px solid var(--primary); background: var(--surface-2); padding: 14px 16px; /* 5(b): no artboard box for this banner — matches the inline-state row, ref 1378 */ font-size: 13px; line-height: 1.55; color: var(--text-3); /* ref 1373 */ border-radius: var(--radius); }
  /* Submission history — ref 1297-1332, D6 uniform card per entry. */
  .history { grid-area: hist; }
  .history h2 { font-size: 14px; margin: 0 0 10px; /* ref 1297 */ }
  .history-entry { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); overflow: hidden; margin-bottom: 10px; /* ref 1298 */ }
  .history-entry:last-child { margin-bottom: 0; }
  .history-entry-header { display: flex; align-items: center; gap: 9px; padding: 9px 12px; /* ref 1299 */ background: var(--surface-2); border-bottom: 1px solid var(--border-soft); /* #E9EBEF → --border-soft (spec substitution table: the exact-hex token is a state token) */ flex-wrap: wrap; }
  .history-entry-header h3 { font-size: 13px; margin: 0; /* ref 1300 */ }
  .entry-meta { font-size: 11.5px; color: var(--muted); /* ref 1301; `.meta` is scoped in CourseCard/QuizItem, hence the name */ }
  .pills { margin-left: auto; display: flex; align-items: center; gap: 6px; /* ref 1302 */ }
  /* Late pill — ref 1320 geometry (StatusPill's ref-1112 scale); GREY per D3, not the artboard's amber:
     "needs revision" is the only amber in the product (mathion-visual-spec.md:132-133). */
  .pill-late { padding: 3px 8px; border-radius: var(--radius-pill); font-size: 11px; font-weight: 500; white-space: nowrap; background: var(--status-not-submitted-bg); color: var(--status-not-submitted-fg); }
  .history-entry-body { padding: 12px; display: flex; flex-direction: column; gap: 10px; /* ref 1304 */ }
  .file { display: flex; align-items: center; gap: 9px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-3); /* ref 1305 — #FCFCFD exact */ }
  .file-kind { display: flex; align-items: center; justify-content: center; width: 32px; height: 28px; border-radius: 4px; /* ref 1306 */ background: var(--surface-2); /* #F0F1F4 → --surface-2 (substitution table: a background wants a surface token) */ font-size: 9.5px; font-weight: 600; color: var(--muted); flex: 0 0 auto; }
  .file-name { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; /* ref 1307 */ }
  .file-name .name { font-size: 12.5px; color: var(--text); overflow-wrap: anywhere; }
  .file-name .size { font-size: 11.5px; color: var(--muted); }
  .dl { display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: var(--radius); border: 1px solid var(--border-strong); background: var(--surface); color: var(--text-3); flex: 0 0 auto; /* ref 1308 */ }
  .dl:hover { text-decoration: none; color: var(--text); }
  /* Feedback block — ref 1310-1312. The rule colour is the result's pill BACKGROUND token
     (the artboard's #FDECC8 is the pill background, not its text); the --border default is
     unreachable (every result maps to one of the three) and exists so the rule is never colourless. */
  .feedback { border-left: 3px solid var(--border); padding: 2px 0 2px 11px; display: flex; flex-direction: column; gap: 5px; /* ref 1310 */ }
  .feedback.needs-revision { border-color: var(--status-needs-revision-bg); }
  .feedback.rejected { border-color: var(--status-rejected-bg); }
  .feedback.accepted { border-color: var(--status-accepted-bg); }
  .feedback-meta { font-size: 12.5px; color: var(--muted); margin: 0; /* ref 1311 */ }
  .feedback-text { font-size: 13px; line-height: 1.6; color: var(--text-2); text-wrap: pretty; margin: 0; /* ref 1312 */ }
  .feedback-file { font-size: 12.5px; /* 5(b): a text link at the meta scale — no artboard counterpart */ }
  /* C16 — visually-hidden but reachable by screen readers. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
