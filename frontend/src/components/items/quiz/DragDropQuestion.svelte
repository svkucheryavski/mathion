<script lang="ts">
  import { tick } from 'svelte';
  import type { Answer, BoardKeyItem, DragDropQuestion, StudentZone } from '../../../lib/types';
  import { externalLinks } from '../../../lib/externalLinks';
  import { plainText } from '../../../lib/plainText';
  import { appZoom, rectScale } from '../../../lib/tipSpace';
  import {
    type Placements, knownPlacements, place, unplace, itemsIn, zoneAt, pointToBoard, zoneName, zoneSpoken,
  } from '../../../lib/dnd/board';

  let { question, value, onanswer, disabled = false, boardKey = null }: {
    question: DragDropQuestion;
    value: Answer | undefined;
    onanswer: (a: Placements) => void;
    disabled?: boolean;
    boardKey?: BoardKeyItem[] | null;
  } = $props();

  const uid = $props.id();
  const board = $derived(question.board);
  const placements = $derived(knownPlacements(value, board));
  const zones = $derived([...board.zones].sort((a, b) => a.number - b.number));
  const unplaced = $derived(board.items.filter((i) => placements[i.key] === undefined));
  const names = $derived(new Map(board.items.map((i) => [i.key, plainText(i.text_html)])));

  // The picked item's key; the answer itself always comes from `value`.
  let pick = $state<string | null>(null);
  let live = $state('');
  let failedUrl = $state<string | null>(null);
  let boardEl = $state<HTMLElement>();
  let rootEl = $state<HTMLElement>();

  const url = $derived(board.background?.url ?? null);
  const showPicture = $derived(url !== null && failedUrl !== url);
  const locked = $derived(disabled || boardKey !== null);
  const picked = $derived(locked || pick === null || !names.has(pick) ? null : pick);
  // A lock, or the item leaving the board, ends the pick-up for good.
  $effect.pre(() => {
    if (pick !== null && (locked || !names.has(pick))) { pick = null; live = ''; }
  });

  const name = (key: string) => names.get(key) ?? '';
  const pct = (n: number) => `${n / 100}%`;
  /** A stack covers its zone and grows into the board: down from a top-half zone, up from a bottom-half one. */
  function stackStyle(z: StudentZone): string {
    const base = `left: ${pct(z.x)}; width: ${pct(z.w)}; min-height: ${pct(z.h)}`;
    return z.y + z.h / 2 <= 5000 ? `${base}; top: ${pct(z.y)}` : `${base}; bottom: ${pct(10000 - z.y - z.h)}`;
  }

  function buttonFor(key: string): HTMLElement | null {
    return rootEl?.querySelector<HTMLElement>(`button[data-key="${key}"]`) ?? null;
  }
  /** Zones in number order, then Back to the list. */
  function targets(): HTMLElement[] {
    if (!rootEl) return [];
    return [
      ...zones.map((z) => rootEl!.querySelector<HTMLElement>(`.dnd-zone[data-key="${z.key}"]`)),
      rootEl.querySelector<HTMLElement>('button.dnd-back'),
    ].filter((el): el is HTMLElement => el !== null);
  }

  /** Focus the item's button when asked, or when the change left focus outside the board. */
  async function refocus(key: string, force: boolean): Promise<void> {
    const had = rootEl?.contains(document.activeElement) ?? false;
    await tick();
    if (force || (had && !rootEl?.contains(document.activeElement))) buttonFor(key)?.focus();
  }

  async function pickUp(key: string, byKeyboard: boolean): Promise<void> {
    pick = key;
    live = `${name(key)} picked up; choose a zone; Esc cancels`;
    if (!byKeyboard) return;
    await tick();
    targets()[0]?.focus();
  }

  async function cancel(focusItem: boolean): Promise<void> {
    const key = picked;
    pick = null;
    live = '';
    if (key === null) return;
    await refocus(key, focusItem);
  }

  async function placeOn(zone: StudentZone, focusChip: boolean): Promise<void> {
    const key = picked;
    if (key === null) return;
    pick = null;
    const { placements: next, bumped } = place(placements, key, zone.key, board.one_per_zone);
    onanswer(next);
    live = `${name(key)} placed on zone ${zone.number}` + (bumped ? `; ${name(bumped)} moved back to the list` : '');
    await refocus(key, focusChip);
  }

  async function putBack(focusItem: boolean): Promise<void> {
    const key = picked;
    if (key === null) return;
    pick = null;
    if (placements[key] !== undefined) {
      onanswer(unplace(placements, key));
      live = `${name(key)} moved back to the list`;
    } else {
      live = '';
    }
    await refocus(key, focusItem);
  }

  function keyOf(target: EventTarget | null, sel: string): string | null {
    const el = target instanceof Element ? target.closest<HTMLElement>(sel) : null;
    return el?.dataset.key ?? null;
  }

  function onBoardClick(e: MouseEvent): void {
    if (locked) return;
    const chipKey = keyOf(e.target, 'button.dnd-chip');
    if (picked === null) {
      if (chipKey !== null) void pickUp(chipKey, e.detail === 0);
      return;
    }
    if (chipKey === picked) { void cancel(false); return; }
    // Zones take no pointer hits, so a click on one was sent to it (keyboard, screen reader).
    const pressed = keyOf(e.target, '.dnd-zone');
    if (pressed !== null || (e.detail === 0 && chipKey !== null)) {
      const z = zones.find((x) => x.key === (pressed ?? placements[chipKey!]));
      if (z) void placeOn(z, true);
      return;
    }
    if (e.detail === 0) return;
    if (!boardEl) return;
    // Older Safari reports the box unzoomed: bring the pointer into the box's space.
    const zoom = appZoom();
    const k = rectScale(zoom) / zoom;
    const at = pointToBoard(e.clientX * k, e.clientY * k, boardEl.getBoundingClientRect());
    const zoneKey = at === null ? null : zoneAt(board.zones, at.fx, at.fy);
    const z = zones.find((x) => x.key === zoneKey);
    if (z) void placeOn(z, false);
  }

  function onListClick(e: MouseEvent): void {
    if (locked) return;
    const itemKey = keyOf(e.target, 'button.dnd-item');
    if (picked === null) {
      if (itemKey !== null) void pickUp(itemKey, e.detail === 0);
      return;
    }
    if (itemKey === picked) { void cancel(false); return; }
    void putBack(e.detail === 0);
  }

  /** Escape on the picked button itself cancels; a held Enter or Space presses nothing. */
  function onButtonKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return; }
    if (e.key !== 'Escape' || picked === null) return;
    if (keyOf(e.target, 'button[data-key]') !== picked) return;
    e.preventDefault();
    void cancel(false);
  }

  function onTargetKey(e: KeyboardEvent, zone: StudentZone | null): void {
    if (picked === null || e.ctrlKey || e.metaKey || e.altKey) return;
    const list = targets();
    const at = list.indexOf(e.currentTarget as HTMLElement);
    const step = (by: number) => { e.preventDefault(); list[(at + by + list.length) % list.length]?.focus(); };
    if (e.key === 'Tab') step(e.shiftKey ? -1 : 1);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'Escape') { e.preventDefault(); void cancel(true); }
    else if (e.key === 'Enter' || e.key === ' ') {
      // Back to the list is a real button: only its held repeats are stopped.
      if (zone !== null || e.repeat) e.preventDefault();
      if (zone !== null && !e.repeat) void placeOn(zone, true);
    }
  }
</script>

<div class="dnd" role="group" aria-labelledby="{uid}-prompt" bind:this={rootEl}>
  <div id="{uid}-prompt" class="text prose compact" {@attach externalLinks(question.text_html)}>{@html question.text_html}</div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class={['dnd-board', { picking: picked !== null }]}
    style="aspect-ratio: {board.frame.width} / {board.frame.height}"
    bind:this={boardEl}
    onclick={onBoardClick}
    onkeydown={onButtonKey}
  >
    {#if showPicture}
      <img src={url} alt={board.background?.description ?? ''} onerror={() => { failedUrl = url; }} />
    {:else if board.background}
      <p class="dnd-fallback">{board.background.description}</p>
    {/if}
    {#each zones as zone (zone.key)}
      <div
        class={['dnd-zone', { bordered: board.show_borders }]}
        data-key={zone.key}
        role="button"
        tabindex={picked !== null ? 0 : -1}
        aria-label={zoneSpoken(zone, itemsIn(placements, board, zone.key).map((i) => name(i.key)))}
        style="left: {pct(zone.x)}; top: {pct(zone.y)}; width: {pct(zone.w)}; height: {pct(zone.h)}"
        onkeydown={(e) => onTargetKey(e, zone)}
      >
        {#if board.show_labels}<span class="dnd-tag" aria-hidden="true">{zoneName(zone)}</span>{/if}
      </div>
    {/each}
    {#each zones as zone (zone.key)}
      {@const held = itemsIn(placements, board, zone.key)}
      {#if held.length > 0}
        <div class="dnd-stack" style={stackStyle(zone)}>
          {#each held as it (it.key)}
            <button
              type="button"
              class="dnd-chip"
              data-key={it.key}
              aria-pressed={picked === it.key}
              disabled={locked}
            >{@html it.text_html}</button>
          {/each}
        </div>
      {/if}
    {/each}
  </div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="dnd-list" onclick={onListClick} onkeydown={onButtonKey}>
    {#each unplaced as it (it.key)}
      <button
        type="button"
        class="dnd-item"
        data-key={it.key}
        aria-pressed={picked === it.key}
        disabled={locked}
      >{@html it.text_html}</button>
    {/each}
  </div>
  {#if picked !== null}
    <button type="button" class="dnd-back" onclick={(e) => putBack(e.detail === 0)} onkeydown={(e) => onTargetKey(e, null)}>
      Back to the list
    </button>
  {/if}
  <p class="dnd-live" aria-live="polite">{live}</p>
</div>

<style>
  .dnd { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
  .text {
    font-size: 14.5px;
    line-height: 1.6;
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .dnd-board {
    position: relative;
    width: 100%;
    /* Chips may cross a zone, but never widen the page. */
    overflow-x: clip;
    border: 1px solid var(--border-faint);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .dnd-board img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: fill;
    image-orientation: none;
    border-radius: var(--radius);
    pointer-events: none;
    user-select: none;
  }
  .dnd-fallback {
    position: absolute;
    inset: 0;
    margin: 0;
    padding: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
    font-size: 13px;
    color: var(--muted);
  }
  .dnd-zone { position: absolute; box-sizing: border-box; border-radius: 4px; pointer-events: none; }
  .dnd-zone.bordered { border: 1.5px dashed var(--border-strong); }
  .dnd-board.picking { cursor: pointer; }
  /* Above the chips, so a covered zone still shows its focus. */
  .dnd-zone:focus-visible { z-index: 1; outline: 2px solid var(--primary); outline-offset: -2px; }
  .dnd-tag {
    position: absolute;
    top: 2px;
    left: 2px;
    padding: 0 4px;
    border-radius: 3px;
    background: var(--surface);
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-2);
  }
  .dnd-stack {
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    pointer-events: none;
  }
  .dnd-chip, .dnd-item {
    max-width: 100%;
    padding: 3px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    font: inherit;
    font-size: 13px;
    line-height: 1.4;
    color: var(--text);
    overflow-wrap: anywhere;
    cursor: pointer;
    touch-action: none;
  }
  /* Chips keep their full height in a short zone. */
  .dnd-chip { flex-shrink: 0; pointer-events: auto; box-shadow: 0 1px 2px rgb(0 0 0 / 0.12); }
  /* Above other stacks, so an overlapping chip never hides the focus. */
  .dnd-chip:focus-visible { position: relative; z-index: 2; }
  /* A formula wider than the list scrolls inside its item. */
  .dnd-item { overflow-x: auto; overflow-y: hidden; }
  .dnd-chip[aria-pressed='true'], .dnd-item[aria-pressed='true'] {
    border: 2px solid var(--primary);
    background: var(--primary-soft);
    font-weight: 500;
  }
  .dnd-chip:disabled, .dnd-item:disabled { cursor: default; color: var(--text-2); }
  .dnd-list { display: flex; flex-wrap: wrap; gap: 8px; min-height: 32px; align-items: flex-start; }
  .dnd-back {
    align-self: flex-start;
    padding: 3px 10px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius);
    background: transparent;
    font: inherit;
    font-size: 13px;
    color: var(--text-2);
    cursor: pointer;
  }
  .dnd-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; margin: 0; }
  @media (forced-colors: active) {
    .dnd-chip[aria-pressed='true'], .dnd-item[aria-pressed='true'] { outline: 2px solid Highlight; }
  }
</style>
