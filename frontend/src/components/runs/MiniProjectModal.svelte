<script lang="ts">
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { ApiError, failureText } from '../../lib/api';
  import { runAssetContext } from '../../lib/assetContext';
  import { localInputToISO, isoToLocalInput, localTzLabel } from '../../lib/datetime';
  import { createMiniProject, updateMiniProject, publishMiniProject } from '../../lib/miniProjects';
  import { blockPositions } from '../../lib/blockNumbers';
  import { focusFirst } from '../../lib/focusFirst';
  import { pushToast } from '../../stores/toasts.svelte';
  import MarkdownEditor from '../editor/MarkdownEditor.svelte';
  import DirtyGuard from '../editor/DirtyGuard.svelte';
  import { DISCARD, DISCARD_CONTINUE } from '../../lib/editorReasons';
  import { refused, repairFocus, type GuardAsk } from '../../lib/askInPlace.svelte';
  import { VERSION_OFF, isVersionOffError } from '../../lib/runReasons';
  import Button from '../ui/Button.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';
  import Modal from '../ui/Modal.svelte';
  import type { Course, MiniProjectResponse, MiniProjectUpdate, BlockResponse, ValidationErrorDetail } from '../../lib/types';

  let {
    runId,
    mode,
    initial,
    availableBlocks,
    currentBlock,
    runIsPublished,
    versionIsDisabled,
    runEndDate,
    course,
    blocks = [],
    onClose,
    onSaved,
    onCreated = undefined,
    onNavigateToTab,
    view = false,
    onVersionOff = undefined,
  }: {
    runId: number;
    mode: 'create' | 'edit';
    initial: MiniProjectResponse | null;
    availableBlocks: BlockResponse[];
    currentBlock: BlockResponse | null;
    runIsPublished: boolean;
    versionIsDisabled: boolean;
    runEndDate: string | null;
    course: Course;
    // R21 / P4: the pinned version's blocks, for position numbers. Without
    // them the "Block {n} — " prefix drops.
    blocks?: BlockResponse[];
    onClose: () => void;
    onSaved: () => Promise<void>;
    // Create hands the new mini-project over before the refresh, so the tab
    // can focus its row once the modal closes (§Focus › After Create).
    onCreated?: (mp: MiniProjectResponse) => void;
    onNavigateToTab: (tab: 'overview' | 'teachers' | 'groups' | 'roster') => void;
    // Read-only, fixed when the dialog opens.
    view?: boolean;
    // A write was refused because the run's version is disabled.
    onVersionOff?: (runId: number) => boolean | void;
  } = $props();

  const uid = $props.id();
  const assetContext = $derived(runAssetContext(runId));
  const UPLOAD_WAIT = 'Wait for the upload to finish';
  // R23: "GMT+2", without localTzLabel's parentheses.
  const zone = localTzLabel().slice(1, -1);

  // The modal is `{#if modalMode != null}`-gated by the parent: it unmounts
  // and remounts whenever mode/initial/availableBlocks change, so a one-shot
  // snapshot of the initial-mount values is the intended contract. Reading
  // the props through these locals (instead of the $state initializer
  // directly) avoids Svelte 5's `state_referenced_locally` warning while
  // preserving the "stable per mount" semantic.
  const initialBlockId = initial?.block_id ?? availableBlocks[0]?.id ?? null;
  const initialSoftLocal = initial?.soft_deadline ? isoToLocalInput(initial.soft_deadline) : '';
  const initialHardLocal = initial?.hard_deadline ? isoToLocalInput(initial.hard_deadline) : '';
  const initialResubLocal = initial?.resubmission_deadline
    ? isoToLocalInput(initial.resubmission_deadline)
    : '';
  const initialAssignmentMd = initial?.assignment_md ?? '';
  const viewOnly = untrack(() => view);
  // The run this dialog writes to, for a refusal that lands after a run change.
  const myRunId = untrack(() => runId);

  let formData = $state({
    block_id: initialBlockId,
    soft_local: initialSoftLocal,
    hard_local: initialHardLocal,
    resub_local: initialResubLocal,
    assignment_md: initialAssignmentMd,
  });

  let submitting = $state(false);
  let mounted = $state(false);
  let uploading = $state(false);
  let uploadAbortController = $state<AbortController | null>(null);
  let titleEl = $state<HTMLElement>();
  let publishEl = $state<HTMLButtonElement>();

  function currentFormSnapshot() {
    return {
      block_id: formData.block_id ?? null,
      soft_local: formData.soft_local,
      hard_local: formData.hard_local,
      resub_local: formData.resub_local,
      assignment_md: formData.assignment_md,
    };
  }
  // D19: the saved values the form compares against. An edit Save re-bases it
  // to the values it sent: the fields were frozen, so they equal the screen.
  let baseline = $state(currentFormSnapshot());

  onMount(() => {
    mounted = true;
  });
  onDestroy(() => {
    mounted = false;
  });

  let pendingClose = $state(false);
  // Polish 1 (D37): the × question also asks for a navigation ('nav'), which waits on it.
  let closeSource = $state<'close' | 'nav'>('close');
  let navAnswer: ((ok: boolean) => void) | null = null;
  function answerNav(ok: boolean) {
    const r = navAnswer;
    navAnswer = null;
    r?.(ok);
  }
  let pendingPublishConfirm = $state(false);
  let publishing = $state(false);

  const dirty = $derived(JSON.stringify(currentFormSnapshot()) !== JSON.stringify(baseline));
  // A write was refused for the version here.
  let refusedHere = $state(false);
  // The refusal's words, cleared when the lock lifts.
  let offWords: string | null = null;
  // An open dialog on a disabled version: the text stays, every write control goes.
  const locked = $derived(!viewOnly && (versionIsDisabled || refusedHere));
  // Each change of `locked` remounts the editor (it can lift again: the version re-enabled).
  let wasLocked: boolean | undefined;
  $effect.pre(() => {
    const now = locked;
    if (wasLocked === undefined || now === wasLocked) { wasLocked = now; return; }
    wasLocked = now;
    untrack(() => {
      const a = document.activeElement;
      const had = a === document.body || !!panel()?.contains(a);
      if (!now && serverError === offWords) serverError = null;
      if (now) {
        pendingPublishConfirm = false;
        // The remount drops the old editor, which would leave these set.
        uploadAbortController?.abort();
        uploadAbortController = null;
        uploading = false;
      }
      // After the remount: the field is a new element; it keeps the old cursor and scroll.
      const old = assignmentField();
      const sel = old instanceof HTMLTextAreaElement
        ? { start: old.selectionStart, end: old.selectionEnd, dir: old.selectionDirection, top: old.scrollTop } : null;
      if (had) void tick().then(async () => {
        const field = assignmentField();
        await repairFocus(field, closeX());
        // Only on the field that holds focus: a selection set elsewhere can pull focus in Safari.
        if (sel && field instanceof HTMLTextAreaElement && document.activeElement === field) {
          field.setSelectionRange(sel.start, sel.end, sel.dir);
          field.scrollTop = sel.top;
        }
      });
    });
  });

  // Shows the server's words and turns the write controls off; once closed, a toast says them.
  function refuseFor(e: unknown, what = 'Could not change the files'): boolean {
    if (!isVersionOffError(e)) return false;
    const words = (e as ApiError).displayMessage;
    serverError = offWords = words;
    refusedHere = true;
    const shown = onVersionOff?.(myRunId) === true;
    // The page holds the lock now, and lifts it if the version is enabled again.
    if (shown) refusedHere = false;
    if (!mounted && shown) pushToast(`${what}: ${words}`, 'error');
    return true;
  }
  const saving = $derived(submitting && !publishing);
  const confirmOpen = $derived(pendingClose || pendingPublishConfirm);

  // R21: blocks are numbered by position; a block missing from `blocks` drops the prefix.
  const positions = $derived(blockPositions(blocks));
  function blockLabel(b: BlockResponse): string {
    const n = positions.get(b.id);
    return n === undefined ? b.title : `Block ${n} — ${b.title}`;
  }
  const verb = viewOnly ? 'View' : 'Edit';
  const heading = $derived(
    mode === 'create'
      ? 'New mini-project'
      : currentBlock
        ? `${verb} — ${blockLabel(currentBlock)}`
        : `${verb} mini-project`,
  );

  const saveError = $derived.by((): string | null => {
    if (mode === 'create' && formData.block_id == null) {
      return 'No available blocks to assign — every block already has a mini-project';
    }
    if (!formData.assignment_md.trim()) return 'Assignment text is required';
    if (formData.soft_local && formData.hard_local) {
      if (new Date(localInputToISO(formData.soft_local)) > new Date(localInputToISO(formData.hard_local))) {
        return 'Soft deadline must be before hard deadline';
      }
    }
    if (formData.hard_local && formData.resub_local) {
      if (new Date(localInputToISO(formData.hard_local)) > new Date(localInputToISO(formData.resub_local))) {
        return 'Hard deadline must be before resubmission deadline';
      }
    }
    return null;
  });

  let serverError = $state<string | null>(null);
  let fieldErrors = $state<Record<string, string>>({});

  function mapValidationErrors(details: ValidationErrorDetail[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of details) {
      const segs = d.loc.filter((s): s is string => typeof s === 'string');
      const key = segs.length > 0 ? segs[segs.length - 1] : '_';
      if (!(key in out)) out[key] = d.msg;
    }
    return out;
  }

  // Publish flow (T6b). publishCheckResult lists unmet preconditions per spec
  // §"Validation" lines 491-510, computed from the values on screen. Each
  // bullet has optional `field` — when set, the bullet's <li> gets a stable ID
  // and the corresponding input adds it to aria-describedby (spec line 512).
  // Bullets containing "Open Overview" render that substring as a link to
  // onNavigateToTab('overview'). D13: the box shows up front whenever a
  // precondition is unmet.
  // `adminOnly`: only the main admin can follow the bullet's "Open Overview"; anyone else gets plain text.
  // Spec §6.2 RunMiniProjectsTab + MiniProjectModal teacher-gating.
  type FieldKey = 'assignment_md' | 'soft_deadline' | 'hard_deadline' | 'resubmission_deadline';
  type PreconditionBullet = { text: string; field?: FieldKey; adminOnly?: boolean };

  const publishCheckResult = $derived.by((): PreconditionBullet[] | null => {
    if (mode !== 'edit' || initial?.is_published || viewOnly || locked) return null;
    const unmet: PreconditionBullet[] = [];
    // Spec lines 491-497: "For Publish, ALL of the above PLUS" — the full
    // Save validation re-runs here so empty assignment_md / inverted
    // ordering surface BEFORE any network call.
    if (!formData.assignment_md.trim()) {
      unmet.push({ text: 'Assignment text is required', field: 'assignment_md' });
    }
    if (formData.soft_local && formData.hard_local) {
      if (new Date(localInputToISO(formData.soft_local)) > new Date(localInputToISO(formData.hard_local))) {
        unmet.push({ text: 'Soft deadline must be before hard deadline', field: 'soft_deadline' });
      }
    }
    if (formData.hard_local && formData.resub_local) {
      if (new Date(localInputToISO(formData.hard_local)) > new Date(localInputToISO(formData.resub_local))) {
        unmet.push({ text: 'Hard deadline must be before resubmission deadline', field: 'hard_deadline' });
      }
    }
    if (!formData.hard_local) {
      unmet.push({ text: 'Hard deadline must be set', field: 'hard_deadline' });
    }
    if (!formData.resub_local) {
      unmet.push({ text: 'Resubmission deadline must be set', field: 'resubmission_deadline' });
    }
    if (formData.hard_local) {
      const hardIso = localInputToISO(formData.hard_local);
      // Spec line 499: client-side proactive "hard in future" warning.
      if (new Date(hardIso) <= new Date()) {
        unmet.push({ text: 'Hard deadline must be in the future', field: 'hard_deadline' });
      }
      if (runEndDate === null) {
        unmet.push({ text: 'Run end date must be set — Open Overview to set it.', field: 'hard_deadline' });
      } else if (hardIso > `${runEndDate}T23:59:59Z`) {
        unmet.push({ text: `Hard deadline must be before run end (${runEndDate})`, field: 'hard_deadline' });
      }
    }
    if (formData.resub_local && runEndDate !== null) {
      const resubIso = localInputToISO(formData.resub_local);
      if (resubIso > `${runEndDate}T23:59:59Z`) {
        unmet.push({
          text: `Resubmission deadline must be before run end (${runEndDate})`,
          field: 'resubmission_deadline',
        });
      }
    }
    if (!runIsPublished) {
      unmet.push({ text: 'Run must be published — Open Overview to publish.', adminOnly: true });
    }
    // R22: unsaved edits are not a bullet. The backend publishes the persisted
    // mini-project, so Publish is disabled while dirty ("Save your changes
    // first") and the confirm's recheck refuses while dirty.
    return unmet;
  });

  // D13 / D21: the box shows while editing an unpublished mini-project with an
  // unmet precondition, computed from the values on screen.
  const boxShows = $derived(!!publishCheckResult && publishCheckResult.length > 0);

  // R20: when reasons overlap the first wins; a loading button ignores them.
  const saveReason = $derived(uploading ? UPLOAD_WAIT : (saveError ?? (dirty ? null : 'No changes to save')));
  // C18: Discard waits for an upload too: the finished upload would re-dirty the form.
  const discardReason = $derived(uploading ? UPLOAD_WAIT : (dirty ? null : 'No changes to discard'));
  const publishReason = $derived(
    uploading
      ? UPLOAD_WAIT
      : boxShows
        ? 'Resolve the listed preconditions first'
        : dirty
          ? 'Save your changes first'
          : null,
  );

  // Stable bullet IDs grouped by field, used for aria-describedby on inputs.
  const preconditionIdsByField = $derived.by((): Record<string, string> => {
    const result: Record<string, string[]> = {};
    if (!boxShows || !publishCheckResult) return {};
    publishCheckResult.forEach((b, idx) => {
      if (b.field) {
        const id = `precondition-${idx}`;
        (result[b.field] ??= []).push(id);
      }
    });
    return Object.fromEntries(Object.entries(result).map(([k, ids]) => [k, ids.join(' ')]));
  });

  function ariaDescribedFor(field: FieldKey): string | undefined {
    const ids: string[] = [];
    if (fieldErrors[field]) ids.push(`err-${field}`);
    if (preconditionIdsByField[field]) ids.push(preconditionIdsByField[field]);
    return ids.length > 0 ? ids.join(' ') : undefined;
  }

  const DEADLINES = [
    { field: 'soft_deadline', local: 'soft_local', label: 'Soft deadline' },
    { field: 'hard_deadline', local: 'hard_local', label: 'Hard deadline' },
    { field: 'resubmission_deadline', local: 'resub_local', label: 'Resubmission' },
  ] as const;
  // R20: a failed request focuses the first errored field, in screen order.
  const FIELD_ORDER = ['block_id', 'assignment_md', 'soft_deadline', 'hard_deadline', 'resubmission_deadline'];

  // Modal owns the frame; the modal's own nodes are found from the title.
  function panel(): HTMLElement | null {
    return titleEl?.closest<HTMLElement>('section.modal-panel') ?? null;
  }
  function closeX(): HTMLElement | null {
    return panel()?.querySelector<HTMLElement>('header.modal-head button[aria-label="Close"]') ?? null;
  }
  // The assignment textarea exists only in the editor's Edit mode; its Edit
  // tab is the fallback (MarkdownEditor.svelte:285-296).
  function assignmentField(): HTMLElement | null {
    return panel()?.querySelector<HTMLElement>('.modal-body textarea') ?? null;
  }
  function editTab(): HTMLElement | null {
    return panel()?.querySelector<HTMLElement>('.modal-body button[data-action="edit"]') ?? null;
  }
  function focusFirstError() {
    focusFirst(
      FIELD_ORDER.filter((k) => fieldErrors[k]).map((k) =>
        panel()?.querySelector<HTMLElement>(`.modal-body [aria-describedby~="err-${k}"]`),
      ),
    );
  }

  function focusConfirmCancel() {
    const c = panel()?.querySelector<HTMLElement>('.modal-foot .inline-confirm button.cancel');
    c?.closest('.inline-confirm')?.scrollIntoView?.({ block: 'nearest' });
    c?.focus();
  }

  // ×, Esc and create-mode Cancel. While a confirm shows they never close:
  // focus goes back to the confirm's Cancel.
  function requestClose() {
    if (submitting) return;
    if (confirmOpen) {
      focusConfirmCancel();
      return;
    }
    if (dirty) {
      closeSource = 'close';
      pendingClose = true;
      return;
    }
    uploadAbortController?.abort();
    onClose();
  }

  // DirtyGuard's `ask`. While the publish or × question is open, a navigation
  // is refused and focus goes back to that question (R53).
  function askNav(): GuardAsk {
    if (confirmOpen) {
      focusConfirmCancel();
      return refused();
    }
    closeSource = 'nav';
    pendingClose = true;
    const promise = new Promise<boolean>((r) => { navAnswer = r; });
    return {
      promise,
      dismiss: () => {
        if (!navAnswer) return;
        pendingClose = false;
        answerNav(false);
      },
      focusCancel: focusConfirmCancel,
    };
  }

  // A failed Save in a scrolled body brings its banner into view.
  let bannerEl = $state<HTMLElement>();
  $effect(() => {
    if (serverError && bannerEl) bannerEl.scrollIntoView?.({ block: 'nearest' });
  });

  async function cancelClose() {
    pendingClose = false;
    answerNav(false);
    await tick();
    closeX()?.focus();
  }

  function confirmDiscard() {
    pendingClose = false;
    uploadAbortController?.abort();
    // A navigation goes ahead and unmounts the modal; × closes it.
    if (closeSource === 'nav') {
      answerNav(true);
      return;
    }
    onClose();
  }

  // D12: put back the saved values (§Focus › After Discard).
  async function discard() {
    if (submitting || uploading || !dirty || locked) return;
    Object.assign(formData, $state.snapshot(baseline));
    serverError = null;
    fieldErrors = {};
    await tick();
    focusFirst([assignmentField(), editTab(), closeX()]);
  }

  function handlePublishClick() {
    if (submitting || publishReason || locked) return;
    pendingPublishConfirm = true;
  }

  async function cancelPublish() {
    pendingPublishConfirm = false;
    await tick();
    focusFirst([publishEl, closeX()]);
  }

  async function confirmPublish() {
    if (submitting || locked) return;
    pendingPublishConfirm = false;
    // Re-check: the parent may have flipped versionIsDisabled (or
    // runIsPublished) since the click, and R22 refuses while dirty.
    if (boxShows || dirty) {
      await tick();
      focusFirst([publishEl, closeX()]);
      return;
    }
    submitting = true;
    publishing = true;
    serverError = null;
    // P11: the confirm's buttons unmount under the focus; the busy Publish takes it.
    await tick();
    publishEl?.focus();
    // The version may have turned off during that tick.
    if (locked || !mounted) {
      submitting = false;
      publishing = false;
      return;
    }
    try {
      await publishMiniProject(initial!.id);
    } catch (e: unknown) {
      const off = refuseFor(e, 'Could not publish the mini-project');
      if (!mounted) return;
      if (!off) serverError = failureText(e, 'Publish failed');
      submitting = false;
      publishing = false;
      return;
    }
    if (!mounted) return;
    // D19, as for Save and Create: the publish succeeded and cannot be undone,
    // so a failed list refresh is only a toast and the modal still closes (a
    // retry would hit the already-published 409).
    let refreshFailed = false;
    try {
      await onSaved();
    } catch {
      refreshFailed = true;
    }
    if (!mounted) return;
    if (refreshFailed) pushToast('Published (refresh failed — reload to see latest)', 'info');
    submitting = false;
    publishing = false;
    onClose();
  }

  async function handleSave() {
    if (submitting || saveReason || viewOnly || locked) return;
    const sent = currentFormSnapshot();
    const saved = $state.snapshot(baseline);
    submitting = true;
    serverError = null;
    fieldErrors = {};
    let created: MiniProjectResponse | null = null;
    try {
      const body = {
        block_id: sent.block_id!,
        assignment_md: sent.assignment_md,
        soft_deadline: sent.soft_local ? localInputToISO(sent.soft_local) : null,
        hard_deadline: sent.hard_local ? localInputToISO(sent.hard_local) : null,
        resubmission_deadline: sent.resub_local ? localInputToISO(sent.resub_local) : null,
      };
      if (mode === 'create') {
        created = await createMiniProject(runId, body);
      } else {
        const { block_id: _block_id, ...all } = body;
        const patchBody: MiniProjectUpdate = { ...all };
        // Only edited dates: the inputs drop seconds and repeat a fall-back hour.
        if (sent.soft_local === saved.soft_local) delete patchBody.soft_deadline;
        if (sent.hard_local === saved.hard_local) delete patchBody.hard_deadline;
        if (sent.resub_local === saved.resub_local) delete patchBody.resubmission_deadline;
        await updateMiniProject(initial!.id, patchBody);
      }
    } catch (e: unknown) {
      if (refuseFor(e, mode === 'create' ? 'Could not create the mini-project' : 'Could not save the mini-project')) {
        if (!mounted) return;
        submitting = false;
        // After the remount, and only focus that was lost: a moved focus stays.
        await tick();
        await repairFocus(assignmentField(), closeX());
        return;
      }
      if (!mounted) return;
      if (e instanceof ApiError && e.status === 404) {
        serverError =
          'This mini-project has been deleted. Select-all (Ctrl/Cmd+A) and copy (Ctrl/Cmd+C) from the assignment textarea if you want to preserve your work before closing.';
        // T9 smoke catch: the MP is gone server-side; refresh the parent's
        // list so the stale row goes. Fire-and-forget by design; the explicit
        // .catch keeps a refresh failure from surfacing as unhandled.
        onSaved().catch(() => {});
      } else if (e instanceof ApiError && e.status === 409) {
        serverError = `${e.displayMessage} Refresh the page to see latest.`;
      } else if (e instanceof ApiError && e.status === 422) {
        const details = e.validationErrors();
        if (details) fieldErrors = mapValidationErrors(details);
        serverError = e.displayMessage;
      } else {
        serverError = failureText(e, 'Save failed');
      }
      // R20: un-freeze, then focus the first errored field, or stay on Save.
      submitting = false;
      await tick();
      focusFirstError();
      return;
    }
    if (!mounted) return;
    if (mode === 'create') {
      if (created) onCreated?.(created);
    } else {
      baseline = sent;
    }
    // D19: the write succeeded; a failed list refresh is only a toast. The
    // modal stays frozen through the refresh (R20).
    let refreshFailed = false;
    try {
      await onSaved();
    } catch {
      refreshFailed = true;
    }
    if (!mounted) return;
    if (mode === 'create') {
      if (refreshFailed) pushToast('Created (refresh failed — reload to see latest)', 'info');
      submitting = false;
      onClose();
      return;
    }
    // P3: one toast, once the refresh settles (5b's order).
    if (refreshFailed) pushToast('Saved (refresh failed — reload to see latest)', 'info');
    else pushToast('Saved', 'success');
    submitting = false;
    await tick();
    // §Focus › After Save: Save itself just became disabled.
    focusFirst([publishEl, assignmentField(), editTab(), closeX()]);
  }
</script>

<DirtyGuard isDirty={() => dirty && !submitting} ask={askNav} />

{#snippet head()}
  <h2 id="mp-modal-title" class="mpm-heading" title={heading} bind:this={titleEl}>{heading}</h2>
{/snippet}

{#snippet foot()}
  <span class="mpm-dirty mono">{mode === 'edit' && dirty ? 'unsaved changes' : ''}</span>
  {#if pendingClose}
    <InlineConfirm
      row
      takeFocus
      warning={closeSource === 'nav' ? DISCARD_CONTINUE : DISCARD}
      confirmLabel="Discard"
      confirmDataAction="confirm-discard"
      onCancel={() => void cancelClose()}
      onConfirm={confirmDiscard}
    />
  {:else if pendingPublishConfirm}
    <InlineConfirm
      row
      takeFocus
      tone="primary"
      warning="Once published, this cannot be undone. To remove a published mini-project, use force-delete (also removes submissions)."
      confirmLabel="Publish"
      confirmDataAction="confirm-publish"
      onCancel={() => void cancelPublish()}
      onConfirm={() => void confirmPublish()}
    />
  {:else if mode === 'create'}
    <Button variant="ghost" data-action="cancel" onclick={requestClose}>Cancel</Button>
    {#if !locked}<Button
      variant="primary"
      data-action="save"
      loading={saving}
      disabled={!saving && !!saveReason}
      title={saving ? undefined : (saveReason ?? undefined)}
      onclick={() => void handleSave()}
    >{saving ? 'Creating…' : 'Create'}</Button>{/if}
  {:else if !locked}
    {#if initial && !initial.is_published}
      <Button
        variant="secondary"
        data-action="publish"
        loading={publishing}
        disabled={!publishing && !!publishReason}
        title={publishing ? undefined : (publishReason ?? undefined)}
        bind:element={publishEl}
        onclick={handlePublishClick}
      >{publishing ? 'Publishing…' : 'Publish'}</Button>
    {/if}
    <Button
      variant="ghost"
      data-action="discard"
      disabled={!!discardReason}
      title={discardReason ?? undefined}
      onclick={() => void discard()}
    >Discard</Button>
    <Button
      variant="primary"
      data-action="save"
      loading={saving}
      disabled={!saving && !!saveReason}
      title={saving ? undefined : (saveReason ?? undefined)}
      onclick={() => void handleSave()}
    >{saving ? 'Saving…' : 'Save'}</Button>
  {/if}
{/snippet}

<Modal
  labelledby="mp-modal-title"
  width={820}
  maxHeight={720}
  onRequestClose={requestClose}
  closeDisabled={submitting}
  bodyInert={confirmOpen}
  autofocusSelector={'textarea, header.modal-head button[aria-label="Close"]'}
  header={head}
  footer={viewOnly ? undefined : foot}
>
  <!-- At the top of the body, scrolled into view when it appears. -->
  {#if serverError}
    <div class="banner banner-error mpm-banner" role="alert" bind:this={bannerEl}>{serverError}</div>
  {/if}
  <div class="mpm-block">
    {#if mode === 'create'}
      <label class="mpm-key" for="{uid}-block">Block</label>
      <select
        id="{uid}-block"
        class="mpm-input"
        class:mpm-invalid={!!fieldErrors.block_id}
        bind:value={formData.block_id}
        disabled={submitting || locked}
        title={locked ? VERSION_OFF : undefined}
        aria-invalid={fieldErrors.block_id ? 'true' : undefined}
        aria-describedby={fieldErrors.block_id ? 'err-block_id' : undefined}
      >
        {#each availableBlocks as b (b.id)}
          <option value={b.id}>{blockLabel(b)}</option>
        {/each}
      </select>
    {:else}
      <span class="mpm-key">Block</span>
      {#if currentBlock}
        <span class="mpm-block-name" title={blockLabel(currentBlock)}>{blockLabel(currentBlock)}</span>
      {:else}
        <span class="mpm-block-name mpm-none">—</span>
      {/if}
    {/if}
  </div>
  {#if fieldErrors.block_id}
    <span id="err-block_id" class="field-error mpm-error" role="alert">{fieldErrors.block_id}</span>
  {/if}

  <div class="mpm-field">
    <span class="mpm-label">Assignment</span>
    {#if viewOnly}
      <MarkdownEditor {assetContext} value={formData.assignment_md} readOnly scrollFocus fallbackHtml={initial?.assignment_html} ariaLabel="Assignment" />
    {:else}
      <!-- Locking remounts the editor, so it shows the source text. -->
      {#key locked}
        <MarkdownEditor
          {assetContext}
          bind:value={formData.assignment_md}
          frozen={submitting || locked}
          noAssets={locked}
          bind:uploading
          bind:uploadAbortController
          onRefused={(e) => refuseFor(e)}
          ariaLabel="Assignment"
          ariaDescribedby={ariaDescribedFor('assignment_md')}
        />
      {/key}
    {/if}
    {#if fieldErrors.assignment_md}
      <span id="err-assignment_md" class="field-error mpm-error" role="alert">{fieldErrors.assignment_md}</span>
    {/if}
  </div>

  <div class="mpm-deadlines">
    {#each DEADLINES as d (d.field)}
      <div class="mpm-field">
        <label class="mpm-label" for="{uid}-{d.field}">{d.label} <span class="mpm-zone mono">{zone}</span></label>
        <input
          id="{uid}-{d.field}"
          class="mpm-input mpm-date"
          class:mpm-invalid={!!fieldErrors[d.field]}
          type="datetime-local"
          bind:value={formData[d.local]}
          readonly={submitting}
          disabled={viewOnly || locked}
          title={viewOnly || locked ? VERSION_OFF : undefined}
          aria-invalid={fieldErrors[d.field] ? 'true' : undefined}
          aria-describedby={ariaDescribedFor(d.field)}
        />
        {#if fieldErrors[d.field]}
          <span id="err-{d.field}" class="field-error mpm-error" role="alert">{fieldErrors[d.field]}</span>
        {/if}
      </div>
    {/each}
  </div>

  {#if boxShows && publishCheckResult}
    <div class="mpm-box precondition-banner" data-testid="publish-preconditions">
      <p class="mpm-box-head">Cannot publish yet</p>
      <ul class="mpm-box-list" role="list">
        {#each publishCheckResult as bullet, idx (bullet.text)}
          {#if bullet.text.includes('Open Overview')}
            {@const linkIdx = bullet.text.indexOf('Open Overview')}
            {@const before = bullet.text.slice(0, linkIdx)}
            {@const after = bullet.text.slice(linkIdx + 'Open Overview'.length)}
            <!-- "Open Overview" is a button for whoever can act on it, plain text for anyone else. -->
            <li id={`precondition-${idx}`}
              >{before}{#if !bullet.adminOnly || course.is_main_admin}<button
                  type="button"
                  class="linklike text-action"
                  data-action="publish-nav-overview"
                  onclick={() => onNavigateToTab('overview')}>Open Overview</button
                >{:else}Open Overview{/if}{after}</li
            >
          {:else}
            <li id={`precondition-${idx}`}>{bullet.text}</li>
          {/if}
        {/each}
      </ul>
    </div>
  {/if}
</Modal>

<style>
  .mpm-heading {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mpm-block {
    display: grid;
    grid-template-columns: 150px 1fr;
    align-items: center;
    gap: 12px;
  }
  .mpm-key {
    font-size: 12.5px;
    color: var(--muted);
  }
  .mpm-block-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text); }
  .mpm-none { color: var(--muted); }
  .mpm-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .mpm-label {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--text-3);
  }
  .mpm-deadlines {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  .mpm-zone {
    font-size: 10.5px;
    font-weight: 400;
    color: var(--muted);
  }
  .mpm-input {
    box-sizing: border-box;
    width: 100%;
    height: var(--control-h);
    padding: 0 8px;
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
  }
  .mpm-input[aria-invalid='true'] { border-color: var(--danger); }
  /* The values stay readable: View is for reading them. */
  .mpm-input:disabled { background: var(--bg); border-color: var(--border-faint); color: var(--muted); cursor: not-allowed; }
  .mpm-date { font-family: var(--font-mono); font-size: 12.5px; }
  .mpm-input.mpm-invalid {
    border-color: var(--danger);
  }
  .mpm-error { font-size: 12px; color: var(--danger); }
  .mpm-banner {
    margin: 0;
    scroll-margin-top: 14px;
    padding: 8px 12px;
    background: var(--danger-panel-bg);
    border-left: 3px solid var(--danger);
    border-radius: var(--radius);
    font-size: 13px;
    color: var(--danger-panel-fg);
  }
  .mpm-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px 10px;
    background: var(--status-needs-revision-bg);
    border-left: 3px solid var(--gold);
    border-radius: 0 5px 5px 0;
    font-size: 12.5px;
    color: var(--status-needs-revision-fg);
  }
  .mpm-box-head {
    margin: 0;
    font-weight: 600;
  }
  .mpm-box-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
    line-height: 1.5;
  }
  /* P2: the "·" is drawn, so a bullet's text stays the sentence alone. */
  .mpm-box-list li::before { content: '· '; content: '· ' / ''; }
  .linklike {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    cursor: pointer;
    font: inherit;
  }
  .mpm-dirty {
    flex: 1;
    font-size: 11.5px;
    color: var(--status-needs-revision-fg);
  }
  /* The 880px responsive-stack rule belongs on MarkdownEditor's `.edit-content`
     (textarea + sidebar split) — see `MarkdownEditor.svelte`'s media query. */
</style>
