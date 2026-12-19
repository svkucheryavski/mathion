<script lang="ts">
  // Own-name design: a person changes their own name; it is required, so it can change but not go.
  import Modal from '../ui/Modal.svelte';
  import Button from '../ui/Button.svelte';
  import { api, ApiError, failureText } from '../../lib/api';
  import { session } from '../../stores/session.svelte';
  import type { User } from '../../lib/types';

  type Props = { onClose: () => void };
  let { onClose }: Props = $props();

  const uid = $props.id();
  const titleId = `${uid}-title`;
  const fieldId = `${uid}-name`;
  const errId = `${uid}-err`;

  const current = session.user?.full_name ?? '';
  // The account this dialog opened for; a save names it, so a switch in between is refused.
  const forId = session.user?.id;
  let value = $state(current);
  let error = $state<string | null>(null);
  let busy = $state(false);

  const trimmed = $derived(value.trim());
  // An empty field always answers with its message; an unchanged name only blocks Save.
  const unchanged = $derived(trimmed !== '' && trimmed === current);

  /** A refused name's sentence: the 422's first message, else the usual failure text. */
  function refusalText(e: unknown): string {
    const first = e instanceof ApiError ? e.validationErrors()?.[0]?.msg : undefined;
    return first ? first.replace(/^Value error, /, '') : failureText(e, 'Could not save your name.');
  }

  async function onSave() {
    if (busy || unchanged) return;
    if (trimmed === '') { error = 'Enter your name'; return; }
    error = null;
    busy = true;
    try {
      session.user = await api.patch<User>(`/api/auth/me?for=${forId}`, { full_name: trimmed });
      onClose();
    } catch (e) {
      error = refusalText(e);
    } finally {
      busy = false;
    }
  }
</script>

{#snippet head()}
  <h2 id={titleId} class="on-title">Your name</h2>
{/snippet}

{#snippet foot()}
  <span class="spacer" aria-hidden="true"></span>
  <Button variant="ghost" disabled={busy} onclick={onClose}>Cancel</Button>
  <!-- Blocked, not disabled, so focus stays on it; onSave() returns at once. -->
  <Button variant="primary" loading={busy} aria-disabled={unchanged && !busy} onclick={() => void onSave()}>Save</Button>
{/snippet}

<Modal labelledby={titleId} width={480} maxHeight={560} onRequestClose={onClose} closeDisabled={busy} header={head} footer={foot}>
  <form class="on-form" novalidate onsubmit={(e) => { e.preventDefault(); void onSave(); }}>
    <label class="on-label" for={fieldId}>Name</label>
    <input id={fieldId} class="on-input" data-autofocus bind:value maxlength="200" aria-required="true" readonly={busy}
      autocomplete="name" aria-invalid={error ? 'true' : undefined} aria-describedby={error ? errId : undefined}
      oninput={() => { error = null; }} />
    {#if error}<p id={errId} class="on-err" role="alert">{error}</p>{/if}
    <!-- Enter in the field submits. -->
    <button type="submit" hidden aria-hidden="true" tabindex="-1"></button>
  </form>
</Modal>

<style>
  .on-title { margin: 0; flex: 1; font-size: 15px; font-weight: 600; color: var(--text); }
  .spacer { flex: 1; }
  .on-form { display: flex; flex-direction: column; gap: 6px; }
  .on-label { font-size: 12.5px; color: var(--muted); }
  /* The item modal's field (SiteNameField .sn-input). */
  .on-input {
    box-sizing: border-box;
    width: 100%;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-field);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--control-font);
    caret-color: var(--primary);
  }
  .on-input:focus-visible { outline: none; border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
  .on-input[aria-invalid='true'] { border: 1.5px solid var(--danger); }
  .on-err { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
</style>
