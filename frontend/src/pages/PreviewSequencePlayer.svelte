<script lang="ts">
  // A sequence of a version, as a student sees it, in a preview document.
  import PreviewFrame from '../components/preview/PreviewFrame.svelte';
  import SequencePlayer from './SequencePlayer.svelte';

  let { versionId, sequenceId }: { versionId: string; sequenceId: string } = $props();
</script>

<PreviewFrame {versionId}>
  {#snippet children(slug)}<SequencePlayer courseSlug={slug} {sequenceId} />{/snippet}
</PreviewFrame>
