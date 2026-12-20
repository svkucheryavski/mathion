<script lang="ts">
  // The Edit time zone dialog. Save is blocked while the chosen zone is the
  // saved one, or none; `save` THROWS on failure and the server's sentence
  // shows here. The form and its field are shared with Set up.
  import { untrack } from 'svelte';
  import Modal from '../ui/Modal.svelte';
  import Button from '../ui/Button.svelte';
  import TimeZoneField from './fields/TimeZoneField.svelte';
  import { TimeZoneForm } from '../../lib/panelForms/timeZoneForm.svelte';
  import { panelError, type PanelOnAuth } from '../../lib/superuser';

  type Props = {
    zone: string;
    zones: string[];
    save: (body: { time_zone: string }) => Promise<void>;
    onDone: () => void;
    onClose: () => void;
    onAuth: PanelOnAuth;
  };
  let { zone, zones, save, onDone, onClose, onAuth }: Props = $props();

  const uid = $props.id();
  const titleId = `${uid}-title`;
  const errId = `${uid}-err`;

  const form = untrack(() => new TimeZoneForm(zone, zones));
  let busy = $state(false);

  async function onSave() {
    if (busy || !form.savable) return;
    form.error = null;
    busy = true;
    try {
      await save(form.body());
      onDone();
    } catch (e) {
      form.error = panelError(e, onAuth);
    } finally {
      busy = false;
    }
  }
</script>

{#snippet head()}
  <h2 id={titleId} class="tz-title">Edit time zone</h2>
{/snippet}

{#snippet foot()}
  <span class="spacer" aria-hidden="true"></span>
  <Button variant="ghost" disabled={busy} onclick={onClose}>Cancel</Button>
  <!-- Blocked, not disabled, so focus stays on it; onSave() returns at once. -->
  <Button variant="primary" loading={busy} aria-disabled={!form.savable && !busy} onclick={() => void onSave()}>Save</Button>
{/snippet}

<Modal labelledby={titleId} width={480} maxHeight={560} onRequestClose={onClose} closeDisabled={busy} header={head} footer={foot}>
  <form class="tz-form" novalidate aria-describedby={form.error ? errId : undefined}
    onsubmit={(e) => { e.preventDefault(); void onSave(); }}>
    <TimeZoneField {form} {uid} {busy} />
    {#if form.error}<p id={errId} class="tz-err" role="alert">{form.error}</p>{/if}
    <!-- Enter in the list submits. -->
    <button type="submit" hidden aria-hidden="true" tabindex="-1"></button>
  </form>
</Modal>

<style>
  .tz-title { margin: 0; flex: 1; font-size: 15px; font-weight: 600; color: var(--text); }
  .spacer { flex: 1; }
  .tz-form { display: flex; flex-direction: column; gap: 6px; }
  .tz-err { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
</style>
