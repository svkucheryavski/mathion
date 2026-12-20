<script lang="ts">
  // Set up D7: step 2, the Edit site name dialog's field, the Edit logo
  // dialog's upload, with all its checks (Branding D3-D6), and the time zone.
  // The values load fresh each time the step opens. Save and continue waits
  // for a chosen logo's decode, then saves the name, the logo and the zone,
  // each only when it differs, then "step 2 saved" (D4). A failure after a save
  // keeps what saved as the new starting point and retries only the rest (D3,
  // Users/Courses D24). The header shows a save at once, as on Branding (D14).
  import StepCard from './StepCard.svelte';
  import SiteNameField from '../fields/SiteNameField.svelte';
  import TimeZoneField from '../fields/TimeZoneField.svelte';
  import LogoPicker from '../fields/LogoPicker.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import ErrorState from '../../ui/ErrorState.svelte';
  import { SiteNameForm } from '../../../lib/panelForms/siteNameForm.svelte';
  import { TimeZoneForm } from '../../../lib/panelForms/timeZoneForm.svelte';
  import { LogoPick, type SavedImage } from '../../../lib/panelForms/logoPick.svelte';
  import { ApiError } from '../../../lib/api';
  import { applyBranding } from '../../../lib/branding.svelte';
  import { tooLargeSentence } from '../../../lib/uploadLimit.svelte';
  import {
    getBranding, getSettings, panelError, saveImage, saveSite, saveSiteName, type PanelBranding, type PanelSettings,
  } from '../../../lib/superuser';
  import { setupSaved, type StepProps } from '../../../lib/setup';
  import { useStepGuards } from '../../../lib/stepGuards.svelte';

  let { token, setup, onAuth, onDone, back, skip, moveError, onHold }: StepProps = $props();

  const uid = $props.id();
  let name = $state.raw<SiteNameForm | null>(null);
  let logo = $state.raw<LogoPick | null>(null);
  let zone = $state.raw<TimeZoneForm | null>(null);
  let loadError = $state<string | null>(null);
  /** A save succeeded; "step 2 saved" is still to send (D3). */
  let due = $state(false);

  const savedLogo = (b: PanelBranding): SavedImage =>
    b.logo && b.public.logo ? { ...b.logo, version: b.public.logo.version } : null;

  const zoneForm = (s: PanelSettings) => new TimeZoneForm(s.site.time_zone, s.site.time_zones);

  async function load(): Promise<void> {
    loadError = null;
    try {
      const [b, s] = await Promise.all([getBranding(token), getSettings(token)]);
      zone = zoneForm(s);
      name = new SiteNameForm(b.name);
      logo = new LogoPick('logo', savedLogo(b));
    } catch (e) {
      loadError = panelError(e, onAuth);
    }
  }
  void load();

  const step = $derived(setup.state?.steps[1] ?? null);
  const done = $derived(step?.done ?? false);
  const busy = $derived(setup.busy || setup.saving);
  const edited = $derived((name?.changed ?? false) || (logo?.changed ?? false));
  const changed = $derived(edited || (zone?.changed ?? false));
  // The browser's zone, chosen for a site with none, is saved but is no change.
  const toSave = $derived(edited || (zone?.savable ?? false));
  // Branding D5: a chosen logo is ready once checked and decoded.
  const ready = $derived(toSave && (!logo?.changed || logo.ready));
  const mode = $derived.by((): 'save' | 'continue' | 'none' => {
    if (!name || !logo || !zone) return 'none';
    return done && !toSave && !due ? 'continue' : 'save';
  });
  // D7: the reason speaks of the saved name, so it hides while the form
  // differs, and while "step 2 saved" is still to send.
  const reason = $derived(!done && !changed && !due ? step?.reason ?? null : null);

  function clearErrors(): void {
    if (name) name.error = null;
    if (logo) logo.error = null;
    if (zone) zone.error = null;
  }
  // D3: unsaved changes ask before leaving; Discard puts the loaded values back.
  useStepGuards({
    setup: () => setup, onHold: (h) => onHold(h), moveError: () => moveError,
    dirty: () => changed,
    discard: () => {
      if (name) name = new SiteNameForm(name.saved);
      if (logo) logo = new LogoPick('logo', logo.saved);
      if (zone) zone = new TimeZoneForm(zone.saved, zone.zones);
    },
    held: () => !!name?.error || !!logo?.error || !!zone?.error,
    clearErrors,
  });

  // D7 (U4): Remove drops a chosen logo; the saved one stays.
  function removeLogo(): void {
    if (logo) logo = new LogoPick('logo', logo.saved);
  }

  /** D14: the header, title and icons show a save at once. */
  function show(b: PanelBranding): void {
    void applyBranding(b.public, document);
  }

  async function sendSaved(): Promise<void> {
    // All of them: an older logo sentence would hide this write's (it shows first).
    clearErrors();
    try {
      const s = await setup.write(() => setupSaved(token, 2));
      due = false;
      onDone(s);
    } catch (e) {
      const message = panelError(e, onAuth);
      if (name) name.error = message;
      // D13: a save may have marked the step kept; a re-read updates the marks.
      if (message !== null) void setup.read();
    }
  }

  async function onSave(): Promise<void> {
    if (busy || !name || !logo || !zone) return;
    // D3: after a half-save only "step 2 saved" is retried, unless the form
    // changed since: then what changed is saved first.
    if (mode === 'continue' || (due && !toSave)) { await sendSaved(); return; }
    if (!ready) return;
    const pending = logo.pending;
    clearErrors();
    let failed: SiteNameForm | LogoPick | TimeZoneForm = name;
    setup.saving = true;
    try {
      if (name.changed) {
        const b = await saveSiteName(token, name.body());
        show(b);
        name = new SiteNameForm(b.name);
        due = true;
      }
      failed = logo;
      if (pending) {
        const b = pending.kind === 'reset'
          ? await saveImage(token, 'logo', 'reset')
          : await saveImage(token, 'logo', pending.file.bytes, pending.file.name);
        show(b);
        logo = new LogoPick('logo', savedLogo(b));
        due = true;
      }
      failed = zone;
      if (zone.savable) {
        zone = zoneForm(await saveSite(token, zone.body()));
        due = true;
      }
    } catch (e) {
      const message = failed === logo && e instanceof ApiError && e.status === 413 ? tooLargeSentence(e) : panelError(e, onAuth);
      failed.error = message;
      // D5a: the sequence ended; after a half-save a re-read updates the marks.
      if (due && message !== null) void setup.read();
      return;
    } finally {
      setup.saving = false;
    }
    await sendSaved();
  }
</script>

<StepCard n={2} title="Site name and logo" note="Shown in every page's header and in emails."
  error={logo?.error ?? name?.error ?? zone?.error ?? moveError} {busy} {mode} canSave={ready || (due && !toSave)}
  onBack={back} onSkip={done ? undefined : skip} onSave={() => void onSave()}>
  {#if loadError !== null}
    <ErrorState title="Could not load this step." message={loadError} onretry={() => void load()} retryLabel="Try again" />
  {:else if !name || !logo || !zone}
    <Skeleton rows={3} label="Loading…" />
  {:else}
    {#if reason}<p class="ss-reason">{reason}</p>{/if}
    <!-- D3a: every edit notes the time for the keep-alive. -->
    <div class="ss-fields" oninput={() => setup.noteEdit()} onchange={() => setup.noteEdit()}
      onclick={() => setup.noteEdit()} role="presentation">
      <SiteNameField form={name} {uid} {busy} />
    </div>
    <div class="ss-fields ss-zone" onchange={() => setup.noteEdit()} onclick={() => setup.noteEdit()} role="presentation">
      <TimeZoneField form={zone} {uid} {busy} />
    </div>
    <p class="ss-sub">Logo (optional)</p>
    <div class="ss-fields" onchange={() => setup.noteEdit()} onclick={() => setup.noteEdit()} role="presentation">
      <LogoPicker form={logo} {busy} onRemove={removeLogo} />
    </div>
  {/if}
</StepCard>

<style>
  .ss-fields { display: flex; flex-direction: column; gap: 6px; }
  .ss-zone { margin-top: 10px; }
  .ss-reason { margin: 0; font-size: 12.5px; color: var(--gold-text); }
  .ss-sub { margin: 10px 0 0; font-size: 13px; font-weight: 600; color: var(--text); }
</style>
