<script lang="ts">
  // Level 3: a text answer's key (formula answers spec §Data). The correct answer with its preview, the kind
  // while the block is unpublished, and a maths formula's variables, samples, tolerance and case; one PATCH.
  import { getContext, tick, untrack } from 'svelte';
  import Modal, { isTopModal } from '../../ui/Modal.svelte';
  import Button from '../../ui/Button.svelte';
  import AskSlot from '../../ui/AskSlot.svelte';
  import FormulaPreview from '../../formula/FormulaPreview.svelte';
  import ChemHelp from '../../formula/ChemHelp.svelte';
  import { keyAsk } from './KeyQuestion.svelte';
  import {
    DISCARD_ASK, firstUsable, focusAfter, keepFocusThroughSave, modalClose, modalPanel, useModalAsk, withdraw, type Ask,
  } from '../../../lib/askInPlace.svelte';
  import { FORBIDDEN_TITLE, whenFree, type EditHandle } from '../../../lib/quizEdits.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../lib/quizContext';
  import { answerHint, typeLabel } from '../../../lib/quizFormat';
  import { namesIn, parseFormula } from '../../../lib/formula/calc';
  import { previewMessage } from '../../../lib/formula/mathml';
  import { isBlank, trimFormula } from '../../../lib/formula/problem';
  import {
    DEFAULT_SAMPLES, DEFAULT_TOLERANCE, optionalConstants, rowsFrom, settingsBody, syncRows, type VarRow,
  } from '../../../lib/formula/settings';
  import { pushToast } from '../../../stores/toasts.svelte';
  import type { AuthoringQuestion, QuestionUpdateBody, TextKind } from '../../../lib/quizAuthoring';
  import { updateQuestion } from '../../../lib/checkedWrites';

  let { q, n, onClose }: { q: AuthoringQuestion; n: number; onClose: (refocus: boolean) => void } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const uid = $props.id();
  const labelId = `${uid}-title`;
  const errId = `${uid}-err`;
  const previewId = `${uid}-preview`;
  const helpId = `${uid}-chem-help`;
  const qid = untrack(() => q.id);
  const stored = untrack(() => ({ kind: q.text_kind, answer: q.correct_text ?? '', formula: q.formula }));
  // The kind choice shows when the block was unpublished at open; it is sent only while it still is.
  const kindChoice = untrack(() => ctx.canStruct);

  let kind = $state<TextKind>(stored.kind);
  let answer = $state(stored.answer);
  let caseSensitive = $state(stored.formula?.case_sensitive ?? false);
  let samples = $state(String(stored.formula?.samples ?? DEFAULT_SAMPLES));
  let tolerance = $state(stored.formula?.tolerance ?? DEFAULT_TOLERANCE);
  let rows = $state<VarRow[]>(stored.kind === 'math' ? sync(rowsFrom(stored.formula), stored.answer, stored.formula?.case_sensitive ?? false) : []);
  const initial = untrack(() => snapshot());
  let saving = $state(false);
  let error = $state<string | null>(null);
  let mounted = true;
  const alive = () => mounted && ctx.live();

  function sync(r: VarRow[], text: string, cs: boolean): VarRow[] {
    const used = namesIn(text, cs);
    return used === null ? r : syncRows(r, used, cs);
  }
  function snapshot() {
    return JSON.stringify([kind, answer, kind === 'math' ? [rows.map((r) => [r.name, r.low, r.high]), samples, tolerance, caseSensitive] : null]);
  }

  const fold = (s: string) => (caseSensitive ? s.trim() : s.trim().toLowerCase());
  const names = $derived(rows.map((r) => r.name.trim()));
  const used = $derived(kind === 'math' ? (namesIn(answer, caseSensitive) ?? []) : []);
  const constants = $derived(kind === 'math' ? optionalConstants(answer, caseSensitive) : []);
  const problem = $derived(kind === 'math' && !isBlank(answer) ? previewMessage(answer, parseFormula(answer, names, caseSensitive)) : null);
  const hint = $derived(answerHint(kind, kind === 'math' ? { variables: [], samples: Number(samples) || DEFAULT_SAMPLES, tolerance: tolerance.trim() || DEFAULT_TOLERANCE, case_sensitive: caseSensitive } : null));

  const handle: EditHandle = {
    id: `qanswer-${qid}`,
    get dirty() { return snapshot() !== initial; },
    get saving() { return saving; },
    get waiting() { return saving && footAsk.open && !footAsk.busy; },
    close: (refocus) => onClose(refocus),
  };
  $effect(() => {
    untrack(() => ctx.edits.open(handle));
    return () => { mounted = false; ctx.edits.release(handle); };
  });

  const { own: footAsk, page, here } = useModalAsk(labelId);
  const asking = $derived(footAsk.open || here());
  let cancelEl = $state<HTMLButtonElement>();
  let saveEl = $state<HTMLButtonElement>();
  const answerEl = () => modalPanel(labelId)?.querySelector<HTMLInputElement>('input[name="answer"]');

  function setAnswer(v: string) {
    answer = v;
    error = null;
    if (kind === 'math') rows = sync(rows, v, caseSensitive);
  }
  function setKind(k: TextKind) {
    kind = k;
    error = null;
    if (k === 'math') rows = sync(rows, answer, caseSensitive);
  }
  function setCase(v: boolean) {
    caseSensitive = v;
    rows = sync(rows, answer, v);
  }
  function editRow(i: number, part: 'name' | 'low' | 'high', v: string) {
    rows[i] = { ...rows[i]!, [part]: v, touched: true };
    error = null;
  }
  function toggleConstant(c: string, on: boolean) {
    rows = on ? [...rows, { name: c, low: '1', high: '10', auto: false, touched: true }] : rows.filter((r) => fold(r.name) !== c);
  }
  function addRow() {
    rows = [...rows, { name: '', low: '1', high: '10', auto: false, touched: true }];
  }
  const rowLabel = (r: VarRow, i: number) => r.name.trim() || `variable ${i + 1}`;

  async function requestClose(from: 'x' | 'cancel') {
    if (saving) return;
    if (footAsk.open) { footAsk.focusCancel(); return; }
    if (here()) { page!.ask.focusCancel(); return; }
    if (!handle.dirty) { onClose(true); return; }
    const a = await footAsk.ask(DISCARD_ASK);
    if (a === 'confirm') {
      footAsk.settle();
      if (mounted) onClose(true);
      return;
    }
    if (a === 'cancel') void focusAfter(() => (from === 'cancel' ? cancelEl : modalClose(labelId)));
  }

  function body(): QuestionUpdateBody | string {
    const text = kind === 'math' ? trimFormula(answer) : answer.trim();
    if (text === '') return 'Enter the answer';
    if (kind !== stored.kind && !ctx.canStruct) return 'The block is published now, so the kind of answer cannot change.';
    const b: QuestionUpdateBody = { correct_text: text };
    if (ctx.canStruct) b.text_kind = kind;
    if (kind === 'math') {
      const s = settingsBody(rows, samples, tolerance, caseSensitive);
      if (!s.ok) return s.message;
      b.formula = s.formula;
    } else if (stored.kind === 'math') b.formula = null;
    return b;
  }

  // The message may sit below the fold of the dialog body.
  async function showError(m: string) {
    error = m;
    await tick();
    reveal();
  }
  const reveal = () => modalPanel(labelId)?.querySelector('.fa-err')?.scrollIntoView?.({ block: 'nearest' });

  async function save() {
    if (saving || asking || !ctx.canText) return;
    const b = body();
    if (typeof b === 'string') { void showError(b); return; }
    if (!handle.dirty) { onClose(true); return; }
    error = null;
    const back = () => firstUsable(answerEl(), saveEl, cancelEl, modalClose(labelId));
    // A published block's key change asks first.
    let kq: Ask | undefined;
    if (ctx.published) {
      kq = keyAsk();
      const ans = await ctx.counted(footAsk.ask(kq));
      if (ans === 'cancel') { void focusAfter(back); return; }
      if (ans !== 'confirm') return;
      if (!alive() || saving || !ctx.canText) { withdraw(footAsk, kq, back); return; }
    }
    void keepFocusThroughSave(modalPanel(labelId), () => firstUsable(answerEl(), saveEl));
    saving = true;
    try {
      const r = await ctx.checked({
        ask: footAsk, own: kq, settle: false, back, still: () => mounted,
        send: async (base) => {
          // A resend waits for a write of this question started meanwhile.
          await whenFree(() => ctx.busyQuestions.has(qid), () => mounted);
          ctx.busyQuestions.add(qid);
          try {
            return await ctx.edits.track(updateQuestion(qid, b, base));
          } finally {
            ctx.busyQuestions.delete(qid);
          }
        },
      });
      if (r.kind !== 'done') { saving = false; if (mounted) void focusAfter(back); return; }
      if (r.asked && footAsk.current === r.asked) footAsk.settle();
      saving = false;
      const echo = r.value;
      ctx.patch(qid, { correct_text: echo.correct_text, text_kind: echo.text_kind, formula: echo.formula });
      if (!alive()) return;
      ctx.say('Saved');
      onClose(true);
    } catch (e) {
      const m = ctx.failed(e, qid);
      saving = false;
      if (!alive()) { pushToast(m, 'error'); return; }
      error = m;
      void focusAfter(back).then(reveal);
    } finally {
      if (kq && footAsk.current === kq) footAsk.settle();
    }
  }

  // R10: a lost right to save moves focus from Save to the answer first.
  $effect.pre(() => {
    if (ctx.canText) return;
    if (document.activeElement === saveEl) firstUsable(answerEl(), cancelEl, modalPanel(labelId))?.focus();
  });

  // ⌘S means this modal's Save — only for events from this panel.
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (!(e.target instanceof Element)) return;
    const loose = (e.target === document.body || e.target === document.documentElement) && isTopModal(modalPanel(labelId));
    if (!loose && e.target.closest('section.modal-panel')?.getAttribute('aria-labelledby') !== labelId) return;
    e.preventDefault();
    if (!asking) void save();
  }

  const KINDS: [TextKind, string][] = [['plain', 'Plain text'], ['math', 'Maths formula'], ['chem', 'Chemical formula']];
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet head()}
  <h2 id={labelId} class="fa-title">Answer to question {n}</h2>
  <span class="fa-sub">{typeLabel({ type: 'text_answer', text_kind: kind })}</span>
{/snippet}

{#snippet foot()}
  <span class="fa-gap"></span>
  {#if footAsk.open}
    <AskSlot ask={footAsk} />
  {:else if here()}
    <AskSlot ask={page!.ask} />
  {:else}
    <Button variant="ghost" disabled={saving} bind:element={cancelEl} onclick={() => void requestClose('cancel')}>Cancel</Button>
    <Button variant="primary" loading={saving} disabled={!ctx.canText} bind:element={saveEl}
            title={!ctx.canText ? FORBIDDEN_TITLE : undefined} onclick={() => void save()}>Save</Button>
  {/if}
{/snippet}

<Modal
  labelledby={labelId}
  width={640}
  onRequestClose={() => void requestClose('x')}
  bodyInert={asking}
  closeDisabled={saving}
  autofocusSelector={'input[name="answer"], header.modal-head button[aria-label="Close"]'}
  header={head}
  footer={foot}
>
  {#if kindChoice}
    <fieldset class="fa-kinds" disabled={saving}>
      <legend class="fa-label">Kind of answer</legend>
      {#each KINDS as [value, label] (value)}
        <label class="fa-check"><input type="radio" name={`${uid}-kind`} {value} checked={kind === value} onchange={() => setKind(value)} /> {label}</label>
      {/each}
    </fieldset>
  {/if}
  <label class="fa-field">
    <span class="fa-label">Correct answer</span>
    {#if kind === 'plain'}
      <input class="fa-input fa-answer" name="answer" type="text" aria-label="Correct answer" maxlength="500" readonly={saving}
             value={answer} oninput={(e) => setAnswer(e.currentTarget.value)} />
    {:else}
      <input class="fa-input fa-answer mono" name="answer" type="text" aria-label="Correct answer" maxlength="500" readonly={saving}
             autocapitalize="off" autocorrect="off" spellcheck="false"
             aria-invalid={problem !== null || undefined} aria-describedby={[kind === 'chem' ? helpId : null, problem !== null ? previewId : null].filter(Boolean).join(' ') || undefined}
             value={answer} oninput={(e) => setAnswer(e.currentTarget.value)} />
    {/if}
  </label>
  {#if kind !== 'plain'}
    <FormulaPreview text={answer} {kind} {names} {caseSensitive} errorId={previewId} />
  {/if}
  <p class="fa-hint">{hint}</p>
  {#if kind === 'chem'}<ChemHelp id={helpId} />{/if}

  {#if kind === 'math'}
    <fieldset class="fa-vars" disabled={saving}>
      <legend class="fa-label">Variables</legend>
      {#each rows as r, i (i)}
        {@const repeated = rows.slice(0, i).some((o) => fold(o.name) === fold(r.name))}
        {@const kept = !repeated && (used.some((u) => fold(u) === fold(r.name)) || constants.includes(fold(r.name)))}
        <div class="fa-row">
          <!-- A used name keeps its row; a constant's row goes with its checkbox; a repeat can go. -->
          {#if r.auto}
            <span class="fa-name mono">{r.name}</span>
          {:else}
            <input class="fa-input fa-name-in mono" type="text" aria-label="Name of {rowLabel(r, i)}" maxlength="500"
                   autocapitalize="off" autocorrect="off" spellcheck="false"
                   value={r.name} oninput={(e) => editRow(i, 'name', e.currentTarget.value)} />
          {/if}
          <input class="fa-input fa-num mono" type="text" aria-label="Low value of {rowLabel(r, i)}"
                 value={r.low} oninput={(e) => editRow(i, 'low', e.currentTarget.value)} />
          <span class="fa-to" aria-hidden="true">to</span>
          <input class="fa-input fa-num mono" type="text" aria-label="High value of {rowLabel(r, i)}"
                 value={r.high} oninput={(e) => editRow(i, 'high', e.currentTarget.value)} />
          {#if !kept}
            <button type="button" class="fa-link" aria-label="Remove {rowLabel(r, i)}" onclick={() => { rows = rows.filter((_, k) => k !== i); }}>
              <span class="text-action-label">Remove</span>
            </button>
          {/if}
        </div>
      {/each}
      <button type="button" class="fa-link" onclick={addRow}><span aria-hidden="true">+</span> <span class="text-action-label">Add variable</span></button>
      {#each constants as c (c)}
        <label class="fa-check"><input type="checkbox" aria-label="Treat {c} as a variable" checked={rows.some((r) => fold(r.name) === c)}
                                       onchange={(e) => toggleConstant(c, e.currentTarget.checked)} /> Treat <span class="mono">{c}</span> as a variable</label>
      {/each}
    </fieldset>
    <div class="fa-settings">
      <label class="fa-field">
        <span class="fa-label">Samples</span>
        <input class="fa-input fa-num mono" type="text" inputmode="numeric" aria-label="Samples" maxlength="3" readonly={saving}
               value={samples} oninput={(e) => { samples = e.currentTarget.value; error = null; }} />
      </label>
      <label class="fa-field">
        <span class="fa-label">Tolerance</span>
        <input class="fa-input fa-num mono" type="text" aria-label="Tolerance" maxlength="40" readonly={saving}
               value={tolerance} oninput={(e) => { tolerance = e.currentTarget.value; error = null; }} />
      </label>
      <label class="fa-check fa-case">
        <input type="checkbox" aria-label="Capital letters count" checked={caseSensitive} disabled={saving}
               onchange={(e) => setCase(e.currentTarget.checked)} /> Capital letters count
      </label>
    </div>
  {/if}
  {#if error}<p class="fa-err" id={errId} role="alert">{error}</p>{/if}
</Modal>

<style>
  .fa-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .fa-sub { margin-right: auto; font-size: 12px; color: var(--muted); }
  .fa-gap { flex: 1; }
  .fa-kinds, .fa-vars { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; border: 0; min-width: 0; }
  .fa-kinds { flex-direction: row; flex-wrap: wrap; gap: 14px; }
  .fa-kinds legend, .fa-vars legend { padding: 0; margin-bottom: 4px; }
  .fa-field { display: flex; flex-direction: column; gap: 4px; }
  .fa-label { font-size: 12.5px; color: var(--muted); }
  .fa-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13.5px; color: var(--text-2); }
  .fa-input {
    box-sizing: border-box;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--control-font);
    caret-color: var(--primary);
  }
  .fa-answer { width: 100%; max-width: 480px; }
  .fa-num { width: 96px; }
  .fa-name-in { width: 96px; }
  .fa-input:focus-visible { outline: none; border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
  @media (forced-colors: active) { .fa-input:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; } }
  .fa-input[aria-invalid="true"] { border: 1.5px solid var(--danger); }
  .fa-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .fa-name { display: inline-block; width: 96px; font-size: 13.5px; color: var(--text); overflow-wrap: anywhere; }
  .fa-to { font-size: 12.5px; color: var(--muted); }
  .fa-link { align-self: flex-start; border: 0; padding: 0; background: transparent; font: inherit; font-size: 12.5px; color: var(--primary); cursor: pointer; }
  .fa-link:disabled { color: var(--faint); cursor: default; }
  .fa-link:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  .fa-settings { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
  .fa-case { height: var(--control-h); }
  .fa-hint { margin: 0; font-size: 12px; color: var(--muted); }
  .fa-err { margin: 0; font-size: 12px; color: var(--danger); }
</style>
