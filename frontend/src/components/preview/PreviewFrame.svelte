<script module lang="ts">
  // The version whose source and links this page registered, once for the whole page.
  let registered: number | null = null;

  export function __resetPreviewFrameForTests(): void {
    registered = null;
  }
</script>

<script lang="ts">
  // Wraps a student page in a preview document: cold load, one-time wiring, the bar and its errors.
  import type { Snippet } from 'svelte';
  import { session } from '../../stores/session.svelte';
  import { currentCourse } from '../../stores/currentCourse.svelte';
  import { registerStudentSource } from '../../lib/studentSource';
  import { isPreviewDocument } from '../../lib/preview/previewDocument';
  import { previewMeta, previewKey, startSaving, startOver } from '../../lib/preview/previewState.svelte';
  import { createPreviewSource } from '../../lib/preview/previewSource';
  import { coldLoad } from '../../lib/preview/coldLoad';
  import { installPreviewLinks } from '../../lib/preview/previewLinks';
  import { reloadHere } from '../../lib/preview/pageNav';
  import PreviewBar from './PreviewBar.svelte';
  import Button from '../ui/Button.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Spinner from '../ui/Spinner.svelte';

  let { versionId, children }: { versionId: string; children: Snippet<[string]> } = $props();

  let failure = $state<{ vid: number; kind: 'disabled' | 'unavailable' | 'retry' } | null>(null);
  // Mirrors the page-wide flag, so the view updates when this frame wires the page.
  let wired = $state(registered);
  let replacedFor: string | null = null;

  // A positive id that fits the database's integer column.
  const vid = $derived(/^[1-9]\d{0,9}$/.test(versionId) && Number(versionId) <= 2147483647 ? Number(versionId) : null);
  const userId = $derived(session.user?.id ?? null);
  const loaded = $derived(
    vid !== null && userId !== null && wired === vid &&
    currentCourse.value?.slug === `preview:${vid}` &&
    previewMeta.value?.versionId === vid && previewMeta.value.userId === userId,
  );
  const shown = $derived(
    // An ordinary page, or a page already wired to another version: load this address afresh.
    !isPreviewDocument() ? 'outside'
    : vid === null ? 'unavailable'
    : wired !== null && wired !== vid ? 'outside'
    : loaded ? 'ready'
    : failure?.vid === vid ? failure.kind : 'loading',
  );

  function load(v: number, user: number): void {
    void coldLoad(v, user).then((r) => {
      // Signed out meanwhile: the app is on its way to sign-in, so show nothing.
      if (session.user?.id !== user || vid !== v) return;
      if (!r.ok) {
        failure = { vid: v, kind: r.kind };
        return;
      }
      if (registered === null) {
        registerStudentSource(createPreviewSource(v));
        installPreviewLinks(currentCourse.value!.course.slug, v);
        startSaving(v);
        registered = v;
      }
      wired = registered;
    });
  }

  $effect(() => {
    if (shown === 'outside' && replacedFor !== versionId) {
      replacedFor = versionId;
      reloadHere();
    }
    if (shown === 'loading' && vid !== null && userId !== null) load(vid, userId);
  });

  function onStartOver(): void {
    const meta = previewMeta.value;
    if (meta && vid !== null) startOver(previewKey(meta.userId, vid), vid);
  }
</script>

{#if shown === 'outside'}
  <div class="centre"><Button onclick={() => reloadHere()}>Open the preview</Button></div>
{:else if shown === 'disabled'}
  <ErrorState variant="page" title="This version is disabled — enable it to preview it." />
{:else if shown === 'unavailable'}
  <ErrorState variant="page" title="This preview is not available. Close this tab." />
{:else if shown === 'retry'}
  <ErrorState variant="page" title="The preview could not load. Try again.">
    {#snippet action()}
      <Button onclick={() => (failure = null)}>Try again</Button>
    {/snippet}
  </ErrorState>
{:else if shown === 'ready' && vid !== null && currentCourse.value && previewMeta.value}
  <PreviewBar courseName={currentCourse.value.course.name} label={previewMeta.value.label} {onStartOver} />
  {@render children(`preview:${vid}`)}
{:else}
  <div class="centre"><Spinner /></div>
{/if}

<style>
  .centre { display: flex; justify-content: center; padding: var(--space-6); }
</style>
