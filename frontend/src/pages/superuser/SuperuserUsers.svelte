<script lang="ts">
  // The panel's Users page (D14-D21): the 20 newest accounts, or up to 20
  // matches of the search, filtered by the role pills. Cells are plain text; a
  // row's last cell holds Edit (one dialog, D24 rev 6), Disable or Enable, and
  // the trash for an account with no data. Disable, Enable and Delete ask in a
  // strip under the row. A superuser row has only Edit (D21).
  import { tick, untrack } from 'svelte';
  import { ApiError } from '../../lib/api';
  import {
    countLine, createUser, deleteUser, disableUser, disableWarning, enableUser, formatCount, listUsers, panelError, personName,
    roleChips, updateUser, type PanelOnAuth, type PanelUser, type PanelUserList, type PanelUserRole,
  } from '../../lib/superuser';
  import { lastActiveText } from '../../lib/relativeTime';
  import PanelHead from '../../components/superuser/PanelHead.svelte';
  import NoteStrip from '../../components/superuser/NoteStrip.svelte';
  import NewAccountDialog from '../../components/superuser/NewAccountDialog.svelte';
  import EditAccountDialog from '../../components/superuser/EditAccountDialog.svelte';
  import Button from '../../components/ui/Button.svelte';
  import IconButton from '../../components/ui/IconButton.svelte';
  import InlineConfirm from '../../components/ui/InlineConfirm.svelte';
  import FilterPills from '../../components/ui/FilterPills.svelte';
  import Skeleton from '../../components/ui/Skeleton.svelte';
  import ErrorState from '../../components/ui/ErrorState.svelte';
  import { tipSpace } from '../../lib/tipSpace';
  import { tipHover } from '../../lib/tipHover';

  let { token, onAuth }: { token: string; onAuth: PanelOnAuth } = $props();

  type Note = { id: number; tone: 'info' | 'error'; text: string };
  type Ask = { id: number; kind: 'disable' | 'enable' | 'delete' };
  type Dialog = { kind: 'new' } | { kind: 'edit'; user: PanelUser };

  const PILLS: { key: PanelUserRole; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'admins', label: 'Admins' },
    { key: 'teachers', label: 'Teachers' },
    { key: 'students', label: 'Students' },
    { key: 'disabled', label: 'Disabled' },
  ];

  let query = $state('');
  let role = $state<PanelUserRole>('all');
  // The list with the search and pill it was fetched for, so the line under
  // the table describes what is shown, not what is being typed. `now` is the
  // time of that fetch, so "Last active" follows each load (rev 11).
  let shown = $state.raw<{ list: PanelUserList; q: string; role: PanelUserRole; now: Date } | null>(null);
  let loadError = $state('');
  let note = $state<Note | null>(null);
  let noteSeq = 0;
  let dialog = $state<Dialog | null>(null);
  let ask = $state<Ask | null>(null);
  let asking = $state(false);
  let heading = $state<HTMLElement>();
  const askEls: Record<string, HTMLButtonElement | undefined> = $state({});
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // D15a: only the newest request's reply counts. `quiet` reloads behind
  // the table (after a save or a strip action) and keep it if they fail;
  // with no rows on screen (no list yet, or an empty one) there is nothing
  // to keep, so the failure shows (D25, rev 13, as on the Courses page).
  // Resolves false when a newer load overtook this one.
  async function load(quiet = false): Promise<boolean> {
    const mine = ++latest;
    const q = query.trim();
    const r = role;
    try {
      const list = await listUsers(token, q, r);
      if (mine !== latest) return false;
      shown = { list, q, role: r, now: new Date() };
      loadError = '';
      // A tip on a chip that stays follows its new place and list.
      void tick().then(() => { if (tipEl?.isConnected) placeTip(tipEl); });
    } catch (err) {
      if (mine !== latest) return false;
      const msg = panelError(err, onAuth);
      if (!quiet || shown === null || shown.list.users.length === 0) loadError = msg ?? '';
    }
    return true;
  }

  $effect(() => {
    void token;
    untrack(() => void load());
    return () => clearTimeout(timer);
  });

  // D15a: the search fires after a 250 ms pause; a pill fetches at once.
  function onSearch(): void {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), 250);
  }

  function onPill(key: string): void {
    role = key as PanelUserRole;
    clearTimeout(timer);
    void load();
  }

  // D15: the pills group big counts like the count line.
  const pillOptions = $derived(PILLS.map((p) => {
    const n = shown?.list.counts[p.key];
    return { ...p, count: n === undefined ? undefined : formatCount(n) };
  }));

  function showNote(tone: Note['tone'], text: string): void {
    note = { id: ++noteSeq, tone, text };
  }

  // D25: a 409 means the list on screen is stale; it catches up behind the
  // dialog, which stays open with the sentence.
  async function guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) void load(true);
      throw err;
    }
  }

  async function saveNew(body: { email: string; full_name: string | null }): Promise<void> {
    const made = await guarded(() => createUser(token, body));
    dialog = null;
    showNote('info', `The account for ${made.email} is created. No email was sent.`);
    void load(true);
  }

  async function saveEdit(u: PanelUser, body: { full_name?: string | null; email?: string }): Promise<void> {
    await guarded(() => updateUser(token, u.id, body));
    dialog = null;
    note = null;
    void load(true);
  }

  const askKey = (a: Ask) => `${a.id}-${a.kind}`;

  function cancelAsk(): void {
    const a = ask;
    ask = null;
    if (a) askEls[askKey(a)]?.focus();
  }

  async function confirmAsk(u: PanelUser, kind: Ask['kind']): Promise<void> {
    if (asking) return;
    asking = true;
    const mine = ask;
    let done = false;
    try {
      if (kind === 'disable') await disableUser(token, u.id);
      else if (kind === 'enable') await enableUser(token, u.id);
      else {
        await deleteUser(token, u.id);
        // D25 (rev 13): the row goes at once, so a failed reload can't keep
        // it; the pill counts wait for the next load. A list loaded during
        // the delete may not hold the row, and then nothing changes.
        if (shown?.list.users.some((x) => x.id === u.id)) {
          const users = shown.list.users.filter((x) => x.id !== u.id);
          shown = { ...shown, list: { ...shown.list, users, total: shown.list.total - 1 } };
        }
      }
      note = null;
      done = true;
    } catch (err) {
      const msg = panelError(err, onAuth);
      if (msg) showNote('error', msg);
    } finally {
      asking = false;
      // Only this strip closes: another row's, opened meanwhile, stays (rev 11).
      if (ask === mine) ask = null;
    }
    const newest = await load(true);
    await tick();
    // Only lost focus moves, and not once a newer load (a search, a pill) took over.
    const at = document.activeElement;
    if (!newest || ask !== null || (at && at !== document.body && at.isConnected)) return;
    if (done && kind === 'delete') { heading?.focus(); return; }
    const swap = done ? (kind === 'disable' ? 'enable' : 'disable') : kind;
    [askEls[`${u.id}-${swap}`], askEls[`${u.id}-${kind}`], heading].find((el) => el?.isConnected)?.focus();
  }

  // A chip's list as a fixed tooltip; aria-hidden, as the hidden list is read.
  let tip = $state<{ text: string; top: number; maxH: number; below: boolean; left?: number; right?: number } | null>(null);
  let tipEl: HTMLElement | null = null;
  let focusEl: HTMLElement | null = null;
  function placeTip(el: HTMLElement): void {
    const text = el.dataset.tip ?? '';
    // Layout px: the fixed tip is placed in the zoomed space.
    const s = tipSpace();
    const r = s.box(el.getBoundingClientRect());
    const below = r.top < s.height / 2;
    const top = below ? r.bottom + 4 : r.top - 4;
    // A long list scrolls inside the room on its side.
    const maxH = below ? s.height - top - 8 : top - 8;
    if (el !== tipEl && tipBox) tipBox.scrollTop = 0;
    tipEl = el;
    // Near the right edge the tip ends where the chip ends, so it stays under the pointer's path.
    tip = r.left > s.width - 328
      ? { text, below, top, maxH, right: Math.max(8, s.width - r.right) }
      : { text, below, top, maxH, left: Math.max(8, r.left) };
  }
  function showTip(e: Event): void { hover.cancel(); placeTip(e.currentTarget as HTMLElement); }
  // Only keyboard focus keeps a tip after a mouse-out.
  function focusTip(e: Event): void {
    const el = e.currentTarget as HTMLElement;
    hover.cancel();
    placeTip(el);
    focusEl = el.matches(':focus-visible') ? el : null;
  }
  function blurTip(e: Event): void {
    if (focusEl === e.currentTarget) focusEl = null;
    if (tipEl === e.currentTarget && !pressing) hideTip();
  }
  function hideTip(): void { tip = null; tipEl = null; pressing = false; }
  function restoreTip(): void {
    if (focusEl && document.activeElement === focusEl) placeTip(focusEl);
    else hideTip();
  }
  function tipKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') { hover.cancel(); hideTip(); focusEl = null; }
  }
  // The pointer can move from a chip onto its tip; leaving the tip closes it.
  const hover = tipHover(restoreTip);
  $effect(() => () => hover.cancel());
  // A press on the tip blurs its chip; that blur keeps the tip.
  let pressing = false;
  let tipBox = $state<HTMLElement | null>(null);
  function leaveTip(): void { pressing = false; hover.leaveTip(); }
  // A chip under the tip takes over once the pointer reaches it, unless a drag-select is on.
  function tipMove(e: MouseEvent): void {
    if (e.buttons) return;
    const under = document.elementsFromPoint?.(e.clientX, e.clientY) ?? [];
    const chip = under.map((n) => n.closest<HTMLElement>('.chip[data-tip]')).find((c) => c && c !== tipEl);
    if (chip) { hover.cancel(); placeTip(chip); }
  }
  // A chip a re-render removes gets no mouse-out, so its tip goes with it.
  function chipGone(el: HTMLElement): () => void {
    return () => {
      if (focusEl === el) focusEl = null;
      if (tipEl === el) hideTip();
    };
  }

  function askText(u: PanelUser, kind: Ask['kind']): string {
    if (kind === 'disable') return disableWarning(u);
    if (kind === 'enable') return `Enable ${personName(u)}? They can sign in again.`;
    return `Delete ${personName(u)}? This can't be undone.`;
  }

</script>

{#snippet newButton()}
  <Button variant="primary" onclick={() => (dialog = { kind: 'new' })}>New account</Button>
{/snippet}

<PanelHead title="Users" actions={newButton} bind:heading />

<div class="live-slot" role="status">{#if note?.tone === 'info'}{#key note.id}<NoteStrip tone="info" onClose={() => (note = null)}>{note.text}</NoteStrip>{/key}{/if}</div>
{#if note?.tone === 'error'}
  {#key note.id}
    <NoteStrip tone="error" onClose={() => (note = null)}>{note.text}</NoteStrip>
  {/key}
{/if}

<div class="u-tools">
  <FilterPills label="Filter by role" options={pillOptions} value={role} onchange={onPill} />
  <input class="u-search" type="search" bind:value={query} oninput={onSearch}
    placeholder="Search name or email" aria-label="Search name or email" />
</div>

{#if loadError}
  <ErrorState title="Could not load accounts." message={loadError} onretry={() => void load()} retryLabel="Try again" />
{:else if shown === null}
  <Skeleton rows={4} label="Loading accounts…" />
{:else}
  {#if shown.list.users.length > 0}
    <div class="table-scroll" onscroll={restoreTip}>
      <table class="u-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Email</th>
            <th scope="col">Roles</th>
            <th scope="col">Last active</th>
            <th scope="col"><span class="vh">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#each shown.list.users as u (u.id)}
            {@const chips = roleChips(u)}
            {@const who = personName(u)}
            <!-- D14 rev 8: a disabled account's row is greyed; the icons are not. -->
            <tr class={['u-row', u.is_disabled && 'u-disabled']}>
              <td class={['u-name', !u.full_name && 'u-noname']}>{u.full_name ?? '(no name yet)'}{#if u.is_disabled}<span class="vh">{' (disabled)'}</span>{/if}</td>
              <td class="u-email">{u.email}</td>
              <td class="u-roles">
                {#if chips.length === 0}
                  <span class="u-none">—</span>
                {:else}
                  <!-- D14 rev 8: the list is the tooltip (one per line) and, hidden, the screen reader's. -->
                  <span class="u-chips">
                    {#each chips as chip (chip.kind + chip.text)}
                      {#if chip.items.length}
                        <!-- A tab stop only so a keyboard user can open the list; it does nothing else. -->
                        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_static_element_interactions -->
                        <span class={['chip', chip.kind]} tabindex="0" data-tip={chip.tip} {@attach chipGone}
                          onmouseenter={showTip} onmouseleave={hover.leaveAnchor} onfocus={focusTip} onblur={blurTip}
                          ><span class="chip-text">{chip.text}</span><span class="vh">: {chip.items.join(', ')}</span></span>
                      {:else}
                        <span class={['chip', chip.kind]}><span class="chip-text">{chip.text}</span></span>
                      {/if}
                    {/each}
                  </span>
                {/if}
              </td>
              <td class="u-last">{lastActiveText(u.last_seen_at, shown.now)}</td>
              <td class="u-actions">
                <span class="row-icons">
                  <IconButton glyph="pencil" size="sm" title="Edit" aria-label="Edit {who}" data-action="edit"
                    onclick={() => (dialog = { kind: 'edit', user: u })} />
                  {#if !u.is_superuser}
                    {#if u.is_disabled}
                      <IconButton glyph="enable" size="sm" title="Enable" aria-label="Enable {who}" data-action="enable"
                        bind:element={askEls[`${u.id}-enable`]} onclick={() => (ask = { id: u.id, kind: 'enable' })} />
                    {:else}
                      <IconButton glyph="disable" size="sm" title="Disable" aria-label="Disable {who}" data-action="disable"
                        bind:element={askEls[`${u.id}-disable`]} onclick={() => (ask = { id: u.id, kind: 'disable' })} />
                    {/if}
                    <!-- D20: hidden, not greyed, on an account with data; it can only be disabled. -->
                    {#if !u.has_data}
                      <IconButton glyph="trash" size="sm" danger title="Delete" aria-label="Delete {who}" data-action="delete"
                        bind:element={askEls[`${u.id}-delete`]} onclick={() => (ask = { id: u.id, kind: 'delete' })} />
                    {/if}
                  {/if}
                </span>
              </td>
            </tr>
            {#if ask?.id === u.id}
              {@const kind = ask.kind}
              <tr class="u-confirm">
                <td colspan="5">
                  <!-- One confirm at a time: another row's strip opened meanwhile waits
                       (busy) until this one finishes, then stays open (rev 11). -->
                  <InlineConfirm row align="end" takeFocus busy={asking} warning={askText(u, kind)}
                    tone={kind === 'enable' ? 'primary' : 'danger'}
                    confirmLabel={kind === 'disable' ? 'Disable' : kind === 'enable' ? 'Enable' : 'Delete'}
                    confirmDataAction="confirm-{kind}"
                    onConfirm={() => void confirmAsk(u, kind)} onCancel={cancelAsk} />
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
  <p class="u-count" role="status">{countLine(shown.list, shown.role, shown.q !== '')}</p>
{/if}

<!-- Escape, a scroll and a resize update the tip. -->
<svelte:window onkeydown={tipKey} onscroll={restoreTip} onresize={restoreTip} />
{#if tip}
  <div class="u-tip" class:below={tip.below} aria-hidden="true" tabindex="-1" bind:this={tipBox}
    style="top:{tip.top}px;max-height:{tip.maxH}px;{tip.left !== undefined ? `left:${tip.left}px` : `right:${tip.right}px`}"
    onmouseenter={hover.enterTip} onmouseleave={leaveTip} onmousemove={tipMove}
    onmousedown={() => (pressing = true)} onmouseup={() => (pressing = false)}>{tip.text}</div>
{/if}

{#if dialog?.kind === 'new'}
  <NewAccountDialog {onAuth} onSave={saveNew} onClose={() => (dialog = null)} />
{:else if dialog?.kind === 'edit'}
  {@const u = dialog.user}
  <EditAccountDialog user={u} {onAuth} onSave={(body) => saveEdit(u, body)} onClose={() => (dialog = null)} />
{/if}

<style>
  /* mock-2's tools row: the pills, and the search at the row's end. */
  .u-tools { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; margin: 0 0 12px; }
  /* RunProgressTab's search field. */
  .u-search {
    box-sizing: border-box;
    width: 240px;
    height: var(--control-h-sm);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
  }
  /* The Courses page's table (the teaching list's look). */
  /* Positioned, so the hidden .vh spans stay inside its clip. */
  .table-scroll { position: relative; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
  .u-table { width: 100%; border-collapse: separate; border-spacing: 0; }
  .u-table th {
    text-align: left;
    padding: 8px 12px;
    background: var(--surface-2);
    color: var(--text-3);
    font-size: 12px;
    font-weight: 600;
  }
  .u-table td { padding: 8px 12px; border-top: 1px solid var(--border-soft); font-size: 13px; color: var(--text-2); vertical-align: middle; }
  /* Left in a tight last column, so the pencils and Disable/Enable line up
     whether or not a row has the trash. */
  .u-table td.u-actions { width: 1%; white-space: nowrap; }
  .u-table td.u-name { color: var(--text); font-weight: 500; }
  .u-table td.u-noname { color: var(--muted); font-weight: 400; }
  .u-table td.u-email { font-family: var(--font-mono); font-size: 12px; color: var(--muted); }
  .u-table td.u-last { color: var(--muted); white-space: nowrap; }
  /* D14 rev 8: a disabled account's row is greyed: a tinted ground, a muted name
     and grey chips; email and last active are muted already. */
  .u-table tr.u-disabled td { background: var(--disabled-bg); }
  .u-table tr.u-disabled td.u-name { color: var(--muted); font-weight: 400; }
  /* Specific enough (0,4,1) to beat .chip.ad (0,3,0), wherever it sits. */
  .u-table tr.u-disabled .chip { background: var(--state-disabled-bg); color: var(--state-disabled-fg); }
  .u-table tr.u-disabled + tr.u-confirm td { background: var(--disabled-bg); }
  .u-chips { display: inline-flex; flex-wrap: wrap; gap: 4px; }
  .u-none { color: var(--muted); }
  /* D14's role chips: the "invited" chip's shape; the superuser in the gold
     "you are here" family, an admin in the primary family. */
  .chip {
    display: inline-block;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-2);
    font-size: 11.5px;
    white-space: nowrap;
  }
  .chip.su { background: var(--gold-soft); color: var(--gold-text); }
  .chip.ad { background: var(--primary-soft); color: var(--primary); }
  .row-icons { display: inline-flex; gap: 4px; }
  /* RunMiniProjectsTab's confirm row under its row. */
  .u-confirm td { padding: 4px 12px 10px; border-top: 0; }
  .u-count { margin: 8px 2px 0; font-size: 12px; color: var(--muted); }
  /* Progress's header tooltip (D79): above the chip, or below it in the window's top half. */
  .u-tip {
    position: fixed;
    z-index: 10;
    transform: translateY(-100%);
    max-width: min(320px, calc(100% - 16px));  /* % of the window less classic scrollbars */
    overflow-wrap: anywhere;
    white-space: pre-line;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px 8px;
    border-radius: var(--radius);
    background: var(--text);
    color: var(--surface);
    font-size: 12px;
    line-height: 1.4;
  }
  .u-tip.below { transform: none; }
  @media (forced-colors: active) {
    .u-tip { border: 1px solid CanvasText; }
  }
  .vh { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
</style>
