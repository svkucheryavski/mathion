<script lang="ts">
  // The pages of a past run, or of a version the student has left: what it is, then the page itself.
  import { api, ApiError } from '../lib/api';
  import { forgetPast } from '../lib/pastSource';
  import { navigate } from '../lib/router.svelte';
  import type { PastCourse } from '../lib/types';
  import PastNotice from '../components/course/PastNotice.svelte';
  import Button from '../components/ui/Button.svelte';
  import ErrorState from '../components/ui/ErrorState.svelte';
  import Skeleton from '../components/ui/Skeleton.svelte';
  import PastPage from './PastPage.svelte';

  let { courseSlug, runId, versionId, sequenceId, blockSlug }: {
    courseSlug: string; runId?: string; versionId?: string; sequenceId?: string; blockSlug?: string;
  } = $props();

  const address = $derived(
    `/courses/${encodeURIComponent(courseSlug)}/past/${runId !== undefined ? `run/${runId}` : `version/${versionId}`}`,
  );
  let loaded = $state.raw<{ address: string; past: PastCourse } | null>(null);
  let error = $state<{ missing: boolean; message: string } | null>(null);
  // Nothing of another past course while this one loads, so its page is always built anew.
  const past = $derived(loaded?.address === address ? loaded.past : null);

  $effect(() => {
    const wanted = address;
    const controller = new AbortController();
    error = null;
    loaded = null;
    api.get<PastCourse>(`/api${wanted}`, { signal: controller.signal })
      .then((got) => {
        if (controller.signal.aborted) return;
        if (got.is_current) void navigate(`/courses/${courseSlug}`, { replace: true });
        else {
          forgetPast(courseSlug, got);
          loaded = { address: wanted, past: got };
        }
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        error = e instanceof ApiError
          ? { missing: e.status === 404 || e.status === 422, message: e.displayMessage }
          : { missing: false, message: 'Could not load course.' };
      });
    return () => controller.abort();
  });
</script>

{#if past}
  <PastNotice notice={past.notice} {courseSlug} />
  <PastPage {past} {courseSlug} {sequenceId} {blockSlug} />
{:else}
  <div class="page">
    {#if error}
      <ErrorState variant="page" title={error.missing ? 'Course not available' : "Couldn't load course"}
        message={error.missing ? "This course isn't available to you." : error.message}>
        {#snippet action()}
          <Button variant="secondary" onclick={() => navigate('/courses')}>Back to courses</Button>
        {/snippet}
      </ErrorState>
    {:else}
      <Skeleton rows={4} />
    {/if}
  </div>
{/if}

<style>
  .page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3); }
</style>
