<script lang="ts">
  // Gives a page its own source, as the past pages do.
  import type { Component } from 'svelte';
  import { provideStudentSource, type StudentSource } from '../../lib/studentSource';

  let { source, page, params }: { source: StudentSource; page: Component<Record<string, string>>; params: Record<string, string> } = $props();
  // svelte-ignore state_referenced_locally
  provideStudentSource(source);
  const Page = $derived(page);
</script>

<Page {...params} />
