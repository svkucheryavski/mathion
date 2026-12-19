<script lang="ts">
  // Spec §4: the name step at first sign-in; the name is required, the photo is not.
  import { onMount } from 'svelte';
  import Button from '../components/ui/Button.svelte';
  import PhotoField, { type PhotoChoice } from '../components/profile/PhotoField.svelte';
  import { api, ApiError, failureText } from '../lib/api';
  import { navigate } from '../lib/router.svelte';
  import { nextPath } from '../lib/nextPath';
  import { logout } from '../lib/auth.svelte';
  import { branding } from '../lib/branding.svelte';
  import {
    openGate, still, handleAuthError, switchAccount, saveName, savePhoto, removePhoto, nameRefusal,
  } from '../lib/profile';
  import { session } from '../stores/session.svelte';
  import type { User } from '../lib/types';

  const uid = $props.id();
  const fieldId = `${uid}-name`;
  const nameErrId = `${uid}-name-err`;

  // What the page opened with: the session number and the account every write names.
  const gate = openGate();
  const forId = session.user?.id ?? 0;
  const rawNext = new URLSearchParams(location.search).get('next');

  let name = $state(session.user?.full_name ?? '');
  let nameError = $state<string | null>(null);
  let photoError = $state<string | null>(null);
  let photoFailed = $state(false);
  let busy = $state(false);
  let continued = false;                      // a write was sent: its answer is newer than the opening read
  let savedName: string | null = null;        // saved unchanged by an earlier Continue
  let choice = $state.raw<PhotoChoice | null>(null);
  let photoUnsure = false;                    // a failed photo write may still have been saved
  let preparing: Promise<boolean> | null = null;

  function leave(): void {
    void navigate(nextPath(rawNext, session.user ?? ({ id: forId } as User)), { replace: true });
  }

  // Once, at mount: a stale tab, another account, or a name given elsewhere.
  onMount(() => {
    void openingRead();
    return () => { gate.alive = false; };
  });

  async function openingRead(): Promise<void> {
    let u: User;
    try {
      u = await api.get<User>('/api/auth/me', { skipAuthRedirect: true });
    } catch (e) {
      if (still(gate)) handleAuthError(e, gate);   // any other failure shows the form
      return;
    }
    if (!still(gate)) return;
    if (u.id !== forId) { void switchAccount(); return; }
    if (continued) return;
    session.user = u;
    if (u.full_name?.trim()) leave();
  }

  function onPhotoChange(c: PhotoChoice | null): void {
    // Remove with no known photo still deletes one an unanswered photo write may have saved.
    choice = c ?? (photoUnsure ? { kind: 'remove' } : null);
    preparing = null;                            // a refusal already seen no longer stops Continue
    photoError = null;
    photoFailed = false;
  }

  /** Save what is needed and go on; Skip photo leaves the photo out. */
  async function onContinue(skipPhoto = false): Promise<void> {
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed === '') { nameError = 'Enter your name'; return; }
    busy = true;
    nameError = null;
    try {
      if (!skipPhoto && preparing) {
        const waited = preparing;
        const ok = await waited;
        if (!still(gate)) return;
        if (preparing === waited) preparing = null;   // stops Continue once
        if (!ok) return;
      }
      if (savedName !== trimmed) {
        savedName = null;                        // a lost answer may still have saved this name
        continued = true;
        let u: User;
        try {
          u = await saveName(forId, trimmed);
        } catch (e) {
          if (!still(gate) || handleAuthError(e, gate)) return;
          nameError = nameRefusal(e);
          return;
        }
        if (!still(gate)) return;
        session.user = u;
        savedName = trimmed;
      }
      if (skipPhoto && photoUnsure) {
        // Owner ruling: Skip photo never deletes; it shows what the server stored.
        let u: User;
        try {
          u = await api.get<User>('/api/auth/me', { skipAuthRedirect: true });
        } catch (e) {
          if (!still(gate) || handleAuthError(e, gate)) return;
          leave();                               // only for display: go on without it
          return;
        }
        if (!still(gate)) return;
        if (u.id !== forId) { void switchAccount(); return; }
        session.user = u;
      }
      const c = skipPhoto ? null : choice;
      if (c) {
        photoError = null;
        let u: User;
        try {
          u = c.kind === 'new' ? await savePhoto(forId, c.blob) : await removePhoto(forId);
        } catch (e) {
          if (!still(gate) || handleAuthError(e, gate)) return;
          // A 4xx refused it; a lost answer or a 5xx may still have saved it.
          if (!(e instanceof ApiError && e.status < 500)) photoUnsure = true;
          photoError = failureText(e, 'Could not save your photo.');
          photoFailed = true;
          return;
        }
        if (!still(gate)) return;
        session.user = u;
        choice = null;
        photoUnsure = false;
      }
      leave();
    } finally {
      if (gate.alive) busy = false;
    }
  }
</script>

<div class="welcome">
  <div class="card">
    <h1>Welcome to {branding.name}</h1>
    <p class="subtitle">Enter your name as your teachers should see it.</p>
    <form novalidate onsubmit={(e) => { e.preventDefault(); void onContinue(); }}>
      <div class="field">
        <label class="label" for={fieldId}>Name</label>
        <input id={fieldId} class="input" name="full_name" bind:value={name} maxlength="200" aria-required="true"
               autocomplete="name" readonly={busy} aria-invalid={nameError ? 'true' : undefined}
               aria-describedby={nameError ? nameErrId : undefined} oninput={() => { nameError = null; }} />
        {#if nameError}<p id={nameErrId} class="err" role="alert">{nameError}</p>{/if}
      </div>
      <!-- A removal still to be saved stays out of the preview. -->
      <PhotoField photo={choice?.kind === 'remove' ? null : session.user?.photo ?? null} disabled={busy} onchange={onPhotoChange}
                  onpreparing={(p) => { preparing = p; }} />
      {#if photoError}<p class="err" role="alert">{photoError}</p>{/if}
      <div class="actions">
        <!-- Always focusable; onContinue returns at once while busy. -->
        <Button type="submit" loading={busy}>Continue</Button>
        {#if photoFailed}
          <Button variant="ghost" aria-disabled={busy} onclick={() => void onContinue(true)}>Skip photo</Button>
        {/if}
        <span class="spacer" aria-hidden="true"></span>
        <Button variant="ghost" onclick={() => void logout()}>Log out</Button>
      </div>
    </form>
  </div>
</div>

<style>
  /* The sign-in page's card. */
  .welcome { display: flex; justify-content: center; padding: var(--space-6) var(--space-3); }
  .card {
    width: 100%;
    max-width: 440px;
    box-sizing: border-box;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 28px;
    box-shadow: 0 1px 2px rgba(20, 24, 35, .06);
  }
  .card h1 { margin-bottom: 6px; overflow-wrap: anywhere; }
  .subtitle { font-size: 13px; line-height: 1.5; color: var(--muted); margin: 0 0 20px; }
  form { display: flex; flex-direction: column; gap: 20px; }
  .field { display: flex; flex-direction: column; gap: 6px; }
  .label { font-weight: 500; font-size: 12.5px; color: var(--text-3); }
  .input {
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
  .input[aria-invalid='true'] { border-color: var(--danger); }
  .err { margin: 0; font-size: 12.5px; color: var(--danger); }
  .actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .spacer { flex: 1; }
</style>
