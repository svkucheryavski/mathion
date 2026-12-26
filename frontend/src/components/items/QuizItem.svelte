<script lang="ts">
  import type { Answer, QuizItem, QuizSubmitResponse, QuizRevealResponse } from '../../lib/types';
  import { ApiError, failureText } from '../../lib/api';
  import { isOtherAccount, useStudentSource } from '../../lib/studentSource';
  import { recordQuizAttempt, recordQuizExhausted, courseMoved, currentCourse, currentPlace, reloadCourse, stillIn } from '../../stores/currentCourse.svelte';
  import { draftKey, getDraft, setDraft, clearDraft, takeDraft, restoreDraft, endSend, sendStillOwned, holdsAnswers, isLatestSend, markAnswered, answerMark } from '../../stores/quizDrafts.svelte';
  import { pushToast } from '../../stores/toasts.svelte';
  import { tick, untrack } from 'svelte';
  import { repairFocus } from '../../lib/askInPlace.svelte';
  import QuestionList from './quiz/QuestionList.svelte';
  import { formulaProblem } from '../../lib/formula/problem';
  import { knownPlacements } from '../../lib/dnd/board';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';

  let { item }: { item: QuizItem } = $props();
  const source = useStudentSource();
  const uid = $props.id();
  // The result card's button is described by the score and the attempt.
  const resultDesc = `${uid}-score ${uid}-attempt`;

  // The course and run this quiz was opened in; a submit names this run.
  // ItemRouter builds the quiz anew for another item or run, so both stay as they are.
  const place = currentPlace();
  const runId = place?.runId ?? null;
  // svelte-ignore state_referenced_locally
  const key = draftKey(runId, item.id);

  // D83: start from the draft kept while the student was elsewhere.
  let answers = $state<Record<string, Answer>>(getDraft(key) ?? {});
  let inflight = $state<Promise<QuizSubmitResponse> | null>(null);
  let lastResult = $state<QuizSubmitResponse | null>(null);
  let revealed = $state<QuizRevealResponse | null>(null);
  let autoRevealed = $state(false); // tracks "exhausted on mount" branch so we hide retry UI
  // Attempt count from the most recent successful submit, kept across
  // `tryAgain()` (which clears `lastResult`) so the attempts line does not fall
  // back to a store count that `recordQuizAttempt` could not bump (no course
  // snapshot is loaded). Keyed off the RESPONSE's `item_id`, not
  // the `item` prop: a late response must only ever describe its own item.
  let lastAttempt = $state<{ id: number; count: number } | null>(null);
  // D89: a quiz opened after a submit with attempts left shows that result
  // (the store's last answers and score), until Try again. A draft kept from
  // a new attempt wins, so it is read once, as `answers` is.
  let retried = $state(false);
  // VR-B: set by this quiz's own attempts 409; its reveal then focuses the card.
  let revealFocusIn: Element | null = null;
  // VR-B: true once this form holds the student's own answers; the stored card never locks it.
  let touched = $state(getDraft(key) !== undefined);
  const stored = $derived.by(() => {
    if (retried || touched || lastResult !== null || revealed !== null) return null;
    const max = currentCourse.value?.version.max_quiz_attempts;
    const st = currentCourse.value?.state.items[String(item.id)];
    if (max === undefined || st === undefined || st.last_score === null) return null;
    if (st.attempt_count < 1 || st.attempt_count >= max) return null;
    return { answers: st.last_answers ?? {}, score: st.last_score, attempt: st.attempt_count, max };
  });

  const revealById = $derived(
    revealed === null
      ? null
      : Object.fromEntries(revealed.questions.map((r) => [r.id, r])),
  );

  const locked = $derived(lastResult !== null || revealed !== null || stored !== null);

  const attemptsUsed = $derived(
    lastResult?.attempt_count
    ?? revealed?.attempt_count
    ?? Math.max(
      lastAttempt?.id === item.id ? lastAttempt.count : 0,
      currentCourse.value?.state.items[String(item.id)]?.attempt_count ?? 0,
    ),
  );

  const remaining = $derived(
    Math.max(0, (currentCourse.value?.version.max_quiz_attempts ?? 0) - attemptsUsed),
  );

  // Codex I1: used up with its answers not shown yet: no new answers, only the reveal.
  const usedUp = $derived.by(() => {
    const max = currentCourse.value?.version.max_quiz_attempts;
    return !locked && max !== undefined && attemptsUsed >= max;
  });
  const frozen = $derived(locked || inflight !== null || usedUp);
  let revealing = $state(false);
  let rechecked = false; // once, so it can never loop

  // Resolve the value to display per question: pre-fill from the student's
  // last submitted answers (revealed.student_answer) when we auto-loaded the
  // reveal, or from the stored result (D89); otherwise use the in-progress
  // `answers` map.
  function valueFor(qid: number): Answer | undefined {
    if (stored !== null) return stored.answers[String(qid)];
    const r = revealById?.[qid];
    if (r && autoRevealed && r.student_answer !== null && r.student_answer !== undefined) {
      return r.student_answer;
    }
    return answers[String(qid)];
  }

  // Auto-load reveal when the state shows attempts already exhausted (e.g.,
  // user reopens an item after using all attempts in a previous session).
  $effect(() => {
    const max = currentCourse.value?.version.max_quiz_attempts;
    const st = currentCourse.value?.state.items[String(item.id)];
    if (
      max !== undefined &&
      st !== undefined &&
      st.attempt_count >= max &&
      revealed === null &&
      lastResult === null &&
      inflight === null
    ) {
      autoRevealed = true;
      // Nothing left to submit: drop a restored draft, so it neither keeps
      // the leave-page warning on nor re-enables Submit while the reveal loads.
      clearDraft(key);
      answers = {};
      untrack(() => void revealAnswers());
    }
  });

  // A kept draft may hold placements the board no longer has.
  function fitted(a: Record<string, Answer>): Record<string, Answer> {
    const out = { ...a };
    for (const q of item.questions) {
      if (q.type === 'drag_and_drop' && String(q.id) in out) out[String(q.id)] = knownPlacements(out[String(q.id)], q.board);
    }
    return out;
  }

  // A formula the server refused, shown at its question until it is edited.
  let serverErrors = $state<Record<number, string>>({});

  const allAnswered = $derived.by(() => {
    const a = fitted(answers);
    return item.questions.every((q) => holdsAnswers(a[String(q.id)]));
  });

  // The first maths answer that cannot be read yet, by the browser or the server, numbered as shown.
  const unreadable = $derived.by(() => {
    const n = item.questions.findIndex((q) => {
      const v = answers[String(q.id)];
      return q.id in serverErrors || (q.type === 'text_answer' && typeof v === 'string' && formulaProblem(q, v) !== null);
    });
    return n < 0 ? null : n + 1;
  });

  // VR-B: an untouched form takes up a draft a failed submit put back.
  $effect(() => {
    const d = getDraft(key);
    if (d === undefined || touched) return;
    // Defensive: never while sending or showing a result.
    if (inflight !== null || autoRevealed || lastResult !== null || revealed !== null) return;
    if (Object.values(answers).some(holdsAnswers)) return;
    answers = d;
    touched = true;
  });

  function setAnswer(qid: number, ans: Answer): void {
    touched = true;
    if (qid in serverErrors) delete serverErrors[qid];
    answers[String(qid)] = ans;
    setDraft(key, $state.snapshot(answers));
  }

  // A used-up quiz has no use for a failed send's answers; asked only of the quiz's own course.
  function exhausted(id: number): boolean {
    const max = currentCourse.value?.version.max_quiz_attempts;
    const used = currentCourse.value?.state.items[String(id)]?.attempt_count ?? 0;
    return max !== undefined && used >= max;
  }

  // ITEM_NOT_FOUND in backend/mathion/api/block_state.py.
  const ITEM_NOT_FOUND = 'Item not found';
  // FormulaUnreadable in backend/mathion/api/formula_refusal.py.
  // Only for a maths question on this page; any other goes to the usual toast.
  function formulaRefusal(e: unknown): { id: number; detail: string } | null {
    if (!(e instanceof ApiError) || e.status !== 422 || e.errorCode !== 'formula_unreadable') return null;
    const id = (e.body as { question_id?: unknown } | undefined)?.question_id;
    const q = item.questions.find((x) => x.id === id);
    if (!q || q.type !== 'text_answer' || q.text_kind !== 'math' || typeof e.detail !== 'string') return null;
    return { id: q.id, detail: e.detail };
  }
  const QUIZ_GONE = 'This quiz is no longer in the course. Reload the page.';
  const inCourse = (itemId: number): boolean =>
    currentCourse.value?.blocks.some((b) => b.sequences.some((sq) => sq.items.some((i) => i.id === itemId))) ?? false;

  async function submit(e?: MouseEvent): Promise<void> {
    if (inflight !== null) {
      void inflight;
      return;
    }
    // VR-B: focus lost while sending goes back to Submit, or to the card's button.
    const button = e?.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    const quizEl = button?.closest('article.quiz') ?? null;
    let failed = false;
    let gone = false;
    // VR-B: the draft goes on send and may come back on failure.
    const sent = fitted($state.snapshot(answers));
    const id = item.id;
    const held = takeDraft(key);
    try {
      inflight = source.submit(id, sent, runId, attemptsUsed);
      const res = await inflight;
      markAnswered(key);
      lastResult = res;
      lastAttempt = { id: res.item_id, count: res.attempt_count };
      // VR-B: only for the sender, only into its own course.
      if (sendStillOwned(held)) {
        if (stillIn(place)) recordQuizAttempt(res, sent);
        if (!res.can_retry) clearDraft(key);
      }
    } catch (e: unknown) {
      failed = true;
      // The student is in another run now: these answers go, and the course loads anew.
      if (e instanceof ApiError && e.status === 409 && e.errorCode === 'run_changed') {
        gone = true;
        if (sendStillOwned(held)) void courseMoved(place);
        return;
      }
      // Its block was unpublished: the answers come back as on any failure, and go if the reload shows the quiz gone.
      if (e instanceof ApiError && e.status === 404 && e.detail === ITEM_NOT_FOUND) {
        gone = true;
        if (sendStillOwned(held)) {
          restoreDraft(key, held);
          if (stillIn(place) && currentCourse.value !== null) {
            const mark = answerMark(key);
            void reloadCourse(place?.key, source.load).then((r) => {
              if (!sendStillOwned(held)) return;
              // Gone for good, unless a send was answered since (the reload read old content).
              if (r === 'done' && !inCourse(id) && answerMark(key) === mark) { clearDraft(key); return; }
              // A newer send reports its own outcome.
              if (!isLatestSend(key, held)) return;
              if (r === 'failed') pushToast(QUIZ_GONE, 'error');
              // Back already (its block published again): a failed send like any other.
              else if (r === 'done') pushToast('Submit failed.', 'error');
            });
          }
        }
        return;
      }
      // MAX_ATTEMPTS_DETAIL in backend/mathion/api/quiz.py.
      if (e instanceof ApiError && e.status === 409 && e.detail === 'Max attempts reached') {
        if (sendStillOwned(held)) {
          if (stillIn(place) && currentCourse.value !== null) {
            recordQuizExhausted(id);
            revealFocusIn = quizEl;
          }
          clearDraft(key);
        }
      } else if (!stillIn(place) || !exhausted(id)) restoreDraft(key, held);
      // An answer the server cannot read: shown at its question, not as a toast.
      const refusal = formulaRefusal(e);
      if (refusal) {
        if (sendStillOwned(held)) serverErrors[refusal.id] = refusal.detail;
        return;
      }
      const msg = failureText(e, 'Submit failed.');
      // No toast for another student's send or a 401.
      const signedOut = (e instanceof ApiError && e.status === 401) || isOtherAccount(e);
      if (sendStillOwned(held) && !signedOut) pushToast(msg, 'error');
    } finally {
      inflight = null;
      endSend(held);
      // A used-up quiz swaps Submit for Show correct answers.
      if (gone) { /* focus falls to the page, as on a page whose item is gone */ }
      else if (failed) void tick().then(() => repairFocus(button, quizEl?.querySelector('.submit-row button')));
      // After the card renders.
      else void tick().then(() => repairFocus(quizEl?.querySelector('.result button')));
    }
  }

  function tryAgain(e?: MouseEvent): void {
    retried = true;
    answers = {};
    lastResult = null;
    revealed = null;
    autoRevealed = false;
    // VR-B: focus lost with the button goes to the first answer.
    const quizEl = e?.currentTarget instanceof HTMLElement ? e.currentTarget.closest('article.quiz') : null;
    void tick().then(() => repairFocus(quizEl?.querySelector('input:not(:disabled), textarea:not(:disabled), button.dnd-item:not(:disabled)')));
  }

  async function revealAnswers(e?: MouseEvent): Promise<void> {
    if (revealing) return;
    // VR-B: focus lost goes to the card (from the button or our own 409).
    const quizEl = e?.currentTarget instanceof HTMLElement ? e.currentTarget.closest('article.quiz') : revealFocusIn;
    revealFocusIn = null;
    revealing = true;
    try {
      const res = await source.reveal(item.id);
      // A preview names no run.
      if (res.run_id !== undefined && res.run_id !== runId) { void courseMoved(place); return; }
      revealed = res;
      void tick().then(() => repairFocus(quizEl?.querySelector('.result')));
    } catch (e: unknown) {
      // The server counts fewer attempts: the student may be in another run by now.
      if (e instanceof ApiError && e.status === 403 && !rechecked) {
        rechecked = true;
        await reloadCourse(place?.key, source.load);
      }
      if (!stillIn(place) || isOtherAccount(e)) return;
      pushToast(e instanceof ApiError ? e.displayMessage : 'Could not load answers.', 'error');
    } finally {
      revealing = false;
    }
  }
</script>

{#if item.questions.length === 0}
  <article class="quiz">
    <h2>{item.title}</h2>
    <EmptyState title="This quiz has no questions yet." />
  </article>
{:else}
  <article class="quiz">
    <h2>{item.title}</h2>
    <QuestionList questions={item.questions} {valueFor} onanswer={setAnswer} disabled={frozen} {revealById} {serverErrors} />

    {#if !locked}
      <div class="submit-row">
        {#if usedUp}
          <Button variant="secondary" loading={revealing} aria-disabled={revealing} onclick={revealAnswers}>Show correct answers</Button>
        {:else}
          <Button
            onclick={submit}
            loading={inflight !== null}
            disabled={!allAnswered || unreadable !== null || inflight !== null}
            title={unreadable !== null ? `Fix the formula in question ${unreadable}`
              : !allAnswered ? 'Answer every question first'
              : inflight !== null ? 'Submitting…' : undefined}
          >
            Submit answer
          </Button>
        {/if}
        <!-- The attempts line needs the snapshot's max_quiz_attempts; QuizItem
             is independently mountable (tests), so guard on the snapshot. -->
        {#if currentCourse.value !== null}
          <p class="hint"><span class="mono">{remaining}</span> {remaining === 1 ? 'attempt' : 'attempts'} left</p>
        {/if}
      </div>
    {:else}
      {@const max = currentCourse.value?.version.max_quiz_attempts ?? 0}
      {@const score = lastResult ? { correct: lastResult.score_correct, total: lastResult.score_total, attempt: lastResult.attempt_count, max: lastResult.max_attempts, canRetry: lastResult.can_retry } : revealed ? { correct: revealed.score_correct, total: revealed.score_total, attempt: revealed.attempt_count, max, canRetry: revealed.attempt_count < max } : stored ? { correct: stored.score.correct, total: stored.score.total, attempt: stored.attempt, max: stored.max, canRetry: true } : null}
      {#if score}
        <div class="result" tabindex="-1">
          <p id="{uid}-score"><strong>Score:</strong> <span class="mono">{score.correct} / {score.total}</span><span class="vh">.</span></p>
          <p class="meta" id="{uid}-attempt">Attempt <span class="mono">{score.attempt}</span> of <span class="mono">{score.max}</span></p>
          {#if score.canRetry}
            <Button aria-describedby={resultDesc} onclick={tryAgain}>Try again</Button>
          {:else if lastResult && !revealed}
            <Button variant="secondary" aria-describedby={resultDesc} loading={revealing} aria-disabled={revealing} onclick={revealAnswers}>Show correct answers</Button>
          {/if}
        </div>
      {/if}
    {/if}
  </article>
{/if}

<style>
  /* The article gap is the sole vertical-rhythm owner, so every surviving
     child margin below is zeroed against it — except the separator's 8px,
     which adds to the gap on purpose (D75). */
  .quiz {
    display: flex;
    flex-direction: column;
    gap: 16px; /* ref 2120 */
    align-items: stretch;
    padding: 0;
  }
  /* The text measure. D75: it sits on each direct child, not the article, so
     the separator below can span the whole sheet while every block keeps
     652px; :global so EmptyState's root keeps it too.
     652px = ref 2120's measure ROUNDED DOWN from 652.8px (68ch at the
     reference document's 16px root, in the IBM Plex Sans its :14 font link
     loads; see the derivation on SequencePlayer's .content). Not "exactly the
     reference measure" — 0.8px short of it, which is why this says rounded. The
     article has `padding:0`, so 652px IS the content measure — no box-sizing
     adjustment needed, unlike PageItem. Kept as a px literal on purpose:
     re-expressing it as `68ch` re-introduces the 14px-vs-16px shrink this value
     exists to correct. */
  .quiz > :global(*) { max-width: 652px; }
  .quiz h2 { font-size: 16px; /* ref 2122 */ font-weight: 600; color: var(--text); }
  .submit-row { display: flex; align-items: center; gap: 12px; /* ref 2132 */ }
  .hint { color: var(--muted); font-size: 12.5px; /* ref 2134 */ margin: 0; }
  /* --surface-2, not --surface-3: the card sits on the white player sheet
     (D56), against which --surface-3 is a near-invisible step. flex-start keeps
     the Button children from blockifying under the default stretch. */
  .result {
    background: var(--surface-2);
    border: 1px solid var(--border); /* Constraint 5(b) no-ref — the standard 1px card border */
    border-radius: var(--radius);
    padding: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    align-items: flex-start;
    margin-top: 0;
  }
  .meta { color: var(--muted); font-size: 12.5px; /* Constraint 5(b) no-ref — the 12.5px secondary-text step, as on .hint (ref 2134) */ }
</style>
