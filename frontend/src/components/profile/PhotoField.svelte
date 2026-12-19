<script lang="ts" module>
  /** What to save: a new photo, the removal of the saved one, or (null) nothing. */
  export type PhotoChoice = { kind: 'new'; blob: Blob } | { kind: 'remove' };
</script>

<script lang="ts">
  // Photos §7: choose, preview round, choose another or remove; nothing is saved here.
  import { onDestroy } from 'svelte';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import { preparePhoto, PhotoPrepError, PHOTO_UNREADABLE } from '../../lib/photoPrep';

  type Props = {
    /** The saved photo's address, if any. */
    photo: string | null;
    disabled?: boolean;
    onchange: (choice: PhotoChoice | null) => void;
    /** Called when a picture starts being prepared; the promise answers false when it was refused. */
    onpreparing?: (done: Promise<boolean>) => void;
  };
  let { photo, disabled = false, onchange, onpreparing }: Props = $props();

  const uid = $props.id();
  const labelId = `${uid}-label`;
  const noteId = `${uid}-note`;
  let input: HTMLInputElement | undefined = $state();
  let chooseButton: HTMLButtonElement | undefined = $state();
  let chosenUrl = $state<string | null>(null);
  let removed = $state(false);
  let error = $state<string | null>(null);
  let status = $state('');
  let busy = $state(false);   // one picture is prepared at a time (memory on phones)
  let pickNo = 0;             // Remove or unmount drops a picture still being prepared

  const shown = $derived(chosenUrl ?? (removed ? null : photo));

  function dropChosen(): void {
    if (chosenUrl) URL.revokeObjectURL(chosenUrl);
    chosenUrl = null;
  }

  function openPicker(): void {
    if (!busy) input?.click();
  }

  function onPick(): void {
    const file = input?.files?.[0];
    if (input) input.value = '';     // the same file can be chosen again
    if (!file || busy) return;
    const mine = ++pickNo;
    error = null;
    status = '';
    busy = true;
    const done = preparePhoto(file).then(
      (blob) => {
        if (mine !== pickNo) return true;
        dropChosen();
        chosenUrl = URL.createObjectURL(blob);
        removed = false;
        status = 'New photo chosen.';
        onchange({ kind: 'new', blob });
        return true;
      },
      (e: unknown) => {
        if (mine !== pickNo) return true;
        error = e instanceof PhotoPrepError ? e.message : PHOTO_UNREADABLE;
        return false;
      },
    ).finally(() => {
      busy = false;
    });
    onpreparing?.(done);
  }

  function onRemove(): void {
    pickNo++;
    error = null;
    dropChosen();
    removed = photo !== null;        // nothing saved: back to the saved state
    onchange(photo ? { kind: 'remove' } : null);
    status = 'Photo removed.';
    chooseButton?.focus();           // Remove is gone; focus stays in the field
  }

  onDestroy(() => {
    pickNo++;                        // a late pick must not land
    dropChosen();
  });
</script>

<div class="photo-field" role="group" aria-labelledby={labelId} aria-describedby={noteId}>
  <span id={labelId} class="photo-label">Photo</span>
  <div class="photo-row">
    <span class="photo-preview"><Avatar src={shown} /></span>
    <div class="photo-actions">
      <!-- One button for both labels, so focus survives a pick. -->
      <Button variant={shown ? 'ghost' : 'secondary'} {disabled} loading={busy} aria-disabled={busy} bind:element={chooseButton}
              onclick={openPicker}>{shown ? 'Choose another' : 'Choose photo'}</Button>
      {#if shown}<Button variant="ghost" {disabled} onclick={onRemove}>Remove</Button>{/if}
    </div>
  </div>
  <input bind:this={input} class="photo-input" type="file" accept="image/*" tabindex="-1" aria-hidden="true"
         onchange={onPick} />
  {#if error}<p class="photo-error" role="alert">{error}</p>{/if}
  <p class="sr-only" role="status">{status}</p>
  <p id={noteId} class="photo-note">People in your courses can see this photo: your teachers, your group, and, if you teach, your students.</p>
</div>

<style>
  .photo-field { display: flex; flex-direction: column; gap: 8px; }
  .photo-label { font-weight: 500; font-size: 12.5px; color: var(--text-3); }
  .photo-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
  .photo-preview { --avatar: 72px; display: inline-flex; }
  .photo-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .photo-input { display: none; }
  .photo-error { margin: 0; color: var(--danger); font-size: 13px; }
  .photo-note { margin: 0; color: var(--muted); font-size: 13px; }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
</style>
