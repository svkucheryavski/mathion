<script lang="ts">
  // The board picture with every zone outlined and numbered; no pointer handlers of its own.
  import { shownFrame, type AuthorBoard } from '../../../../lib/dnd/authoring';
  import type { Snippet } from 'svelte';
  import { scrollStop } from '../../../../lib/scrollStop';

  let { board, src, selected = null, handle = false, empty }: {
    board: AuthorBoard;
    src: (file: string) => string;
    selected?: string | null;
    handle?: boolean;            // the selected zone shows its resize corner
    empty?: Snippet;             // drawn under the text while there is no picture
  } = $props();

  // The background that failed to load; a saved or reloaded one is tried again.
  let failed = $state.raw<AuthorBoard['background']>(null);
  const url = $derived(board.background ? src(board.background.file) : null);
  const showPicture = $derived(url !== null && failed !== board.background);
  const fallback = $derived(
    board.background === null ? 'No picture yet'
      : board.background.description.trim() || `The picture ${board.background.file} cannot be shown`,
  );
  const pct = (n: number) => `${n / 100}%`;
  const frame = $derived(shownFrame(board));
</script>

<div class="board-pic" style="aspect-ratio: {frame.width} / {frame.height}">
  {#if showPicture}
    <!-- A new picture gets a new image, so the old one never shows while it loads. -->
    {#key url}
      <!-- A replaced image's late error is not the new picture's. -->
      <img src={url} alt={board.background?.description ?? ''} onerror={(e) => { if (e.currentTarget.isConnected) failed = board.background; }} />
    {/key}
  {:else if board.background === null && empty}
    <div class="board-empty-pic"><div class="board-empty-in"><p>{fallback}</p>{@render empty()}</div></div>
  {:else}
    <p class="board-fallback" {@attach scrollStop('Picture description', fallback)}><span>{fallback}</span></p>
  {/if}
  {#each board.zones as zone, n (zone.key)}
    <div class={['board-zone', { selected: zone.key === selected }]} aria-hidden="true"
         style="left: {pct(zone.x)}; top: {pct(zone.y)}; width: {pct(zone.w)}; height: {pct(zone.h)}">
      <span class="board-num">{n + 1}</span>
      {#if handle && zone.key === selected}<span class="board-handle"></span>{/if}
    </div>
  {/each}
</div>

<style>
  .board-pic {
    position: relative;
    width: 100%;
    overflow: hidden;
    border: 1px solid var(--border-faint);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .board-pic img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: fill;
    image-orientation: none;
    pointer-events: none;
    user-select: none;
  }
  .board-fallback {
    position: absolute;
    inset: 0;
    margin: 0;
    padding: 8px;
    display: flex;
    overflow-y: auto;
    text-align: center;
    overflow-wrap: anywhere;
    font-size: 12px;
    color: var(--muted);
  }
  /* No picture yet: the text and the caller's button, above the zone outlines. */
  .board-empty-pic {
    position: absolute;
    inset: 0;
    z-index: 1;
    overflow: auto;
    padding: 8px;
    display: flex;
    text-align: center;
    font-size: 12px;
    color: var(--muted);
  }
  /* Auto margins centre the pair in a roomy box; a small box starts at the top and scrolls. */
  .board-empty-in { margin: auto; display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .board-empty-in p { margin: 0; }
  /* Auto margins centre a short text; a long one starts at its first word and scrolls. */
  .board-fallback span { margin: auto; }
  /* A scrolling text is a Tab stop; its ring goes inside the clipped frame. */
  .board-fallback:focus-visible { outline-offset: -2px; }
  .board-zone {
    position: absolute;
    box-sizing: border-box;
    border: 1.5px dashed var(--border-strong);
    border-radius: 4px;
    background: color-mix(in srgb, var(--surface) 35%, transparent);
    pointer-events: none;
  }
  /* The selected zone shows above the others. */
  .board-zone.selected { z-index: 1; border: 2px solid var(--primary); }
  .board-num {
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
  /* Flush with the zone's outer corner, over its 2 px border. */
  .board-handle {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 12px;
    height: 12px;
    background: var(--primary);
  }
  @media (forced-colors: active) {
    .board-zone { border-color: CanvasText; }
    .board-zone.selected { border-color: Highlight; }
    .board-handle { background: Highlight; }
  }
</style>
