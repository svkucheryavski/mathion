<script lang="ts">
  // D24 (rev 6): one Edit dialog for an account — name and email (D19). Save
  // sends only what changed, in one request; an empty name clears it. A
  // changed email signs the person out, and the dialog says so. A superuser's
  // email can't change here (D21). `onSave` closes on success and THROWS on
  // failure; the server's sentence shows here with the input kept (D25).
  // Remove photo asks in place and is applied at once (photos §8); what was typed stays.
  import { tick, untrack } from 'svelte';
  import Avatar from '../ui/Avatar.svelte';
  import InlineConfirm from '../ui/InlineConfirm.svelte';
  import Modal from '../ui/Modal.svelte';
  import Button from '../ui/Button.svelte';
  import { panelError, panelErrorField, type PanelOnAuth, type PanelUser } from '../../lib/superuser';
  import { focusIsFree } from '../../lib/askInPlace.svelte';

  type Body = { full_name?: string | null; email?: string };
  type Props = { user: PanelUser; onSave: (body: Body) => Promise<void>; onRemovePhoto: () => Promise<void>; onClose: () => void; onAuth: PanelOnAuth };
  let { user, onSave, onRemovePhoto, onClose, onAuth }: Props = $props();

  const uid = $props.id();
  const titleId = `${uid}-title`;
  const errId = `${uid}-err`;

  let name = $state(untrack(() => user.full_name ?? ''));
  let email = $state(untrack(() => user.email));
  let error = $state<string | null>(null);
  let errorField = $state<string | null>(null);
  // A 422 naming a field ties the sentence to that field, not the form.
  const bad = $derived(error && (errorField === 'email' || errorField === 'full_name') ? errorField : null);
  const mark = (f: string) => (bad === f ? { 'aria-invalid': 'true' as const, 'aria-describedby': errId } : {});
  let busy = $state(false);
  let askRemove = $state(false);
  let removing = $state(false);
  let photoStatus = $state('');
  let removeEl = $state<HTMLButtonElement>();
  let nameEl = $state<HTMLInputElement>();

  const nameChanged = $derived(name.trim() !== (user.full_name ?? ''));
  // The server stores emails in lower case, so a case-only edit is no change.
  const emailChanged = $derived(email.trim().toLowerCase() !== user.email);
  const ready = $derived((nameChanged || emailChanged) && email.trim() !== '');

  async function save() {
    if (busy || removing || !ready) return;
    error = null;
    busy = true;
    const body: Body = {};
    if (nameChanged) body.full_name = name.trim() || null;
    if (emailChanged) body.email = email.trim();
    try {
      await onSave(body);
    } catch (e) {
      error = panelError(e, onAuth);
      errorField = panelErrorField(e);
    } finally {
      busy = false;
    }
  }

  async function cancelRemove() {
    askRemove = false;
    await tick();
    removeEl?.focus();
  }

  async function removePhoto() {
    if (busy || removing) return;
    error = null;
    removing = true;
    try {
      await onRemovePhoto();
      photoStatus = 'Photo removed.';
    } catch (e) {
      error = panelError(e, onAuth);
      errorField = null;
    } finally {
      removing = false;
      askRemove = false;
    }
    await tick();
    if (focusIsFree()) (removeEl ?? nameEl)?.focus(); // the button is gone with the photo
  }
</script>

{#snippet head()}
  <h2 id={titleId} class="ea-title">Edit account</h2>
{/snippet}

{#snippet foot()}
  <span class="spacer" aria-hidden="true"></span>
  <Button variant="ghost" disabled={busy || removing} onclick={onClose}>Cancel</Button>
  <!-- Blocked, not disabled, so focus stays on it; save() returns at once. -->
  <Button variant="primary" loading={busy} aria-disabled={(!ready || removing) && !busy} onclick={() => void save()}>Save</Button>
{/snippet}

<Modal labelledby={titleId} width={440} maxHeight={460} onRequestClose={onClose} closeDisabled={busy || removing} header={head} footer={foot}>
  <!-- novalidate: the server's sentence is the check (type="email" would block Enter). -->
  <form class="ea-form" novalidate aria-describedby={error && !bad ? errId : undefined}
    onsubmit={(e) => { e.preventDefault(); void save(); }}>
    <div class="ea-photo">
      <Avatar src={user.photo} />
      {#if user.photo}
        {#if askRemove}
          <InlineConfirm takeFocus row warning="Remove this photo?" confirmLabel="Remove" busy={removing}
            onConfirm={removePhoto} onCancel={() => void cancelRemove()} />
        {:else}
          <Button variant="ghost" disabled={busy} bind:element={removeEl} onclick={() => { askRemove = true; }}>Remove photo</Button>
        {/if}
      {/if}
    </div>
    <p class="vh" role="status">{photoStatus}</p>
    <label class="ea-label" for="{uid}-name">Name</label>
    <input id="{uid}-name" class="ea-input" data-autofocus bind:this={nameEl} bind:value={name} readonly={busy} autocomplete="off" {...mark('full_name')}
      oninput={() => { error = null; }} />
    <label class="ea-label" for="{uid}-email">Email</label>
    <input id="{uid}-email" class={["ea-input", user.is_superuser && "ea-locked"]} type="email" bind:value={email} readonly={busy || user.is_superuser} {...mark('email')}
      autocomplete="off" spellcheck="false" oninput={() => { error = null; }} />
    {#if user.is_superuser}
      <p class="ea-note">A superuser's email can't be changed here.</p>
    {:else if emailChanged}
      <p class="ea-note">They will need to sign in again with the new address.</p>
    {/if}
    {#if error}<p id={errId} class="ea-err" role="alert">{error}</p>{/if}
    <!-- Enter in a field submits. -->
    <button type="submit" hidden aria-hidden="true" tabindex="-1"></button>
  </form>
</Modal>

<style>
  .ea-title { margin: 0; flex: 1; font-size: 15px; font-weight: 600; color: var(--text); }
  .spacer { flex: 1; }
  .ea-form { display: flex; flex-direction: column; gap: 6px; }
  .ea-label { font-size: 12.5px; color: var(--muted); }
  .ea-label:not(:first-child) { margin-top: 6px; }
  .ea-photo { --avatar: 48px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 4px; }
  /* The item modal's field (NewItemModal .plain-input). */
  .ea-input {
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
  .ea-input:focus-visible { outline: none; border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
  .ea-input[aria-invalid='true'] { border: 1.5px solid var(--danger); }
  .ea-locked { background: var(--surface-2); color: var(--text-2); }
  .ea-note { margin: 0; font-size: 12.5px; color: var(--text-2); }
  .ea-err { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
</style>
