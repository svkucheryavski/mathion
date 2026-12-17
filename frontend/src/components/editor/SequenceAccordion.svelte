<script lang="ts">
  import { getContext, onDestroy, tick } from 'svelte';
  import AccordionHeader, { type HeaderMode } from './AccordionHeader.svelte';
  import ItemRow from './ItemRow.svelte';
  import TreeAskRow from './TreeAskRow.svelte';
  import { useTreeAsk, settleTo, moveOn, withdraw, firstUsable, focusAfter, watchMoveFocus, type Ask, type InPlaceAsk } from '../../lib/askInPlace.svelte';
  import { sendChecked } from '../../lib/changedElsewhere.svelte';
  import { withLastChange } from '../../lib/changeMarks';
  import { session } from '../../stores/session.svelte';
  import NewItemModal from './NewItemModal.svelte';
  import { DIRTY_REGISTRY_KEY, type DirtyRegistry } from '../../lib/dirtyRegistry.svelte';
  import { blockPermissions } from '../../lib/versionPermissions';
  import { unsavedSuffix } from '../../lib/editorReasons';
  import { navigate } from '../../lib/router.svelte';
  import { api, ApiError, failureText } from '../../lib/api';
  import { deleteItem as deleteItemOn, deleteSequence, renameSequence } from '../../lib/checkedWrites';
  import { pushToast } from '../../stores/toasts.svelte';
  import { currentEditorVersion, loadAdminTree } from '../../stores/currentEditorVersion.svelte';
  import type { AdminTreeBlock, AdminTreeSequence } from '../../lib/types';

  type Props = {
    courseSlug: string;
    vid: number;
    block: AdminTreeBlock;
    seq: AdminTreeSequence;
    index: number;
    sequenceCount: number;
    routeBid: string | null;
    routeSid: string | null;
    // The parent BlockAccordion's version guard (`alive && vid === savedVid`).
    // Required: this component is rendered inside the block's {#if expanded}
    // body, so its own lifetime ends when the block collapses — a reload
    // gated on its own `alive` would be skipped and leave a deleted sequence
    // or an old title in the store. The parent stays mounted while the block
    // is in the tree. No `() => true` default: that would silently reload a
    // torn-down version.
    stillOnVid: (savedVid: number) => boolean;
    onMoveUp: () => void;
    onMoveDown: () => void;
    // parentBusy disables this sequence's controls while a parent
    // (BlockAccordion / VersionEditPage) mutation is in flight.
    parentBusy?: boolean;
  };

  let {
    courseSlug,
    vid,
    block,
    seq,
    index,
    sequenceCount,
    routeBid,
    routeSid,
    stillOnVid,
    onMoveUp,
    onMoveDown,
    parentBusy = false,
  }: Props = $props();

  const dirty = getContext<DirtyRegistry>(DIRTY_REGISTRY_KEY);
  if (!dirty) throw new Error('DIRTY_REGISTRY_KEY context missing — SequenceAccordion must mount under VersionEditPage');

  const expanded = $derived(String(block.id) === routeBid && String(seq.id) === routeSid);
  // Slice-5c D1/D4: a sequence is only visible while its block is open; it is
  // "outside" only while a SIBLING really is open — a stale route id (about
  // to fall back) keeps the rows at the focus level, controls included.
  const siblingOpen = $derived(routeSid !== null && block.sequences.some((s) => String(s.id) === routeSid));
  const mode: HeaderMode = $derived(expanded ? 'open-focus' : (siblingOpen ? 'row-outside' : 'row-focus'));
  const headerId = $derived(`seq-${String(seq.id)}-header`);
  const panelId = $derived(`seq-${String(seq.id)}-panel`);

  // Polish 1 #3, #4 (R53): the tree's one question, keyed by node.
  const treeAsk = useTreeAsk();
  const seqKey = $derived(`seq-${String(seq.id)}`);
  let cardEl = $state<HTMLDivElement>();
  const seqTrash = () => cardEl?.querySelector<HTMLElement>('[data-action="delete-sequence"]');
  const itemTrash = (id: number) =>
    document.getElementById(`item-${id}-open`)?.closest('li')?.querySelector<HTMLElement>('[data-action="delete-item"]');

  const version = $derived(currentEditorVersion.value?.version ?? null);
  const perms = $derived(version ? blockPermissions(version, block) : null);
  const canStructure = $derived(perms?.canEditStructure ?? false);
  const canEditTitle = $derived(perms?.canEditTextFields ?? false);

  function toggle() {
    if (expanded) {
      void navigate(`/courses/${courseSlug}/edit/v/${vid}/blocks/${block.id}`);
    } else {
      void navigate(`/courses/${courseSlug}/edit/v/${vid}/blocks/${block.id}/sequences/${seq.id}`);
    }
  }

  let busy = $state(false);

  // Own lifetime — gates only the post-delete forced navigate (§4 race guards).
  let alive = true;
  onDestroy(() => { alive = false; });

  // D8: the header's inline title. One PATCH; a failure propagates to the
  // header (inline error); only the follow-up refresh is guarded.
  async function renameSeq(title: string, base: number, onAsk: (ask: InPlaceAsk, q: Ask) => void): Promise<void | 'cancel' | 'reload'> {
    const savedVid = vid;
    const check = stillOnVid;
    const savedSid = seq.id;
    try {
      // P4: a refusal asks under the row; Keep mine sends again with the named number.
      const r = await sendChecked({
        ask: treeAsk, key: seqKey, base, kind: 'save', layout: 'row', align: 'end',
        send: (b) => renameSequence(savedSid, title, b), still: () => alive && check(savedVid),
        onAsk: (q) => onAsk(treeAsk, q),
      });
      if (r.kind === 'cancel') return 'cancel';
      if (r.kind === 'reload') {
        if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
        return 'reload';
      }
      if (r.asked && treeAsk.current === r.asked) treeAsk.settle();
    } catch (e) {
      // VR-B: a 403/409 reloads the tree so the version's rights re-derive; a 404 (deleted meanwhile) too.
      if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 409) && check(savedVid)) {
        void loadAdminTree(savedVid, { force: true });
      }
      throw e;
    }
    if (!check(savedVid)) return;
    const result = await loadAdminTree(savedVid, { force: true });
    if (result === 'error') pushToast('Saved (refresh failed — reload to see latest)', 'info');
  }

  async function deleteSeq() {
    if (creating || !canStructure || busy || parentBusy || seq.items.length > 0) return;
    const savedVid = vid;
    const check = stillOnVid;
    const savedBid = block.id;
    const savedSid = seq.id;
    const savedSlug = courseSlug;
    const title = seq.title;
    const base = seq.change.no;   // the tree this confirm opened on (Rule 2)
    const q: Ask = {
      // A getter: the suffix follows the page while it asks.
      warning: () => `Delete sequence "${title}"? This cannot be undone.${unsavedSuffix(dirty.isAnyDirty())}`,
      confirmLabel: 'Delete', tone: 'danger', layout: 'row', align: 'end', confirmDataAction: 'confirm-delete-sequence', key: seqKey,
    };
    const a = await treeAsk.ask(q);
    // The trash, else (disabled meanwhile) the header: never <body>.
    if (a === 'cancel') { void focusAfter(() => firstUsable(seqTrash(), document.getElementById(headerId))); return; }
    if (a !== 'confirm') return;
    // R49: the same sequence, still deletable, at the focus, on the same version.
    if (!alive || !check(savedVid) || seq.id !== savedSid || seq.title !== title || mode !== 'open-focus'
        || creating || !canStructure || busy || parentBusy || seq.items.length > 0) {
      withdraw(treeAsk, q, () => firstUsable(seqTrash(), document.getElementById(headerId)));
      return;
    }
    busy = true;
    let shown: Ask = q;
    let refocus = false;
    try {
      // P4: a refusal asks "… Delete anyway?"; Cancel reloads the tree.
      const r = await sendChecked({
        ask: treeAsk, key: seqKey, own: q, base, kind: 'delete', layout: 'row', align: 'end',
        send: (b) => deleteSequence(savedSid, b), still: () => alive && check(savedVid),
        onAsk: (x) => { shown = x; },
      });
      if (r.kind !== 'done') {
        refocus = true;
        if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
        return;
      }
      // R54: the row goes with the reload, so the question settles now and
      // focus moves to the block header (never disabled) before the navigate.
      await settleTo(treeAsk, shown, () => document.getElementById(`block-${savedBid}-header`));
      // Navigate FIRST (no spurious "Sequence not found."), only while the
      // live route still names this sequence; `force` — already confirmed;
      // `replace` — keep the deleted URL out of history. Then reload, gated on
      // the parent's guard so it still runs after the block collapsed.
      if (alive && expanded && check(savedVid)) {
        void navigate(`/courses/${savedSlug}/edit/v/${savedVid}/blocks/${savedBid}`, { replace: true, force: true });
      }
      if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
    } catch (e) {
      refocus = true;
      pushToast(failureText(e, 'Delete failed'), 'error');
      if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
    } finally {
      busy = false;
      // A failure keeps the row: the question stayed busy through the reload
      // above and settles now, back on the trash (R54). After success: nothing.
      void settleTo(treeAsk, shown, seqTrash);
      if (refocus && alive) void focusAfter(() => firstUsable(seqTrash(), document.getElementById(headerId)));
    }
  }

  // Item-list reorder: this component owns seq.items and the API call.
  // Not blocked by drafts (D3); a second reorder while one is in flight would
  // see a pre-swap snapshot of seq.items.
  async function reorderItem(idx: number, dir: -1 | 1) {
    if (busy || parentBusy) return;
    const items = [...seq.items];
    const target = idx + dir;
    if (target < 0 || target >= items.length) return;
    const row = `item-${String(items[idx].id)}`;
    const [pressed, other] = dir < 0 ? [`${row}-up`, `${row}-down`] : [`${row}-down`, `${row}-up`];
    // Only a keyboard-held arrow gets its focus back; a click that never focused it moves nothing.
    const watch = document.activeElement?.id === pressed ? watchMoveFocus(pressed) : null;
    [items[idx], items[target]] = [items[target], items[idx]];
    const order = items.map((it, i) => ({ id: it.id, order: i + 1 }));
    const savedVid = vid;
    const check = stillOnVid;
    const savedSid = seq.id;
    busy = true;
    try {
      await api.post(`/api/sequences/${savedSid}/items/reorder`, { order });
      if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
    } catch (e) {
      pushToast(failureText(e, 'Reorder failed'), 'error');
      if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
    } finally {
      busy = false;
      if (watch) { if (check(savedVid)) void watch.restore(other, `${row}-open`); else watch.stop(); }
    }
  }

  async function deleteItem(itemId: number, itemTitle: string) {
    if (busy || !canStructure) return;
    const savedVid = vid;
    const check = stillOnVid;
    const mark = seq.items.find((i) => i.id === itemId)?.change;
    const base = mark?.no ?? 0;   // Rule 2
    const q: Ask = {
      // D3: never the unsaved suffix; P4: who changed it last, when not me.
      warning: withLastChange(`Delete "${itemTitle}"? This cannot be undone.`, mark, session.user?.id ?? null),
      confirmLabel: 'Delete', tone: 'danger', layout: 'row', align: 'end', confirmDataAction: 'confirm-delete-item', key: `item-${itemId}`,
    };
    const a = await treeAsk.ask(q);
    if (a === 'cancel') { void focusAfter(() => firstUsable(itemTrash(itemId), document.getElementById(headerId))); return; }
    if (a !== 'confirm') return;
    // R49: re-run the gate and find the item again in the live list.
    const ids = seq.items.map((i) => i.id);
    const at = ids.indexOf(itemId);
    if (!alive || !check(savedVid) || busy || !canStructure || at < 0 || seq.items[at].title !== itemTitle) {
      withdraw(treeAsk, q, () => firstUsable(itemTrash(itemId), document.getElementById(headerId)));
      return;
    }
    // R54: where focus lands once `busy` clears, resolved by id before the
    // reload: the next item's ✎, else the previous, else "+ Add item".
    const nextId = ids[at + 1] ?? ids[at - 1];
    const final = () => firstUsable(nextId !== undefined ? document.getElementById(`item-${nextId}-open`) : null, addLineEl);
    let interim: HTMLElement | null = null;
    let shown: Ask = q;
    let refocus = false;
    busy = true;
    try {
      // P4: a refusal asks "… Delete anyway?"; Cancel reloads the tree.
      const r = await sendChecked({
        ask: treeAsk, key: q.key, own: q, base, kind: 'delete', layout: 'row', align: 'end',
        send: (b) => deleteItemOn(itemId, b), still: () => alive && check(savedVid),
        onAsk: (x) => { shown = x; },
      });
      if (r.kind !== 'done') {
        refocus = true;
        if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
        return;
      }
      // The row goes with the reload: settle now, and hold focus on the
      // sequence header (never disabled) meanwhile.
      interim = await settleTo(treeAsk, shown, () => document.getElementById(headerId), { preventScroll: true });
      if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
      pushToast('Item deleted', 'success');
    } catch (e) {
      refocus = true;
      pushToast(failureText(e, 'Delete failed'), 'error');
      if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
    } finally {
      busy = false;
      if (interim) { if (alive) void moveOn(interim, final); }
      // A failure: the question stayed busy through the reload; back to the trash.
      else void settleTo(treeAsk, shown, () => itemTrash(itemId));
      if (refocus && alive) void focusAfter(() => firstUsable(itemTrash(itemId), document.getElementById(headerId)));
    }
  }

  function openItem(itemId: number) {
    void navigate(`/courses/${courseSlug}/edit/v/${vid}/blocks/${block.id}/sequences/${seq.id}/items/${itemId}`);
  }

  // D6: why the header trash is blocked (null = it may delete). The version's
  // permission is not a reason here: without it the trash is hidden.
  const deleteBlockedReason = $derived(seq.items.length > 0 ? 'Remove its items first' : null);

  // "+ Add item" (5c D10): the line opens the New item modal. `creating` = the
  // modal is open; the modal owns the form and its guard tracker.
  let creating = $state(false);
  // Counts opens: a late create only closes and follows the modal it came from.
  let opens = 0;
  let addLineEl = $state<HTMLButtonElement>();

  // The modal owns the form; this owns the request, the reload and the
  // navigation into the new item's editor (R1: push, so the item's × is Back).
  // A failure throws back into the modal, which shows it on the fields.
  async function createItem(body: Record<string, unknown>) {
    const savedVid = vid;
    const check = stillOnVid;
    const savedBid = block.id;
    const savedSid = seq.id;
    const savedSlug = courseSlug;
    const mine = opens;
    const item = await api.post<{ id: number }>(`/api/sequences/${savedSid}/items`, body);
    if (check(savedVid)) await loadAdminTree(savedVid, { force: true });
    // VR-B: its modal closed meanwhile (discard, collapse): say so and stay.
    if (!alive || !creating || opens !== mine) { pushToast('Item created', 'success'); return; }
    creating = false;
    // Let the modal unmount first: its guard tracker (dirty — the typed
    // title) unregisters on teardown; navigating before that would prompt.
    await tick();
    // Gated like the reload: a late success must not pull the author back
    // into the old version's item editor.
    if (!check(savedVid)) { pushToast('Item created', 'success'); return; }
    // 5b D18: closing the new item's editor focuses its ✎. The modal's
    // teardown just handed focus back to its opener ("+ Add item" in Chrome,
    // where a click focuses buttons; whatever held focus before in Safari);
    // drop it, so the editor opens with no opener and its close falls through
    // to the new item's ✎.
    (document.activeElement as HTMLElement | null)?.blur();
    void navigate(`/courses/${savedSlug}/edit/v/${savedVid}/blocks/${savedBid}/sequences/${savedSid}/items/${item.id}`);
  }

  async function closeNewItem() {
    creating = false;
    await tick();
    addLineEl?.focus();
  }

  // Leaving the sequence or losing structure permission closes the modal.
  $effect(() => { if (creating && (!expanded || !canStructure)) creating = false; });
</script>

<div class="seq-card" bind:this={cardEl} class:at-focus={mode === 'row-focus'} class:focus={mode === 'open-focus'}>
  <AccordionHeader
    {headerId}
    {panelId}
    level="sequence"
    {mode}
    title={seq.title}
    changeNo={seq.change.no}
    slug={seq.slug}
    {index}
    {expanded}
    busy={busy || parentBusy}
    {canStructure}
    {canEditTitle}
    canReorderUp={index > 1}
    canReorderDown={index < sequenceCount}
    {deleteBlockedReason}
    onToggle={toggle}
    {onMoveUp}
    {onMoveDown}
    onDelete={() => void deleteSeq()}
    onRename={renameSeq}
  />
  <!-- #3: the delete question, under the header. -->
  <TreeAskRow ask={treeAsk} askKey={seqKey} live={mode === 'open-focus'}
              fallback={() => document.getElementById(`block-${block.id}-header`)} />

  {#if expanded}
    <div id={panelId} role="region" aria-labelledby={headerId} class="acc-body">
      {#if seq.items.length === 0}
        <p class="empty">{canStructure ? 'No items yet.' : 'No items.'}</p>
      {:else}
        <ul class="items-list">
          {#each seq.items as item, i (item.id)}
            <li>
              <ItemRow
                {item}
                index={i + 1}
                {canStructure}
                canReorderUp={i > 0}
                canReorderDown={i < seq.items.length - 1}
                busy={busy || parentBusy}
                onMoveUp={() => void reorderItem(i, -1)}
                onMoveDown={() => void reorderItem(i, 1)}
                onOpen={() => openItem(item.id)}
                onDelete={() => void deleteItem(item.id, item.title)}
              />
              <!-- #4: under its row; it goes with the row (R49). -->
              <TreeAskRow ask={treeAsk} askKey={`item-${item.id}`} fallback={() => document.getElementById(headerId)} />
            </li>
          {/each}
        </ul>
      {/if}

      {#if canStructure}
        <!-- After the list: new items land at the end (user, T3). -->
        <button bind:this={addLineEl} type="button" class="add-line" disabled={busy || parentBusy} onclick={() => { opens++; creating = true; }}><span aria-hidden="true">+</span> <span class="text-action-label">Add item</span></button>
      {/if}
      {#if creating}
        <NewItemModal
          blockTitle={block.title}
          seqTitle={seq.title}
          position={seq.items.length + 1}
          onCreate={createItem}
          onClose={() => void closeNewItem()}
        />
      {/if}
    </div>
  {/if}
</div>

<style>
  .seq-card {
    border: 1px solid var(--focus-line);
    border-radius: var(--radius);
    background: transparent;
    overflow: hidden;
  }
  /* 5c T5 (user): a focus-level row inside the open (white) block is tinted. */
  .seq-card.at-focus { background: var(--focus-row); }
  .seq-card.focus {
    background: var(--focus-0);
    border-color: var(--focus-line-strong);
    box-shadow: var(--focus-shadow);
  }
  /* Forced colours drop the focus shades, so the focus panel gets a ring. */
  @media (forced-colors: active) {
    .seq-card.focus { outline: 2px solid CanvasText; outline-offset: -1px; }
  }
  .acc-body { padding: 12px 14px; border-top: 1px solid var(--border-soft); /* ref 1578 */ }
  .add-line {
    margin-top: 8px;
    padding: 4px 2px;
    border: 0;
    background: transparent;
    color: var(--primary);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .add-line:disabled { color: var(--muted); cursor: default; }
  .empty { margin: 0; font-size: 14px; color: var(--muted); }
  .items-list { display: flex; flex-direction: column; gap: 4px; list-style: none; padding: 0; margin: 0; }
</style>
