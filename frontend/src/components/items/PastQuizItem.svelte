<script lang="ts">
  // A quiz of a past course: the last answers and score, with the correct answers once all attempts were used.
  import { untrack } from 'svelte';
  import { ApiError } from '../../lib/api';
  import { useStudentSource } from '../../lib/studentSource';
  import type { ItemStateEntry, QuizItem, QuizRevealResponse } from '../../lib/types';
  import EmptyState from '../ui/EmptyState.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import QuestionList from './quiz/QuestionList.svelte';

  let { item, entry }: { item: QuizItem; entry: ItemStateEntry | undefined } = $props();
  const source = useStudentSource();

  const tried = $derived((entry?.attempt_count ?? 0) > 0);
  // The server keeps them back while the student retakes the course.
  const hidden = $derived(tried && entry?.last_answers == null);
  const usedUp = $derived(tried && !hidden && entry!.attempt_count >= entry!.max_attempts);

  let revealed = $state.raw<QuizRevealResponse | null>(null);
  let failed = $state<string | null>(null);
  let revealing = $state(false);
  const revealById = $derived(revealed && Object.fromEntries(revealed.questions.map((r) => [r.id, r])));

  async function reveal(): Promise<void> {
    revealing = true;
    try {
      revealed = await source.reveal(item.id);
      failed = null;
    } catch (e: unknown) {
      failed = e instanceof ApiError ? e.displayMessage : 'Check your connection and try again.';
    } finally {
      revealing = false;
    }
  }
  $effect(() => { if (usedUp) untrack(() => void reveal()); });
</script>

<article class="quiz">
  <h2>{item.title}</h2>
  {#if item.questions.length === 0}
    <EmptyState title="This quiz has no questions yet." />
  {:else if !hidden}
    <QuestionList questions={item.questions} valueFor={(id) => entry?.last_answers?.[String(id)]} onanswer={() => {}} disabled {revealById} />
  {/if}
  {#if failed !== null}
    <ErrorState title="Couldn't load the correct answers" message={failed} onretry={reveal} retrying={revealing} />
  {/if}
  {#if tried && entry?.last_score}
    <div class="result">
      <p><strong>Score:</strong> <span class="mono">{entry.last_score.correct} / {entry.last_score.total}</span></p>
      <p class="meta">Attempt <span class="mono">{entry.attempt_count}</span> of <span class="mono">{entry.max_attempts}</span></p>
      {#if hidden}<p class="meta">Your answers are shown after your current run has ended.</p>{/if}
    </div>
  {/if}
</article>

<style>
  /* QuizItem's article and result card. */
  .quiz { display: flex; flex-direction: column; gap: 16px; align-items: stretch; padding: 0; }
  .quiz > :global(*) { max-width: 652px; }
  .quiz h2 { font-size: 16px; font-weight: 600; color: var(--text); }
  .result {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    align-items: flex-start;
    padding: var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .meta { color: var(--muted); font-size: 12.5px; }
</style>
