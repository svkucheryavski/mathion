<script lang="ts">
  // The board part of a drag-and-drop card: preview, background, zones, items and settings.
  import { getContext } from 'svelte';
  import BoardPicture from './BoardPicture.svelte';
  import { itemZones, zoneName } from '../../../../lib/dnd/authoring';
  import { scrollStop } from '../../../../lib/scrollStop';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import type { AuthoringQuestion } from '../../../../lib/quizAuthoring';

  let { q }: { q: AuthoringQuestion; n: number } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const board = $derived(q.board);
  // At most 320 px wide and 320 px tall.
  const previewWidth = $derived(board ? Math.min(320, (320 * board.frame.width) / board.frame.height) : 320);
</script>

{#if board}
  <div class="board-answers">
    <div class="board-preview" style="max-width: {previewWidth}px">
      <BoardPicture {board} src={ctx.assetContext.fileSrc} />
    </div>
    <div class="board-parts">
      <p class="board-bg">Background: {board.background?.file ?? 'none'}</p>

      <div class="board-head">Zones</div>
      {#if board.zones.length > 0}
        <ol class="board-zones">
          {#each board.zones as z (z.key)}
            <li><span class="board-name">{zoneName(board, z.key)}</span> <span class="board-desc">{z.description}</span></li>
          {/each}
        </ol>
      {:else}
        <p class="board-none">None yet</p>
      {/if}

      <div class="board-head">Items</div>
      {#if board.items.length > 0}
        <ul class="board-items">
          {#each board.items as it, n (it.key)}
            <li>
              <span class="board-text" {@attach scrollStop(`Item ${n + 1}`, it.text_html, 'x')}>{@html it.text_html}</span>
              <span class="board-to">→ {itemZones(board, it)}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="board-none">None yet</p>
      {/if}

      <p class="board-settings">
        {board.one_per_zone ? 'One item per zone' : 'Any number per zone'}
        · labels {board.show_labels ? 'shown' : 'hidden'}
        · borders {board.show_borders ? 'shown' : 'hidden'}
      </p>
    </div>
  </div>
{/if}

<style>
  .board-answers { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; font-size: 13px; color: var(--text-2); }
  .board-preview { flex: 0 1 320px; min-width: 0; }
  .board-parts { flex: 1 1 240px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .board-bg, .board-settings, .board-none { margin: 0; overflow-wrap: anywhere; }
  .board-none { color: var(--muted); }
  .board-head { margin-top: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
  .board-zones, .board-items { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
  .board-zones li, .board-items li { overflow-wrap: anywhere; }
  /* A wide formula scrolls in its text, never widens the page. */
  .board-items li { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.3em; }
  .board-text { min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; color: var(--text); }
  .board-text:focus-visible { outline-offset: -2px; }
  .board-to { min-width: 0; }
  .board-name { color: var(--text); }
  .board-desc { color: var(--muted); }
</style>
