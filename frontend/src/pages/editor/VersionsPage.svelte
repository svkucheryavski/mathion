<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { api, failureText } from '../../lib/api';
  import { deleteVersion as deleteVersionOn } from '../../lib/checkedWrites';
  import { sendChecked } from '../../lib/changedElsewhere.svelte';
  import { withLastChange } from '../../lib/changeMarks';
  import { session } from '../../stores/session.svelte';
  import { navigate } from '../../lib/router.svelte';
  import { routeClick } from '../../lib/routeClick';
  import Button from '../../components/ui/Button.svelte';
  import IconButton from '../../components/ui/IconButton.svelte';
  import Skeleton from '../../components/ui/Skeleton.svelte';
  import ErrorState from '../../components/ui/ErrorState.svelte';
  import EmptyState from '../../components/ui/EmptyState.svelte';
  import VersionBadges from '../../components/editor/VersionBadges.svelte';
  import { CREATE_OPEN_FIRST, deleteVersionReason, duplicateVersionReason, mainOnlyReason, refusedAsNotMain } from '../../lib/editorReasons';
  import { DOWNLOAD_FAILED, archiveUrl, checkArchive, startDownload } from '../../lib/versionArchive';
  import { pushToast } from '../../stores/toasts.svelte';
  import AskSlot from '../../components/ui/AskSlot.svelte';
  import DirtyGuard from '../../components/editor/DirtyGuard.svelte';
  import OlxImportModal from '../../components/editor/OlxImportModal.svelte';
  import ArchiveImportModal from '../../components/editor/ArchiveImportModal.svelte';
  import CourseAdminsModal from '../../components/editor/CourseAdminsModal.svelte';
  import { InPlaceAsk, DISCARD_ASK, DISCARD_NAV_ASK, refused, focusAfter, firstUsable, settleTo, moveOn, withdraw, repairFocus, type Ask, type GuardAsk } from '../../lib/askInPlace.svelte';
  import type { Version } from '../../lib/types';
  import { disableWarning, type DisableImpact } from '../../lib/disableImpact';
  import {
    loadVersionsPage,
    versionsPageState,
    resetVersionsPageState,
  } from '../../lib/versionsPageLoader.svelte';

  let { courseSlug }: { courseSlug: string } = $props();

  // Reactive aliases over the module-scoped store. Routing slugs change in
  // place (App.svelte rebinds `courseSlug` rather than remounting), so the
  // store's stale-response guard prevents an in-flight 'a' from clobbering
  // a freshly-loaded 'b' — see versionsPageLoader.svelte.ts header.
  const course = $derived(versionsPageState.course);
  const versions = $derived(versionsPageState.versions);
  const loading = $derived(versionsPageState.loading);
  const error = $derived(versionsPageState.error);
  // The page frame renders once this slug's course is known; a reload then shows
  // the Skeleton in the list position only (spec §2). A course left over from
  // another slug (in-place route change) is never shown under the new URL.
  const shownCourse = $derived(course?.slug === courseSlug ? course : null);
  // Co-admins R5: the tip on a row's Disable, Enable and Delete, null for the main admin.
  const mainReason = $derived(mainOnlyReason(shownCourse?.is_main_admin ?? false));

  // Single in-flight flag — disables every action button (Create / Open /
  // Disable / Enable / Delete) while a POST/DELETE is awaiting completion,
  // preventing double-submit / racing transitions on the same row.
  let busy = $state(false);
  // Which form's own request holds `busy`: only that button shows the spinner
  // (C16); another action's busy leaves it blocked (aria-disabled).
  let createBusy = $state(false);
  let dupBusy = $state(false);
  let createBtn = $state<HTMLButtonElement>();
  let copyBtn = $state<HTMLButtonElement>();

  // Polish 1: the create form's question (#16) in place of its Cancel/Create,
  // and one question for the list (#17, #18) under the row that asked, keyed
  // by version id (R53).
  const createAsk = new InPlaceAsk();
  const rowAsk = new InPlaceAsk();
  let h1El = $state<HTMLHeadingElement>();
  let backEl = $state<HTMLButtonElement>();
  // The frame has shown once: a later error took it away.
  let framed = false;
  $effect(() => { if (h1El) framed = true; });
  const toggleBtn = (id: number) => document.getElementById(`v-${id}-toggle`);
  const dupBtn = (id: number) => document.getElementById(`v-${id}-duplicate`);
  const trashBtn = (id: number) => document.getElementById(`v-${id}-delete`);

  // R49: a row question goes with its row — a reload (the Skeleton takes the
  // list) or another course. Focus that was in it waits on the <h1>.
  $effect(() => {
    const k = rowAsk.current?.key;
    if (k === undefined) return;
    if (loading || !versions.some((x) => x.id === k)) {
      untrack(() => {
        const free = rowAsk.focusFree;
        rowAsk.dismiss();
        if (free) void focusAfter(() => h1El);
      });
    }
  });

  // Create form — collapsed behind the "+ Add version" line under the list
  // (5c follow-up: the editor's add lines; it was a `+` in the Versions row).
  let creating = $state(false);
  let addLineEl = $state<HTMLButtonElement>();
  let info_md = $state('');
  let max_quiz_attempts = $state<number | null>(3);
  let newLabel = $state('');
  let newLabelEl = $state<HTMLInputElement>();

  // Set once the page closes: a request that finishes later must not load into the next page.
  let gone = false;

  async function load() {
    if (gone) return;
    await loadVersionsPage(courseSlug);
  }

  // The import modals (Open edX or archive, one at a time); while one imports, its factory asks the guard's question.
  let importOpen = $state<'olx' | 'archive' | null>(null);
  let importBtn = $state<HTMLButtonElement>();
  let archiveBtn = $state<HTMLButtonElement>();
  let importAsk: (() => GuardAsk) | null = null;
  function closeImport() {
    const from = importOpen === 'archive' ? archiveBtn : importBtn;
    importOpen = null;
    importAsk = null;
    void load();
    void repairFocus(from, h1El);
  }

  // The Course admins dialog (co-admins R5).
  let adminsOpen = $state(false);
  let adminsBtn = $state<HTMLButtonElement>();
  async function closeAdmins(accessLost: boolean) {
    adminsOpen = false;
    void repairFocus(adminsBtn, h1El);
    if (!accessLost) return;
    // The person's rights changed: the page reads its course again.
    await load();
    // The button may have gone with the rights.
    void repairFocus(adminsBtn, h1El);
  }

  // Re-runs whenever `courseSlug` changes — App.svelte updates the prop in
  // place rather than remounting the component, so onMount(load) would only
  // fire on the first slug. (Same pattern as CourseView.svelte:14.)
  // F12: the create form and its question belong to the course they were
  // opened on. untrack: dismiss() reads `current`, and a question would
  // otherwise re-run this effect and reload the list.
  let switched = false;
  let seenSlug: string | undefined;
  $effect(() => {
    const slug = courseSlug;
    untrack(() => {
      if (seenSlug !== undefined && seenSlug !== slug) switched = true;
      seenSlug = slug;
      rowActionNo++;
      createAsk.dismiss();
      resetCreateForm();
      creating = false;
      duplicatingId = null;
      importOpen = null;
      importAsk = null;
      adminsOpen = false;
    });
    void load();
  });
  // F12: the switch unmounted the whole frame; focus waits on the new <h1>.
  $effect(() => {
    if (!h1El || loading || !switched) return;
    switched = false;
    void repairFocus(h1El);
  });
  // C8: a failed reload puts the ErrorState in place of the frame; the create
  // form and its question go with it, so the guard has no hidden form to ask
  // about (review r1).
  $effect(() => {
    if (!error || loading) return;
    untrack(() => {
      // Call 6: a navigation question withdrawn here lets its navigation go.
      if (createAsk.current === DISCARD_NAV_ASK) createAsk.answer('confirm');
      else createAsk.dismiss();
      resetCreateForm();
      creating = false;
      // VR-B: a focus lost with the frame goes to the ErrorState's way out.
      if (framed) void repairFocus(backEl);
    });
  });

  // Reset module state on unmount so a fresh entry doesn't briefly render the
  // previous course's data before its own fetch resolves. Mirrors
  // VersionEditPage's clearEditorVersion onDestroy.
  onDestroy(() => { gone = true; createAsk.dismiss(); rowAsk.dismiss(); resetVersionsPageState(); });

  function resetCreateForm() {
    newLabel = '';
    info_md = '';
    max_quiz_attempts = 3;
  }

  async function openCreate() {
    if (busy || creating) return;
    rowActionNo++;
    creating = true;
    await tick();
    newLabelEl?.focus();
  }

  async function closeCreate() {
    resetCreateForm();
    creating = false;
    await tick();
    addLineEl?.focus();
  }

  // C8: Cancel asks before dropping typed input, as Esc does; its question's
  // Cancel returns to the form's Cancel, or to Label while a row action holds
  // `busy` and disables it (review r1).
  let cancelBtn = $state<HTMLButtonElement>();
  async function cancelCreate() {
    if (busy) return;
    if (!createDirty()) { void closeCreate(); return; }
    const a = await createAsk.ask(DISCARD_ASK);
    if (a === 'cancel') { void focusAfter(() => firstUsable(cancelBtn, newLabelEl)); return; }
    if (a !== 'confirm') return;
    createAsk.settle();   // a close: nothing to wait for (R54)
    void closeCreate();
  }

  // Escape in a field cancels, as the editor's add rows do — but a stray
  // Escape must not silently drop typed input (final review): then it asks,
  // in place of Cancel/Create (#16). Cancel returns to the field.
  const createDirty = () => newLabel !== '' || info_md !== '' || max_quiz_attempts !== 3;
  async function escCancels(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || busy) return;
    e.preventDefault();
    if (!createDirty()) { void closeCreate(); return; }
    const field = e.currentTarget as HTMLElement;
    const a = await createAsk.ask(DISCARD_ASK);
    if (a === 'cancel') { void focusAfter(() => field); return; }
    if (a !== 'confirm') return;
    createAsk.settle();   // a close: nothing to wait for (R54)
    void closeCreate();
  }

  // C8: DirtyGuard's `ask` — the navigation question in place of Cancel/Create.
  // While the form's own question is open, the navigation is refused and focus
  // goes back to that question (R53). Not while Create's POST runs: a success
  // navigates on its own.
  const navDirty = () => importAsk !== null || (creating && !createBusy && createDirty());
  function askNav(): GuardAsk {
    if (importAsk) return importAsk();
    if (createAsk.open) { createAsk.focusCancel(); return refused(); }
    const promise = createAsk.ask(DISCARD_NAV_ASK).then((a) => {
      if (a === 'cancel') void focusAfter(() => firstUsable(cancelBtn, newLabelEl));
      if (a !== 'confirm') return false;
      createAsk.settle();
      resetCreateForm();
      creating = false;
      return true;
    });
    return { promise, dismiss: () => createAsk.dismiss(), focusCancel: () => createAsk.focusCancel() };
  }

  async function createVersion() {
    // F1: Create stays focusable while busy, so the guard is here.
    if (busy || !course || !newLabel.trim() || createAsk.open) return; // the label is mandatory; R48
    // bind:value on <input type="number"> yields null when empty and NaN on
    // partial input; decimals (e.g. 5.5) parse cleanly but the backend
    // requires int (Pydantic ge=1/le=10) and 422s with an opaque message.
    // Validate client-side before POST.
    const n = max_quiz_attempts;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 10) {
      pushToast('Max quiz attempts must be a whole number between 1 and 10', 'error');
      return;
    }
    // Pin course.id + slug at POST-start. A prop-change mid-await would
    // otherwise let `course.id` (the route field reactively rebound) and
    // `courseSlug` drift to the new course, sending the user to the wrong
    // edit page after a race.
    const savedCourseId = course.id;
    const savedSlug = courseSlug;
    busy = true;
    createBusy = true;
    try {
      const v = await api.post<Version>(`/api/courses/${savedCourseId}/versions`, { info_md, max_quiz_attempts: n, label: newLabel });
      // C8: the form closes before navigate(); the guard also stays quiet while
      // createBusy holds, as it does here.
      resetCreateForm();
      creating = false;
      navigate(`/courses/${savedSlug}/edit/v/${v.id}`);
    } catch (e) {
      const msg = failureText(e, 'Failed to create version');
      pushToast(msg, 'error');
    } finally {
      busy = false;
      createBusy = false;
      // F1: Cancel is disabled while busy; a focus the browser dropped there comes back to Create.
      void repairFocus(createBtn);
    }
  }

  // Bumped by every action, form or dialog: disable counts that come back after one are dropped.
  let rowActionNo = 0;

  // Who loses access, for the disable question; null when the person moved on meanwhile.
  async function disableCounts(id: number, no: number): Promise<DisableImpact | null> {
    const before = rowAsk.current;
    // The forms and dialogs open now, and focus; any change means the person moved on.
    const opened = () => [duplicatingId, creating, adminsOpen, importOpen].join();
    const openedBefore = opened();
    const focusBefore = document.activeElement;
    try {
      const impact = await api.get<DisableImpact>(`/api/versions/${id}/disable-impact`);
      const live = versions.find((x) => x.id === id);
      const moved = no !== rowActionNo || gone || rowAsk.current !== before || opened() !== openedBefore
        || document.activeElement !== focusBefore || busy || mainReason !== null;
      return moved || !live || live.is_disabled ? null : impact;
    } catch (e) {
      if (no !== rowActionNo || gone) return null;
      pushToast(failureText(e, 'Could not count who uses this version'), 'error');
      if (refusedAsNotMain(e)) {
        const moved = focusedId();
        await load();
        if (!gone) void repairFocus(byId(moved), toggleBtn(id), rowTitle(id), h1El);
      }
      return null;
    }
  }

  async function transition(v: Version, action: 'disable' | 'enable') {
    if (busy || mainReason !== null) return;
    // Spec §8: confirm → POST → refetch / toast. The question asks under the row (#17).
    const verb = action === 'disable' ? 'Disable' : 'Enable';
    const id = v.id;
    const no = ++rowActionNo;
    let warning = `Enable version ${id}?`;
    if (action === 'disable') {
      // R53: this row's question is open; bring it back, as ask() would, without new counts.
      if (rowAsk.current?.key === id) { rowAsk.focusCancel(); return; }
      const impact = await disableCounts(id, no);
      if (!impact) return;
      warning = disableWarning(id, impact);   // April §2: the impact, in red
    }
    const q: Ask = {
      warning, confirmLabel: verb, tone: action === 'disable' ? 'danger' : 'primary', layout: 'row', align: 'end',
      confirmDataAction: `confirm-${action}-version`, key: id,
    };
    const a = await rowAsk.ask(q);
    // The trigger, else (disabled meanwhile) the <h1>: never <body>.
    if (a === 'cancel') { void focusAfter(() => firstUsable(toggleBtn(id), h1El)); return; }
    if (a !== 'confirm') return;
    // R49: the row is still there, in the state the question named.
    const live = versions.find((x) => x.id === id);
    if (busy || mainReason !== null || !live || live.is_disabled !== (action === 'enable')) {
      withdraw(rowAsk, q, () => firstUsable(toggleBtn(id), h1El));
      return;
    }
    // load() reads the current courseSlug; the loader drops a load a newer one replaced.
    let interim: HTMLElement | null = null;
    let reloaded = false;
    let moved: string | null = null;
    busy = true;
    try {
      await api.post(`/api/versions/${id}/${action}`);
      // R54: the reload shows a Skeleton for the whole list, so the question
      // settles now and focus waits on the page's <h1>.
      interim = await settleTo(rowAsk, q, () => h1El, { preventScroll: true });
      if (!interim) moved = focusedId();
      await load();
      reloaded = true;
      // Close a stale duplicate form on this row after any transition. The row
      // just changed state; a concurrent disable may have hidden the form via
      // the render guard, and a later enable must not spuriously re-open it.
      if (duplicatingId === id) duplicatingId = null;
    } catch (e) {
      const msg = failureText(e, `Could not ${action}`);
      pushToast(msg, 'error');
      if (refusedAsNotMain(e)) interim = await reloadAfterRefusal(q, id);
    } finally {
      busy = false;
      // The row's toggle, found by version id once `busy` clears: after success
      // the swapped button in the same slot, after a failure the trigger.
      if (interim) void moveOn(interim, () => firstUsable(toggleBtn(id), rowTitle(id)));
      // Focus moved off the question meanwhile and the reload removed it: back where it was, else the row.
      else if (reloaded) { if (!gone) void tick().then(() => repairFocus(byId(moved), rowTitle(id), h1El)); }
      else void settleTo(rowAsk, q, () => toggleBtn(id));
    }
  }

  // A download changes nothing, so it leaves `busy` alone; one check per row at a time.
  const checking = new Set<number>();
  // Rows whose last click started a download: a double click's second click skips them.
  const started = new Set<number>();

  function downloadClick(e: MouseEvent, v: Version) {
    if (e.detail > 1 && started.has(v.id)) return;
    void download(v);
  }

  async function download(v: Version) {
    rowActionNo++;
    if (checking.has(v.id)) return;
    checking.add(v.id);
    try {
      await checkArchive(v.id);
      started.add(v.id);
      startDownload(archiveUrl(v.id), (msg) => { started.delete(v.id); pushToast(msg, 'error'); });
    } catch (e) {
      started.delete(v.id);
      pushToast(failureText(e, DOWNLOAD_FAILED), 'error');
    } finally {
      checking.delete(v.id);
    }
  }

  const rowTitle = (id: number) => document.getElementById(`v-${id}-title`);
  // Where the person moved during a request, by id, so it can be found again after a reload.
  const focusedId = () => (document.activeElement instanceof HTMLElement && document.activeElement.id) || null;
  const byId = (id: string | null) => (id ? document.getElementById(id) : null);
  // The role changed meanwhile: reload so the rows show the person's rights; focus waits on the <h1>.
  async function reloadAfterRefusal(q: Ask, id: number): Promise<HTMLElement | null> {
    const interim = await settleTo(rowAsk, q, () => h1El, { preventScroll: true });
    const moved = interim ? null : focusedId();
    await load();
    // Focus moved off the question meanwhile and the reload removed it: back where it was, else the row.
    if (!interim && !gone) await repairFocus(byId(moved), rowTitle(id), h1El);
    return interim;
  }

  async function deleteVersion(v: Version) {
    if (busy || mainReason !== null || deleteVersionReason(v) !== null) return;
    rowActionNo++;
    const id = v.id;
    const base = v.tree_change?.no ?? 0;   // the list this confirm opened on (Rule 2)
    const q: Ask = {
      warning: withLastChange(`Delete draft version ${id}? This cannot be undone.`, v.tree_change, session.user?.id ?? null),
      confirmLabel: 'Delete', tone: 'danger', layout: 'row', align: 'end',
      confirmDataAction: 'confirm-delete-version', key: id,
    };
    const a = await rowAsk.ask(q);
    if (a === 'cancel') { void focusAfter(() => firstUsable(trashBtn(id), h1El)); return; }
    if (a !== 'confirm') return;
    // R49: the row is still there and still deletable.
    const live = versions.find((x) => x.id === id);
    if (busy || mainReason !== null || !live || deleteVersionReason(live) !== null) {
      withdraw(rowAsk, q, () => firstUsable(trashBtn(id), h1El));
      return;
    }
    // R54: where focus lands once `busy` clears, resolved by version id before
    // the reload: the next row's title, else the previous, else "+ Add version".
    const ids = versions.map((x) => x.id);
    const at = ids.indexOf(id);
    const nextId = ids[at + 1] ?? ids[at - 1];
    const final = () => firstUsable(nextId !== undefined ? document.getElementById(`v-${nextId}-title`) : null, addLineEl);
    let interim: HTMLElement | null = null;
    let refused = false;
    let reloaded = false;
    let moved: string | null = null;
    let shown: Ask = q;
    let back = false;
    busy = true;
    try {
      // P4: a refusal asks "… Delete anyway?"; Cancel reloads the list.
      const r = await sendChecked({
        ask: rowAsk, key: id, own: q, base, kind: 'delete', layout: 'row', align: 'end',
        send: (b) => deleteVersionOn(id, b), still: () => versions.some((x) => x.id === id),
        onAsk: (x) => { shown = x; },   // after Cancel, focus waits for the reload (the trash is disabled until then)
      });
      if (r.kind !== 'done') { back = true; await load(); return; }
      interim = await settleTo(rowAsk, shown, () => h1El, { preventScroll: true });
      if (!interim) moved = focusedId();
      await load();
      reloaded = true;
    } catch (e) {
      const msg = failureText(e, 'Could not delete');
      pushToast(msg, 'error');
      if (refusedAsNotMain(e)) { refused = true; interim = await reloadAfterRefusal(shown, id); }
      else back = shown !== q;   // a failed "Delete anyway": its question is settled already
    } finally {
      busy = false;
      // A refusal keeps the row: focus goes to its title.
      if (interim) void moveOn(interim, refused ? () => rowTitle(id) : final);
      // Focus moved off the question meanwhile and the reload removed it: back where it was, else the next row.
      else if (reloaded) { if (!gone) void tick().then(() => repairFocus(byId(moved), final(), h1El)); }
      else void settleTo(rowAsk, shown, () => trashBtn(id));
      if (back) void focusAfter(() => firstUsable(trashBtn(id), h1El));
    }
  }

  // Duplicate: per-row inline state. `duplicatingId` enforces a single open
  // row; `dupLabel` is the bound input value (clamped to 200 in JS — HTML
  // maxlength only bounds typing, not a programmatically-assigned value).
  let duplicatingId = $state<number | null>(null);
  let dupLabel = $state('');
  let dupInputEl = $state<HTMLInputElement>();

  async function openDuplicate(v: Version) {
    rowActionNo++;
    duplicatingId = v.id;
    dupLabel = ('Copy of ' + (v.label || 'v' + v.id)).slice(0, 200);
    await tick();
    dupInputEl?.focus();
  }

  async function duplicateVersion(v: Version) {
    if (busy || !dupLabel.trim()) return; // the label is mandatory; F1: Create copy stays focusable while busy
    // Pin id + slug before the await (prop-change-mid-await guard, mirroring
    // createVersion above).
    const savedId = v.id;
    const savedSlug = courseSlug;
    busy = true;
    dupBusy = true;
    try {
      const nv = await api.post<Version>(`/api/versions/${savedId}/duplicate`, { label: dupLabel });
      pushToast('Version duplicated', 'success');
      navigate(`/courses/${savedSlug}/edit/v/${nv.id}`);
    } catch (e) {
      const msg = failureText(e, 'Failed to duplicate version');
      pushToast(msg, 'error');
    } finally {
      busy = false;
      dupBusy = false;
      void repairFocus(copyBtn);
    }
  }
</script>

{#snippet backToCourses()}
  <Button variant="secondary" bind:element={backEl} onclick={() => navigate('/courses')}>Back to courses</Button>
{/snippet}

<DirtyGuard isDirty={navDirty} ask={askNav} />

<div class="page">
  {#if error && !loading}
    <ErrorState variant="page" title="Couldn't load" message={error.message} action={backToCourses} />
  {:else if !shownCourse}
    {#if loading}<Skeleton rows={3} />{/if}
  {:else}
    {@const course = shownCourse}
    <div class="heading">
      <IconButton round glyph="back" title="Back to courses" onclick={() => navigate('/courses')} />
      <h1 bind:this={h1El} tabindex="-1">{course.name}</h1>
      <span class="hchip">{versions.length} {versions.length === 1 ? 'version' : 'versions'}</span>
      {#if course.is_admin}
        <!-- Co-admins R5: for everyone who may author; a co-admin sees the list only. -->
        <span class="heading-act">
          <!-- Not over an open create form: its leave question would open under the dialog. -->
          <Button variant="secondary" bind:element={adminsBtn} disabled={busy || creating} title={creating ? CREATE_OPEN_FIRST : undefined}
            onclick={() => { rowActionNo++; adminsOpen = true; }}>Course admins</Button>
        </span>
      {/if}
    </div>
    <!-- The visible "Versions" row is gone (5c follow-up); the outline keeps h1 > h2. -->
    <h2 class="sr-only">Versions</h2>
    {#if loading}
      <Skeleton rows={3} />
    {:else if versions.length === 0}
      <EmptyState
        icon="list"
        title="No versions yet"
        hint="A version holds the blocks, sequences and items students see. Create one to start authoring."
      />
    {:else}
      <ul class="vlist">
        {#each versions as v (v.id)}
          {@const dupReason = duplicateVersionReason(v)}
          {@const delReason = deleteVersionReason(v)}
          {@const vtitle = v.label || `Version ${v.id}`}
          {@const editHref = `/courses/${courseSlug}/edit/v/${v.id}`}
          <li class="vrow">
            <!-- D43 (user, Task 4 look): the box holds the row line and, while it asks, the question. -->
            <div class="vline">
              <!-- 5c follow-up (user): the label is the row title, as a block's; it opens the version like the pencil.
                   The label is mandatory; "Version <id>" (the backfill's name) only guards an empty one.
                   The name carries the id: two versions may share a label. -->
              <!-- C6: a link, so a ⌘-click opens it in a new tab. An anchor cannot be
                   disabled: while busy it is aria-disabled and routeClick ignores a plain click. -->
              <a class="vtitle text-action" class:off={v.is_disabled} href={editHref} id={`v-${v.id}-title`}
                aria-label={`${vtitle} (v${v.id})`} aria-disabled={busy ? 'true' : undefined}
                onclick={(e) => routeClick(e, editHref)}>{vtitle}</a>
              <span class="hchip">v. {v.id}</span>
              <span class="badges"><VersionBadges state={v.state} isDisabled={v.is_disabled} blockCount={v.block_count} publishedCount={v.published_block_count} /></span>
              <span class="slots">
                <IconButton size="sm" glyph="pencil" title="Open" aria-label="Open v{v.id}" disabled={busy}
                  onclick={() => navigate(`/courses/${courseSlug}/edit/v/${v.id}`)} />
                <IconButton size="sm" glyph="duplicate" title={dupReason ?? 'Duplicate'} aria-label="Duplicate v{v.id}" id={`v-${v.id}-duplicate`}
                  disabled={busy || dupReason !== null} onclick={() => void openDuplicate(v)} />
                <IconButton size="sm" glyph="download" title="Download" aria-label="Download v{v.id}" id={`v-${v.id}-download`}
                  disabled={busy} onclick={(e: MouseEvent) => downloadClick(e, v)} />
                <!-- Co-admins R5: Enable, Disable and Delete are the main admin's; a co-admin sees them greyed, with the tip. -->
                {#if v.is_disabled}
                  <IconButton size="sm" glyph="enable" title={mainReason ?? 'Enable'} aria-label="Enable v{v.id}" id={`v-${v.id}-toggle`}
                    disabled={busy || mainReason !== null} onclick={() => void transition(v, 'enable')} />
                {:else}
                  <IconButton size="sm" glyph="disable" title={mainReason ?? 'Disable'} aria-label="Disable v{v.id}" id={`v-${v.id}-toggle`}
                    disabled={busy || mainReason !== null} onclick={() => void transition(v, 'disable')} />
                {/if}
                <IconButton size="sm" glyph="trash" danger title={mainReason ?? delReason ?? 'Delete'} aria-label="Delete v{v.id}" id={`v-${v.id}-delete`}
                  disabled={busy || mainReason !== null || delReason !== null} onclick={() => void deleteVersion(v)} />
              </span>
            </div>
            {#if rowAsk.current?.key === v.id}
              <!-- #17, #18: the row's question, inside its box under the line (R53: one for the list). -->
              <div class="ask-row"><AskSlot ask={rowAsk} /></div>
            {/if}
          </li>
          {#if !v.is_disabled && duplicatingId === v.id}
            <!-- R48: frozen while its row asks. -->
            <li class="dup-row" {@attach (el) => { el.toggleAttribute('inert', rowAsk.current?.key === v.id); }}>
              <form class="dup" onsubmit={(e) => { e.preventDefault(); duplicateVersion(v); }}>
                <label>New draft label
                  <!-- F1: readonly, not disabled, so Enter keeps focus here. -->
                  <input class="dup-label" id={`v-${v.id}-dup-label`} type="text" maxlength="200" required bind:value={dupLabel} bind:this={dupInputEl} readonly={busy} />
                </label>
                <Button type="submit" disabled={!dupLabel.trim()} loading={dupBusy} aria-disabled={busy && !dupBusy} bind:element={copyBtn}>Create copy</Button>
                <!-- F1: Cancel unmounts itself; focus goes back to the row's Duplicate. -->
                <Button variant="ghost" onclick={() => { duplicatingId = null; void repairFocus(dupBtn(v.id), h1El); }} disabled={busy}>Cancel</Button>
              </form>
            </li>
          {/if}
        {/each}
      </ul>
    {/if}
    {#if creating}
      <form class="create" onsubmit={(e) => { e.preventDefault(); createVersion(); }}>
        <label>Label
          <input class="new-label" type="text" maxlength="200" required bind:value={newLabel} bind:this={newLabelEl} onkeydown={(e) => void escCancels(e)} />
        </label>
        <label>Info (markdown)
          <textarea bind:value={info_md} rows="3" onkeydown={(e) => void escCancels(e)}></textarea>
        </label>
        <label>Max quiz attempts
          <!-- Raw <input> — `Input.svelte` lacks min/max (spec Constraint 6). -->
          <input class="mono" type="number" min="1" max="10" step="1" required bind:value={max_quiz_attempts} onkeydown={(e) => void escCancels(e)} />
        </label>
        <div class="submit">
          {#if createAsk.open}
            <!-- #16: in place of Cancel / Create. -->
            <AskSlot ask={createAsk} />
          {:else}
            <Button variant="ghost" disabled={busy} bind:element={cancelBtn} onclick={() => void cancelCreate()}>Cancel</Button>
            <Button type="submit" disabled={!newLabel.trim()} loading={createBusy} aria-disabled={busy && !createBusy} bind:element={createBtn}>Create</Button>
          {/if}
        </div>
      </form>
    {:else}
      <div class="add-lines">
        <button bind:this={addLineEl} type="button" class="add-line" disabled={busy} onclick={() => void openCreate()}><span aria-hidden="true">+</span> <span class="text-action-label">Add version</span></button>
        {#if course.is_admin}
          <button bind:this={importBtn} type="button" class="add-line text-action" disabled={busy} onclick={() => { rowActionNo++; importOpen = 'olx'; }}>Import from Open edX</button>
          <button bind:this={archiveBtn} type="button" class="add-line text-action" disabled={busy} onclick={() => { rowActionNo++; importOpen = 'archive'; }}>Import a Mathion archive</button>
        {/if}
      </div>
    {/if}
    {#if importOpen === 'olx'}
      <OlxImportModal courseId={course.id} {courseSlug} {versions} onClose={closeImport}
        onBusyChange={() => {}} registerAsk={(g) => { importAsk = g; }} />
    {:else if importOpen === 'archive'}
      <ArchiveImportModal courseId={course.id} {courseSlug} {versions} onClose={closeImport}
        onBusyChange={() => {}} registerAsk={(g) => { importAsk = g; }} />
    {/if}
    {#if adminsOpen}
      <CourseAdminsModal {course} onClose={closeAdmins} />
    {/if}
  {/if}
</div>

<style>
  .page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3); }
  /* The h1 is 18px (below); the h2 is visually hidden (.sr-only). 5c follow-up. */
  .heading { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; /* ref 1472 */ }
  /* 5c follow-up (user): the version page's title size (VersionEditPage .editor-heading h1). */
  .heading h1 { font-size: 18px; min-width: 0; overflow-wrap: anywhere; }
  /* Co-admins R5: Course admins, at the heading's end. */
  .heading-act { flex: none; margin-left: auto; }
  /* The count as a heading chip — VersionEditPage .hchip, same look. */
  .hchip {
    font-size: 11px;
    font-weight: 500;
    padding: 2px 7px;
    border-radius: 3px;
    background: var(--surface-2);
    color: var(--muted);
    border: 1px solid var(--focus-line);
    white-space: nowrap;
  }
  /* Visually hidden, still announced (VersionEditPage .sr-only; no global class exists). */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .create {
    display: flex;
    flex-direction: column;
    gap: 8px; /* the 8px create-form gap (spec §4 Create forms) */
    padding: 14px;
    margin-top: 6px; /* the list's row gap: it opens where "+ Add version" was */
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .create label,
  .dup label { display: flex; flex-direction: column; gap: 4px; /* the 4px label/field step */ font-size: 12.5px; color: var(--muted); }
  .create input,
  .create textarea,
  .dup input {
    box-sizing: border-box;
    width: 100%;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
  }
  .create input,
  .dup input { height: var(--control-h); padding: 0 10px; }
  .create textarea { padding: 8px 10px; }
  .submit { display: flex; justify-content: flex-end; gap: 8px; }
  /* "+ Add version" — the editor's quiet add line (VersionEditPage .add-line, 5c D9). */
  .add-line {
    margin-top: 4px;
    padding: 4px 2px;
    border: 0;
    background: transparent;
    color: var(--primary);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .add-line:disabled { color: var(--muted); cursor: default; }
  .add-lines { display: flex; align-items: center; gap: 18px; }
  /* 5c follow-up (user): separate boxed rows, like the block list (BlockAccordion .block-card). */
  .vlist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .vrow {
    padding: 9px 12px 9px 14px; /* ref 1482 */
    border: 1px solid var(--focus-line);
    border-radius: var(--radius);
    background: var(--focus-0);
  }
  /* D43: the row line inside the box; the question goes under it. */
  .vline { display: flex; align-items: center; gap: 10px; }
  /* The block row title (AccordionHeader .toggle / .title): 15px semibold, a bare button. */
  .vtitle {
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font-size: 15px;
    font-weight: 600;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .vtitle[aria-disabled='true'] { cursor: default; }
  /* D5: a disabled version recedes to --muted (ref 1495). */
  .vtitle.off { color: var(--muted); }
  .badges { margin-left: auto; display: flex; /* ref 1485 */ }
  .slots { display: flex; gap: 6px; margin-left: 22px; /* ref 1486 */ }
  .dup-row {
    padding: 9px 12px 9px 14px; /* the row inset (ref 1482) */
    background: var(--focus-0); /* white on the shaded page, as the rows and the create form */
    border: 1px solid var(--focus-line);
    border-radius: var(--radius);
  }
  .dup { display: flex; align-items: flex-end; gap: 8px; /* the 8px create-form gap */ }
  .dup label { flex: 1; min-width: 0; }
  /* #17, #18 (D43): the row's question, inside the row's box under its line,
     set off by a thin grey line across the whole box (the negative margins undo
     the row's padding; the padding puts it back for the question). */
  .ask-row {
    margin: 9px -12px 0 -14px;
    padding: 8px 12px 0 14px;
    border-top: 1px solid var(--focus-line);
  }
</style>
