<script lang="ts">
  // The course page of a version, as a student sees it, in a preview document.
  import PreviewFrame from '../components/preview/PreviewFrame.svelte';
  import CourseView from './CourseView.svelte';

  let { versionId }: { versionId: string } = $props();
</script>

<PreviewFrame {versionId}>
  {#snippet children(slug)}<CourseView courseSlug={slug} />{/snippet}
</PreviewFrame>
