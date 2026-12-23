<script lang="ts">
  import { tick } from 'svelte';
  import type { Answer, BoardKeyItem, DragDropQuestion, StudentZone } from '../../../lib/types';
  import { externalLinks } from '../../../lib/externalLinks';
  import { plainText } from '../../../lib/plainText';
  import { scrollStop } from '../../../lib/scrollStop';
  import { cutName } from '../../../lib/quizFormat';
  import { appZoom, rectScale } from '../../../lib/tipSpace';
  import { DRAG_THRESHOLD, edgeScroll, innerBox } from '../../../lib/dnd/drag';
  import {
    type Placements, type RevealState, knownPlacements, place, unplace, itemsIn, zoneAt, pointToBoard, zoneName,
    zoneSpoken, revealState, shownBoardFrame,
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
  // The editor's shape: a draft without a picture (Live preview) stays usable.
  const shownFrame = $derived(shownBoardFrame(board));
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
  // A press on an item or chip; it becomes a drag after DRAG_THRESHOLD px.
  type Press = { id: number; type: string; key: string; el: HTMLElement; x: number; y: number; dragging: boolean; offX: number; offY: number; cancelled: boolean };
  let press: Press | null = null;
  let ghost = $state<{ key: string; left: number; top: number; width: number } | null>(null);
  let dropped = false;
  let lastX = 0;
  let lastY = 0;
  // The zone under the pointer while an item is dragged or picked up.
  let over = $state<string | null>(null);
  let hovering = false;
  let frame = 0;
  let lastT = 0;

  const url = $derived(board.background?.url ?? null);
  const showPicture = $derived(url !== null && failedUrl !== url);
  const locked = $derived(disabled || boardKey !== null);
  const picked = $derived(locked || pick === null || !names.has(pick) ? null : pick);
  const target = $derived(locked || (ghost === null && picked === null) ? null : over);
  // A lock, or the item leaving the board, ends the pick-up for good.
  $effect.pre(() => {
    const known = names;
    if (pick !== null && (locked || !known.has(pick))) { pick = null; live = ''; }
    if (locked || (press !== null && !known.has(press.key))) endPress();
  });
  $effect(() => endPress);

  const name = (key: string) => names.get(key) ?? '';

  // The reveal: the answer key marks every item.
  const WORDS: Record<RevealState, string> = {
    right: 'Right', wrong: 'Wrong', left_out: 'Left out',
    decoy_out: 'Decoy: belongs nowhere', decoy_placed: 'Wrong, decoy: costs one point',
  };
  const ICONS: Record<RevealState, string> = { right: '✓', wrong: '✗', decoy_placed: '✗', left_out: '', decoy_out: '' };
  const keyRows = $derived(new Map((boardKey ?? []).map((k) => [k.key, k])));
  const stateOf = (key: string) => revealState(key, placements, boardKey ?? []);
  // A placed chip's colour in the reveal.
  const tint = (key: string) => (boardKey === null ? null : stateOf(key) === 'right' ? 'ok' : 'bad');
  function messageOf(key: string, st: RevealState): string {
    const k = keyRows.get(key);
    if (!k) return '';
    if (st === 'right') return k.right_html ?? '';
    return st === 'wrong' || st === 'decoy_placed' ? k.wrong_html ?? '' : '';
  }
  function belongsIn(key: string, st: RevealState): string {
    if (st !== 'wrong' && st !== 'left_out') return '';
    const own = new Set(keyRows.get(key)?.zones ?? []);
    return zones.filter((z) => own.has(z.key)).map(zoneName).join('; ');
  }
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
    over = null;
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

  async function placeOn(key: string | null, zone: StudentZone, focusChip: boolean): Promise<void> {
    if (key === null) return;
    pick = null;
    const { placements: next, bumped } = place(placements, key, zone.key, board.one_per_zone);
    onanswer(next);
    live = `${name(key)} placed on zone ${zone.number}` + (bumped ? `; ${name(bumped)} moved back to the list` : '');
    await refocus(key, focusChip);
  }

  async function putBack(key: string | null, focusItem: boolean): Promise<void> {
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

  /** The zone under a pointer position, if any. */
  function zoneUnder(clientX: number, clientY: number): StudentZone | undefined {
    if (!boardEl) return undefined;
    // Older Safari reports the box unzoomed: bring the pointer into the box's space.
    const zoom = appZoom();
    const k = rectScale(zoom) / zoom;
    const at = pointToBoard(clientX * k, clientY * k, innerBox(boardEl, rectScale(zoom)));
    const zoneKey = at === null ? null : zoneAt(board.zones, at.fx, at.fy);
    return zones.find((x) => x.key === zoneKey);
  }

  /** The click a browser sends after a drag ends. */
  function swallowed(): boolean {
    if (!dropped) return false;
    dropped = false;
    return true;
  }

  function onBoardClick(e: MouseEvent): void {
    if (swallowed() || locked) return;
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
      if (z) void placeOn(picked, z, true);
      return;
    }
    if (e.detail === 0) return;
    const z = zoneUnder(e.clientX, e.clientY);
    if (z) void placeOn(picked, z, false);
  }

  function onListClick(e: MouseEvent): void {
    if (swallowed() || locked) return;
    const itemKey = keyOf(e.target, 'button.dnd-item');
    if (picked === null) {
      if (itemKey !== null) void pickUp(itemKey, e.detail === 0);
      return;
    }
    if (itemKey === picked) { void cancel(false); return; }
    void putBack(picked, e.detail === 0);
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
      if (zone !== null && !e.repeat) void placeOn(picked, zone, true);
    }
  }

  /** With an item picked up, a mouse or pen over the board marks its zone. */
  function onBoardMove(e: PointerEvent): void {
    if (press?.dragging || picked === null || e.pointerType === 'touch') return;
    hovering = true;
    lastX = e.clientX;
    lastY = e.clientY;
    // A click on the picked chip cancels, so it marks nothing.
    over = keyOf(e.target, 'button.dnd-chip') === picked ? null : zoneUnder(lastX, lastY)?.key ?? null;
  }

  /** A scroll moves the board under a still pointer. */
  function onScroll(): void {
    if (press?.dragging || (hovering && picked !== null)) over = zoneUnder(lastX, lastY)?.key ?? null;
  }

  // Dragging.

  function onPointerDown(e: PointerEvent): void {
    if (locked || press !== null || e.button !== 0 || e.isPrimary === false) return;
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('button[data-key]') : null;
    const key = el?.dataset.key;
    if (!el || !key) return;
    press = { id: e.pointerId, type: e.pointerType, key, el, x: e.clientX, y: e.clientY, dragging: false, offX: 0, offY: 0, cancelled: false };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('blur', endPress);
    window.addEventListener('pointerdown', onStrayDown, true);
    window.addEventListener('contextmenu', onContextMenu);
  }

  function onPointerMove(e: PointerEvent): void {
    const p = press;
    if (p === null || e.pointerId !== p.id) return;
    // A lost pointerup (context menu, other button held): a mouse or pen moves with the main button up.
    if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && (e.buttons & 1) === 0) {
      if (p.dragging || p.cancelled) swallowNextClick();
      endPress();
      return;
    }
    if (p.cancelled) return;
    const zoom = appZoom();
    if (!p.dragging) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD) return;
      p.dragging = true;
      if (pick !== null) { pick = null; live = ''; }
      // The copy is placed in layout px: the pointer over the zoom, the box over its own scale.
      const s = rectScale(zoom);
      const r = (buttonFor(p.key) ?? p.el).getBoundingClientRect();
      p.offX = p.x / zoom - r.left / s;
      p.offY = p.y / zoom - r.top / s;
      ghost = { key: p.key, left: 0, top: 0, width: r.width / s };
      lastT = 0;
      frame = requestAnimationFrame(scrollFrame);
    }
    lastX = e.clientX;
    lastY = e.clientY;
    ghost = { ...ghost!, left: e.clientX / zoom - p.offX, top: e.clientY / zoom - p.offY };
    over = zoneUnder(lastX, lastY)?.key ?? null;
  }

  function onPointerUp(e: PointerEvent): void {
    const p = press;
    if (p === null || e.pointerId !== p.id) return;
    // Only the main button's release drops: Windows opens its menu on a right release.
    if (e.button > 0) {
      if ((e.buttons & 1) === 0) { if (p.dragging || p.cancelled) swallowNextClick(); endPress(); }
      return;
    }
    endPress();
    if (p.cancelled) { swallowNextClick(); return; }
    if (!p.dragging || locked) return;
    swallowNextClick();
    const z = zoneUnder(e.clientX, e.clientY);
    if (z) void placeOn(p.key, z, false);
    else void putBack(p.key, false);
  }

  /** The click a browser sends after a drag ends must not act. */
  function swallowNextClick(): void {
    dropped = true;
    setTimeout(() => { dropped = false; }, 0);
  }

  /** A new press of the same pointer, or a new primary one of its type, means the release was lost. */
  function onStrayDown(e: PointerEvent): void {
    if (press === null) return;
    if (e.pointerId === press.id || (e.isPrimary === true && e.pointerType === press.type)) endPress();
  }

  function onPointerCancel(e: PointerEvent): void {
    if (e.pointerId === press?.id) endPress();
  }

  /** A context menu cancels a mouse drag; the press stays until its release, whose click is swallowed. */
  function onContextMenu(): void {
    if (press === null || press.type !== 'mouse') return;
    press.cancelled = true;
    press.dragging = false;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    ghost = null;
    over = null;
  }

  function scrollFrame(t: number): void {
    if (!press?.dragging) { frame = 0; return; }
    // The step is per 60 fps frame: scaled by the real frame time, a long gap capped at 50 ms.
    const ms = lastT === 0 ? 1000 / 60 : Math.min(t - lastT, 50);
    lastT = t;
    const dy = edgeScroll(lastY, window.innerHeight) * ms * 0.06;
    if (dy !== 0) {
      window.scrollBy(0, dy);
      over = zoneUnder(lastX, lastY)?.key ?? null;
    }
    frame = requestAnimationFrame(scrollFrame);
  }

  /** Ends a press or drag; nothing is placed. */
  function endPress(): void {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('blur', endPress);
    window.removeEventListener('pointerdown', onStrayDown, true);
    window.removeEventListener('contextmenu', onContextMenu);
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    press = null;
    ghost = null;
    over = null;
  }
</script>

<svelte:window onscroll={onScroll} />

<div class="dnd" role="group" aria-labelledby="{uid}-prompt" bind:this={rootEl}>
  <div id="{uid}-prompt" class="text prose compact" {@attach externalLinks(question.text_html)}>{@html question.text_html}</div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class={['dnd-board', { picking: picked !== null }]}
    style="aspect-ratio: {shownFrame.width} / {shownFrame.height}"
    bind:this={boardEl}
    onclick={onBoardClick}
    onkeydown={onButtonKey}
    onpointerdown={onPointerDown}
    onpointermove={onBoardMove}
    onpointerleave={() => { hovering = false; if (!press?.dragging) over = null; }}
  >
    {#if showPicture}
      <img src={url} alt={board.background?.description ?? ''} onerror={() => { failedUrl = url; }} />
    {:else if board.background}
      <p class="dnd-fallback">{board.background.description}</p>
    {/if}
    {#each zones as zone (zone.key)}
      <div
        class={['dnd-zone', { bordered: board.show_borders || boardKey !== null, over: target === zone.key }]}
        data-key={zone.key}
        role="button"
        tabindex={picked !== null ? 0 : -1}
        aria-disabled={picked === null}
        aria-label={zoneSpoken(zone, itemsIn(placements, board, zone.key).map((i) => name(i.key)))}
        style="left: {pct(zone.x)}; top: {pct(zone.y)}; width: {pct(zone.w)}; height: {pct(zone.h)}"
        onkeydown={(e) => onTargetKey(e, zone)}
      >
        {#if board.show_labels || boardKey !== null}<span class="dnd-tag" aria-hidden="true">{zoneName(zone)}</span>{/if}
      </div>
    {/each}
    {#each zones as zone (zone.key)}
      {@const held = itemsIn(placements, board, zone.key)}
      {#if held.length > 0}
        <div class="dnd-stack" style={stackStyle(zone)}>
          {#each held as it (it.key)}
            <button
              type="button"
              class={['dnd-chip', tint(it.key), { lifted: ghost?.key === it.key }]}
              data-key={it.key}
              aria-pressed={picked === it.key}
              disabled={locked}
            >{#if boardKey !== null}{@const st = stateOf(it.key)}<span class={['dnd-mark', st === 'right' ? 'ok' : 'bad']} aria-hidden="true">{ICONS[st]}</span><span class="vh">{st === 'right' ? 'right' : 'wrong'}</span>{' '}{/if}{@html it.text_html}</button>
          {/each}
        </div>
      {/if}
    {/each}
  </div>

  {#if boardKey !== null}
    <ul class="dnd-reveal" aria-label="Answers">
      {#each board.items as it (it.key)}
        {@const st = stateOf(it.key)}
        {@const msg = messageOf(it.key, st)}
        {@const home = belongsIn(it.key, st)}
        <li class={['dnd-row', st]} data-key={it.key}>
          <div class="dnd-head">
            <span class="dnd-verdict">{#if ICONS[st]}<span aria-hidden="true">{ICONS[st]}</span>{' '}{/if}{WORDS[st]}</span><span class="vh">:</span>
            <span class="dnd-text" {@attach scrollStop(`Item "${cutName(name(it.key))}"`, it.text_html, 'x')}>{@html it.text_html}</span>
          </div>
          {#if msg.trim()}<div class="dnd-msg prose compact" {@attach externalLinks(msg)}
               {@attach scrollStop(`Message for "${cutName(name(it.key))}"`, msg, 'x')}>{@html msg}</div>{/if}
          {#if home}<div class="dnd-home">Belongs in: {home}</div>{/if}
        </li>
      {/each}
    </ul>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="dnd-list" onclick={onListClick} onkeydown={onButtonKey} onpointerdown={onPointerDown}>
      {#each unplaced as it (it.key)}
        <button
          type="button"
          class={['dnd-item', { lifted: ghost?.key === it.key }]}
          data-key={it.key}
          aria-pressed={picked === it.key}
          disabled={locked}
        >{@html it.text_html}</button>
      {/each}
    </div>
  {/if}
  {#if picked !== null}
    <button type="button" class="dnd-back" onclick={(e) => putBack(picked, e.detail === 0)} onkeydown={(e) => onTargetKey(e, null)}>
      Back to the list
    </button>
  {/if}
  <p class="dnd-live" aria-live="polite">{live}</p>
  {#if ghost}
    <div
      class="dnd-ghost"
      aria-hidden="true"
      style="left: {ghost.left}px; top: {ghost.top}px; width: {ghost.width > 0 ? `${ghost.width}px` : 'auto'}"
    >{@html board.items.find((i) => i.key === ghost?.key)?.text_html ?? ''}</div>
  {/if}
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
  /* The zone an item would land in now; shown even when borders are off. */
  /* Above the chips, so an occupied zone shows it too. */
  .dnd-zone.over { z-index: 1; border: 2.5px solid var(--primary); }
  .dnd-zone.over::before { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--primary); opacity: 0.1; }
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
    user-select: none;
    -webkit-user-select: none;
  }
  .dnd-chip.lifted, .dnd-item.lifted { opacity: 0.4; }
  /* Fixed, so the board's clip never cuts it; above focused chips and the player bar. */
  .dnd-ghost {
    position: fixed;
    z-index: 10;
    box-sizing: border-box;
    padding: 3px 8px;
    /* 1px border like the button, so the text fits the measured width; a ring adds the second px. */
    border: 1px solid var(--primary);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 0 0 1px var(--primary), 0 4px 12px rgb(0 0 0 / 0.2);
    text-align: center;
    font-size: 13px;
    line-height: 1.4;
    color: var(--text);
    overflow-wrap: anywhere;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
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
  .dnd-chip.ok { border-color: var(--status-accepted-fg); background: var(--status-accepted-bg); }
  .dnd-chip.bad { border-color: var(--status-rejected-fg); background: var(--status-rejected-bg); }
  .dnd-mark { font-weight: 600; }
  .dnd-mark.ok { color: var(--status-accepted-fg); }
  .dnd-mark.bad { color: var(--status-rejected-fg); }
  .dnd-reveal { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; font-size: 13px; }
  .dnd-row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow-wrap: anywhere;
  }
  .dnd-row.right { border-color: var(--status-accepted-fg); background: var(--status-accepted-bg); }
  .dnd-row.wrong, .dnd-row.decoy_placed { border-color: var(--status-rejected-fg); background: var(--status-rejected-bg); }
  .dnd-row.left_out { border-style: dashed; border-color: var(--border-strong); }
  /* Verdict and item share a line and wrap at narrow widths. */
  .dnd-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; min-width: 0; }
  .dnd-verdict { font-weight: 600; }
  .dnd-row.right .dnd-verdict { color: var(--status-accepted-fg); }
  .dnd-row.wrong .dnd-verdict, .dnd-row.decoy_placed .dnd-verdict { color: var(--status-rejected-fg); }
  /* Inline formulas scroll inside their box instead of widening the page. */
  .dnd-text { min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; }
  .dnd-msg, .dnd-home { min-width: 0; color: var(--text-2); }
  .dnd-msg { overflow-x: auto; overflow-y: hidden; }
  /* A wide text is a Tab stop; its ring goes inside the scrolling box. */
  .dnd-text:focus-visible, .dnd-msg:focus-visible { outline-offset: -2px; }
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
    .dnd-zone.over { border-color: Highlight; }
  }
</style>
