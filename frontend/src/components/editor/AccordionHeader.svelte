<script module lang="ts">
  // Where a block / sequence header sits relative to the focus (Slice-5c D4):
  // a row inside the focus container, a row outside it, the open node that IS
  // the focus, or the open node above it (the block of an open sequence).
  export type HeaderMode = 'row-focus' | 'row-outside' | 'open-focus' | 'open-parent';
</script>

<script lang="ts">
  // Block / sequence header (Slice-5c). What it shows depends on where it sits
  // relative to the focus (D4): a row in the focus container carries the
  // move arrows; a row outside it is the title only; the open node that IS the
  // focus carries edit-title, the arrows and delete (D6, D8); the open node
  // above the focus shows its title. Version
  // permissions HIDE what the state doesn't allow; a state-blocked control
  // stays visible, disabled, with its reason as the title. The accessible
  // toggle is the title button inside the section heading; the chevron is a
  // pointer convenience only (5a D14).
  import { getContext, onDestroy, tick, untrack, type Snippet } from 'svelte';
  import { labelFor } from '../../lib/labelFor';
  import { ApiError, failureText } from '../../lib/api';
  import { mapCreateError } from '../../lib/formErrors';
  import { pushToast } from '../../stores/toasts.svelte';
  import { repairFocus, focusAfter, type Ask, type InPlaceAsk } from '../../lib/askInPlace.svelte';
  import { DIRTY_REGISTRY_KEY, type DirtyRegistry, type RegisteredTracker } from '../../lib/dirtyRegistry.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import { pressGuard } from '../../lib/pressGuard';

  type Props = {
    headerId: string;
    panelId: string;
    level: 'block' | 'sequence';
    mode: HeaderMode;
    title: string | null;
    // The unit's number in the tree on screen; a rename keeps the one it opened with (Rule 2).
    changeNo: number;
    // Only for the accessible-name fallback; never shown (D5).
    slug: string | null;
    index: number;
    expanded: boolean;
    busy: boolean;
    canStructure: boolean;
    canEditTitle: boolean;
    // "Not at the boundary in that direction"; at one end that arrow is disabled with a reason, at both ends none are drawn.
    canReorderUp: boolean;
    canReorderDown: boolean;
    // Why the up arrow is disabled, when not "already first".
    upBlockedReason?: string | null;
    // Non-null: the trash is disabled with this title (children remain, …).
    deleteBlockedReason: string | null;
    onToggle: () => void;
    onMoveUp: () => void;
    onMoveDown: () => void;
    onDelete: () => void;
    // Resolves on success and THROWS on failure (the parent owns the PATCH).
    // P4: 'cancel' keeps the field and its text; 'reload' closes it (the tree reloads).
    // `onAsk` names the question a refusal opened, so the title stays unsaved while it waits.
    onRename: (title: string, base: number, onAsk: (ask: InPlaceAsk, q: Ask) => void) => Promise<void | 'cancel' | 'reload'>;
    // Task 15: a block's state after the title, its publish button before the arrows.
    status?: Snippet;
    action?: Snippet;
  };

  let {
    headerId, panelId, level, mode, title, changeNo, slug, index, expanded, busy,
    canStructure, canEditTitle, canReorderUp, canReorderDown, upBlockedReason = null, deleteBlockedReason,
    onToggle, onMoveUp, onMoveDown, onDelete, onRename, status, action,
  }: Props = $props();
  const upPress = pressGuard(() => busy);
  const downPress = pressGuard(() => busy);

  const uid = $props.id();
  const errId = `${uid}-err`;
  const statusId = `${uid}-status`;

  // Placeholder text when both title and slug are missing. Visible form
  // wraps it in parens to mark "this is a placeholder, not a real name";
  // aria-label uses the plain form so screen readers don't announce stray
  // punctuation.
  const placeholder = $derived(`${level} ${index}`);
  const ariaName = $derived(labelFor(title, slug, placeholder));
  const visibleTitle = $derived(title?.trim() || slug?.trim() || `(${placeholder})`);
  const Level = $derived(level === 'block' ? 'Block' : 'Sequence');

  // A row that can move neither way shows no arrows (owner, 2026-12-09).
  const showArrows = $derived(canStructure && (mode === 'open-focus' || mode === 'row-focus') && (canReorderUp || canReorderDown));
  const isFocus = $derived(mode === 'open-focus');
  const upTitle = $derived(canReorderUp ? 'Move up' : (upBlockedReason ?? 'Move up — already first'));
  const downTitle = $derived(canReorderDown ? 'Move down' : 'Move down — already last');

  // ---- D8: the inline title ----
  let renaming = $state(false);
  let draft = $state('');
  let error = $state<string | null>(null);
  // Only an error about the title marks the field invalid (red, C3); a network
  // or server failure shows the same line under a valid title.
  let errorIsTitle = $state(false);
  let saving = $state(false);
  // The title the field opened with; the flip toast compares the draft to it.
  let opened = '';
  let openedBase = 0;
  let inputEl = $state<HTMLInputElement>();
  let pencilEl = $state<HTMLButtonElement>();
  let alive = true;
  onDestroy(() => { alive = false; });

  function msg(e: unknown): string {
    return e instanceof ApiError ? (e.validationErrors()?.[0]?.msg ?? e.displayMessage) : failureText(e, 'Save failed');
  }

  async function startRename() {
    if (!canEditTitle || busy || saving) return;
    draft = title ?? '';
    opened = draft;
    openedBase = changeNo;
    error = null;
    renaming = true;
    await tick();
    if (!alive) return;
    inputEl?.focus();
    inputEl?.select();
  }

  async function cancelRename() {
    renaming = false;
    error = null;
    await tick();
    if (alive) pencilEl?.focus();
  }

  async function commitRename() {
    if (saving) return;
    const next = draft.trim();
    if (next === '') { error = 'Title is required'; errorIsTitle = true; return; }
    if (next === (title ?? '').trim()) { await cancelRename(); return; }
    saving = true;
    waitOn = null;
    let r: void | 'cancel' | 'reload';
    try {
      r = await onRename(next, openedBase, (ask, q) => { waitOn = { ask, q }; });
    } catch (e) {
      saving = false;
      // The field closed meanwhile (Back, a permission flip): nowhere to
      // show the error inline.
      if (!alive || !renaming) { pushToast(msg(e), 'error'); return; }
      error = msg(e);
      errorIsTitle = 'title' in mapCreateError(e, ['title']).fieldErrors;
      await tick();
      if (alive) inputEl?.focus();
      return;
    }
    saving = false;
    if (!alive || !renaming) return;
    // Only when focus is free: another row's question may have taken it.
    if (r === 'cancel') { if (alive) await focusAfter(() => inputEl); return; }
    await cancelRename();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return;   // VR-B: WebKit's IME confirm
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // an enclosing handler (a modal, a guard) must not see it
      if (!saving) void cancelRename();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    void commitRename();
  }

  const changed = () => draft.trim() !== (title ?? '').trim();

  // P4: the question a refused rename waits on.
  let waitOn = $state.raw<{ ask: InPlaceAsk; q: Ask } | null>(null);
  const waiting = () => saving && waitOn !== null && waitOn.ask.current === waitOn.q && !waitOn.ask.busy;

  // Unsaved registration: optional outside the editor.
  const registry = getContext<DirtyRegistry | undefined>(DIRTY_REGISTRY_KEY);
  const tracker: RegisteredTracker = {
    // VR-B: no prompt while the save is in flight; it lands anyway. P4: one waiting on its question asks.
    get isDirty() { return renaming && (!saving || waiting()) && changed(); },
    discard() {
      if (waiting()) waitOn!.ask.dismiss();   // its Keep mine would send the discarded title
      renaming = false; error = null;
    },
  };
  $effect(() => {
    if (!registry || !renaming) return;
    registry.register(tracker);
    return () => registry.unregister(tracker);
  });

  // Leaving the focus or losing the permission closes the field — a dirty one
  // was already confirmed by the guard, or the version went read-only. Even
  // mid-save: a late failure then toasts (commitRename) instead of vanishing.
  $effect(() => {
    if (!renaming || (mode === 'open-focus' && canEditTitle)) return;
    const readOnly = !canEditTitle;
    untrack(() => {
      // VR-B: a read-only flip says what happened to an edited title and gives focus back to the row.
      const lost = readOnly && !saving && draft.trim() !== opened.trim();
      renaming = false; error = null;
      if (lost) pushToast('Editing closed — this version is no longer editable', 'info');
      if (readOnly) void tick().then(() => repairFocus(document.getElementById(headerId)));
    });
  });
</script>

{#snippet toggle()}
  <button
    id={headerId}
    class="toggle"
    aria-expanded={expanded}
    aria-controls={panelId}
    aria-label={ariaName}
    aria-describedby={status ? statusId : undefined}
    onclick={onToggle}
  >
    {@render num()}<span class="title">{visibleTitle}</span>
    <!-- Inside the toggle, so the whole row still opens the block; read as its description. -->
    {#if status}<span class="status" id={statusId}>{@render status()}</span>{/if}
  </button>
{/snippet}

{#snippet field()}
  <input
    bind:this={inputEl}
    id={headerId}
    class="title-input"
    value={draft}
    maxlength={200}
    readonly={saving}
    aria-label={`${Level} title`}
    aria-invalid={error && errorIsTitle ? 'true' : undefined}
    aria-describedby={error ? errId : undefined}
    oninput={(e) => { draft = e.currentTarget.value; error = null; }}
    onkeydown={onKeydown}
  />
{/snippet}

<!-- User, 2026-10-08: a block is numbered "1. Title" (its list position);
     sequences and items are not. The accessible name stays the title, and the
     number is aria-hidden so it isn't read before the rename field either. -->
{#snippet num()}
  {#if level === 'block'}<span class="num" aria-hidden="true">{index}.</span>{/if}
{/snippet}

<div class="acc-row" class:block={level === 'block'} class:seq={level === 'sequence'} class:renaming>
  {#if renaming}
    {@render num()}
    <div class="rename">
      <!-- The field takes the header id inside the heading: the region stays named, focus lookups find a field. -->
      {#if level === 'block'}<h3 class="hd">{@render field()}</h3>{:else}<h4 class="hd">{@render field()}</h4>{/if}
      <!-- In place while renaming: VoiceOver drops an alert mounted with its text. -->
      <p class="err" role="alert" id={errId}>{error ?? ''}</p>
    </div>
    <span class="actions">
      <IconButton size="sm" glyph="check" primary title="Save" aria-label={`Save the ${level} title`} disabled={saving} onclick={() => void commitRename()} />
      <IconButton size="sm" glyph="close" title="Cancel" aria-label={`Cancel editing the ${level} title`} cancel disabled={saving} onclick={() => void cancelRename()} />
    </span>
  {:else}
    {#if level === 'block'}
      <h3 class="hd">{@render toggle()}</h3>
    {:else}
      <h4 class="hd">{@render toggle()}</h4>
    {/if}
    <span class="actions">
      {#if isFocus && canEditTitle}
        <IconButton
          size="sm"
          glyph="pencil"
          title={`Edit the ${level} title`}
          aria-label={`Edit the ${level} title`}
          disabled={busy || saving}
          bind:element={pencilEl}
          onclick={() => void startRename()}
        />
      {/if}
      {@render action?.()}
      {#if showArrows}
        <!-- While busy the arrows stay focusable, so a keyboard move keeps its place (Task 17). -->
        <IconButton
          id={`${headerId}-up`}
          size="sm"
          glyph="up"
          title={upTitle}
          aria-label={`Move ${level} up: ${ariaName}`}
          disabled={!canReorderUp}
          aria-disabled={busy}
          onkeydown={upPress.start}
          onmousedown={upPress.start}
          onclick={() => upPress.run(onMoveUp)}
        />
        <IconButton
          id={`${headerId}-down`}
          size="sm"
          glyph="down"
          title={downTitle}
          aria-label={`Move ${level} down: ${ariaName}`}
          disabled={!canReorderDown}
          aria-disabled={busy}
          onkeydown={downPress.start}
          onmousedown={downPress.start}
          onclick={() => downPress.run(onMoveDown)}
        />
      {/if}
      {#if isFocus && canStructure}
        <IconButton
          size="sm"
          glyph="trash"
          danger
          title={deleteBlockedReason ?? `Delete this ${level}`}
          aria-label={`Delete ${level} ${ariaName}`}
          data-action={level === 'block' ? 'delete-block' : 'delete-sequence'}
          disabled={busy || deleteBlockedReason !== null}
          onclick={onDelete}
        />
      {/if}
      {#if mode !== 'row-outside'}
        <!-- D14: not in the tab order, not announced; mousedown is prevented so a
             click never leaves focus on an aria-hidden element. -->
        <IconButton
          size="sm"
          borderless
          glyph={expanded ? 'chevron' : 'chevron-right'}
          title={expanded ? 'Collapse' : 'Expand'}
          tabindex={-1}
          aria-hidden="true"
          onmousedown={(e) => e.preventDefault()}
          onclick={onToggle}
        />
      {/if}
    </span>
  {/if}
</div>

<style>
  /* 5c: no strip tint — the row takes its panel's shade (D1). */
  .acc-row { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 6px 12px; }
  .hd { margin: 0; flex: 1 1 auto; min-width: 0; font: inherit; }
  .toggle {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 28px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }
  .title { font-size: 15px; font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
  .seq .title { font-size: 14.5px; }
  .status { flex: none; display: inline-flex; margin-left: 10px; }
  .num { flex: none; margin-right: 6px; font-size: 15px; font-weight: 600; color: var(--ordinal); font-variant-numeric: tabular-nums; }
  /* Task 15: the title line's height, so a row keeps its height with or without a text button. */
  .actions { display: flex; align-items: center; gap: 6px; height: 28px; }
  /* D90 (Safari pass): while renaming, the row aligns to the top, and ✓/× and
     the number keep the field's height, so an error line under the field
     leaves them level with it instead of centring them on field + message. */
  .acc-row.renaming { align-items: flex-start; }
  .renaming .actions { height: var(--control-h); }
  .renaming .num { line-height: var(--control-h); }
  .rename { flex: 1 1 auto; min-width: 0; }
  .title-input {
    box-sizing: border-box;
    width: 100%;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1.5px solid var(--primary);
    border-radius: var(--radius);
    box-shadow: 0 0 0 3px var(--primary-soft); /* the open-editor ring */
    background: var(--surface);
    color: var(--text);
    font-size: 15px;
    font-weight: 600;
  }
  .seq .title-input { font-size: 14.5px; }
  /* C3: an invalid title keeps a red edge when focused: (0,3,0) beats base.css's focus rule (0,2,1). */
  .title-input[aria-invalid='true'] { border: 1.5px solid var(--danger); }
  .err { margin: var(--space-1) 0 0; font-size: 12.5px; color: var(--danger); }
  .err:empty { margin: 0; }
</style>
