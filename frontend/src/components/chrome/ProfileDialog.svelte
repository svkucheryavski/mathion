<script lang="ts" module>
  // The newest own-profile answer counts: a save, or the last read begun, drops older reads.
  let newest = 0;
</script>

<script lang="ts">
  // Photos spec §9: a person changes their own name and photo; the name is required.
  import { onDestroy } from 'svelte';
  import Modal from '../ui/Modal.svelte';
  import Button from '../ui/Button.svelte';
  import PhotoField, { type PhotoChoice } from '../profile/PhotoField.svelte';
  import { api, ApiError, failureText } from '../../lib/api';
  import { sessionNumber } from '../../lib/events';
  import { openGate, still, handleAuthError, saveName, savePhoto, removePhoto, nameRefusal } from '../../lib/profile';
  import { session } from '../../stores/session.svelte';
  import type { User } from '../../lib/types';

  type Props = { onClose: () => void };
  let { onClose }: Props = $props();

  const uid = $props.id();
  const titleId = `${uid}-title`;
  const fieldId = `${uid}-name`;
  const errId = `${uid}-err`;

  // What the dialog opened with: the session number and the account every write names.
  const gate = openGate();
  const forId = session.user?.id ?? 0;
  onDestroy(() => { gate.alive = false; });

  const current = $derived(session.user?.full_name ?? '');   // the name as last saved
  let typed = $state<string | null>(null);                   // an untouched field follows the saved name
  const value = $derived(typed ?? current);
  let nameError = $state<string | null>(null);
  let photoError = $state<string | null>(null);
  let busy = $state(false);
  let choice = $state.raw<PhotoChoice | null>(null);
  let preparing = $state.raw<Promise<boolean> | null>(null);
  // A failed write may still have been saved.
  let nameUnsure = $state(false);
  let photoUnsure = $state(false);

  const trimmed = $derived(value.trim());
  const nameChanged = $derived(nameUnsure || trimmed !== current);
  // An empty field always answers with its message; nothing to save only blocks Save.
  const unchanged = $derived(trimmed !== '' && !nameChanged && !choice && !preparing);

  /** A 4xx refused the write; a lost answer or a 5xx may still have saved it. */
  const mayBeSaved = (e: unknown) => !(e instanceof ApiError && e.status < 500);

  function onPhotoChange(c: PhotoChoice | null): void {
    // Remove with no known photo still deletes one an unanswered photo write may have saved.
    choice = c ?? (photoUnsure ? { kind: 'remove' } : null);
    preparing = null;
    photoError = null;
  }

  function onPreparing(done: Promise<boolean>): void {
    preparing = done;
    void done.then(() => { if (preparing === done) preparing = null; });
  }

  function close(): void {
    if (nameUnsure || photoUnsure) void showStored();
    onClose();
  }

  /** After a save whose answer was lost: show what the server stored. */
  async function showStored(): Promise<void> {
    const mine = ++newest;
    try {
      const u = await api.get<User>('/api/auth/me', { skipAuthRedirect: true });
      if (gate.startNo === sessionNumber() && mine === newest && u.id === forId) session.user = u;
    } catch { /* only for display: the next page load reads it again */ }
  }

  async function onSave() {
    if (busy || unchanged) return;
    if (trimmed === '') { nameError = 'Enter your name'; return; }
    const name = trimmed;
    nameError = null;
    photoError = null;
    busy = true;
    try {
      if (preparing) {
        const ok = await preparing;
        if (!still(gate) || !ok) return;         // the photo field says why it was refused
      }
      if (nameChanged) {
        let u: User;
        try {
          u = await saveName(forId, name);
        } catch (e) {
          if (!still(gate) || handleAuthError(e, gate)) return;
          if (mayBeSaved(e)) nameUnsure = true;
          nameError = nameRefusal(e);
          return;
        }
        if (!still(gate)) return;
        newest++;
        session.user = u;
        nameUnsure = false;
      }
      if (choice) {
        let u: User;
        try {
          u = choice.kind === 'new' ? await savePhoto(forId, choice.blob) : await removePhoto(forId);
        } catch (e) {
          if (!still(gate) || handleAuthError(e, gate)) return;
          if (mayBeSaved(e)) photoUnsure = true;
          photoError = failureText(e, 'Could not save your photo.');
          return;
        }
        if (!still(gate)) return;
        newest++;
        session.user = u;
        photoUnsure = false;
      }
      onClose();
    } finally {
      if (gate.alive) busy = false;
    }
  }
</script>

{#snippet head()}
  <h2 id={titleId} class="on-title">Your profile</h2>
{/snippet}

{#snippet foot()}
  <span class="spacer" aria-hidden="true"></span>
  <Button variant="ghost" disabled={busy} onclick={close}>Cancel</Button>
  <!-- Blocked, not disabled, so focus stays on it; onSave() returns at once. -->
  <Button variant="primary" loading={busy} aria-disabled={unchanged && !busy} onclick={() => void onSave()}>Save</Button>
{/snippet}

<Modal labelledby={titleId} width={480} maxHeight={560} onRequestClose={close} closeDisabled={busy} header={head} footer={foot}>
  <form class="on-form" novalidate onsubmit={(e) => { e.preventDefault(); void onSave(); }}>
    <label class="on-label" for={fieldId}>Name</label>
    <input id={fieldId} class="on-input" data-autofocus bind:value={() => value, (v) => { typed = v; }} maxlength="200" aria-required="true" readonly={busy}
      autocomplete="name" aria-invalid={nameError ? 'true' : undefined} aria-describedby={nameError ? errId : undefined}
      oninput={() => { nameError = null; }} />
    {#if nameError}<p id={errId} class="on-err" role="alert">{nameError}</p>{/if}
    <div class="photo">
      <!-- A removal still to be saved stays out of the preview, even when a name save brings the photo back. -->
      <PhotoField photo={choice?.kind === 'remove' ? null : session.user?.photo ?? null} disabled={busy} onchange={onPhotoChange} onpreparing={onPreparing} />
      {#if photoError}<p class="on-err" role="alert">{photoError}</p>{/if}
    </div>
    <!-- Enter in the field submits. -->
    <button type="submit" hidden aria-hidden="true" tabindex="-1"></button>
  </form>
</Modal>

<style>
  .on-title { margin: 0; flex: 1; font-size: 15px; font-weight: 600; color: var(--text); }
  .spacer { flex: 1; }
  .on-form { display: flex; flex-direction: column; gap: 6px; }
  .on-label { font-weight: 500; font-size: 12.5px; color: var(--text-3); }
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
  .photo { margin-top: 12px; }
  .on-err { margin: 6px 0 0; font-size: 12px; color: var(--danger); }
</style>
