<script lang="ts">
  import type { Answer, Marks, QuizItem, QuizSubmitResponse, QuizRevealResponse } from '../../lib/types';
  import { ApiError, failureText } from '../../lib/api';
  import { isOtherAccount, useStudentSource } from '../../lib/studentSource';
  import { recordQuizAttempt, recordQuizResult, courseMoved, currentCourse, currentPlace, reloadCourse, stillIn } from '../../stores/currentCourse.svelte';
  import type { HeldDraft } from '../../stores/quizDrafts.svelte';
  import { draftKey, getDraft, getRetry, rebaseDraft, isParked, unpark, park, ownerNow, isFinishing, beginFinish, endFinish, dropDraft, setDraft, clearDraft, takeDraft, restoreDraft, endSend, sendStillOwned, holdsAnswers, isLatestSend, isNewestSend, holdsFinish, markAnswered, answerMark } from '../../stores/quizDrafts.svelte';
  import { isAnswerMap, sameAnswer, sameAnswers, shownMarks } from '../../lib/quiz/sameAnswer';
  import { pushToast } from '../../stores/toasts.svelte';
  import { onMount, tick, untrack } from 'svelte';
  import { repairFocus } from '../../lib/askInPlace.svelte';
  import QuestionList from './quiz/QuestionList.svelte';
  import { formulaProblem } from '../../lib/formula/problem';
  import { knownPlacements } from '../../lib/dnd/board';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';

  let { item }: { item: QuizItem } = $props();
  const source = useStudentSource();
  const uid = $props.id();
  // The result card's button is described by the score and the attempt.
  const resultDesc = `${uid}-score ${uid}-attempt`;
  const SAME = 'Change at least one answer first.';

  // The course and run this quiz was opened in; a submit names this run.
  // ItemRouter builds the quiz anew for another item or run, so both stay as they are.
  const place = currentPlace();
  const runId = place?.runId ?? null;
  // svelte-ignore state_referenced_locally
  const key = draftKey(runId, item.id);

  // An attempt the quiz can show: its count, the limit, the answers sent, score and marks.
  // `regrade`: the same answers may be sent again, since they would now earn another grade.
  type Result = { attempt: number; max: number; answers: Record<string, Answer>; score: { correct: number; total: number } | null; marks: Marks | null; regrade: boolean };
  // This quiz's own last reply, with the answers it sent (keyed by the reply's item).
  let mine = $state<(Result & { id: number }) | null>(null);

  // The newest attempt known: the store's or this quiz's own reply, whichever counts more.
  function newestNow(): Result | null {
    const max = currentCourse.value?.version.max_quiz_attempts;
    const st = currentCourse.value?.state.items[String(item.id)];
    const stored = max !== undefined && st !== undefined && st.attempt_count > 0
      ? { attempt: st.attempt_count, max, answers: isAnswerMap(st.last_answers) ? st.last_answers : {}, score: st.last_score, marks: st.last_marks ?? null, regrade: st.grade_changed === true }
      : null;
    const own = mine?.id === item.id ? mine : null;
    if (own === null || (stored !== null && stored.attempt >= own.attempt)) return stored;
    return own;
  }
  const newest = $derived(newestNow());

  // Whether an answer differs from the newest attempt's (an unanswered one never does).
  function differs(qid: string, a: Record<string, Answer>, n: Result | null): boolean {
    const saved = n?.answers[qid];
    return saved === undefined ? holdsAnswers(a[qid]) : !sameAnswer(a[qid], saved);
  }

  // Saved answers that still fit the quiz: its questions, options and zones; `keepEmpty` keeps an emptied choice.
  function fitToQuiz(a: Record<string, Answer>, keepEmpty = false): Record<string, Answer> {
    const out: Record<string, Answer> = {};
    for (const q of item.questions) {
      const id = String(q.id);
      const v = $state.snapshot(a[id]);
      if (v === undefined) continue;
      if (q.type === 'drag_and_drop') {
        if (isAnswerMap(v)) out[id] = knownPlacements(v, q.board);
      } else if (q.type === 'numeric_answer' || q.type === 'text_answer') {
        if (typeof v === 'string') out[id] = v;
      } else if (Array.isArray(v)) {
        let kept = [...new Set(v)].filter((x) => q.options.some((o) => o.id === x));
        // A single choice with two picks cannot be shown: unanswered.
        if (q.type === 'single_choice' && kept.length > 1) kept = [];
        if (kept.length > 0 || keepEmpty) out[id] = kept;
      }
    }
    return out;
  }

  // A draft's edits that are still edits: questions of this quiz whose answer differs from the newest.
  function draftEdits(d: Record<string, Answer>, listed: string[] | undefined, n: Result | null): string[] {
    const ids = item.questions.map((q) => String(q.id));
    return (listed ?? ids).filter((q) => ids.includes(q) && differs(q, d, n));
  }

  // D83: start from the draft kept while the student was elsewhere. A parked draft waits for Try again
  // or its refusal's reload; any draft waits for a finish on its way.
  const startParked = isParked(key) || isFinishing(key);
  const startRaw = startParked ? undefined : getDraft(key);
  const startRetry = startParked ? undefined : getRetry(key);
  const startDraft = startRaw === undefined ? undefined : untrack(() => fitToQuiz(startRaw, true));
  const startEdits = startDraft === undefined ? [] : untrack(() => draftEdits(startDraft, startRetry?.edited, newestNow()));
  // A draft with no edits left is not taken (the recovery effect clears it).
  let answers = $state<Record<string, Answer>>(startEdits.length > 0 ? startDraft! : {});
  // The questions the student changed from the newest attempt, and the attempt the form started from.
  let edited = $state<string[]>(startEdits);
  let base = $state(startRetry?.base ?? untrack(() => newestNow()?.attempt ?? 0));
  let inflight = $state<Promise<QuizSubmitResponse> | null>(null);
  let lastResult = $state<QuizSubmitResponse | null>(null);
  let revealed = $state<QuizRevealResponse | null>(null);
  let autoRevealed = $state(false); // tracks "exhausted on mount" branch so we hide retry UI
  // D89: a quiz opened after a submit with attempts left shows that result, until Try again.
  let retried = $state(false);
  // VR-B: set by this quiz's refusals and Finish; the reveal they lead to then focuses the card.
  let revealFocusIn: Element | null = null;
  // VR-B: true once this form holds the student's own answers; the stored card never locks it.
  let touched = $state(startEdits.length > 0);
  // The draft taken on mount is stored back fitted, with only the edits that are left.
  onMount(() => {
    if (startEdits.length > 0) saveDraft();
  });
  const showResult = $derived(revealed === null && !retried && !touched && newest !== null && newest.score !== null);
  // A preview check of this quiz still running (Live preview only).
  const busyNow = $derived(source.busy(item.id));

  const revealById = $derived(
    revealed === null
      ? null
      : Object.fromEntries(revealed.questions.map((r) => [r.id, r])),
  );

  const locked = $derived(showResult || revealed !== null);

  const attemptsUsed = $derived(
    lastResult?.attempt_count
    ?? revealed?.attempt_count
    ?? Math.max(
      mine?.id === item.id ? mine.attempt : 0,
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
  // A parked draft with no result yet: its refusal is still reloading.
  const waiting = $derived(newest === null && isParked(key));
  const frozen = $derived(locked || inflight !== null || usedUp || waiting);
  let revealing = $state(false);
  let rechecked = false; // once, so it can never loop

  // The answer shown: the result's, the reveal's, else the form's (D89).
  function valueFor(qid: number): Answer | undefined {
    if (showResult && newest !== null) return newest.answers[String(qid)];
    const r = revealById?.[qid];
    // The reveal holds the newest attempt's answers, whoever sent it.
    if (r && r.student_answer !== null && r.student_answer !== undefined) {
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
      // Nothing left to submit: the draft goes, and the saved result shows while the reveal loads.
      clearDraft(key);
      answers = {};
      edited = [];
      retried = false;
      touched = false;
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

  // Every answer the same as the newest attempt: nothing new to send.
  const same = $derived(newest !== null && !newest.regrade && allAnswered && sameAnswers(fitted($state.snapshot(answers)), newest.answers));

  // The marks shown: the reveal's, the result's, or during a retry those of unchanged answers.
  const shown = $derived(
    revealed !== null ? (revealed.marks ?? null)
    : showResult ? (newest?.marks ?? null)
    : newest !== null ? shownMarks(newest.marks, newest.answers, answers) : null,
  );

  // VR-B: a form with no edits takes up a draft a failed submit put back; a parked one waits for Try again.
  $effect(() => {
    const d = getDraft(key);
    if (d === undefined) return;
    // A parked draft waits for Try again: a retry with no edits gives way to the result.
    if (isParked(key)) {
      if (newest !== null && (retried || touched) && edited.length === 0 && inflight === null) {
        untrack(() => { retried = false; touched = false; answers = {}; });
      }
      return;
    }
    // A finish on its way decides first.
    if (finishing) return;
    if (edited.length > 0) return;
    // Defensive: never while sending or showing a result.
    if (inflight !== null || autoRevealed || lastResult !== null || revealed !== null) return;
    untrack(() => {
      const r = getRetry(key);
      const fit = fitToQuiz(d, true);
      const edits = draftEdits(fit, r?.edited, newest);
      // Nothing new in it: drop it rather than take it.
      if (edits.length === 0) {
        clearDraft(key);
        return;
      }
      answers = fit;
      edited = edits;
      base = r?.base ?? newest?.attempt ?? 0;
      touched = true;
      askFinish = null;
      // Only after a finish was asked here: on a page load focus stays where the page put it.
      if (finishFrom !== null) void tick().then(() => repairFocus(finishFrom?.querySelector(FIRST_ANSWER)));
      saveDraft();
    });
  });

  // A newer attempt landed during a retry: unedited questions take its answers.
  $effect(() => {
    const n = newest;
    if (n === null || n.attempt <= base || n.attempt >= n.max) return;
    if (!(retried || touched) || inflight !== null) return;
    untrack(() => {
      const keep = new Set(edited);
      const from = fitToQuiz(n.answers);
      const next: Record<string, Answer> = {};
      for (const q of item.questions) {
        const id = String(q.id);
        const v = keep.has(id) ? $state.snapshot(answers[id]) : from[id];
        if (v !== undefined) next[id] = v;
      }
      answers = next;
      edited = [...keep].filter((q) => differs(q, next, n));
      base = n.attempt;
      saveDraft();
    });
  });

  // The draft holds the form while it has edits; none means nothing to keep.
  function saveDraft(): void {
    if (edited.length === 0) clearDraft(key);
    else setDraft(key, $state.snapshot(answers), { base, edited: [...edited] });
  }

  function setAnswer(qid: number, ans: Answer): void {
    touched = true;
    if (qid in serverErrors) delete serverErrors[qid];
    const id = String(qid);
    answers[id] = ans;
    const set = new Set(edited);
    if (differs(id, answers, newest)) set.add(id);
    else set.delete(id);
    edited = [...set];
    saveDraft();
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

  // Signed out, someone else may sign in here next: their drafts are not ours to drop; the course load after sign-in drops a used-up one.
  const signedInAs = (o: Pick<HeldDraft, 'userId'>): boolean => o.userId !== null && ownerNow().userId === o.userId;

  // MAX_ATTEMPTS_DETAIL, QuizChanged and SAME_ANSWERS_DETAIL in backend/mathion/api/quiz.py.
  function refusalOf(e: unknown): 'max' | 'changed' | null {
    if (!(e instanceof ApiError) || e.status !== 409) return null;
    if (e.detail === 'Max attempts reached') return 'max';
    return e.errorCode === 'quiz_changed' || e.detail === SAME ? 'changed' : null;
  }

  // A refused submit or finish: load the newest result and show it. `send`: the refused submit, whose draft was parked.
  async function afterRefusal(
    e: ApiError, kind: 'max' | 'changed', owner: Pick<HeldDraft, 'userId' | 'signOuts'>,
    send: HeldDraft | null, quizEl: Element | null,
  ): Promise<void> {
    // A newer send (or a finish) reports; a draft this one put back still follows the newest result.
    if (send !== null && kind === 'changed' && !isNewestSend(key, send)) {
      const n = stillIn(place) ? newestNow() : null;
      if (n !== null && isParked(key)) rebaseDraft(key, n.attempt, n.answers);
      return;
    }
    const r = stillIn(place) && currentCourse.value !== null ? await reloadCourse(place?.key, source.load) : 'skipped';
    if (!sendStillOwned(owner)) return;
    const n = r === 'done' ? newestNow() : null;
    const usedUp = n !== null && n.attempt >= n.max;
    // Sent again while reloading: that send reports.
    if (send !== null && kind === 'changed' && !isNewestSend(key, send)) return;
    if (r === 'done') {
      if (usedUp) {
        dropDraft(key);
        if (quizEl !== null) revealFocusIn = quizEl;
      } else if (kind === 'changed' && getDraft(key) !== undefined && (send === null || isParked(key))) {
        // A refused submit's parked draft, or any draft a refused finish finds: it waits behind the result.
        const d = fitToQuiz(getDraft(key) ?? {}, true);
        const edits = n === null ? [] : draftEdits(d, getRetry(key)?.edited, n);
        if (n === null) unpark(key);
        else if (edits.length === 0) clearDraft(key);
        else {
          setDraft(key, d, { base: n.attempt, edited: edits });
          park(key);
        }
      }
      lastResult = null;
      retried = false;
      touched = false;
      edited = [];
      answers = {};
    } else if (send !== null && kind === 'changed') unpark(key);
    // Signed out meanwhile: the sign-in page shows no quiz toast.
    if (ownerNow().userId === null) return;
    pushToast(kind === 'changed' && e.errorCode === 'quiz_changed' && r !== 'done' ? CHANGED_SHORT : failureText(e, 'Submit failed.'), 'error');
  }
  const CHANGED_SHORT = 'This quiz has a newer result than this page showed.';

  async function submit(e?: MouseEvent): Promise<void> {
    if (inflight !== null) {
      void inflight;
      return;
    }
    askBack = false;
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
      inflight = source.submit(id, sent, runId, newest?.attempt ?? 0);
      const res = await inflight;
      markAnswered(key);
      mine = {
        id: res.item_id, attempt: res.attempt_count, max: res.max_attempts, answers: sent,
        score: { correct: res.score_correct, total: res.score_total }, marks: res.marks, regrade: false,
      };
      // A late reply describes its own item only.
      if (res.item_id === item.id) {
        lastResult = res;
        retried = false;
        touched = false;
        edited = [];
        base = res.attempt_count;
      }
      // VR-B: only for the sender, only into its own course.
      if (sendStillOwned(held)) {
        if (stillIn(place)) recordQuizAttempt(res, sent);
        // Used up: nothing of this quiz is kept, whichever course is open; only while the sender is signed in.
        if (res.attempt_count >= res.max_attempts && signedInAs(held)) dropDraft(key);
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
      const kind = refusalOf(e);
      if (kind !== null) {
        if (!sendStillOwned(held)) return;
        if (kind === 'max') {
          if (signedInAs(held)) dropDraft(key);
          // Only a reload in this course brings the reveal that takes the focus.
          if (stillIn(place) && currentCourse.value !== null) revealFocusIn = quizEl;
        } else restoreDraft(key, held, { parked: true });
        await afterRefusal(e as ApiError, kind, held, held, quizEl);
        return;
      }
      if (!stillIn(place) || !exhausted(id)) {
        restoreDraft(key, held);
        // An attempt that landed while this one was out moves the draft onto it.
        const n = stillIn(place) ? newestNow() : null;
        if (n !== null && sendStillOwned(held)) rebaseDraft(key, n.attempt, n.answers);
      }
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
      else if (failed) void tick().then(() => repairFocus(button, quizEl?.querySelector('.submit-row button, .result button')));
      // After the card renders.
      else void tick().then(() => repairFocus(quizEl?.querySelector('.result button')));
    }
  }

  function tryAgain(e?: MouseEvent): void {
    const n = newest;
    const next = n === null ? {} : fitToQuiz(n.answers);
    let mineEdits: string[] = [];
    const parked = isParked(key);
    // A parked draft's edits that still fit go over the newest answers.
    if (parked) {
      const d = fitToQuiz(getDraft(key) ?? {}, true);
      mineEdits = draftEdits(d, getRetry(key)?.edited, n);
      for (const q of mineEdits) {
        if (d[q] === undefined) delete next[q];
        else next[q] = d[q];
      }
      unpark(key);
    }
    answers = next;
    edited = mineEdits;
    base = n?.attempt ?? 0;
    askBack = false;
    if (parked) saveDraft();
    retried = true;
    askFinish = null;
    lastResult = null;
    revealed = null;
    autoRevealed = false;
    // VR-B: focus lost with the button goes to the first answer.
    const quizEl = e?.currentTarget instanceof HTMLElement ? e.currentTarget.closest('article.quiz') : null;
    void tick().then(() => repairFocus(quizEl?.querySelector(FIRST_ANSWER)));
  }
  const FIRST_ANSWER = 'input:not(:disabled), textarea:not(:disabled), button.dnd-item:not(:disabled), button.dnd-chip:not(:disabled)';

  // Back to my result: drops the retry, after a confirm when it has edits.
  const canGoBack = $derived(
    !locked && !usedUp && newest !== null && newest.score !== null && newest.attempt < newest.max,
  );
  let askBack = $state(false);
  let backFrom: Element | null = null;
  function goBack(e: MouseEvent): void {
    backFrom = e.currentTarget instanceof HTMLElement ? e.currentTarget.closest('article.quiz') : null;
    if (edited.length > 0) askBack = true;
    else dropRetry();
  }
  function dropRetry(): void {
    // A send on its way owns the draft until it settles.
    if (inflight !== null) return;
    askBack = false;
    clearDraft(key);
    serverErrors = {};
    answers = {};
    edited = [];
    retried = false;
    touched = false;
    void tick().then(() => repairFocus(backFrom?.querySelector('.result button')));
  }
  function keepRetry(): void {
    askBack = false;
    void tick().then(() => repairFocus(backFrom?.querySelector('.submit-row button.text-action')));
  }

  // Finish quiz: a confirm for the attempt shown; it closes if a newer attempt lands.
  let askFinish = $state<number | null>(null);
  const finishing = $derived(isFinishing(key));
  let finishFrom: Element | null = null;
  $effect(() => {
    if (askFinish !== null && newest?.attempt !== askFinish && !finishing) {
      askFinish = null;
      // Used up: the card, since the reveal replaces its button.
      const usedUpNow = newest !== null && newest.attempt >= newest.max;
      void tick().then(() => repairFocus(finishFrom?.querySelector(usedUpNow ? '.result' : '.result button')));
    }
  });
  function askToFinish(e: MouseEvent): void {
    finishFrom = e.currentTarget instanceof HTMLElement ? e.currentTarget.closest('article.quiz') : null;
    askFinish = newest?.attempt ?? null;
  }
  function keepGoing(): void {
    askFinish = null;
    void tick().then(() => repairFocus(finishFrom?.querySelector('.result-actions button:last-child')));
  }
  async function finishQuiz(): Promise<void> {
    const attempt = askFinish;
    const token = attempt === null ? null : beginFinish(key);
    if (attempt === null || token === null) return;
    const owner = ownerNow();
    const quizEl = finishFrom;
    let failed = false;
    // Set before sending: Live preview writes the result before it answers, and the auto-reveal reads it then.
    revealFocusIn = quizEl;
    try {
      const r = await source.finish(item.id, attempt, runId);
      if (!sendStillOwned(owner) || !holdsFinish(key, token)) return;
      dropDraft(key);
      if (!stillIn(place)) return;
      // The auto-reveal loads the answers, in whichever mount shows the quiz.
      lastResult = null;
      recordQuizResult(r);
    } catch (e: unknown) {
      failed = true;
      if (!sendStillOwned(owner) || !holdsFinish(key, token)) return;
      if (e instanceof ApiError && e.status === 409 && e.errorCode === 'run_changed') { void courseMoved(place); return; }
      const kind = refusalOf(e);
      if (kind === 'max') dropDraft(key);
      if (kind !== null) { await afterRefusal(e as ApiError, kind, owner, null, quizEl); return; }
      const signedOut = (e instanceof ApiError && e.status === 401) || isOtherAccount(e);
      if (!signedOut && ownerNow().userId !== null) pushToast(failureText(e, 'Could not finish the quiz.'), 'error');
    } finally {
      endFinish(key, token);
      askFinish = null;
      if (failed) {
        // A reveal the refusal started has taken it already.
        revealFocusIn = null;
        void tick().then(() => repairFocus(quizEl?.querySelector('.result button')));
      }
    }
  }

  // The hint under the result: a corrected key, or what to change when an answer was marked wrong.
  const keptText = $derived(
    newest?.regrade
      ? 'The answer key was corrected after this attempt. You can send the same answers again to have them checked.'
      : Object.values(shown ?? {}).some((m) => m === 'incorrect' || m === 'partial')
      ? 'Your answers are kept. Change the ones marked incorrect or partly correct.'
      : 'Your answers are kept.',
  );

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
      void tick().then(() => repairFocus(quizEl?.querySelector('.result button')));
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
    <QuestionList questions={item.questions} {valueFor} onanswer={setAnswer} disabled={frozen} {revealById} {serverErrors} marks={shown} />

    {#if !locked}
      <div class="submit-row">
        {#if usedUp}
          <Button variant="secondary" loading={revealing} aria-disabled={revealing} onclick={revealAnswers}>Show correct answers</Button>
        {:else}
          <Button
            onclick={submit}
            loading={inflight !== null}
            disabled={!allAnswered || unreadable !== null || same || inflight !== null || busyNow || finishing}
            title={unreadable !== null ? `Fix the formula in question ${unreadable}`
              : !allAnswered ? 'Answer every question first'
              : same ? SAME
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
        {#if canGoBack}
          {#if askBack}
            <InlineConfirm takeFocus row warning="Drop your changes?" confirmLabel="Drop"
              onConfirm={dropRetry} onCancel={keepRetry} />
          {:else}
            <Button variant="ghost" disabled={inflight !== null} onclick={goBack}>Back to my result</Button>
          {/if}
        {/if}
      </div>
      {#if same && !usedUp}
        <p class="hint">{SAME}</p>
      {/if}
    {:else}
      {@const max = currentCourse.value?.version.max_quiz_attempts ?? 0}
      {@const score = revealed ? { correct: revealed.score_correct, total: revealed.score_total, attempt: revealed.attempt_count, max, canRetry: revealed.attempt_count < max } : newest?.score ? { correct: newest.score.correct, total: newest.score.total, attempt: newest.attempt, max: newest.max, canRetry: newest.attempt < newest.max } : null}
      {#if score}
        <div class="result" tabindex="-1">
          <p id="{uid}-score"><strong>Score:</strong> <span class="mono">{score.correct} / {score.total}</span><span class="vh">.</span></p>
          <p class="meta" id="{uid}-attempt">Attempt <span class="mono">{score.attempt}</span> of <span class="mono">{score.max}</span></p>
          {#if score.canRetry}
            <div class="result-actions">
              <Button aria-describedby="{resultDesc} {uid}-kept" disabled={finishing} onclick={tryAgain}>Try again</Button>
              {#if askFinish !== null}
                <InlineConfirm takeFocus row warning="Finish the quiz? You won't be able to try again." confirmLabel="Finish quiz"
                  busy={finishing} onConfirm={finishQuiz} onCancel={keepGoing} />
              {:else}
                <Button variant="secondary" disabled={busyNow || finishing} onclick={askToFinish}>Finish quiz</Button>
              {/if}
            </div>
            <p class="meta" id="{uid}-kept">{keptText}</p>
          {:else if !revealed}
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
  /* Wraps at 400px once Back to my result or its confirm joins the row. */
  .submit-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; /* ref 2132 */ }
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
  .result-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  .meta { color: var(--muted); font-size: 12.5px; /* Constraint 5(b) no-ref — the 12.5px secondary-text step, as on .hint (ref 2134) */ }
</style>
