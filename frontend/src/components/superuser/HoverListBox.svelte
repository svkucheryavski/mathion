<script lang="ts">
  // The fixed box of a HoverList; aria-hidden, as the chip's name carries the list.
  import type { HoverList } from '../../lib/hoverList.svelte';

  let { list }: { list: HoverList } = $props();

  $effect(() => () => list.cancel());
</script>

<!-- Escape, a scroll and a resize update the tip. -->
<svelte:window onkeydown={list.key} onscroll={list.restore} onresize={list.restore} />
{#if list.tip}
  {@const tip = list.tip}
  <div class="u-tip" class:below={tip.below} aria-hidden="true" tabindex="-1" bind:this={list.box}
    style="top:{tip.top}px;max-height:{tip.maxH}px;{tip.left !== undefined ? `left:${tip.left}px` : `right:${tip.right}px`}"
    onmouseenter={list.enterBox} onmouseleave={list.leaveBox} onmousemove={list.move}
    onmousedown={list.press} onmouseup={list.release}>{tip.text}</div>
{/if}

<style>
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
</style>
