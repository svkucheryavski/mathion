<script lang="ts">
  // The questions of a quiz, in the current course and in a past one; it stands directly in the .quiz article.
  import { assertNever, type Answer, type Question, type QuestionReveal } from '../../../lib/types';
  import { externalLinks } from '../../../lib/externalLinks';
  import SingleChoice from './SingleChoiceQuestion.svelte';
  import MultiChoice from './MultiChoiceQuestion.svelte';
  import Numeric from './NumericQuestion.svelte';
  import Text from './TextQuestion.svelte';
  import DragDrop from './DragDropQuestion.svelte';

  let { questions, valueFor, onanswer, disabled, revealById, serverErrors = {} }: {
    questions: Question[];
    valueFor: (questionId: number) => Answer | undefined;
    onanswer: (questionId: number, answer: Answer) => void;
    disabled: boolean;
    revealById: Record<number, QuestionReveal> | null;
    /** The server's refusal of an answer, by question id. */
    serverErrors?: Record<number, string>;
  } = $props();

  // Exhaustiveness check — keep `assertNever` reachable so future Question.type
  // additions surface as compile errors at this site.
  function checkExhaustive(q: Question): void {
    switch (q.type) {
      case 'single_choice':
      case 'multiple_choice':
      case 'numeric_answer':
      case 'text_answer':
      case 'drag_and_drop':
        return;
      default:
        assertNever(q);
    }
  }
  $effect(() => { questions.forEach(checkExhaustive); });
</script>

{#each questions as q, i (q.id)}
  <!-- `{@const}` must stay an immediate {#each} child — Svelte rejects it
       inside a plain element. `r` is still in scope within .q-block. -->
  {@const r = revealById?.[q.id] ?? null}
  {#if i > 0}<hr class="q-sep" />{/if}
  <div class="q-block">
    <span class="q-counter mono">Question {i + 1} of {questions.length}</span>
    {#if q.type === 'single_choice'}
      <SingleChoice question={q} value={valueFor(q.id)} onanswer={(a) => onanswer(q.id, a)}
        {disabled} correctOptionIds={r?.correct_option_ids ?? null} />
    {:else if q.type === 'multiple_choice'}
      <MultiChoice question={q} value={valueFor(q.id)} onanswer={(a) => onanswer(q.id, a)}
        {disabled} correctOptionIds={r?.correct_option_ids ?? null} />
    {:else if q.type === 'numeric_answer'}
      <Numeric question={q} value={valueFor(q.id)} onanswer={(a) => onanswer(q.id, a)}
        {disabled} correctValue={r?.correct_numeric ?? null} />
    {:else if q.type === 'text_answer'}
      <Text question={q} value={valueFor(q.id)} onanswer={(a) => onanswer(q.id, a)}
        {disabled} correctValue={r?.correct_text ?? null} serverError={serverErrors[q.id] ?? null} />
    {:else if q.type === 'drag_and_drop'}
      <DragDrop question={q} value={valueFor(q.id)} onanswer={(a) => onanswer(q.id, a)}
        {disabled} boardKey={r?.board_key ?? null} />
    {/if}
    {#if r?.explanation_html}
      <div class="exp prose compact" {@attach externalLinks(r.explanation_html)}>{@html r.explanation_html}</div>
    {/if}
  </div>
{/each}

<style>
  /* Counter + question + explanation read as one unit. */
  .q-block {
    display: flex;
    flex-direction: column;
    gap: 6px; /* Constraint 5(b) no-ref — the tight intra-group step, as on the player's item strip (ref 2112) */
  }
  /* GROUP BOUNDARY. The reference shows ONE question per quiz card, so it never
     had to say how two questions separate; this surface renders them all at
     once. D75 (Safari pass): the old 1px hairline over the 652px measure was too
     faint, so the separator is now the sheet's own frame — 2px --border — run
     edge to edge: the negative inline margin cancels the player's sheet padding
     (--sheet-pad-x, SequencePlayer's .content), so the line meets the frame on
     both sides. Outside the player the fallback 0px keeps it inside the box.
     The 8px margins add to the article's 16px gap: 24px above and below.
     --border, NOT --border-faint: that token means "disabled control" here (it
     paints every locked option ring in this view). */
  :global(.quiz) > .q-sep {
    border: 0;
    border-top: 2px solid var(--border);
    height: 0;
    margin: 8px calc(-1 * var(--sheet-pad-x, 0px));
    max-width: none;
  }
  /* 12.5px, NOT ref 2123's 11.5px. In the reference the counter sits beside a
     16px h2, where 11.5px reads as a subordinate annotation on the same line.
     Standing alone above each question it is too small to scan (reported on the
     real stack, 2026-09-04). 12.5px is NOT borrowed from .hint/.meta, which are
     sans secondary PROSE — this is mono positional chrome, and its sibling in
     that class is SequencePlayer's .counter, raised to 12.5px in the same edit
     so the two do not disagree ~40px apart on one screen. The rule that pairing
     establishes: positional counters 12.5px, progress ratios ({covered}/{total},
     e.g. CourseCard.svelte:105 and SequenceLink's `.pct`) stay at 11.5px. */
  .q-counter { font-size: 12.5px; color: var(--muted); }
  /* Information panel: --surface-2 tint + --primary left rule (visual-spec §4). */
  .exp {
    background: var(--surface-2);
    border-left: 3px solid var(--primary); /* Constraint 5(b) no-ref — visual-spec §4's 3px information-banner rule */
    color: var(--text-2);
    font-size: 13px; /* Constraint 5(b) no-ref — the body-copy step below the 14.5px prompt */
    padding: 8px 10px; /* Constraint 5(b) no-ref — the code/textarea padding scale (--control-pad-textarea) */
    margin: 0;
    /* Reflow (WCAG 1.4.10), the same class as the prompt fix in both choice
       components. `.exp` renders unbounded `explanation_md` through `{@html}`
       (uncapped — backend/mathion/schemas.py:325). Measured at a 320px viewport
       before this: 614px of page scroll from one hyphen-free URL, 718px from a
       fenced code block. Unlike the <legend> there, `.exp` is an ordinary block
       in a column flex, so it needs no `max-width`: this and content.css's
       `.prose pre` scroller are the whole fix. */
    overflow-wrap: anywhere;
  }
</style>
