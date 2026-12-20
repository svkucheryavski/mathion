<script lang="ts">
  // The time zone's list and hint, shared by the Edit time zone dialog and
  // Set up's Site name step.
  import type { TimeZoneForm } from '../../../lib/panelForms/timeZoneForm.svelte';

  type Props = { form: TimeZoneForm; uid: string; busy: boolean };
  let { form, uid, busy }: Props = $props();

  // During a save the list takes no change; disabling it would lose the focus.
  function hold(e: Event) {
    if (busy && !(e instanceof KeyboardEvent && e.key === 'Tab')) e.preventDefault();
  }
  function pick(list: HTMLSelectElement) {
    if (busy) { list.value = form.value; return; }
    form.value = list.value;
    form.edited();
  }
</script>

<label class="tz-label" for="{uid}-zone">Time zone</label>
<select id="{uid}-zone" class="tz-input" data-autofocus value={form.value} aria-disabled={busy}
  onkeydown={hold} onmousedown={hold} onchange={(e) => pick(e.currentTarget)}>
  {#if form.value === ''}<option value="" disabled>Choose a time zone</option>{/if}
  {#each form.zones as z (z)}<option value={z}>{z}</option>{/each}
</select>
<p class="tz-hint">For the dates in emails.</p>

<style>
  .tz-label { font-size: 12.5px; color: var(--muted); }
  /* The item modal's field (EditCourseDialog .ec-input). */
  .tz-input {
    box-sizing: border-box;
    width: 100%;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--control-font);
  }
  .tz-input:focus-visible { outline: none; border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
  .tz-hint { margin: 0; font-size: 12px; color: var(--muted); }
</style>
