<script lang="ts">
  import { untrack } from 'svelte';
  import { api, ApiError } from '../lib/api';
  import type { CourseListItem, PastCourse } from '../lib/types';
  import CourseCard from '../components/course/CourseCard.svelte';
  import PastCourseCard from '../components/course/PastCourseCard.svelte';
  import Skeleton from '../components/ui/Skeleton.svelte';
  import EmptyState from '../components/ui/EmptyState.svelte';
  import ErrorState from '../components/ui/ErrorState.svelte';

  let loading = $state(true);
  let courses = $state<CourseListItem[]>([]);
  // An object, not a string: the shape mirrors CourseView's; nothing here
  // branches on `status` yet.
  let error = $state<{ status: number; message: string } | null>(null);
  // Retry counter (Slice-4 enumerated (A)2): the load effect reads it at its
  // top, so incrementing it re-runs the fetch. Retry is reachable only from
  // the error branch — i.e. after the previous request settled — so at most
  // one request is ever in flight and no stale-response guard is needed.
  let reloadTick = $state(0);
  // Without the rows of an admin who is not enrolled; a superuser gets one for every course.
  const enrolledCount = $derived(courses.filter((c) => c.version_id !== null).length);

  // The past courses load by themselves: neither list waits for the other, or fails with it.
  let past = $state.raw<PastCourse[]>([]);
  let pastLoading = $state(true);
  let pastError = $state<string | null>(null);
  async function loadPast(): Promise<void> {
    pastLoading = true;
    try {
      past = await api.get<PastCourse[]>('/api/my-past-courses');
      pastError = null;
    } catch (e: unknown) {
      pastError = e instanceof ApiError ? e.displayMessage : 'Check your connection and try again.';
    } finally {
      pastLoading = false;
    }
  }
  $effect(() => { untrack(() => void loadPast()); });

  $effect(() => {
    void reloadTick;
    loading = true;
    error = null;
    api.get<CourseListItem[]>('/api/my-courses')
      .then((cs) => { courses = cs; })
      .catch((e: unknown) => {
        error = e instanceof ApiError
          ? { status: e.status, message: e.displayMessage }
          : { status: 0, message: 'Check your connection and try again.' };   // a network failure
      })
      .finally(() => { loading = false; });
  });

  function retry(): void { reloadTick += 1; }
</script>

<div class="page">
  <div class="page-head">
    <h1>Your courses</h1>
    {#if enrolledCount > 0}<span class="enrolled">{enrolledCount} enrolled</span>{/if}
  </div>

  {#if loading || (error === null && courses.length === 0 && pastLoading)}
    <Skeleton />
  {:else if error !== null}
    <ErrorState title="Couldn't load courses" message={error.message} onretry={retry} />
  {:else if courses.length === 0 && past.length > 0}
    <EmptyState title="You're not in any course right now." />
  {:else if courses.length === 0}
    <EmptyState title="You're not enrolled in any courses yet — ask your teacher for an invite." />
  {:else}
    <div class="grid">
      {#each courses as c (c.course.id)}
        <CourseCard course={c} />
      {/each}
    </div>
  {/if}

  {#if past.length > 0}
    <section class="past">
      <h2>Past courses</h2>
      <div class="grid">
        {#each past as p (`${p.run?.id ?? 'left'}/${p.version_id}`)}
          <PastCourseCard past={p} />
        {/each}
      </div>
    </section>
  {:else if pastError !== null}
    <div class="past">
      <ErrorState title="Couldn't load your past courses" message={pastError} onretry={loadPast} retrying={pastLoading} />
    </div>
  {/if}
</div>

<style>
  .page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3); }
  .page-head { display: flex; align-items: center; gap: 12px; /* ref 2038 */ margin-bottom: var(--space-3); /* 16px, ref 2038 */ }
  .page-head h1 { margin: 0; flex: 1; }
  .past { margin-top: var(--space-4); }
  .past h2 { margin: 0 0 12px; font-size: 16px; font-weight: 600; }
  .enrolled { font-family: var(--font-mono); font-size: 12px; /* ref 2040 */ color: var(--muted); }
  /* grid gap 16px → 12px (ref 2042); responsive auto-fill columns kept */
  .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
</style>
