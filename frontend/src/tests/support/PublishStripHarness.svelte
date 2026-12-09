<script lang="ts">
  // Mounts BlockPublishStrip with a stand-in header row that shows both spots.
  import type { ComponentProps, Snippet } from 'svelte';
  import BlockPublishStrip from '../../components/editor/BlockPublishStrip.svelte';
  let props: Omit<ComponentProps<typeof BlockPublishStrip>, 'header'> = $props();
</script>

{#snippet hd(status: Snippet, action: Snippet | undefined)}
  <div class="hdr"><span class="hdr-status">{@render status()}</span><span class="hdr-action">{@render action?.()}</span></div>
{/snippet}

<BlockPublishStrip {...props} header={hd} />
