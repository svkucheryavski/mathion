<script lang="ts">
  import { setContext, onDestroy, tick, untrack } from 'svelte';
  import { api, failureText, requestsRunning } from '../../lib/api';
  import { deleteItem, deleteVersion as deleteVersionOn, publishVersion } from '../../lib/checkedWrites';
  import { navigate } from '../../lib/router.svelte';
  import { routeClick } from '../../lib/routeClick';
  import { currentEditorVersion, loadAdminTree, clearEditorVersion } from '../../stores/currentEditorVersion.svelte';
  import { changedElsewhere, withLastChange } from '../../lib/changeMarks';
  import { sendChecked } from '../../lib/changedElsewhere.svelte';
  import { session } from '../../stores/session.svelte';
  import { versionPermissions } from '../../lib/versionPermissions';
  import { mainOnlyReason, refusedAsNotMain, unsavedSuffix } from '../../lib/editorReasons';
  import { createDirtyRegistry, DIRTY_REGISTRY_KEY } from '../../lib/dirtyRegistry.svelte';
  import { deriveExpansion } from '../../lib/deriveExpansion';
  import { handleStaleIdFallback } from '../../lib/handleStaleIdFallback';
  import { createErrorText, mapCreateError, type FieldErrors } from '../../lib/formErrors';
  import { externalLinks } from '../../lib/externalLinks';
  import DirtyGuard from '../../components/editor/DirtyGuard.svelte';
  import AskSlot from '../../components/ui/AskSlot.svelte';
  import { PageAsk, PAGE_ASK_KEY, InPlaceAsk, focusIsFree, usable, useTreeAsk, focusAfter, firstUsable, settleTo, withdraw, repairFocus, type Ask, type GuardAsk } from '../../lib/askInPlace.svelte';
  import VersionSettingsModal from '../../components/editor/VersionSettingsModal.svelte';
  import BlockAccordion from '../../components/editor/BlockAccordion.svelte';
  import Button from '../../components/ui/Button.svelte';
  import Skeleton from '../../components/ui/Skeleton.svelte';
  import ErrorState from '../../components/ui/ErrorState.svelte';
  import EmptyState from '../../components/ui/EmptyState.svelte';
  import IconButton from '../../components/ui/IconButton.svelte';
  import VersionBadges from '../../components/editor/VersionBadges.svelte';
  import ItemEditorModal from '../../components/editor/ItemEditorModal.svelte';
  import { pushToast } from '../../stores/toasts.svelte';
  import type { RegisteredTracker } from '../../lib/dirtyRegistry.svelte';
  import type { ChangeMark } from '../../lib/types';

  type Props = {
    courseSlug: string;
    versionId: string;
    blockId?: string;
    sequenceId?: string;
    // Slice-5b D1: the item route is served here too; the item opens in a modal.
    itemId?: string;
  };

  let { courseSlug, versionId, blockId, sequenceId, itemId }: Props = $props();

  const vid = $derived(Number(versionId));
  const vidValid = $derived(Number.isInteger(vid) && vid > 0);
  const routeBid = $derived(blockId ?? null);
  const routeSid = $derived(sequenceId ?? null);
  const routeIid = $derived(itemId ?? null);

  // Provide dirty registry BEFORE any consumer mounts (provider-before-
  // consumers ordering per spec).
  const dirtyRegistry = createDirtyRegistry();
  setContext(DIRTY_REGISTRY_KEY, dirtyRegistry);
  // Polish 1 (D38, R46): the one navigation question. The top-most modal that
  // hosts it draws it, else the row under the title, which freezes the page
  // below it (R48). Provided before any host mounts, as the registry is.
  const page = new PageAsk();
  setContext(PAGE_ASK_KEY, page);
  const pageAsk = page.ask;
  const rowAsking = $derived(pageAsk.open && page.hosts.length === 0);
  // R53: one question for the whole course tree (#3, #4, #5), provided to
  // every accordion; it goes when the route moves on and with the page.
  const treeAsk = useTreeAsk();

  const tree = $derived(currentEditorVersion.value);
  const loadError = $derived(currentEditorVersion.error);
  const v = $derived(tree?.version);
  const slugMatches = $derived(!!tree && tree.course.slug === courseSlug);
  const perms = $derived(v ? versionPermissions(v) : null);
  // Co-admins R5: the tip on the bar's main-only buttons, null for the main admin.
  const mainReason = $derived(mainOnlyReason(tree?.course.is_main_admin ?? false));

  // Tree that actually matches the URL we're rendering. During navigation
  // (X → Y, instance preserved) the store still holds X's tree until the
  // load $effect's loadAdminTree(Y) resolves. Validation and focus must
  // operate ONLY on a matching tree, otherwise they'd judge Y's routeBid /
  // routeSid against X's blocks and incorrectly redirect.
  const effectiveTree = $derived(
    tree && tree.version.id === vid && slugMatches ? tree : null,
  );

  let busy = $state(false);

  // ---- Slice-5b item modal (D7 close, D9 delete, D18 focus). Plain `let`s
  //      where nothing renders from the value. ----
  // D7: was the page mounted ON an item URL (deep link / reload)? Then × must
  // replace to the sequence; every later open is in-page and × = Back.
  let mountedOnItem = untrack(() => itemId) !== undefined;
  let openedFromPage = false;
  // Re-entrancy latch: a double ×, Escape-then-× or auto-repeat closes once.
  let closing = false;
  // D9: the item whose DELETE is in flight (freezes ITS modal only).
  let deletingIid = $state<number | null>(null);
  // P4: raised to remount the open item window after Reload or Keep mine.
  let windowGen = $state(0);
  // The rebuild's tree load (true on 'ok'; a load overtaken by a newer stored one counts).
  // The page's own error line sits behind the window, so a failed Reload also toasts.
  const RELOAD_FAILED = 'Could not load the latest version.';
  async function loadForWindow(hold?: () => boolean): Promise<boolean> {
    const savedVid = vid;
    const r = await loadAdminTree(savedVid, { force: true, hold });
    if (r === 'error' && stillOnVid(savedVid)) pushToast(RELOAD_FAILED, 'error');
    return r === 'ok' || (r === 'discarded' && stillOnVid(savedVid) && currentEditorVersion.value?.version.id === savedVid);
  }
  // A save found the open item deleted meanwhile: the tree loads once the window is closed.
  function goneOnClose() {
    const savedVid = vid;
    void tick().then(() => { if (stillOnVid(savedVid)) void loadAdminTree(savedVid, { force: true }); });
  }
  // P4: the version whose item window saw a quiz write; closing the window reloads its tree quietly,
  // so a confirm's sentence does not name the previous writer after my own quiz edits.
  let quizWroteOn: number | null = null;
  // A quiet load stores nothing while the person has something open: it could remove it.
  function quietHold(): boolean {
    return routeIid !== null || settingsOpen || pageAsk.open || barAsk.open || treeAsk.open || dirtyRegistry.hasOpen();
  }
  // The write's own version; a write that lands after its window closed reloads at once.
  function noteQuizWrite(savedVid: number) {
    if (!stillOnVid(savedVid)) return;
    quizWroteOn = savedVid;
    if (routeIid === null) closeReload();
  }
  function closeReload() {
    const savedVid = quizWroteOn;
    if (savedVid === null) return;
    if (!stillOnVid(savedVid)) { quizWroteOn = null; return; }
    void loadAdminTree(savedVid, { force: true, quiet: true, hold: quietHold }).then((r) => {
      // Held or failed: the next close tries again.
      if (r === 'ok' && quizWroteOn === savedVid) quizWroteOn = null;
    });
  }
  // P5: coming back to the tab reloads the tree quietly when nothing is open or running.
  let tabReloadedAt = -Infinity;
  function tabHold(): boolean {
    return quietHold() || requestsRunning() > 0
      || document.querySelector('[role="dialog"], .inline-confirm, .acc-row.renaming') !== null;
  }
  function onTabShown() {
    // No tree and no error: the first load is still on its way. A failed one is tried again.
    if (document.visibilityState !== 'visible' || !vidValid || (!currentEditorVersion.value && !currentEditorVersion.error)) return;
    if (Date.now() - tabReloadedAt < 10_000 || tabHold()) return;
    const savedVid = vid;
    let was: Element | null = null;   // the focus just before the tree is stored
    const hold = () => { if (tabHold()) return true; was = document.activeElement; return false; };
    void loadAdminTree(savedVid, { force: true, quiet: true, hold }).then(async (r) => {
      if (r !== 'ok') return;
      tabReloadedAt = Date.now();
      await tick();
      // Only when the new tree removed the focused control.
      if (!was || was === document.body || was.isConnected || !stillOnVid(savedVid)) return;
      void repairFocus(lastFocusedTarget ? document.getElementById(lastFocusedTarget) : null, courseLinkEl);
    });
  }
  // D9: the item this page just deleted — its stale route is an expected close.
  let deletedIid: number | null = null;
  // D18: the one-shot close signal for the focus effect.
  let lastClosedIid: string | null = null;
  let justClosedItem = false;
  let prevRouteIid: string | null = untrack(() => routeIid);

  // Load $effect — declared FIRST (declaration-order discipline:
  // load → validation → focus, see spec §"$effect declaration order").
  $effect(() => {
    if (!vidValid) return;
    void loadAdminTree(vid);
  });

  // Validation $effect — declared SECOND in declaration order so stale-id
  // correction lands before the focus effect tries to find a toggle for a
  // stale entity. Uses effectiveTree (not tree) so stale-id checks aren't
  // run against the OLD version's blocks during preserved-instance nav.
  const expansion = $derived(deriveExpansion(routeBid, routeSid, effectiveTree, routeIid));
  const uid = $props.id();
  const blocksHeadingId = `${uid}-blocks`;
  // Slice-5c D1: how far the focus sits from the page (0 page, 1 block, 2 sequence).
  const depth = $derived(expansion.expandedSequence ? 2 : expansion.expandedBlock ? 1 : 0);
  $effect(() => {
    if (!effectiveTree) return;
    const e = expansion;
    if (e.staleBid || e.staleSid || e.staleIid) {
      handleStaleIdFallback(
        { staleBid: e.staleBid, staleSid: e.staleSid, staleIid: e.staleIid },
        { courseSlug, vid: String(vid), bid: routeBid, sid: routeSid, iid: routeIid, deletedIid },
        { pushToast, navigate },
      );
    }
  });

  // Item-route $effect (Slice-5b D7/D18) — declared after validation and
  // BEFORE focus: the focus effect reads the one-shot flag set here.
  $effect(() => {
    const iid = routeIid;
    untrack(() => {
      if (iid !== prevRouteIid) closing = false;
      if (iid !== null) {
        openedFromPage = !mountedOnItem;
      } else {
        if (prevRouteIid !== null) {
          lastClosedIid = prevRouteIid;
          justClosedItem = true;
          // The item's own delete reloads the tree already.
          if (deletedIid !== null && String(deletedIid) === prevRouteIid) quizWroteOn = null;
          else closeReload();
        }
        mountedOnItem = false;   // every later open is in-page
        openedFromPage = false;
        deletedIid = null;
      }
      prevRouteIid = iid;
    });
  });

  // Focus $effect — declared THIRD. Tracks (routeBid, routeSid,
  // effectiveTree) so it re-fires after the initial admin-tree load
  // resolves on deep-link mount. Uses effectiveTree (not tree) so we don't
  // try to find a header in a stale-vid tree.
  //
  // lastFocusedTarget remembers the headerId we last auto-focused. On a
  // plain tree refresh (e.g., save → loadAdminTree → currentEditorVersion
  // replaced) the route ids are unchanged, so the same headerId is computed
  // — and we skip refocus. Without this, typing in an input inside the
  // panel would lose focus on every save.
  let lastFocusedTarget = $state<string | null>(null);
  $effect(() => {
    const bid = routeBid;
    const sid = routeSid;
    const iid = routeIid;
    const t = effectiveTree;
    // D18 one-shot, read untracked at the TOP: a tracked write-then-read
    // would re-run this effect. Cleared on every early return below, so it
    // can never outlive its close.
    const closedNow = untrack(() => justClosedItem);
    // An open item owns focus (its modal): never race it.
    if (iid !== null) { justClosedItem = false; return; }
    if (!t) { justClosedItem = false; return; }

    // Resolve deepest expanded headerId from current state.
    let headerId: string | null = null;
    if (bid !== null) {
      const blockMatch = t.blocks.find((b) => String(b.id) === bid);
      if (blockMatch) {
        if (sid !== null) {
          const seqMatch = blockMatch.sequences.find((s) => String(s.id) === sid);
          headerId = seqMatch
            ? `seq-${String(seqMatch.id)}-header`
            : `block-${String(blockMatch.id)}-header`;
        } else {
          headerId = `block-${String(blockMatch.id)}-header`;
        }
      }
    }
    if (!headerId) {
      // Collapsed back to version root — clear the memo so the next
      // expansion refocuses correctly.
      lastFocusedTarget = null;
      justClosedItem = false;
      return;
    }

    if (closedNow) {
      // An item just closed. FocusTrap has already restored focus to the
      // opener, or to whatever the user had focused: leave it there. Only
      // when focus fell to <body> (the opener is gone: a create form's
      // button, a deep link) does the closed item's Open pencil take it, else
      // the header. Never the scroll path below. The memo is set so a later
      // reload does not refocus.
      lastFocusedTarget = headerId;
      const fallbackHeaderId = headerId;
      const closedIid = lastClosedIid;
      let cancelled = false;
      void (async () => {
        // Within this flush the modal's × is still mounted and focused.
        await tick();
        if (cancelled) return;
        justClosedItem = false;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const pencil = closedIid !== null ? document.getElementById(`item-${closedIid}-open`) : null;
        (pencil ?? document.getElementById(fallbackHeaderId))?.focus();
      })();
      return () => { cancelled = true; };
    }

    // Skip refocus if route hasn't changed since the last auto-focus.
    if (headerId === lastFocusedTarget) return;
    lastFocusedTarget = headerId;

    // Capture the target headerId before await so a later effect run can't
    // race ahead of this one.
    const targetHeaderId = headerId;
    let cancelled = false;
    void (async () => {
      await tick();
      if (cancelled) return;
      // Read activeElement BEFORE any focus() call — once we focus we have
      // changed activeElement ourselves and the discriminator becomes
      // self-referential.
      const active = document.activeElement?.id ?? null;
      if (active === targetHeaderId) return; // user-click branch
      const el = document.getElementById(targetHeaderId);
      if (!el) return;
      el.focus();
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
    })();
    return () => { cancelled = true; };
  });

  let alive = true;
  onDestroy(() => { alive = false; pageAsk.dismiss(); barAsk.dismiss(); clearEditorVersion(); });

  function stillOnVid(savedVid: number): boolean {
    return alive && vid === savedVid;
  }

  function seqUrl(): string {
    return `/courses/${courseSlug}/edit/v/${vid}/blocks/${routeBid}/sequences/${routeSid}`;
  }

  // D7: × and Escape. Back-equivalent when the item was opened in this page
  // instance; otherwise (deep link / reload) replace the address with the
  // sequence — × can never take the user out of the app. Guards run.
  function requestCloseItem() {
    // The page question is open in this modal (R46): × and Esc go to its
    // Cancel and never navigate twice.
    if (pageAsk.open) { pageAsk.focusCancel(); return; }
    if (closing) return;
    if (deletingIid !== null && String(deletingIid) === routeIid) return;
    closing = true;
    if (openedFromPage) { history.back(); return; }
    const from = routeIid;
    void navigate(seqUrl(), { replace: true }).then(() => {
      if (routeIid === from) closing = false;   // the prompt was cancelled
    });
  }

  // D9: page-owned, so the reload, toast and focus survive the modal's unmount.
  // The item modal asked first (#19) and awaits this, with the window's number.
  async function deleteOpenItem(base: number) {
    const it = expansion.expandedItem;
    if (!it || deletingIid !== null || !perms?.canEditStructure) return;
    const id = it.id;
    const savedVid = vid;
    const savedSid = routeSid;
    const seqPath = seqUrl();
    deletingIid = id;
    try {
      await deleteItem(id, base);
    } catch (e) {
      // P4: the window asks "… Delete anyway?" itself.
      if (changedElsewhere(e)) { deletingIid = null; throw e; }
      pushToast(failureText(e, 'Delete failed'), 'error');
      // A 403/409 from a state change mid-confirm: perms must catch up.
      if (stillOnVid(savedVid)) await loadAdminTree(savedVid, { force: true });
      deletingIid = null;   // the modal refocuses its trash (or ×)
      await tick();
      return;
    }
    // The DELETE landed: say so even when the page moved to another version.
    if (!stillOnVid(savedVid)) { deletingIid = null; pushToast('Item deleted', 'success'); return; }
    if (routeIid === String(id)) {
      deletedIid = id;
      closing = true;
      // Never history.back(): a Back the user queued while the DELETE was out
      // would be followed by a second traversal past the sequence (D9).
      void navigate(seqPath, { replace: true, force: true });
      await tick();   // the modal unmounts before the reload lands
    }
    await loadAdminTree(savedVid, { force: true });
    pushToast('Item deleted', 'success');
    if (routeIid === null && stillOnVid(savedVid) && routeSid === savedSid) {
      // D18: only a focus the closed modal dropped goes to the header.
      void repairFocus(document.getElementById(`seq-${savedSid}-header`));
    }
    deletingIid = null;
  }

  // DirtyGuard's `ask` (D38). The row under the title remembers where the
  // person was — the focused element and the scroll position — before it
  // scrolls itself into view.
  let rowReturnEl: HTMLElement | null = null;
  let rowScrollY = 0;
  let courseLinkEl = $state<HTMLAnchorElement>();

  function askPage(): GuardAsk {
    if (page.hosts.length === 0) {
      const a = document.activeElement;
      rowReturnEl = a instanceof HTMLElement && a !== document.body ? a : null;
      rowScrollY = window.scrollY;
    }
    const iid = routeIid;
    return page.guard((answer, host) => {
      // D7: × re-arms once the question is answered or refused, unless it closed the item.
      void tick().then(() => { if (alive && routeIid === iid) closing = false; });
      if (answer === 'confirm') setTimeout(rescueFocus, 0);
      else if (answer === 'cancel' && !host) void restoreAfterRowCancel();
    });
  }

  // Page-row Cancel: back to the saved element; without one (a mouse click in
  // Safari focuses nothing), back to the saved scroll position and the course link.
  async function restoreAfterRowCancel() {
    await tick();   // the page thaws
    if (!alive || !focusIsFree()) return;
    const back = rowReturnEl;
    rowReturnEl = null;
    if (usable(back)) { back.focus(); return; }
    window.scrollTo({ top: rowScrollY });
    courseLinkEl?.focus({ preventScroll: true });
  }

  // Discard: once the router committed and Svelte flushed, focus is never left
  // on <body> — the route's deepest header, else the course link. Runs once.
  function rescueFocus() {
    if (!alive) return;
    const a = document.activeElement;
    if (a && a !== document.body) return;
    const deep = routeSid !== null ? document.getElementById(`seq-${routeSid}-header`)
      : routeBid !== null ? document.getElementById(`block-${routeBid}-header`) : null;
    (usable(deep) ? deep : courseLinkEl)?.focus();
  }

  // "+ Add block" (5c D9): a quiet line after the list opens an inline title
  // row — Enter or ✓ creates, Esc or ✕ cancels. Shown at every depth (the
  // user's call, 2026-10-08: blocks are always one click from being added).
  let creating = $state(false);
  let newTitle = $state('');
  let createErrors = $state<FieldErrors>({});
  let createGlobalError = $state<string | null>(null);
  let createBusy = $state(false);
  // VR-B: only the POST itself; the follow-up reload keeps createBusy but not the form.
  let posting = $state(false);
  let okEl = $state<HTMLButtonElement>();
  let titleEl = $state<HTMLInputElement>();
  let addLineEl = $state<HTMLButtonElement>();
  const addErrId = `${uid}-add-err`;

  function resetCreate() {
    newTitle = ''; createErrors = {}; createGlobalError = null;
  }

  // Tracker shim with synthesized isDirty — no reset()-on-keystroke.
  // discard() lets a confirmed DirtyGuard prompt really drop the draft (D3).
  const createTracker: RegisteredTracker = {
    get isDirty() {
      return creating && newTitle.trim() !== '';
    },
    discard() { resetCreate(); creating = false; },
  };

  // Register/unregister the create tracker — declared FOURTH in effect order.
  $effect(() => {
    if (!creating) return;
    dirtyRegistry.register(createTracker);
    return () => dirtyRegistry.unregister(createTracker);
  });

  // canStructure-flip $effect: reset create form when canEditStructure flips false.
  $effect(() => {
    if (perms && !perms.canEditStructure && creating) {
      resetCreate();
      creating = false;
    }
  });

  // ---- Slice-5c D12: version settings modal. ----
  let settingsOpen = $state(false);
  // P4: the settings dialog's Reload remounts it from a fresh tree (fields and number together); a failed load keeps it.
  let settingsGen = $state(0);
  // Counts openings: a reload rebuilds only the dialog that asked, even when a newer load won.
  let settingsOpened = 0;
  async function reloadSettings() {
    const savedVid = vid;
    const opened = settingsOpened;
    let r = await loadAdminTree(savedVid, { force: true });
    // A newer load won: wait for it (not forced, so it joins one still running).
    if (r === 'discarded' && stillOnVid(savedVid)) r = await loadAdminTree(savedVid);
    if (r === 'error' && stillOnVid(savedVid)) pushToast(RELOAD_FAILED, 'error');
    if ((r === 'ok' || r === 'discarded') && stillOnVid(savedVid) && settingsOpen && opened === settingsOpened) settingsGen++;
  }
  let settingsBtn = $state<HTMLButtonElement>();
  // Declared LAST: a version switch (instance preserved) closes the modal, so
  // it never edits one version while showing another.
  $effect(() => {
    void vid;
    untrack(() => { settingsOpen = false; });
  });

  // ---- Polish 1 #20, #21: the state bar's question, in place of the whole
  //      bar (a place without keys). A version switch withdraws it, as it
  //      closes the settings modal (R49); while busy that closes it too.
  const barAsk = new InPlaceAsk();
  let barEl = $state<HTMLDivElement>();
  const barBtn = (action: string) => barEl?.querySelector<HTMLElement>(`[data-action="version-${action}"]`);
  const barFirst = () => firstUsable(barEl?.querySelector('button'), courseLinkEl);
  $effect(() => {
    void vid;
    untrack(() => barAsk.dismiss());
  });

  async function openAdd() {
    if (posting || busy || !perms?.canEditStructure) return;
    creating = true;
    await tick();
    titleEl?.focus();
  }

  async function cancelAdd() {
    if (posting) return;
    resetCreate(); creating = false;
    await tick();
    addLineEl?.focus();
  }

  async function submitCreateBlock() {
    if (createBusy || busy || !perms?.canEditStructure || !newTitle.trim()) return;
    const savedVid = vid;
    createErrors = {};
    createGlobalError = null;
    createBusy = true;
    posting = true;
    let failed = false;
    try {
      await api.post(`/api/versions/${savedVid}/blocks`, { title: newTitle });   // no info (5c D7)
      posting = false;
      newTitle = ''; creating = false;
      // The row is gone; give a keyboard author the line back for the next
      // one — unless focus already moved somewhere on purpose.
      await tick();
      await repairFocus(addLineEl);
      if (!stillOnVid(savedVid)) return;
      await loadAdminTree(savedVid, { force: true });
      pushToast('Block created', 'success');
    } catch (e) {
      failed = true;
      const mapped = mapCreateError(e, ['title']);
      // The form closed while the POST was in flight (a confirmed discard, a
      // read-only flip): there is no form to show the error on, and writing it
      // would resurface stale on the next open — toast it instead (as the
      // accordions' create forms do).
      if (!creating) {
        pushToast(createErrorText(mapped), 'error');
        return;
      }
      createErrors = mapped.fieldErrors;
      createGlobalError = mapped.globalMessage
        ?? (Object.keys(mapped.fieldErrors).length === 0 ? 'Create failed' : null);
      if (createGlobalError && Object.keys(mapped.fieldErrors).length === 0) {
        pushToast(createGlobalError, 'error');
      }
    } finally {
      posting = false;
      createBusy = false;
      // F2: × is disabled while it posts; a focus the browser dropped there comes back to the ✓.
      if (failed && creating) void repairFocus(okEl, titleEl);
    }
  }

  async function reorderBlock(idx: number, dir: -1 | 1) {
    if (busy || createBusy) return;
    if (!tree) return;
    const blocks = [...tree.blocks];
    const target = idx + dir;
    if (target < 0 || target >= blocks.length) return;
    [blocks[idx], blocks[target]] = [blocks[target], blocks[idx]];
    const order = blocks.map((b, i) => ({ id: b.id, order: i + 1 }));
    const savedVid = vid;
    busy = true;
    try {
      await api.post(`/api/versions/${savedVid}/blocks/reorder`, { order });
      if (!stillOnVid(savedVid)) return;
      await loadAdminTree(savedVid, { force: true });
    } catch (e) {
      pushToast(failureText(e, 'Reorder failed'), 'error');
      if (stillOnVid(savedVid)) {
        await loadAdminTree(savedVid, { force: true });
      }
    } finally {
      busy = false;
    }
  }

  type Transition = 'publish' | 'archive' | 'revert' | 'disable' | 'enable';
  // Everything but Publish is the main admin's.
  const mainOnly = (action: Transition) => action !== 'publish' && mainReason !== null;
  const VERB: Record<Transition, string> = {
    publish: 'Publish', archive: 'Archive', revert: 'Revert', disable: 'Disable', enable: 'Enable',
  };
  // D3: transitions are never blocked by an open draft. Publish / archive /
  // disable make every field read-only (closing open drafts), so their
  // question warns; revert and enable never drop a draft.
  function transitionText(action: Transition, v: number, m: ChangeMark | undefined): string {
    const suffix = unsavedSuffix(dirtyRegistry.isAnyDirty());
    switch (action) {
      // P4: who changed the version last, when not me.
      case 'publish': return withLastChange(`Publish version ${v}? Students will see it.${suffix}`, m, session.user?.id ?? null);
      case 'archive': return `Archive version ${v}?${suffix}`;
      case 'revert': return `Revert version ${v} to created?`;
      case 'disable': return `Disable version ${v}?${suffix}`;
      case 'enable': return `Enable version ${v}?`;
    }
  }
  function offered(action: Transition): boolean {
    if (!perms || mainOnly(action)) return false;
    return { publish: perms.canPublish, archive: perms.canArchive, revert: perms.canRevert,
             disable: perms.canDisable, enable: perms.canEnable }[action];
  }

  async function transition(action: Transition) {
    if (busy || mainOnly(action)) return;
    const savedVid = vid;
    const m = tree?.version.tree_change;
    const base = m?.no ?? 0;   // the tree this confirm opened on (Rule 2)
    const q: Ask = {
      warning: () => transitionText(action, savedVid, m),   // a getter: the suffix stays current
      confirmLabel: VERB[action], tone: 'primary', layout: 'row', confirmDataAction: `confirm-${action}`,
    };
    const a = await barAsk.ask(q);
    // The trigger, else (the bar disabled meanwhile) the course link: never <body>.
    if (a === 'cancel') { void focusAfter(() => firstUsable(barBtn(action), barFirst())); return; }
    if (a !== 'confirm') return;
    // R49: the same version, and the action still offered.
    if (!stillOnVid(savedVid) || busy || !offered(action)) {
      withdraw(barAsk, q, () => firstUsable(barBtn(action), barFirst()));
      return;
    }
    let ok = false;
    let shown: Ask = q;
    let back = false;
    busy = true;
    try {
      if (action === 'publish') {
        // P4: a refusal asks "… Publish anyway?"; Cancel reloads the tree.
        const r = await sendChecked({
          ask: barAsk, own: q, base, kind: 'publish', layout: 'row',
          send: (b) => publishVersion(savedVid, b), still: () => stillOnVid(savedVid),
          onAsk: (x) => { shown = x; },
        });
        if (r.kind !== 'done') {
          back = true;
          if (stillOnVid(savedVid)) await loadAdminTree(savedVid, { force: true });
          return;
        }
      } else await api.post(`/api/versions/${savedVid}/${action}`);
      // A version switch mid-request: a forced reload of the old version would
      // discard the new version's load and strand the page on its Skeleton.
      if (stillOnVid(savedVid)) await loadAdminTree(savedVid, { force: true });
      const past: Record<Transition, string> = {
        publish: 'published', archive: 'archived', revert: 'reverted',
        disable: 'disabled', enable: 'enabled',
      };
      pushToast(`Version ${past[action]}`, 'success');
      ok = true;
    } catch (e) {
      back = shown !== q;   // a failed "Publish anyway": its question is settled already
      pushToast(failureText(e, `Could not ${action}`), 'error');
      // The role changed meanwhile: the bar shows the person's current rights.
      if (refusedAsNotMain(e) && stillOnVid(savedVid)) await loadAdminTree(savedVid, { force: true });
    } finally {
      busy = false;
      // R54: the question settles once the reload has landed. Success: the
      // first button of the new bar; a failure: the trigger first.
      void settleTo(barAsk, shown, ok ? barFirst : () => firstUsable(barBtn(action), barFirst()));
      if (back && stillOnVid(savedVid)) void focusAfter(() => firstUsable(barBtn(action), barFirst()));   // not after a version switch
    }
  }

  async function deleteVersion() {
    if (busy || mainReason !== null) return;
    const savedVid = vid;
    const savedSlug = courseSlug;
    const m = tree?.version.tree_change;
    const base = m?.no ?? 0;   // Rule 2
    const q: Ask = {
      warning: () => withLastChange(
        `Delete version v${savedVid}? This cannot be undone.${unsavedSuffix(dirtyRegistry.isAnyDirty())}`, m, session.user?.id ?? null),
      confirmLabel: 'Delete', tone: 'danger', layout: 'row', confirmDataAction: 'confirm-delete-version',
    };
    const a = await barAsk.ask(q);
    if (a === 'cancel') { void focusAfter(() => firstUsable(barBtn('delete'), barFirst())); return; }
    if (a !== 'confirm') return;
    // R49: the same version, still deletable.
    if (!stillOnVid(savedVid) || busy || mainReason !== null || !perms?.canDeleteVersion) {
      withdraw(barAsk, q, () => firstUsable(barBtn('delete'), barFirst()));
      return;
    }
    let shown: Ask = q;
    let back = false;
    busy = true;
    try {
      // P4: a refusal asks "… Delete anyway?"; Cancel reloads the tree.
      const r = await sendChecked({
        ask: barAsk, own: q, base, kind: 'delete', layout: 'row',
        send: (b) => deleteVersionOn(savedVid, b), still: () => stillOnVid(savedVid),
        onAsk: (x) => { shown = x; },
      });
      if (r.kind !== 'done') {
        back = true;
        if (stillOnVid(savedVid)) await loadAdminTree(savedVid, { force: true });
        return;
      }
      // force: the user already answered the question — no second DirtyGuard
      // question. replace: Back must not return to the deleted version. Only
      // while still on it — after a version switch, a forced navigate would
      // drop the new page's drafts. The page leaves: its own load focus applies.
      if (stillOnVid(savedVid)) {
        barAsk.settle();
        void navigate(`/courses/${savedSlug}/edit`, { replace: true, force: true });
      }
    } catch (e) {
      back = shown !== q;   // a failed "Delete anyway": its question is settled already
      pushToast(failureText(e, 'Delete failed'), 'error');
      if (refusedAsNotMain(e) && stillOnVid(savedVid)) await loadAdminTree(savedVid, { force: true });
    } finally {
      busy = false;
      // A failure: back to the trigger once the bar is back (R54).
      void settleTo(barAsk, shown, () => firstUsable(barBtn('delete'), barFirst()));
      if (back && stillOnVid(savedVid)) void focusAfter(() => firstUsable(barBtn('delete'), barFirst()));   // not after a version switch
    }
  }
</script>

<svelte:document onvisibilitychange={onTabShown} />

{#snippet backToVersions()}
  <Button variant="secondary" onclick={() => navigate(`/courses/${courseSlug}/edit`)}>Back to versions</Button>
{/snippet}

<div class="page">
  {#if !vidValid}
    <ErrorState variant="page" title="Bad URL" message={`Version "${versionId}" is not a valid id.`} action={backToVersions} />
  {:else if loadError && (!tree || tree.version.id !== vid)}
    <ErrorState variant="page" title="Couldn't load" message={loadError} action={backToVersions} />
  {:else if !tree || tree.version.id !== vid}
    <Skeleton rows={4} />
  {:else if !slugMatches}
    <ErrorState variant="page" title="Not found" message={`This version does not belong to course "${courseSlug}".`} action={backToVersions} />
  {:else if !v || !perms}
    <Skeleton rows={4} />
  {:else}
    <div class="canvas" class:d0={depth === 0} class:d1={depth === 1} class:d2={depth === 2}>
      {#if loadError}
        <div class="refresh-err">
          <ErrorState variant="inline" title="Couldn't refresh this version" message={loadError} onretry={() => void loadAdminTree(vid, { force: true })} />
        </div>
      {/if}
      <div class="editor-heading">
        <h1><a href={`/courses/${courseSlug}/edit`} title="Back to versions" data-action="course-link" bind:this={courseLinkEl} onclick={(e) => routeClick(e, `/courses/${courseSlug}/edit`)}>{tree.course.name}</a>{#if v.label}<span class="vlabel">{` · ${v.label}`}</span>{/if}</h1>
        <!-- 5c T5 (user): the id and the attempt limit as quiet chips, then the state badge last. -->
        <span class="hchip">v. {v.id}</span>
        <span class="hchip">max {v.max_quiz_attempts} quiz {v.max_quiz_attempts === 1 ? 'attempt' : 'attempts'}</span>
        <VersionBadges state={v.state} isDisabled={v.is_disabled} outlined />
        <!-- 5c D12: version settings live in a modal, opened here. -->
        <span class="head-push">
          {#if !v.is_disabled}
            <!-- Live preview: the one link that opens a new tab, marked with an icon. -->
            <a class="live-preview" href={routeSid !== null ? `/preview/v/${vid}/seq/${routeSid}` : `/preview/v/${vid}`}
              target="_blank" rel="noopener"><svg class="newtab" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false"><path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>Live preview<span class="vh new-tab-note">{' (opens in a new tab)'}</span></a>
          {/if}
          <IconButton size="sm" glyph="pencil" title={rowAsking ? 'Answer the question first' : 'Version settings'}
            aria-label="Version settings" aria-disabled={rowAsking}
            bind:element={settingsBtn} onclick={() => { if (!rowAsking) { settingsOpened++; settingsOpen = true; } }} />
        </span>
      </div>
      {#if rowAsking}
        <!-- D38: the page's question while no modal hosts it. -->
        <div class="page-ask"><AskSlot ask={pageAsk} /></div>
      {/if}
      {#if v.info_html}
        <!-- 5c T5 (user): the version's info, rendered (sanitized server-side, as CourseView), muted. -->
        <div class="vinfo prose compact" {@attach externalLinks(v.info_html)}>{@html v.info_html}</div>
      {/if}

      {#if v.is_disabled}
        <p class="banner">This version is disabled — editing is not allowed. Enable it first.</p>
      {/if}

      <section class="blocks" aria-labelledby={blocksHeadingId} {@attach (el) => { el.toggleAttribute('inert', rowAsking); }}>
        <!-- 5c: the card head is gone, but block h3s keep an h2 parent. -->
        <h2 id={blocksHeadingId} class="sr-only">Blocks</h2>
        {#if tree.blocks.length === 0}
          <EmptyState title={v.state === 'created' ? 'No blocks yet' : 'This version has no blocks.'} />
        {:else}
          <ul class="blocks-list">
            {#each tree.blocks as block, i (block.id)}
              <li>
                <BlockAccordion
                  {courseSlug}
                  {vid}
                  {block}
                  index={i + 1}
                  blockCount={tree.blocks.length}
                  {routeBid}
                  {routeSid}
                  onMoveUp={() => void reorderBlock(i, -1)}
                  onMoveDown={() => void reorderBlock(i, 1)}
                  parentBusy={busy || createBusy}
                />
              </li>
            {/each}
          </ul>
        {/if}

        {#if perms.canEditStructure}
          {#if creating}
            <form class="add-row" onsubmit={(e) => { e.preventDefault(); void submitCreateBlock(); }}>
              <div class="add-field">
                <input
                  bind:this={titleEl}
                  class="add-input"
                  placeholder="New block title"
                  aria-label="New block title"
                  aria-invalid={createErrors.title ? 'true' : undefined}
                  aria-describedby={createErrors.title || createGlobalError ? addErrId : undefined}
                  bind:value={newTitle}
                  maxlength={200}
                  readonly={posting}
                  onkeydown={(e) => { if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); void cancelAdd(); } }}
                  oninput={() => { if (createErrors.title) createErrors = { ...createErrors, title: '' }; createGlobalError = null; }}
                />
                {#if createErrors.title || createGlobalError}<p id={addErrId} class="add-err" role="alert">{createErrors.title || createGlobalError}</p>{/if}
              </div>
              <!-- F2: blocked, not disabled, while its create runs, so it keeps focus; submitCreateBlock's guard stops a second submit. -->
              <span class="add-acts">
                <IconButton size="sm" glyph="check" primary type="submit" title={createBusy ? 'Wait for the request to finish' : 'Create'} aria-label="Create block" bind:element={okEl} aria-disabled={createBusy} disabled={!posting && (busy || !newTitle.trim())} />
                <IconButton size="sm" glyph="close" title="Cancel" aria-label="Cancel new block" cancel disabled={posting} onclick={() => void cancelAdd()} />
              </span>
            </form>
          {:else}
            <button bind:this={addLineEl} type="button" class="add-line" data-action="add-block" disabled={busy} aria-disabled={posting ? 'true' : undefined} title={posting ? 'Wait for the request to finish' : undefined} onclick={() => void openAdd()}><span aria-hidden="true">+</span> Add block</button>
          {/if}
        {/if}
      </section>

      <div class="state-actions" bind:this={barEl} {@attach (el) => { el.toggleAttribute('inert', rowAsking); }}>
        {#if barAsk.open}
          <!-- #20, #21: the question, in place of the whole bar. -->
          <AskSlot ask={barAsk} />
        {:else}
          {@const mainOff = mainReason !== null}
          {@const mainTip = mainReason ?? undefined}
          {#if perms.canPublish}
            <Button variant="primary" data-action="version-publish" disabled={busy} onclick={() => void transition('publish')}>Publish</Button>
          {/if}
          <!-- Co-admins R5: the rest is the main admin's; a co-admin sees them greyed, with the tip. -->
          {#if perms.canArchive}
            <Button variant="secondary" data-action="version-archive" disabled={busy || mainOff} title={mainTip} onclick={() => void transition('archive')}>Archive</Button>
          {/if}
          {#if perms.canRevert}
            <Button variant="secondary" data-action="version-revert" disabled={busy || mainOff} title={mainTip} onclick={() => void transition('revert')}>Revert</Button>
          {/if}
          {#if perms.canDisable}
            <Button variant="secondary" data-action="version-disable" disabled={busy || mainOff} title={mainTip} onclick={() => void transition('disable')}>Disable</Button>
          {/if}
          {#if perms.canEnable}
            <Button variant="secondary" data-action="version-enable" disabled={busy || mainOff} title={mainTip} onclick={() => void transition('enable')}>Enable</Button>
          {/if}
          {#if perms.canDeleteVersion}
            <Button variant="danger" data-action="version-delete" disabled={busy || mainOff} title={mainTip} onclick={() => void deleteVersion()}>Delete</Button>
          {/if}
        {/if}
      </div>

      {#if expansion.expandedItem && expansion.expandedBlock && expansion.expandedSequence}
        {@const it = expansion.expandedItem}
        {@const hostBlock = expansion.expandedBlock}
        {@const hostSeq = expansion.expandedSequence}
        <!-- D1: the item opens over the page; keyed so drafts seed once per item. -->
        {#key `${it.id}:${windowGen}`}
          <ItemEditorModal
            {vid}
            version={v}
            {perms}
            blockTitle={hostBlock.title}
            seqTitle={hostSeq.title}
            item={it}
            itemIndex={hostSeq.items.indexOf(it) + 1}
            itemCount={hostSeq.items.length}
            {stillOnVid}
            onRequestClose={requestCloseItem}
            onDeleteItem={deleteOpenItem}
            onLoadTree={loadForWindow}
            onRemount={() => { windowGen++; }}
            onGone={goneOnClose}
            onQuizWrite={noteQuizWrite}
            deleting={deletingIid === it.id}
            deleteBusy={deletingIid !== null && deletingIid !== it.id}
          />
        {/key}
      {/if}

      {#if settingsOpen}
        {#key settingsGen}
          <VersionSettingsModal {vid} version={v} editable={perms.canEditVersionMeta} {stillOnVid}
            onReload={reloadSettings}
            onClose={() => { settingsOpen = false; void tick().then(() => settingsBtn?.focus()); }} />
        {/key}
      {/if}

      <DirtyGuard isDirty={() => dirtyRegistry.isAnyDirty()} onDiscard={() => dirtyRegistry.discardAll()} ask={askPage} />
    </div>
  {/if}
</div>

<style>
  .page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3); }
  .editor-heading { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; /* ref 1525 */ }
  .editor-heading h1 { font-size: 18px; /* 5c T5 (user): a step under ref 1526's 20px */ min-width: 0; overflow-wrap: anywhere; }
  .editor-heading a { color: var(--primary); text-decoration: none; /* ref 1526 */ }
  .editor-heading a:hover { text-decoration: underline; }
  .live-preview { display: inline-flex; align-items: center; gap: 4px; margin-right: 10px; font-size: 13px; vertical-align: middle; }
  .newtab { flex: none; }
  .head-push { margin-left: auto; display: flex; }
  /* Pulled up under the heading (its 18px gap), so it reads as the heading's subtitle. */
  .vinfo { margin: -8px 0 18px; font-size: 14px; color: var(--muted); overflow-wrap: anywhere; }
  .vlabel { color: var(--text); /* ref 1526 */ }
  /* The state badge's size and shape (VersionBadges .vbadge), neutral; the 1px line keeps it visible on the page ground. */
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
  /* §4 precondition banner, information form. */
  .banner {
    margin: 0 0 18px; /* the 18px section rhythm (ref 1525) */
    padding: 8px 12px;
    background: var(--surface-2);
    border-left: 3px solid var(--primary);
    font-size: 14px;
    color: var(--text);
  }
  .refresh-err { margin-bottom: 18px; /* the 18px section rhythm (ref 1525) */ }
  /* Visually hidden, still announced (no global .sr-only class exists). No
     opacity — the gate sweeps for it. */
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
  /* R3: one level open shades the whole viewport a step darker. body:has()
     needs no JS and ends with the page (no .canvas → no rule). `.canvas` stays
     scoped, so the rule matches only while THIS page is mounted. With nothing
     open (d0) the page ground is already --focus-page (D50). */
  :global(body):has(.canvas.d1) { background: var(--focus-1); }
  :global(body):has(.canvas.d2) { background: var(--focus-2); }
  /* "+ Add block" (5c D9): a quiet line; its row is a field with ✓ ✕. */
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
  /* Blocked while a create from a closed form still posts. */
  .add-line[aria-disabled='true'] { color: var(--muted); cursor: default; }
  .add-row { display: flex; align-items: flex-start; gap: 6px; margin-top: 4px; }
  .add-field { flex: 1 1 auto; min-width: 0; }
  /* VR-B: ✓ and ✕ centred on the field, as the rename row (D90). */
  .add-acts { display: flex; align-items: center; gap: 6px; height: var(--control-h); }
  .add-input {
    box-sizing: border-box;
    width: 100%;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1.5px solid var(--primary);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: 14px;
  }
  /* C3: an invalid title keeps a red edge when focused: (0,3,0) beats base.css's focus rule (0,2,1). */
  .add-input[aria-invalid='true'] { border: 1.5px solid var(--danger); }
  .add-err { margin: var(--space-1) 0 0; font-size: 12.5px; color: var(--danger); }
  .blocks-list { list-style: none; padding: 0; margin: 0; }
  .state-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    justify-content: flex-end;
    margin-top: 20px;
    padding-top: 14px;
    border-top: 1px solid var(--border); /* ref 1639 */
  }
  /* D38: the row under the title. When it scrolls into view, the fixed Toaster
     (components/chrome/Toaster.svelte) stays clear of it. */
  .page-ask { margin: 0 0 18px; }
  .page-ask :global(.inline-confirm) { scroll-margin-top: 4.5rem; }
</style>
