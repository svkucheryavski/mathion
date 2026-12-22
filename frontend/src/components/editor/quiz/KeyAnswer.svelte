<script lang="ts">
  // The Number / Text answer key (spec §Number, §Text): a display line, and an
  // inline editor behind ✎ "Edit the answer to question N". Number saves value
  // + decimals in one PATCH. A key save takes the per-question lock; a
  // published version asks first, under the field (#6; after the D10 question,
  // which ran when the editor opened). A failed save re-fetches nothing (R8): these answers are
  // question fields, and the editor keeps the typed values and the error.
  import { getContext, onDestroy, tick, untrack } from 'svelte';
  import IconButton from '../../ui/IconButton.svelte';
  import AskSlot from '../../ui/AskSlot.svelte';
  import InlineInput from './InlineInput.svelte';
  import { keyAsk } from './KeyQuestion.svelte';
  import { FORBIDDEN_TITLE, InlineEdit, NOT_SAVED, WAIT_TITLE, whenFree } from '../../../lib/quizEdits.svelte';
  import type { Ask, InPlaceAsk } from '../../../lib/askInPlace.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../lib/quizContext';
  import { answerHint, decimalsText, formatNumber, sameNumber, toleranceText } from '../../../lib/quizFormat';
  import {
    validateNumericAnswer, type AuthoringQuestion, type QuestionUpdateBody,
  } from '../../../lib/quizAuthoring';
  import { updateQuestion } from '../../../lib/checkedWrites';

  // onDialog: the card's answer dialog, for a formula answer or a plain one in an unpublished block.
  let { q, n, onDialog }: { q: AuthoringQuestion; n: number; onDialog?: () => void } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const uid = $props.id();
  const errId = `${uid}-err`;
  let mounted = true;
  // Mounted AND still showing this version (spec §Stale responses).
  const alive = () => mounted && ctx.live();
  onDestroy(() => { mounted = false; });

  type NumDraft = { v: string; d: string };
  let numEdit = $state<InlineEdit<NumDraft> | null>(null);
  let textEdit = $state<InlineEdit<string> | null>(null);
  let pencil = $state<HTMLButtonElement>();
  // The fields bind through a null check: close() nulls numEdit, and bind:value
  // re-reads one tick after an input (T4).

  const isNumber = $derived(q.type === 'numeric_answer');
  const inDialog = $derived(!isNumber && onDialog !== undefined && (q.text_kind !== 'plain' || ctx.canStruct));
  const shown = $derived(
    isNumber ? (q.correct_numeric == null ? null : formatNumber(q.correct_numeric)) : q.correct_text,
  );
  const tail = $derived(
    !isNumber ? ''
      : q.precision == null ? ' · decimals not set'
        : ` · ${decimalsText(q.precision)} (${toleranceText(q.precision)})`,
  );
  const editReason = $derived(ctx.edits.lockReason ?? (ctx.busyQuestions.has(q.id) ? WAIT_TITLE : null));
  // #6: a published key asks under the field first (R52); null sends at once.
  const keyQuestion = () => (ctx.published ? keyAsk() : null);
  const DEC_MSG = 'Decimals must be a whole number from 0 to 10.';
  // The error marks the field it is about: Decimals for DEC_MSG, else Answer.
  const decBad = $derived(numEdit?.error === DEC_MSG);
  const decimalsOk = (d: string) => /^\d{1,2}$/.test(d.trim()) && Number(d) <= 10;
  const numSame = (a: string, b: string) => {
    const x = validateNumericAnswer(a), y = validateNumericAnswer(b);
    return x.ok && y.ok ? x.canonical === y.canonical : a.trim() === b.trim();
  };

  // Back to ✎, or the §Focus fallback when a 403/409 reload removed it.
  async function refocusPencil() {
    await tick();
    if (!alive()) return;
    if (pencil?.isConnected && !pencil.disabled) pencil.focus();
    else ctx.focusFallback(q.id);
  }

  // One PATCH per try under the per-question lock; only the fields it carried are written back.
  // P4: a refusal asks in the field; Cancel and Reload keep the typed key (NOT_SAVED).
  async function sendKey(edit: { asking: InPlaceAsk; fieldEl: HTMLElement | null }, body: QuestionUpdateBody, confirmed: Ask | null, opened: (x: Ask) => void) {
    const r = await ctx.checked({
      ask: edit.asking, own: confirmed ?? undefined, settle: false, onAsk: opened, back: () => edit.fieldEl,
      still: () => alive() && edit.fieldEl !== null,
      send: async (b) => {
        // A resend waits for a write of this question started meanwhile.
        await whenFree(() => ctx.busyQuestions.has(q.id), () => mounted);
        ctx.busyQuestions.add(q.id);
        try {
          return await ctx.edits.track(updateQuestion(q.id, body, b));
        } catch (e) {
          ctx.failed(e, q.id);   // 403/409: the tree reloads; the editor stays open with the error
          throw e;
        } finally {
          ctx.busyQuestions.delete(q.id);
        }
      },
    });
    if (r.kind !== 'done') return NOT_SAVED;
    const fields: Record<string, unknown> = {};
    for (const k of Object.keys(body)) fields[k] = r.value[k as keyof AuthoringQuestion];
    ctx.patch(q.id, fields as Partial<AuthoringQuestion>);
  }

  async function openNumber() {
    if (numEdit || editReason !== null) return;
    if (!(await ctx.edits.request())) return;
    // R49: re-checked after the D10 question.
    if (numEdit || editReason !== null || !alive() || !ctx.canText) return;
    const stored = q.correct_numeric;
    const storedD = q.precision;
    const edit: InlineEdit<NumDraft> = new InlineEdit<NumDraft>({
      id: `key-${q.id}`,
      edits: ctx.edits,
      initial: { v: stored == null ? '' : formatNumber(stored), d: String(storedD ?? 0) },
      // Numeric: "5.0" over 5, or "02" over 2, is no change.
      same: (a, b) => numSame(a.v, b.v) && (a.d.trim() === b.d.trim() || (decimalsOk(a.d) && decimalsOk(b.d) && Number(a.d) === Number(b.d))),
      // Unchanged against the STORED key: "5.0" equals 5; an unset precision is always a change.
      unchanged: (x) => sameNumber(x.v, stored) && storedD != null && decimalsOk(x.d) && Number(x.d) === storedD,
      check: (x) => {
        const c = validateNumericAnswer(x.v);
        if (!c.ok) return c.reason;
        return decimalsOk(x.d) ? null : DEC_MSG;
      },
      confirm: keyQuestion,
      allowed: () => ctx.canText,
      send: (x, confirmed, opened) => {
        const c = validateNumericAnswer(x.v);
        return sendKey(edit, { correct_numeric: c.ok ? Number(c.canonical) : null, precision: Number(x.d) }, confirmed, opened);
      },
      close: (refocus) => { numEdit = null; if (refocus) void refocusPencil(); },
    });
    numEdit = edit;
  }

  async function openText() {
    if (textEdit || editReason !== null) return;
    if (!(await ctx.edits.request())) return;
    // R49: re-checked after the D10 question.
    if (textEdit || editReason !== null || !alive() || !ctx.canText) return;
    const edit: InlineEdit<string> = new InlineEdit<string>({
      id: `key-${q.id}`,
      edits: ctx.edits,
      initial: q.correct_text ?? '',
      same: (a, b) => a.trim() === b.trim(),
      check: (v) => (v.trim() === '' ? 'Enter the answer' : null),
      confirm: keyQuestion,
      allowed: () => ctx.canText,
      send: (v, confirmed, opened) => sendKey(edit, { correct_text: v.trim() }, confirmed, opened),
      close: (refocus) => { textEdit = null; if (refocus) void refocusPencil(); },
    });
    textEdit = edit;
  }

  // A 403/409 reload can take the right to save away while ✓ holds focus (R10).
  // Before the DOM disables it, focus moves to the field the author must cancel.
  let editEl = $state<HTMLElement>();
  $effect.pre(() => {
    const a = document.activeElement;
    if (numEdit && !numEdit.canSave && a?.closest('[data-glyph="check"]') && editEl?.contains(a)) {
      editEl.querySelector<HTMLInputElement>('input')?.focus();
    }
  });

  const attachNum = (el: HTMLElement) => {
    const field = el.querySelector<HTMLInputElement>('input');
    field?.focus();
    return untrack(() => numEdit!.attach(field));
  };
  // The Number edit's question: a row (D10) in place of ✓ and ✕, a column
  // (the key, R52) in the message slot.
  const numInRow = $derived(!!numEdit?.asking.current && numEdit.asking.current.layout === 'row');
  const numInMsg = $derived(!!numEdit?.asking.current && numEdit.asking.current.layout !== 'row');
</script>

{#if numEdit}
  <div class="key-edit" role="group" aria-label={`Answer to question ${n}`} bind:this={editEl} {@attach attachNum}>
    <div class="key-fields">
      <label class="key-field">
        <span class="key-label">Answer</span>
        <input class="key-input mono" type="text" aria-label="Answer" maxlength="40"
               readonly={numEdit.saving || numEdit.asking.open} aria-invalid={numEdit.error && !decBad ? 'true' : undefined}
               aria-describedby={numEdit.error && !decBad && !numInMsg ? errId : undefined}
               bind:value={() => numEdit?.value.v ?? '', (v) => { if (numEdit) numEdit.value.v = v; }} onkeydown={(e) => numEdit?.keydown(e)}
               oninput={() => { if (numEdit) numEdit.error = null; }} />
      </label>
      <label class="key-field">
        <span class="key-label">Decimals</span>
        <input class="key-input key-dec mono" type="text" inputmode="numeric" aria-label="Decimals" maxlength="2"
               aria-invalid={decBad ? 'true' : undefined} aria-describedby={decBad && !numInMsg ? errId : undefined}
               readonly={numEdit.saving || numEdit.asking.open} bind:value={() => numEdit?.value.d ?? '', (v) => { if (numEdit) numEdit.value.d = v; }} onkeydown={(e) => numEdit?.keydown(e)}
               oninput={() => { if (numEdit) numEdit.error = null; }} />
      </label>
      {#if numInRow}
        <AskSlot ask={numEdit.asking} />
      {:else}
        <IconButton glyph="check" size="sm"
                    title={numEdit.saving ? 'Saving…' : numEdit.canSave ? 'Save answer' : FORBIDDEN_TITLE}
                    disabled={!numEdit.canSave} onclick={() => void numEdit?.commit()} />
        <IconButton glyph="close" size="sm" title="Cancel" cancel disabled={numEdit.saving} onclick={() => numEdit?.cancel()} />
      {/if}
    </div>
    {#if numInMsg}
      <AskSlot ask={numEdit.asking} />
    {:else if numEdit.error}<span class="key-err" id={errId} role="alert">{numEdit.error}</span>{/if}
  </div>
{:else if textEdit}
  <InlineInput edit={textEdit} label="Answer" saveTitle="Save answer" hint={answerHint('plain', null)} />
{:else}
  <div class="key-row">
    <p class="key-line">
      {#if shown == null}Answer not set{:else}Answer <strong class="key-value">{shown}</strong>{tail}{/if}
    </p>
    {#if ctx.canText}
      <IconButton glyph="pencil" size="sm" borderless bind:element={pencil}
                  title={editReason ?? 'Edit the answer'} aria-label={`Edit the answer to question ${n}`}
                  disabled={editReason !== null} onclick={isNumber ? openNumber : inDialog ? onDialog : openText} />
    {/if}
  </div>
{/if}

<style>
  .key-row { display: flex; align-items: center; gap: 6px; }
  .key-line { margin: 0; font-size: 13.5px; color: var(--text-2); overflow-wrap: anywhere; }
  .key-value { font-weight: 600; color: var(--text); }
  .key-edit { display: flex; flex-direction: column; gap: 4px; }
  .key-fields { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
  .key-field { display: flex; flex-direction: column; gap: 4px; }
  .key-label { font-size: 12px; color: var(--muted); }
  .key-input {
    box-sizing: border-box;
    width: 160px;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--control-font);
    caret-color: var(--primary);
  }
  .key-dec { width: 64px; }
  .key-input:focus-visible { outline: none; border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
  @media (forced-colors: active) { .key-input:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; } }
  .key-input[aria-invalid="true"] { border: 1.5px solid var(--danger); }
  .key-err { font-size: 12px; color: var(--danger); }
</style>
