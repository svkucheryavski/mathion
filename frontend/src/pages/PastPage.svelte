<script lang="ts">
  // One page of a past course, with a source of its own. PastCoursePage builds it anew for another past course.
  import { createPastSource } from '../lib/pastSource';
  import { provideStudentSource } from '../lib/studentSource';
  import type { PastCourse } from '../lib/types';
  import CourseView from './CourseView.svelte';
  import MiniProjectDetailPage from './MiniProjectDetailPage.svelte';
  import SequencePlayer from './SequencePlayer.svelte';

  let { past, courseSlug, sequenceId, blockSlug }: {
    past: PastCourse; courseSlug: string; sequenceId?: string; blockSlug?: string;
  } = $props();

  // svelte-ignore state_referenced_locally
  provideStudentSource(createPastSource(past));
</script>

{#if sequenceId !== undefined}
  <SequencePlayer {courseSlug} {sequenceId} />
{:else if blockSlug !== undefined}
  <MiniProjectDetailPage {courseSlug} {blockSlug} />
{:else}
  <CourseView {courseSlug} />
{/if}
