<script lang="ts">
  // Course admins (co-admins R5): the main admin manages the co-admins here; a co-admin reads the list.
  import { onDestroy, onMount, tick } from 'svelte';
  import Modal from '../ui/Modal.svelte';
  import Button from '../ui/Button.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import AskSlot from '../ui/AskSlot.svelte';
  import { ApiError, failureText, loadFailureText } from '../../lib/api';
  import {
    firstUsable, focusAfter, modalClose, modalPanel, repairFocus, settleTo, useModalAsk, type Ask,
  } from '../../lib/askInPlace.svelte';
  import {
    addCoAdmin, listCourseAdmins, personLine, personName, removeCoAdmin,
    type CourseAdminPerson, type CourseAdmins,
  } from '../../lib/courseAdmins';
  import type { Course } from '../../lib/types';

  let { course, onClose }: { course: Course; onClose: (accessLost: boolean) => void } = $props();

  const uid = $props.id();
  const labelId = `${uid}-label`;
  const errId = `${uid}-err`;
  const noteId = `${uid}-note`;
  const mailId = `${uid}-mail`;
  const WAIT = 'Wait for the request to finish';
  const NO_EMAIL = 'No email went out: email is not set up on this site. Ask the superuser to set it up.';

  let admins = $state.raw<CourseAdmins | null>(null);
  let loading = $state(false);
  let loadError = $state<string | null>(null);
  // Access lost: the server's sentence, shown alone.
  let lost = $state<string | null>(null);
  let email = $state('');
  let addError = $state<string | null>(null);
  // The last add's email could not go out.
  let noEmail = $state(false);
  // Only a 409 or 422 is about the address.
  let addInvalid = $state(false);
  let adding = $state(false);
  let removeError = $state<{ id: number; message: string } | null>(null);
  let alive = true;
  let emailEl = $state<HTMLInputElement>();
  let addEl = $state<HTMLButtonElement>();
  let lostCloseEl = $state<HTMLButtonElement>();
  onDestroy(() => { alive = false; });

  // The Remove question, drawn on the person's line; it goes with the dialog.
  const { own: removeAsk } = useModalAsk(labelId);
  const isMain = $derived(course.is_main_admin);
  const busy = $derived(adding || removeAsk.busy);
  const full = $derived(!!admins && admins.co_admins.length >= admins.max_co_admins);
  const describedBy = $derived([addError ? errId : '', noEmail ? mailId : '', full ? noteId : ''].filter(Boolean).join(' ') || undefined);

  const removeEl = (id: number | undefined) => (id === undefined ? null
    : modalPanel(labelId)?.querySelector<HTMLElement>(`li.co[data-id="${id}"] [data-action="remove-co-admin"]`) ?? null);

  // 403 or 404: replaced as main admin, removed, or the course is gone.
  const accessLost = (e: unknown): e is ApiError => e instanceof ApiError && (e.status === 403 || e.status === 404);
  async function loseAccess(e: ApiError) {
    removeAsk.dismiss();
    adding = false;
    loading = false;
    lost = e.displayMessage;
    await tick();
    if (alive) lostCloseEl?.focus();
  }

  /** A refused write's sentence: a 422 list's first message, else the server's own. */
  function refusalText(e: unknown, fallback: string): string {
    const first = e instanceof ApiError ? e.validationErrors()?.[0]?.msg : undefined;
    return first ? first.replace(/^Value error, /, '') : failureText(e, fallback);
  }

  async function load() {
    loading = true;
    try {
      const got = await listCourseAdmins(course.id);
      if (!alive) return;
      admins = got;
      loadError = null;
    } catch (e) {
      if (!alive) return;
      if (accessLost(e)) { void loseAccess(e); return; }
      loadError = loadFailureText(e);
    }
    loading = false;
    if (loadError !== null) return;
    // Try again went with the error: a focus left on it goes to the field, else to ×.
    await tick();
    if (alive) void repairFocus(emailEl, modalClose(labelId));
  }
  onMount(() => { void load(); });

  function close() {
    onClose(lost !== null);
  }
  function requestClose() {
    if (busy) return;
    // × and Esc while the question shows: back to its Cancel.
    if (removeAsk.open) { removeAsk.focusCancel(); return; }
    close();
  }

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (busy || full || removeAsk.open || !admins) return;
    const address = email.trim();
    if (!address) { emailEl?.focus(); return; }
    addError = null;
    addInvalid = false;
    noEmail = false;
    removeError = null;
    adding = true;
    try {
      const got = await addCoAdmin(course.id, address);
      if (!alive) return;
      admins = got;
      email = '';
      noEmail = got.email_result === 'email_off';
    } catch (err) {
      if (!alive) return;
      if (accessLost(err)) { void loseAccess(err); return; }
      addError = refusalText(err, 'Could not add the co-admin');
      addInvalid = err instanceof ApiError && (err.status === 409 || err.status === 422);
    } finally {
      adding = false;
    }
    // The field takes focus from Add co-admin, for the next address or a correction.
    await tick();
    if (!alive) return;
    if (document.activeElement === addEl) emailEl?.focus();
    else void repairFocus(emailEl);
  }

  async function remove(p: CourseAdminPerson) {
    const had = admins;
    if (busy || !isMain || !had) return;
    const courseId = course.id;
    const q: Ask = {
      warning: `Remove ${personName(p)} as a co-admin?`, confirmLabel: 'Remove', tone: 'danger', layout: 'row', align: 'end',
      confirmDataAction: 'confirm-remove-co-admin', key: p.id,
    };
    const a = await removeAsk.ask(q);
    if (a === 'cancel') { void focusAfter(() => removeEl(p.id)); return; }
    if (a !== 'confirm') return;
    removeError = null;
    noEmail = false;
    // Where focus goes after the removal: the next line's Remove, else the previous line's.
    const ids = had.co_admins.map((x) => x.id);
    const at = ids.indexOf(p.id);
    const nextId = ids[at + 1];
    const prevId = ids[at - 1];
    try {
      await removeCoAdmin(courseId, p.id);
    } catch (e) {
      if (!alive) return;
      if (accessLost(e)) { void loseAccess(e); return; }
      removeError = { id: p.id, message: failureText(e, 'Could not remove the co-admin') };
      void settleTo(removeAsk, q, () => removeEl(p.id));
      return;
    }
    if (!alive) return;
    try {
      const got = await listCourseAdmins(courseId);
      if (!alive) return;
      admins = got;
    } catch (e) {
      if (!alive) return;
      if (accessLost(e)) { void loseAccess(e); return; }
      // The removal stands: the list in hand, without that line.
      admins = { ...had, co_admins: had.co_admins.filter((x) => x.id !== p.id) };
    }
    // The question settles after the reload, so the targets are live again.
    void settleTo(removeAsk, q, () => firstUsable(removeEl(nextId), removeEl(prevId), emailEl, modalClose(labelId)));
  }
</script>

{#snippet head()}
  <h2 id={labelId} class="nm">Course admins</h2>
{/snippet}

{#snippet person(p: CourseAdminPerson)}
  <span class="pline">{personLine(p)}</span>
  {#if p.is_disabled}<span class="chip-disabled">disabled</span>{/if}
{/snippet}

<Modal labelledby={labelId} width={640} maxHeight={600} onRequestClose={requestClose} header={head}>
  {#if lost !== null}
    <p class="lost" role="alert">{lost}</p>
    <div class="lost-act">
      <Button variant="secondary" bind:element={lostCloseEl} onclick={close}>Close</Button>
    </div>
  {:else if loadError !== null}
    <ErrorState title="Could not load the course admins." message={loadError} onretry={() => void load()}
      retryLabel="Try again" retrying={loading} />
  {:else if !admins}
    <Skeleton rows={3} />
  {:else}
    <dl class="people">
      <dt>Main admin</dt>
      <dd class="main">
        {#if admins.main}{@render person(admins.main)}{:else}<span class="none">No main admin</span>{/if}
      </dd>
      <dt>Co-admins</dt>
      <dd class="co-admins">
        {#if admins.co_admins.length === 0}
          <span class="none">No co-admins</span>
        {:else}
          <ul class="co-list">
            {#each admins.co_admins as p (p.id)}
              {@const asking = removeAsk.current?.key === p.id}
              <!-- Frozen while another line asks. -->
              <li class="co" data-id={p.id} {@attach (el) => { el.toggleAttribute('inert', removeAsk.open && !asking); }}>
                <div class="co-line">
                  {@render person(p)}
                  {#if isMain && !asking}
                    <!-- Blocked, not disabled, while a request runs: focus stays put. -->
                    <Button variant="secondary" data-action="remove-co-admin" aria-label="Remove {personName(p)}"
                      aria-disabled={busy} title={busy ? WAIT : undefined} onclick={() => void remove(p)}>Remove</Button>
                  {/if}
                </div>
                {#if asking}
                  <!-- The question stands in for the line's Remove. -->
                  <div class="co-ask"><AskSlot ask={removeAsk} /></div>
                {/if}
                {#if removeError?.id === p.id}<p class="field-err" role="alert">{removeError.message}</p>{/if}
              </li>
            {/each}
          </ul>
        {/if}
      </dd>
    </dl>
    {#if isMain}
      <!-- novalidate: the server checks the address and its sentence shows under the field. -->
      <form class="add" novalidate onsubmit={add} {@attach (el) => { el.toggleAttribute('inert', removeAsk.open); }}>
        <div class="add-row">
          <!-- readonly, not disabled, while a request runs or the list is full: the field keeps focus. -->
          <input bind:this={emailEl} class={['plain-input', full && 'off']} type="email" name="email" autocomplete="off" autocapitalize="off"
            spellcheck="false" maxlength={254} placeholder="email address" aria-label="Email address"
            bind:value={email} readonly={busy || full}
            aria-invalid={addInvalid ? 'true' : undefined} aria-describedby={describedBy}
            oninput={() => { addError = null; addInvalid = false; noEmail = false; }} />
          <Button type="submit" loading={adding} aria-disabled={full} bind:element={addEl}>Add co-admin</Button>
        </div>
        {#if addError}<p id={errId} class="field-err" role="alert">{addError}</p>{/if}
        <!-- There before its text, so a screen reader announces the note. -->
        <p id={mailId} class="mail-note" role="status">{#if noEmail}{NO_EMAIL}{/if}</p>
        {#if full}<p id={noteId} class="add-note">A course can have at most {admins.max_co_admins} co-admins</p>{/if}
      </form>
    {/if}
  {/if}
</Modal>

<style>
  /* The look of VersionSettingsModal: its heading, its read-only list, its field. */
  .nm { flex: 1 1 auto; margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .people { display: grid; grid-template-columns: 132px 1fr; gap: 10px 12px; margin: 0; }
  /* A line is as tall as its Remove button, so the labels stay level with it. */
  .people dt { font-size: 12.5px; line-height: var(--control-h); color: var(--muted); }
  .people dd { margin: 0; min-width: 0; font-size: 13px; color: var(--text); }
  .main { display: flex; align-items: center; gap: 8px; min-height: var(--control-h); }
  .none { line-height: var(--control-h); color: var(--muted); }
  .co-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .co-line { display: flex; align-items: center; gap: 8px; min-height: var(--control-h); }
  /* The line's text takes the room, so Remove sits at the row's end. */
  .co-line .pline { flex: 1 1 auto; }
  .pline { min-width: 0; overflow-wrap: anywhere; }
  .co-ask { padding: 2px 0 6px; }
  /* SuperuserCourses' "disabled" chip. */
  .chip-disabled {
    display: inline-block;
    flex: none;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--state-disabled-bg);
    color: var(--state-disabled-fg);
    font-family: var(--font-mono);
    font-size: 10.5px;
  }
  /* The add row lines up with the list's second column. */
  .add { display: flex; flex-direction: column; gap: 4px; margin-left: 144px; }
  .add-row { display: flex; align-items: center; gap: 8px; }
  .plain-input {
    box-sizing: border-box;
    flex: 1 1 auto;
    min-width: 0;
    height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--control-font);
    caret-color: var(--primary);
  }
  .plain-input:focus-visible { outline: none; border: 1.5px solid var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
  .plain-input[aria-invalid="true"] { border: 1.5px solid var(--danger); }
  /* A full list: the field shows it takes no address. */
  .plain-input.off { background: var(--disabled-bg); }
  .field-err { margin: 0; font-size: 12px; color: var(--danger); }
  .add-note { margin: 0; font-size: 12px; color: var(--muted); }
  .lost { margin: 0; font-size: 13px; color: var(--text); }
  .lost-act { display: flex; justify-content: flex-end; }
  .mail-note { margin: 0; font-size: 12px; color: var(--muted); }
  /* The empty status region takes back the form's gap. */
  .mail-note:empty { margin-top: -4px; }
</style>
