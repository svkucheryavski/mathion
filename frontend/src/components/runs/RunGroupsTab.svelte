<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { ApiError, failureText } from '../../lib/api';
  import { VERSION_OFF, isVersionOffError } from '../../lib/runReasons';
  import { focusIsFree, repairFocus } from '../../lib/askInPlace.svelte';
  import { WAIT_TITLE as WAIT } from '../../lib/runTabs';
  import { createGroup, deleteGroup, getCapacityClass, updateGroup } from '../../lib/runGroups';
  import { focusFirst } from '../../lib/focusFirst';
  import { pushToast } from '../../stores/toasts.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';
  import InlineName from '../ui/InlineName.svelte';
  import type { Course, GroupResponse } from '../../lib/types';

  let {
    runId,
    groups,
    groupsEnabled,
    onRefetchGroups,
    onRefetchGroupsAndStudents,
    course,
    runIsPublished,
    onGotoOverview = undefined,
    versionIsDisabled = false,
    onVersionOff = () => false,
  }: {
    runId: number;
    groups: GroupResponse[];
    groupsEnabled: boolean;
    onRefetchGroups: () => Promise<void>;
    onRefetchGroupsAndStudents: () => Promise<void>;
    course: Course;
    runIsPublished: boolean;
    onGotoOverview?: () => void;
    // A disabled version: every write is off.
    versionIsDisabled?: boolean;
    // A write refused for the version; the page turns read-only.
    onVersionOff?: (runId: number) => boolean;
  } = $props();

  // One editor at a time (R11): the add row or one group's rename. Switching
  // drops the open one without saving; nothing registers a dirty guard.
  type Editor = { kind: 'add' } | { kind: 'rename'; id: number } | null;
  let editor = $state<Editor>(null);
  let addKey = $state(0);
  let pendingDelete: number | null = $state(null);
  // A delete in flight: its confirm shows busy, the other 🗑 and its own ✎ wait.
  let deletingId = $state<number | null>(null);
  const deleting = $derived(deletingId !== null);

  let headingEl = $state<HTMLElement>();
  let toggleEl = $state<HTMLButtonElement>();
  const pencilEls: Record<number, HTMLButtonElement | undefined> = $state({});
  const trashEls: Record<number, HTMLButtonElement | undefined> = $state({});

  // The version turned off: open editors close, and focus lost with them goes to the heading.
  let tabEl = $state<HTMLElement>();
  $effect.pre(() => {
    if (!versionIsDisabled) return;
    untrack(() => {
      // Focus on <body> may be ours, lost through a button the request disabled.
      const had = tabEl !== undefined && (document.activeElement === document.body || tabEl.contains(document.activeElement));
      editor = null;
      pendingDelete = null;
      if (had) void repairFocus(headingEl);
    });
  });

  const sorted = $derived([...groups].sort((a, b) => a.name.localeCompare(b.name)));
  const addOpen = $derived(editor?.kind === 'add' && !versionIsDisabled);

  // A refusal for the version tells the page; `what` toasts its words, as the flip closes the editor.
  function refusedFor(rid: number, e: unknown, what?: string): unknown {
    if (isVersionOffError(e) && onVersionOff(rid) && what) pushToast(`${what}: ${failureText(e, '')}`, 'error');
    return e;
  }

  async function closeAdd() {
    editor = null;
    await tick();
    toggleEl?.focus();
  }

  function toggleAdd() {
    if (addOpen) {
      void closeAdd();
      return;
    }
    if (versionIsDisabled) return;
    pendingDelete = null;
    editor = { kind: 'add' };
  }

  async function addGroup(name: string) {
    const rid = runId;
    try {
      await createGroup(rid, name);
    } catch (e) {
      refusedFor(rid, e, 'Could not add the group');
      if (e instanceof ApiError && e.status === 409) {
        throw new Error('A group with that name already exists in this run.');
      }
      throw e;
    }
    // The group exists now: a failed refetch is not a failed add.
    try {
      await onRefetchGroups();
    } catch {
      pushToast('Created (refresh failed — reload to see latest)', 'info');
    }
    addKey += 1; // a fresh, empty, focused field for the next name
  }

  function startRename(id: number) {
    if (id === deletingId || versionIsDisabled) return;
    pendingDelete = null;
    editor = { kind: 'rename', id };
  }

  async function endRename(id: number) {
    editor = null;
    await tick();
    pencilEls[id]?.focus();
  }

  async function saveRename(id: number, name: string) {
    const rid = runId;
    try {
      await updateGroup(id, { name });
    } catch (e) {
      throw refusedFor(rid, e, 'Could not rename the group');
    }
    // The rename stands even when the refetch fails.
    try { await onRefetchGroups(); } catch { pushToast('Saved (refresh failed — reload to see latest)', 'info'); }
    await endRename(id);
  }

  function askDelete(id: number) {
    if (deleting || versionIsDisabled) return;
    editor = null;
    pendingDelete = id;
  }

  async function cancelDelete(id: number) {
    pendingDelete = null;
    await tick();
    trashEls[id]?.focus();
  }

  // §Focus: on success the next row's trash, the previous row's, the + toggle,
  // the h2; on failure this row's trash, else its ✎; only while focus is free.
  async function confirmDelete(groupId: number) {
    const idx = sorted.findIndex((g) => g.id === groupId);
    deletingId = groupId;
    const rid = runId;
    try {
      await deleteGroup(groupId);
    } catch (e) {
      // A version refusal toasts only while the page shows this run.
      if (isVersionOffError(e)) refusedFor(rid, e, 'Could not delete the group');
      else pushToast(failureText(e, 'Could not delete the group.'), 'error');
      const msg = e instanceof ApiError && e.status === 409 && typeof e.detail === 'string' ? e.detail : '';
      try {
        if (/students/i.test(msg)) await onRefetchGroupsAndStudents();
        else if (/submission/i.test(msg)) await onRefetchGroups();
      } catch { /* the list stays as it was */ }
      pendingDelete = null;
      deletingId = null;
      await tick();
      // A "has students" refetch disables this row's trash: fall back to its ✎.
      if (focusIsFree()) focusFirst([trashEls[groupId], pencilEls[groupId], toggleEl, headingEl]);
      return;
    }
    // The delete stands even when the refetch fails.
    try { await onRefetchGroups(); } catch { pushToast('Deleted (refresh failed — reload to see latest)', 'info'); }
    pendingDelete = null;
    deletingId = null;
    await tick();
    if (!focusIsFree()) return;
    // A failed refetch leaves the removed row listed: skip it.
    const rest = sorted.filter((g) => g.id !== groupId);
    const next = rest[idx];
    const prev = idx > 0 ? rest[idx - 1] : undefined;
    focusFirst([next && trashEls[next.id], prev && trashEls[prev.id], toggleEl, headingEl]);
  }
</script>

{#snippet overviewLink()}
  {#if onGotoOverview}<button type="button" class="linklike text-action" data-action="goto-overview" onclick={() => onGotoOverview?.()}>Overview</button>{:else}Overview{/if}
{/snippet}

{#snippet cap(g: GroupResponse)}
  {@const n = g.student_count}
  <span class="cap cap-{getCapacityClass(n)}" class:cap-n={n > 0} title="{n} of 10 students">{n === 0 ? 'empty' : `${n}/10`}</span>
{/snippet}

{#if !groupsEnabled}
  <section class="groups-off">
    <p class="go-head">Groups disabled for this run</p>
    <p class="go-body">
      {#if versionIsDisabled}
        Groups are disabled for this run.
      {:else if !runIsPublished}
        Groups are disabled for this run. Enable in {@render overviewLink()} › Settings to manage groups.
      {:else if course.is_main_admin}
        Groups are disabled for this run. Unpublish in {@render overviewLink()} before enabling groups.
      {:else}
        Groups are disabled for this run. Ask the main admin to unpublish the run and enable groups.
      {/if}
    </p>
  </section>
{:else}
  <section class="groups-tab" bind:this={tabEl}>
    <div class="sec-head">
      <h2 tabindex="-1" bind:this={headingEl}>Groups <span class="sec-count">{groups.length}</span></h2>
      <IconButton glyph={addOpen ? 'close' : 'plus'} primary={!addOpen} size="md"
                  title={versionIsDisabled ? VERSION_OFF : addOpen ? 'Close' : 'Add group'} aria-expanded={addOpen}
                  disabled={versionIsDisabled}
                  data-action="toggle-add-group" bind:element={toggleEl} onclick={toggleAdd} />
    </div>

    {#if addOpen || sorted.length > 0}
      <ul class="group-list">
        {#if addOpen}
          <li class="g-row g-add">
            {#key addKey}
              <InlineName label="New group name" maxlength={80} saveTitle="Add" onSave={addGroup} onCancel={closeAdd} />
            {/key}
          </li>
        {/if}
        {#each sorted as g (g.id)}
          <li class="g-row">
            {#if editor?.kind === 'rename' && editor.id === g.id && !versionIsDisabled}
              <InlineName label="Group name" value={g.name} maxlength={80} subject={g.name}
                          onSave={(name) => saveRename(g.id, name)} onCancel={() => endRename(g.id)}>
                {#snippet aside()}{@render cap(g)}{/snippet}
              </InlineName>
            {:else}
              <span class="g-name">{g.name}</span>
              {@render cap(g)}
              <span class="g-actions">
                {#if pendingDelete === g.id && !versionIsDisabled}
                  <InlineConfirm takeFocus label="Delete {g.name}?" confirmLabel="Delete" confirmDataAction="confirm-delete-group"
                                 busy={deleting}
                                 onConfirm={() => confirmDelete(g.id)} onCancel={() => cancelDelete(g.id)} />
                {:else}
                  <IconButton glyph="pencil" size="sm" title={versionIsDisabled ? VERSION_OFF : deletingId === g.id ? WAIT : 'Rename'} aria-label="Rename {g.name}"
                              disabled={versionIsDisabled} aria-disabled={deletingId === g.id} data-action="rename-group" bind:element={pencilEls[g.id]}
                              onclick={() => startRename(g.id)} />
                  <IconButton glyph="trash" size="sm" danger aria-label="Delete group {g.name}"
                              title={versionIsDisabled ? VERSION_OFF : g.student_count > 0 ? 'Move students out before deleting.' : deleting ? WAIT : 'Delete'}
                              disabled={versionIsDisabled || g.student_count > 0} aria-disabled={deleting} data-action="delete-group"
                              bind:element={trashEls[g.id]} onclick={() => askDelete(g.id)} />
                {/if}
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if sorted.length === 0}<p class="empty">{versionIsDisabled ? 'No groups.' : 'No groups yet.'}</p>{/if}
  </section>
{/if}

<style>
  .groups-tab { display: flex; flex-direction: column; gap: 10px; }
  .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .sec-head h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .sec-head h2:focus { outline: none; }
  .sec-count { font-family: var(--font-mono); font-size: 12px; font-weight: 400; color: var(--muted); }

  .group-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
  .g-row { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 4px 12px; border-top: 1px solid var(--border-soft); }
  .g-row:first-child { border-top: 0; }
  .g-name { flex: 1 1 auto; min-width: 0; font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
  .g-actions { display: flex; align-items: center; gap: 4px; }

  .cap { padding: 1px 8px; border-radius: var(--radius-pill); font-size: 11.5px; white-space: nowrap; }
  .cap-n { font-family: var(--font-mono); }
  .cap-empty { background: var(--status-not-submitted-bg); color: var(--status-not-submitted-fg); }
  .cap-ok { background: var(--status-accepted-bg); color: var(--status-accepted-fg); }
  .cap-warn { background: var(--status-needs-revision-bg); color: var(--status-needs-revision-fg); }
  .cap-full { background: var(--status-rejected-bg); color: var(--status-rejected-fg); }

  .groups-off { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); overflow: hidden; }
  .go-head {
    margin: 0;
    padding: 8px 12px;
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .go-body { margin: 0; padding: 12px; font-size: 13px; color: var(--text-2); }
  .linklike { background: none; border: 0; padding: 0; font: inherit; color: var(--primary); cursor: pointer; }
  .empty { margin: 0; color: var(--muted); font-size: 13px; }
</style>
