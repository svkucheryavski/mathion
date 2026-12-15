<script lang="ts">
  import { blankText, shownText } from '../../../../lib/dnd/authoring';
  // An editor zone name: "1. Sky", or "1." and a muted "no label".
  let { number, label }: { number: number; label: string } = $props();
  const text = $derived(blankText(label) ? '' : shownText(label));
</script>

<!-- The no-break space keeps the number on the label's first line. -->
<span class="zone-name">{number}.&nbsp;{#if text === ''}<span class="zone-none">no label</span>{:else}{text}{/if}</span>

<style>
  .zone-name { min-width: 0; overflow-wrap: anywhere; }
  .zone-none { color: var(--muted); }
</style>
