<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { failureText } from '../../lib/api';
  import { NEW_RUN_REASON, createRun } from '../../lib/runs';
  import { versionStateLabel } from '../../lib/blockPublishing';
  import { navigate } from '../../lib/router.svelte';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import Switch from '../ui/Switch.svelte';
  import type { Course, Version } from '../../lib/types';

  // `versions`: the server's run versions, newest first.
  let { course, versions, onClose }: {
    course: Course;
    versions: Version[];
    onClose: () => void;
  } = $props();

  const uid = $props.id();
  const titleId = `${uid}-heading`;
  const formId = `${uid}-form`;
  const fid = (key: string) => `${uid}-${key}`;
  const RANGE = 'End date must be on or after the start date.';

  let title = $state('');
  let start_date = $state('');
  let end_date = $state('');
  let groups_enabled = $state(false);

  type Field = 'title' | 'start_date' | 'end_date';
  const FIELD_ORDER: Field[] = ['title', 'start_date', 'end_date'];
  let errors = $state<Partial<Record<Field, string>>>({});
  let inputEls = $state<Partial<Record<Field, HTMLInputElement>>>({});
  let submitError: string | null = $state(null);
  let submitting = $state(false);

  // The newest is preselected; the run keeps the one shown while it is offered.
  let picked = $state<number | null>(untrack(() => versions[0]?.id ?? null));
  const pickGone = $derived(picked !== null && !versions.some((v) => v.id === picked));
  const goneText = $derived(!pickGone ? '' : versions.length > 0
    ? `v. ${picked} is now disabled: the newest version is chosen instead.`
    : `v. ${picked} is now disabled: no version is left to choose.`);
  const versionId = $derived<number | null>(pickGone ? versions[0]?.id ?? null : picked ?? versions[0]?.id ?? null);
  // The id too: labels need not be unique.
  const optionText = (v: Version) =>
    `${v.label ? `${v.label} · ` : ''}v. ${v.id} · ${versionStateLabel(v.state, v.block_count, v.published_block_count)}`;

  function validate(): boolean {
    const next: typeof errors = {};
    if (!title.trim()) next.title = 'Title is required';
    if (!start_date) next.start_date = 'Start date is required';
    if (!end_date) next.end_date = 'End date is required';
    if (start_date && end_date && end_date < start_date) {
      next.end_date = RANGE;
    }
    errors = next;
    return Object.keys(next).length === 0;
  }

  function clearError(field: Field) {
    if (errors[field]) errors = { ...errors, [field]: undefined };
  }

  // C18: a start date that fixes the range also clears the end date's range error.
  function startChanged() {
    clearError('start_date');
    if (errors.end_date === RANGE && !(start_date && end_date && end_date < start_date)) clearError('end_date');
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    // R20: Enter in a (readonly) field or the busy button submits again while
    // a create runs; that second submit does nothing.
    if (submitting || versionId === null) return;
    submitError = null;   // C18: no stale server banner over the new attempt
    if (!validate()) {
      await tick();
      const first = FIELD_ORDER.find((f) => errors[f]);
      if (first) inputEls[first]?.focus();
      return;
    }
    submitting = true;
    try {
      const run = await createRun(course.id, {
        version_id: versionId,
        title: title.trim(),
        start_date,
        end_date,
        groups_enabled,
      });
      onClose();
      navigate(`/teaching/${course.slug}/runs/${run.id}`);
    } catch (e) {
      submitError = failureText(e, 'Unable to create run.');
    } finally {
      submitting = false;
    }
  }

  // R19: nothing closes the modal while a create runs.
  function requestClose() {
    if (submitting) return;
    onClose();
  }
</script>

{#snippet head()}
  <h2 id={titleId} class="nr-heading">New run</h2>
{/snippet}

{#snippet foot()}
  <span class="nr-foot-note">The run keeps the chosen version; it cannot be changed later.</span>
  <Button variant="ghost" data-action="cancel" onclick={requestClose}>Cancel</Button>
  <Button
    variant="primary"
    type="submit"
    form={formId}
    data-action="create"
    loading={submitting}
    disabled={!submitting && versionId === null}
    title={!submitting && versionId === null ? goneText || NEW_RUN_REASON : undefined}
  >{submitting ? 'Creating…' : 'Create run'}</Button>
{/snippet}

<Modal
  labelledby={titleId}
  width={620}
  onRequestClose={requestClose}
  closeDisabled={submitting}
  header={head}
  footer={foot}
>
  {#if submitError}
    <p class="nr-banner" role="alert">{submitError}</p>
  {/if}
  <form id={formId} class="nr-form" onsubmit={submit}>
    <div class="nr-field">
      <label class="nr-label" for={fid('title')}>Title</label>
      <input
        id={fid('title')}
        class="nr-input"
        class:nr-invalid={!!errors.title}
        name="title"
        maxlength="200"
        data-autofocus
        readonly={submitting}
        aria-invalid={errors.title ? 'true' : undefined}
        aria-describedby={errors.title ? fid('title-err') : undefined}
        bind:value={title}
        bind:this={inputEls.title}
        oninput={() => clearError('title')}
      />
      {#if errors.title}<span class="nr-err" id={fid('title-err')}>{errors.title}</span>{/if}
    </div>
    <div class="nr-dates">
      <div class="nr-field">
        <label class="nr-label" for={fid('start')}>Start date</label>
        <input
          id={fid('start')}
          class="nr-input mono"
          class:nr-invalid={!!errors.start_date}
          type="date"
          name="start_date"
          readonly={submitting}
          aria-invalid={errors.start_date ? 'true' : undefined}
          aria-describedby={errors.start_date ? fid('start-err') : undefined}
          bind:value={start_date}
          bind:this={inputEls.start_date}
          oninput={startChanged}
        />
        {#if errors.start_date}<span class="nr-err" id={fid('start-err')}>{errors.start_date}</span>{/if}
      </div>
      <div class="nr-field">
        <label class="nr-label" for={fid('end')}>End date</label>
        <input
          id={fid('end')}
          class="nr-input mono"
          class:nr-invalid={!!errors.end_date}
          type="date"
          name="end_date"
          readonly={submitting}
          aria-invalid={errors.end_date ? 'true' : undefined}
          aria-describedby={errors.end_date ? fid('end-err') : undefined}
          bind:value={end_date}
          bind:this={inputEls.end_date}
          oninput={() => clearError('end_date')}
        />
        {#if errors.end_date}<span class="nr-err" id={fid('end-err')}>{errors.end_date}</span>{/if}
      </div>
    </div>
    <div class="nr-switch-row">
      <Switch id={fid('groups')} bind:checked={groups_enabled} frozen={submitting} describedby={fid('groups-help')} />
      <div class="nr-switch-text">
        <label class="nr-switch-label" for={fid('groups')}>Groups enabled</label>
        <span class="nr-help" id={fid('groups-help')}>Organise students into groups. Locked once the run is published — and mini-projects need it.</span>
      </div>
    </div>
    {#if versions.length > 0}
      <div class="nr-field">
        <label class="nr-label" for={fid('version')}>Version</label>
        <select id={fid('version')} class="nr-input" name="version_id" disabled={submitting} bind:value={() => versionId, (v) => (picked = v)}>
          {#each versions as v (v.id)}<option value={v.id}>{optionText(v)}</option>{/each}
        </select>
        {#if goneText}<span class="nr-help" aria-hidden="true">{goneText}</span>{/if}
      </div>
    {:else}
      <p class="nr-strip version-row">
        <span class="nr-strip-key">Version</span>
        <span class="nr-strip-val wrap" aria-hidden={goneText ? 'true' : undefined}>{goneText || NEW_RUN_REASON}</span>
      </p>
    {/if}
    <!-- Always mounted, so the filled text is announced; shown above. -->
    <span class="nr-sr" role="status" data-role="version-gone">{goneText}</span>
  </form>
</Modal>

<style>
  /* The × sits at the right edge of the header. */
  .nr-heading { margin-right: auto; font-size: 15px; font-weight: 600; color: var(--text); }
  .nr-banner {
    margin: 0;
    padding: 8px 12px;
    background: var(--danger-panel-bg);
    border-left: 3px solid var(--danger);
    border-radius: var(--radius);
    font-size: 13px;
    color: var(--danger-panel-fg);
  }
  .nr-form { display: flex; flex-direction: column; gap: 12px; margin: 0; }
  .nr-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  /* Read only by screen readers; out of the flex flow, so no gap. */
  .nr-sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; padding: 0; }
  .nr-label {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--text-3);
  }
  .nr-input {
    box-sizing: border-box;
    width: 100%;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    font-size: var(--control-font);
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
  }
  .nr-input[aria-invalid='true'] { border-color: var(--danger); }
  .nr-input.nr-invalid {
    border-color: var(--danger);
  }
  .nr-err {
    font-size: 12px;
    color: var(--danger);
  }
  .nr-dates {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }
  .nr-switch-row { display: flex; align-items: flex-start; gap: 11px; }
  .nr-switch-text { display: flex; flex-direction: column; gap: 2px; }
  .nr-switch-label { font-size: 13px; color: var(--text); cursor: pointer; }
  .nr-help {
    font-size: 12px;
    line-height: 1.45;
    color: var(--muted);
  }
  .nr-strip {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 9px 11px;
    background: var(--surface-2);
    border-radius: var(--radius);
    font-size: 12.5px;
  }
  .nr-strip-key { color: var(--muted); }
  .nr-strip-val { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
  /* The no-version reason is an instruction: it wraps rather than ending in an ellipsis. */
  .nr-strip-val.wrap { white-space: normal; }
  .nr-foot-note {
    flex: 1;
    font-size: 12.5px;
    color: var(--muted);
  }
</style>
