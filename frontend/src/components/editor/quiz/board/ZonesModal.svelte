<script lang="ts">
  // The board's zones on the large picture, with fields for the selected zone; Save sends the zone list.
  import { flushSync, getContext, tick, untrack } from 'svelte';
  import Modal from '../../../ui/Modal.svelte';
  import { useBoardDialog } from '../../../../lib/dnd/boardDialog.svelte';
  import Button from '../../../ui/Button.svelte';
  import AskSlot from '../../../ui/AskSlot.svelte';
  import BoardPicture from './BoardPicture.svelte';
  import ZoneName from './ZoneName.svelte';
  import { firstUsable, focusIsFree, modalClose, modalPanel } from '../../../../lib/askInPlace.svelte';
  import { FORBIDDEN_TITLE, WAIT_TITLE } from '../../../../lib/quizEdits.svelte';
  import { QUIZ_CTX, type QuizCtx } from '../../../../lib/quizContext';
  import { MAX_ZONES, drawnZone, fromPercent, movedZone, newZone, normaliseZone, resizedZone, shownFrame, toPercent, zoneCore, type AuthorBoard, type AuthorZone } from '../../../../lib/dnd/authoring';
  import { innerBox } from '../../../../lib/dnd/drag';
  import { pointToBoard, zoneAt } from '../../../../lib/dnd/board';
  import { appZoom, rectScale } from '../../../../lib/tipSpace';
  import { STALE_BOARD, type BoardSave } from '../../../../lib/dnd/boardSave';
  import type { AuthoringQuestion } from '../../../../lib/quizAuthoring';
  import { pushToast } from '../../../../stores/toasts.svelte';
  import { scrollIntoSight } from '../../../../lib/panelForms/scrollIntoSight';

  let { q, n, board, select, added, busy, save, onClose }: {
    q: AuthoringQuestion; n: number; board: AuthorBoard;
    select: string | null;       // the zone selected on open
    added: AuthorZone | null;    // a new zone from "+ Add zone", selected
    busy: boolean;               // the card is saving something
    save: BoardSave; onClose: (refocus: boolean, saved: boolean) => void;
  } = $props();
  const ctx = getContext<QuizCtx>(QUIZ_CTX);
  const uid = $props.id();
  const labelId = `${uid}-title`;
  const qid = untrack(() => q.id);

  const PICTURE_CHANGED = 'The picture changed meanwhile. Check the zones and save again.';
  const PICTURE_REMOVED = 'The picture was removed meanwhile. Choose a picture first.';
  type Side = 'x' | 'y' | 'w' | 'h';
  const FIELDS: { name: string; label: string; side: Side }[] = [
    { name: 'left', label: 'Left', side: 'x' }, { name: 'top', label: 'Top', side: 'y' },
    { name: 'width', label: 'Width', side: 'w' }, { name: 'height', label: 'Height', side: 'h' },
  ];

  // Whole numbers inside the picture, texts trimmed: the form a Save sends.
  const tidy = (z: AuthorZone): AuthorZone => zoneCore(normaliseZone({ ...z, label: z.label.trim(), description: z.description.trim() }));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  // The zones as last loaded: the "before" of the next Save.
  let loaded = $state<AuthorZone[]>(untrack(() => board.zones.map(zoneCore)));
  // The picture the zones were drawn on: a Save names it.
  let drawnOn = untrack(() => board.background?.file ?? null);
  let zones = $state<AuthorZone[]>(untrack(() => [...board.zones.map(zoneCore), ...(added ? [zoneCore(added)] : [])]));
  let selected = $state<string | null>(untrack(() => added?.key ?? select));
  // An untouched new zone is no unsaved work: closing does not ask.
  const addedAtOpen = untrack(() => (added ? tidy(zoneCore(added)) : null));
  let saving = $state(false);
  let saveEl = $state<HTMLButtonElement>();
  let error = $state<string | null>(null);
  let note = $state<string | null>(null);
  // A percent field whose typed text is not applied yet.
  let typing = $state<string | null>(null);
  // The percent field whose entry was refused or adjusted since the last key or pointer press.
  let flagged: string | null = null;

  const stored = (key: string | null) => loaded.some((z) => z.key === key);
  // A new zone leaves the list and the Save when the block was published or the board filled up meanwhile.
  const list = $derived.by(() => {
    let room = ctx.canStruct ? MAX_ZONES - loaded.length : 0;
    return zones.filter((z) => stored(z.key) || room-- > 0);
  });
  const listed = (key: string | null) => list.some((z) => z.key === key);
  const leftOut = $derived(list.length < zones.length);
  const value = $derived(list.map(tidy));
  // Stored texts may carry spaces: both sides compare tidy.
  const changed = $derived(!same(value, loaded.map(tidy)));
  // What closing would lose: anything but the stored zones and an untouched new one.
  const baseline = $derived([...loaded.map(tidy), ...(addedAtOpen && !stored(addedAtOpen.key) && listed(addedAtOpen.key) ? [addedAtOpen] : [])]);
  const dirty = $derived(typing !== null || !same(value, baseline));
  const at = $derived(list.findIndex((z) => z.key === selected));
  const sel = $derived(at >= 0 ? list[at]! : null);
  // The selected zone's place in the full list, for edits.
  const zi = $derived(zones.findIndex((z) => z.key === selected));
  const shown = $derived({ ...board, zones: value });
  // A zone drawn here cannot be saved once the picture is gone.
  const pictureGone = $derived(board.background === null && value.some((z) => !stored(z.key)) ? PICTURE_REMOVED : null);
  const saveReason = $derived(!ctx.canText ? FORBIDDEN_TITLE : busy && !saving ? WAIT_TITLE : pictureGone);
  // The picture's going says why Save is off, over an older alert.
  const shownError = $derived(pictureGone ?? error);
  const d = useBoardDialog({
    labelId, ctx, id: `qzones-${qid}`,
    dirty: () => dirty, saving: () => saving, close: (refocus) => onClose(refocus, false),
    cancelEl: () => cancelEl, submit: () => void submit(),
    start: () => endPress(true), flush: () => applyActive(), released: () => unlisten(),
  });
  const { footAsk, page, here, alive, requestClose, hold } = d;
  const asking = $derived(d.asking);
  let cancelEl = $state<HTMLButtonElement>();
  const FIRST = '.zones-panel input[name="label"], input[name="zone"]:checked, input[name="zone"]';
  const firstEl = () => {
    const p = modalPanel(labelId);
    for (const s of FIRST.split(', ')) { const el = p?.querySelector<HTMLElement>(s); if (el) return el; }
    return null;
  };

  // R10: before a lost right disables Save or takes a new zone away, focus moves to a field that stays.
  $effect.pre(() => {
    const fresh = (key: string | null) => key !== null && !listed(key);
    const zoneGoes = zones.some((z) => fresh(z.key));
    if (ctx.canText && !zoneGoes) return;
    const a = document.activeElement;
    const p = modalPanel(labelId);
    if (!(a instanceof HTMLElement) || asking || !p?.contains(a)) return;
    const onGone = zoneGoes && ((a instanceof HTMLInputElement && a.name === 'zone' && fresh(a.value)) || (!!a.closest('.zones-panel') && fresh(selected)));
    const onSave = !ctx.canText && a !== cancelEl && !!a.closest('footer.modal-foot');
    if (!onGone && !onSave) return;
    const radios = [...p.querySelectorAll<HTMLInputElement>('input[name="zone"]')].filter((r) => !fresh(r.value));
    const stays = onGone ? radios.find((r) => r.checked) ?? radios[0] : (fresh(selected) ? null : firstEl()) ?? radios[0];
    // A zone or field that stays holds focus even while saving; else Cancel, else the panel itself.
    (stays ?? firstUsable(cancelEl) ?? p).focus();
  });

  // A typed percent applies on Enter or blur; the field then shows what the zone took.
  function apply(side: Side, label: string, el: HTMLInputElement) {
    typing = null;
    flagged = null;
    if (zi < 0) return;
    const cur = zones[zi]!;
    const raw = el.value.trim();
    const v = fromPercent(raw);
    if (v === null) {
      if (raw !== toPercent(cur[side])) {
        note = raw === '' ? `Type a percent such as 12.5. ${label} stays ${toPercent(cur[side])}.`
          : `"${raw}" is not a number: type a percent such as 12.5, with a point. ${label} stays ${toPercent(cur[side])}.`;
        flagged = el.name;
      }
      el.value = toPercent(cur[side]);
      return;
    }
    // Nothing changed: an earlier note stays.
    if (v === cur[side]) { el.value = toPercent(v); return; }
    const wanted = { ...cur, [side]: v };
    const next = normaliseZone(wanted);
    zones[zi] = next;
    const adjusted = (['x', 'y', 'w', 'h'] as const).some((s) => next[s] !== wanted[s]);
    note = adjusted ? 'A zone stays inside the picture, each side at least 1 %: the numbers were adjusted.' : null;
    if (adjusted) flagged = el.name;
    el.value = toPercent(next[side]);
  }
  // A field still being typed in when Save is pressed.
  function applyActive() {
    const a = document.activeElement;
    const f = a instanceof HTMLInputElement ? FIELDS.find((x) => x.name === a.name && a.closest('.zones-panel')) : undefined;
    if (f && modalPanel(labelId)?.contains(a)) apply(f.side, f.label, a as HTMLInputElement);
  }

  // Zones a failed Save tried to change: it may be stored, so the next reload shows them as stored.
  const touched = new Set<string>();

  // After a stale Save: a zone changed since the dialog loaded, or touched, shows the stored version; other edits and new zones stay.
  function reloadZones() {
    const before = loaded;
    const fresh = board.zones.map(zoneCore);
    const at = (list: AuthorZone[], key: string) => list.find((x) => x.key === key);
    const theirs = (z: AuthorZone) => { const b = at(before, z.key); return !b || !same(tidy(z), tidy(b)) || touched.has(z.key); };
    // A note on the selected zone goes when it now shows the stored version.
    if (fresh.some((z) => z.key === selected && theirs(z))) { note = null; flagged = null; }
    zones = [
      ...fresh.map((z) => (theirs(z) ? z : at(zones, z.key) ?? z)),
      // New here and not stored; a zone deleted elsewhere drops out.
      ...zones.filter((z) => !at(before, z.key) && !at(fresh, z.key)),
    ];
    touched.clear();
    loaded = fresh;
    drawnOn = board.background?.file ?? null;
    if (!zones.some((z) => z.key === selected)) selected = null;
  }

  async function submit() {
    if (saving || saveReason !== null || asking) return;
    // Ctrl+S during a drag keeps the zone where it is.
    endPress(true);
    applyActive();
    // An entry this Save got refused or adjusted is shown first: Save again sends.
    if (flagged !== null) {
      const el = modalPanel(labelId)?.querySelector<HTMLElement>(`.zones-panel [name="${flagged}"]`);
      flagged = null;
      el?.focus();
      return;
    }
    if (!changed) { onClose(true, false); return; }
    // Another picture came in after these zones were drawn: the author checks them first.
    const shownFile = board.background?.file ?? null;
    if (shownFile !== null && shownFile !== drawnOn) {
      drawnOn = shownFile;
      error = PICTURE_CHANGED;
      // Off Save, so a held Enter cannot press it again.
      firstUsable(firstEl(), cancelEl, modalClose(labelId))?.focus();
      return;
    }
    error = null;
    // Cancel and × are disabled while saving: focus leaves them first (never <body>).
    const a = document.activeElement;
    if (a !== null && (a === cancelEl || a === modalClose(labelId))) firstEl()?.focus();
    saving = true;
    const sent = value;
    const from = loaded;
    const r = await save({ part: 'zones', before: from, value: sent, picture: { file: drawnOn } }, { ask: footAsk, still: () => d.mounted });
    saving = false;
    if (r.kind === 'failed') {
      const at = (list: AuthorZone[], k: string) => list.find((x) => x.key === k);
      for (const z of sent) { const b = at(from, z.key); if (!b || !same(tidy(z), tidy(b))) touched.add(z.key); }
      for (const b of from) if (!at(sent, b.key)) touched.add(b.key);
    }
    if (!d.mounted) {
      // The dialog went: the author must still learn it was not saved.
      if (r.kind === 'failed') pushToast(r.message, 'error');
      if (r.kind === 'reloaded') pushToast(STALE_BOARD, 'error');
      return;
    }
    if (r.kind === 'saved') { if (alive()) onClose(true, true); return; }
    if (r.kind === 'reloaded') {
      const was = drawnOn;
      reloadZones();
      // A reload that brings another picture says so.
      error = drawnOn !== null && drawnOn !== was ? PICTURE_CHANGED : STALE_BOARD;
    } else if (r.kind === 'failed') {
      error = r.message;
    }
    // Off Save too, so a held Enter cannot send it again.
    await tick();
    if (!d.mounted || !(focusIsFree() || document.activeElement === saveEl)) return;
    firstUsable(firstEl(), cancelEl, modalClose(labelId))?.focus();
  }

  // A press on the large picture draws on empty space, moves a zone, or resizes the selected one by its corner.
  type Mode = 'draw' | 'move' | 'resize' | 'clear';
  type Press = { id: number; type: string; mode: Mode; key: string | null; x: number; y: number; fx: number; fy: number;
                 going: boolean; start: AuthorZone | null; had: string | null };
  const TRAVEL = 4;   // px before a press draws or moves
  const HANDLE = 12;  // the corner handle, layout px
  const SLIP = 200;   // a drawn zone under 2 % on both sides was a slip
  const CURSOR: Record<Mode, string> = { draw: 'crosshair', move: 'move', resize: 'nwse-resize', clear: 'default' };
  let press: Press | null = null;
  // Before the picture's going disables Save, focus moves to the first field.
  $effect.pre(() => {
    // A field holds focus even while saving; else Cancel, else the panel (as R10).
    if (pictureGone !== null && saveEl && document.activeElement === saveEl) (firstEl() ?? firstUsable(cancelEl) ?? modalPanel(labelId))?.focus();
  });
  // Until the first edit, nothing is drawn yet: a refreshed picture is the one drawn on.
  const followPicture = () => {
    const shown = board.background?.file ?? null;   // read first: the effect always tracks the picture
    if (!changed && typing === null && press === null) drawnOn = shown;
  };
  $effect.pre(followPicture);
  let picEl = $state<HTMLElement>();
  let cursor = $state('default');
  const canDraw = $derived(ctx.canStruct && list.length < MAX_ZONES && board.background !== null);

  // The picture's inner box as it is now, and the pointer's scale into its space.
  function measure() {
    const el = picEl?.querySelector<HTMLElement>('.board-pic');
    if (!el) return null;
    // Older Safari reports the box unzoomed: bring the pointer into the box's space.
    const zoom = appZoom();
    const s = rectScale(zoom);
    return { s, k: s / zoom, box: innerBox(el, s) };
  }

  // What a press at this pointer position would do.
  function aim(clientX: number, clientY: number) {
    const m = measure();
    if (m === null) return null;
    const { s, k, box } = m;
    const at = pointToBoard(clientX * k, clientY * k, box);
    if (at === null) return null;
    const cur = value.find((z) => z.key === selected);
    const cx = cur ? box.left + ((cur.x + cur.w) / 10000) * box.width : 0;
    const cy = cur ? box.top + ((cur.y + cur.h) / 10000) * box.height : 0;
    const px = clientX * k;
    const py = clientY * k;
    const corner = !!cur && px >= cx - HANDLE * s && px <= cx && py >= cy - HANDLE * s && py <= cy;
    const key = corner ? cur!.key : zoneAt(value, at.fx, at.fy);
    const mode: Mode = corner ? 'resize' : key !== null ? 'move' : canDraw ? 'draw' : 'clear';
    return { at, key, mode };
  }

  function onHover(e: PointerEvent) {
    if (press === null) cursor = CURSOR[aim(e.clientX, e.clientY)?.mode ?? 'clear'];
  }

  function onPress(e: PointerEvent) {
    if (press !== null || saving || e.button !== 0 || e.isPrimary === false) return;
    const a = aim(e.clientX, e.clientY);
    if (a === null) return;
    // A percent being typed goes to its own zone before the press selects another.
    const f = document.activeElement;
    if (f instanceof HTMLElement && f.closest('.zones-panel')) {
      modalPanel(labelId)?.focus();
      // The fields take the applied entry now, so they then show the pressed zone's numbers.
      flushSync();
    }
    press = { id: e.pointerId, type: e.pointerType, mode: a.mode, key: a.key, x: e.clientX, y: e.clientY, fx: a.at.fx, fy: a.at.fy,
              going: false, start: null, had: selected };
    cursor = CURSOR[a.mode];
    if (a.key !== null && a.key !== selected) { selected = a.key; note = null; }
    window.addEventListener('pointermove', onDrag);
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onStray, true);
    window.addEventListener('selectstart', noSelect, true);
  }

  function onDrag(e: PointerEvent) {
    const p = press;
    if (p === null || e.pointerId !== p.id) return;
    // A lost pointerup: a mouse or pen moves with the main button up.
    if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && (e.buttons & 1) === 0) { endPress(true); return; }
    follow(p, e);
  }

  // The zone follows the pointer from the press point.
  function follow(p: Press, e: PointerEvent) {
    if (!p.going) {
      if (p.mode === 'clear' || Math.hypot(e.clientX - p.x, e.clientY - p.y) < TRAVEL) return;
      // The picture went during the press: nothing is drawn, as after a short press.
      if (p.mode === 'draw' && board.background === null) { endPress(true); return; }
      p.going = true;
      if (p.mode === 'draw') {
        const z = newZone(zones.map((x) => x.key));
        zones.push(z);
        p.key = z.key;
        selected = z.key;
        note = null;
      }
      // Taken now, after a field's blur applied its entry.
      const i = zones.findIndex((x) => x.key === p.key);
      p.start = i < 0 ? null : zoneCore(zones[i]!);
    }
    const i = zones.findIndex((x) => x.key === p.key);
    // The pointer is measured now (a scrollbar can narrow the picture mid-press); the pressed point stays on the picture.
    const m = measure();
    if (i < 0 || p.start === null || m === null || m.box.width <= 0 || m.box.height <= 0) { endPress(true); return; }
    const fx = ((e.clientX * m.k - m.box.left) / m.box.width) * 10000;
    const fy = ((e.clientY * m.k - m.box.top) / m.box.height) * 10000;
    const next = p.mode === 'draw' ? drawnZone(p.start, p.fx, p.fy, fx, fy)
      : p.mode === 'move' ? movedZone(p.start, fx - p.fx, fy - p.fy) : resizedZone(p.start, fx - p.fx, fy - p.fy);
    // A note about the selected zone's numbers goes once they change.
    if (p.key === selected && !sameBox(next, zones[i]!)) note = null;
    zones[i] = next;
  }

  function onRelease(e: PointerEvent) {
    if (press === null || e.pointerId !== press.id) return;
    // The release point counts, even with no move reported there.
    follow(press, e);
    endPress(true);
  }
  function onCancel(e: PointerEvent) {
    if (press !== null && e.pointerId === press.id) endPress(false);
  }
  const onBlur = () => endPress(false);
  // Escape during a press puts the zone back; the dialog stays.
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || press === null) return;
    e.preventDefault();
    endPress(false);
  }
  // A new press of the same pointer, or a new primary one of its type, means the release was lost.
  function onStray(e: PointerEvent) {
    if (press !== null && (e.pointerId === press.id || (e.isPrimary === true && e.pointerType === press.type))) endPress(true);
  }

  // During a press, Safari still selects the text beside the picture.
  const noSelect = (e: Event) => e.preventDefault();

  function unlisten() {
    window.removeEventListener('pointermove', onDrag);
    window.removeEventListener('pointerup', onRelease);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointerdown', onStray, true);
    window.removeEventListener('selectstart', noSelect, true);
  }

  // Ends a press: keep what it did, or put everything back as before it.
  function endPress(keep: boolean) {
    const p = press;
    if (p === null) return;
    press = null;
    unlisten();
    try {
      if (!keep) {
        const i = zones.findIndex((z) => z.key === p.key);
        // A note goes when the zone's numbers or the selected zone change back.
        if (p.had !== selected || (p.key === selected && p.going && p.start && i >= 0 && !sameBox(p.start, zones[i]!))) note = null;
        if (p.going && p.mode === 'draw') drop(p.key);
        else if (p.going && p.start && i >= 0) zones[i] = p.start;
        choose(p.had);
        return;
      }
      // A zone drawn by a slip of the hand goes: the press counts as a short one.
      const drawn = p.going && p.mode === 'draw' ? zones.find((z) => z.key === p.key) : undefined;
      // A zone drawn while the picture went goes too.
      const slip = !!drawn && ((drawn.w < SLIP && drawn.h < SLIP) || board.background === null);
      if (slip) drop(p.key);
      // A short press on empty space, or any press where nothing can be drawn, only clears the selection.
      if (slip || (!p.going && (p.mode === 'draw' || p.mode === 'clear'))) { choose(null); note = null; }
    } finally {
      // A press that changed nothing drew nothing: the shown picture is the one drawn on.
      followPicture();
    }
  }
  // A dropped zone's radio gives focus to the panel first (never <body>).
  function drop(key: string | null) {
    const a = document.activeElement;
    if (a instanceof HTMLInputElement && a.name === 'zone' && a.value === key) modalPanel(labelId)?.focus();
    zones = zones.filter((z) => z.key !== key);
  }
  // With no zone selected the fields go: focus leaves them first (never <body>).
  const sameBox = (a: AuthorZone, b: AuthorZone) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

  function choose(key: string | null) {
    const a = document.activeElement;
    if (key === null && a instanceof HTMLElement && a.closest('.zones-panel')) modalPanel(labelId)?.focus();
    selected = key;
  }
</script>

<svelte:window onkeydown={d.onKeydown} onkeydowncapture={() => { flagged = null; }} onpointerdowncapture={() => { flagged = null; }} />

{#snippet head()}
  <h2 id={labelId} class="zones-title">Zones · question {n}</h2>
{/snippet}

{#snippet foot()}
  <span class="zones-gap"></span>
  {#if footAsk.open}
    <AskSlot ask={footAsk} />
  {:else if here()}
    <AskSlot ask={page!.ask} />
  {:else}
    <Button variant="ghost" disabled={saving} bind:element={cancelEl} onclick={() => void requestClose('cancel')}>Cancel</Button>
    <!-- The second click of a double click is no second, deliberate Save. -->
    <Button variant="primary" loading={saving} disabled={saveReason !== null} title={saveReason ?? undefined}
            bind:element={saveEl} onclick={(e: MouseEvent) => { if (e.detail <= 1) void submit(); }}>Save</Button>
  {/if}
{/snippet}

<Modal
  labelledby={labelId}
  width={1100}
  onRequestClose={() => void requestClose('x')}
  bodyInert={asking}
  closeDisabled={saving}
  autofocusSelector={FIRST}
  header={head}
  footer={foot}
>
  <div class="zones-dialog">
    <div class="zones-picture" style="max-width: calc(60vh * {shownFrame(shown).width} / {shownFrame(shown).height})">
      <!-- The pointer way; the list and the fields are the keyboard way. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="zones-pic" style:cursor={cursor} bind:this={picEl} onpointerdown={onPress} onpointermove={onHover}>
        <BoardPicture board={shown} src={ctx.assetContext.fileSrc} {selected} handle />
      </div>
      <p class="zones-hint">{canDraw
        ? 'Drag on an empty spot to draw a zone. Drag a zone to move it, and its corner to resize it.'
        : ctx.canStruct && board.background === null
          ? 'Choose a picture first to draw new zones. Drag a zone to move it, and its corner to resize it.'
        : ctx.canStruct
          ? `A board takes at most ${MAX_ZONES} zones, so no more can be drawn. Drag a zone to move it, and its corner to resize it.`
          : 'Drag a zone to move it, and its corner to resize it.'}</p>
    </div>
    <div class="zones-side">
      {#if shownError}<p class="zones-err" role="alert" {@attach scrollIntoSight(shownError)}>{shownError}</p>{/if}
      {#if leftOut}
        <p class="zones-note zones-left-out" role="status" {@attach scrollIntoSight(leftOut)}>{ctx.canStruct
          ? `Zones were added elsewhere meanwhile and a board takes at most ${MAX_ZONES} zones, so the new zone was left out.`
          : 'This block was published meanwhile, so the new zone was left out: zones can be added only in a draft block.'}</p>
      {/if}
      <fieldset class="zones-list">
        <legend class="zones-label">Zones</legend>
        {#each list as z, i (z.key)}
          <label class="zones-choice">
            <input type="radio" name="zone" value={z.key} checked={z.key === selected} aria-disabled={saving ? 'true' : undefined}
                   onclick={hold} onchange={() => { selected = z.key; note = null; }} />
            <ZoneName number={i + 1} label={z.label} />
          </label>
        {:else}
          <p class="zones-hint">No zones yet.</p>
        {/each}
      </fieldset>
      <div class="zones-panel">
        {#if sel}
          <p class="zones-name">Zone {at + 1}</p>
          <label class="zones-field">
            <span class="zones-label">Label</span>
            <input class="zones-input" type="text" name="label" maxlength="200" readonly={saving}
                   value={sel.label} oninput={(e) => { zones[zi]!.label = e.currentTarget.value; }} />
          </label>
          <label class="zones-field">
            <span class="zones-label">Description</span>
            <textarea class="zones-input" name="description" rows="2" maxlength="500" readonly={saving}
                      value={sel.description} oninput={(e) => { zones[zi]!.description = e.currentTarget.value; }}></textarea>
          </label>
          <div class="zones-nums">
            {#each FIELDS as f (f.name)}
              <label class="zones-field">
                <span class="zones-label">{f.label} %</span>
                <input class="zones-input" type="text" inputmode="decimal" name={f.name} maxlength="12" readonly={saving}
                       value={toPercent(sel[f.side])} onblur={(e) => apply(f.side, f.label, e.currentTarget)}
                       oninput={(e) => { typing = e.currentTarget.value.trim() !== toPercent(sel[f.side]) ? f.name : null; }}
                       onkeydown={(e) => {
                         if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); apply(f.side, f.label, e.currentTarget); }
                       }} />
              </label>
            {/each}
          </div>
          <p class="zones-note zones-said" role="status" {@attach note ? scrollIntoSight(note) : null}>{note}</p>
        {:else if list.length > 0}
          <p class="zones-hint">Choose a zone in the list to change it.</p>
        {/if}
      </div>
    </div>
  </div>
</Modal>

<style>
  .zones-title { margin: 0; margin-right: auto; font-size: 15px; font-weight: 600; color: var(--text); }
  .zones-gap { flex: 1; }
  .zones-dialog { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 16px; align-items: start; }
  .zones-picture { width: 100%; min-width: 0; position: sticky; top: 0; display: flex; flex-direction: column; gap: 6px; }
  .zones-pic { touch-action: none; user-select: none; -webkit-user-select: none; }
  .zones-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .zones-list { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; border: 0; min-width: 0; }
  .zones-list legend { padding: 0; }
  .zones-choice { display: flex; align-items: baseline; gap: 6px; font-size: 13.5px; color: var(--text-2); overflow-wrap: anywhere; }
  .zones-panel { display: flex; flex-direction: column; gap: 8px; }
  .zones-name { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--text); }
  .zones-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .zones-label { font-size: 12.5px; font-weight: 500; color: var(--text-3); }
  .zones-input { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 1px solid var(--border-strong); border-radius: var(--radius);
                 background: var(--surface); font: inherit; font-size: 13.5px; color: var(--text); }
  textarea.zones-input { resize: vertical; }
  .zones-nums { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .zones-hint, .zones-note { margin: 0; font-size: 12px; color: var(--muted); }
  /* Room for two lines. */
  .zones-said { min-height: 36px; }
  .zones-err { margin: 0; font-size: 12px; color: var(--danger); scroll-margin-top: 100px; }
</style>
