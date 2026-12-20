<script lang="ts">
  // The first line of every past page.
  import type { PastCourse } from '../../lib/types';

  let { notice, courseSlug }: { notice: PastCourse['notice']; courseSlug: string } = $props();
</script>

<div class="row">
  <p class="past-notice">
    {#if notice === 'left'}
      You are no longer enrolled in this course. You can still read it.
    {:else}
      {notice === 'newer_version'
        ? 'This is an earlier version of the course. You are now in a newer version.'
        : 'This is an earlier run of the course.'}
      <a class="text-action" href="/courses/{courseSlug}">Open the current course</a>
    {/if}
  </p>
</div>

<style>
  /* The width and side padding of the page below it. */
  .row { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3) var(--space-3) 0; }
  .past-notice {
    margin: 0;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-left: 3px solid var(--primary);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text-2);
    font-size: 13px;
  }
</style>
