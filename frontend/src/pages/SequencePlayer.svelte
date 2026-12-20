<script lang="ts">
  import { ApiError } from '../lib/api';
  import { currentCourse, endOtherLoad, recordItemVisit } from '../stores/currentCourse.svelte';
  import { useStudentSource } from '../lib/studentSource';
  import { currentRoute, navigate } from '../lib/router.svelte';
  import { routeClick } from '../lib/routeClick';
  import { repairFocus } from '../lib/askInPlace.svelte';
  import ItemRouter from '../components/items/ItemRouter.svelte';
  import ItemIcon from '../components/course/ItemIcon.svelte';
  import Skeleton from '../components/ui/Skeleton.svelte';
  import EmptyState from '../components/ui/EmptyState.svelte';
  import ErrorState from '../components/ui/ErrorState.svelte';
  import Button from '../components/ui/Button.svelte';
  import type { SequenceContent, Item, ItemMarkState } from '../lib/types';

  let { courseSlug, sequenceId }: { courseSlug: string; sequenceId: string } = $props();

  const source = useStudentSource();
  // Only this page's course: the store may still hold another page's, with the same sequences.
  const course = $derived(currentCourse.value?.key === source.key(courseSlug) ? currentCourse.value : null);

  let loading = $state(true);
  let error = $state<{ status: number; message: string } | null>(null);

  $effect(() => {
    if (course === null) {
      loading = true;
      error = null;
      // VR-B: an outdated load leaves `loading` and `error` alone.
      let cancelled = false;
      source.load(courseSlug)
        .catch((e: unknown) => {
          if (cancelled) return;
          if (e instanceof ApiError) error = { status: e.status, message: e.displayMessage };
          else error = { status: 500, message: 'Could not load course.' };
        })
        .finally(() => { if (!cancelled) loading = false; });
      return () => { cancelled = true; };
    } else {
      endOtherLoad(source.key(courseSlug));
      loading = false;
    }
  });

  const sequence = $derived<SequenceContent | null>(
    course?.blocks
      .flatMap((b) => b.sequences)
      .find((s) => String(s.id) === sequenceId) ?? null,
  );

  const currentBlock = $derived(
    course?.blocks.find(
      (b) => b.sequences.some((s) => String(s.id) === sequenceId),
    ) ?? null,
  );
  // Its place in the course, as the course page and the editor number it
  // (`order` keeps gaps after a block delete).
  const blockNo = $derived(currentBlock ? (course?.blocks.indexOf(currentBlock) ?? -1) + 1 : 0);

  // Initial item resolution: hash → last_visited_at → first.
  function resolveInitialItemId(seq: SequenceContent): number | null {
    if (seq.items.length === 0) return null;
    const m = currentRoute.hash.match(/^#item=(\d+)$/);
    if (m) {
      const hashed = Number(m[1]);
      if (seq.items.some((it) => it.id === hashed)) return hashed;
    }
    const stateItems = course?.state.items ?? {};
    let bestId: number | null = null;
    let bestTime = -Infinity;
    for (const it of seq.items) {
      const visited = stateItems[String(it.id)]?.last_visited_at;
      if (visited) {
        const t = new Date(visited).getTime();
        if (t > bestTime) { bestTime = t; bestId = it.id; }
      }
    }
    return bestId ?? seq.items[0].id;
  }

  let currentItemId = $state<number | null>(null);

  // C6, VR-B: an item outside this sequence, or a bad #item=, is replaced.
  $effect(() => {
    const stale = currentItemId !== null
      && !sequence?.items.some((it) => it.id === currentItemId);
    const malformed = currentRoute.hash.startsWith('#item=') && !/^#item=\d+$/.test(currentRoute.hash);
    if (sequence && (currentItemId === null || stale)) {
      const initial = resolveInitialItemId(sequence);
      if (initial !== null) {
        void navigate(`${source.courseBase(courseSlug)}/seq/${sequenceId}#item=${initial}`, { replace: true });
      }
    } else if (sequence && malformed) {
      void navigate(`${source.courseBase(courseSlug)}/seq/${sequenceId}#item=${currentItemId}`, { replace: true });
    }
  });

  // React to hash changes (#item=).
  $effect(() => {
    const m = currentRoute.hash.match(/^#item=(\d+)$/);
    if (m) {
      const newId = Number(m[1]);
      if (newId !== currentItemId) currentItemId = newId;
    }
  });
  // VR-B: visits only for items of this sequence.
  let lastVisitId: number | null = null;
  $effect(() => {
    const id = sequence?.items.some((it) => it.id === currentItemId) ? currentItemId : null;
    if (source.readOnly || id === null || id === lastVisitId) return;
    lastVisitId = id;
    recordItemVisit(id);
  });

  const currentItem = $derived<Item | null>(
    sequence?.items.find((it) => it.id === currentItemId) ?? null,
  );

  function selectItem(id: number): void {
    navigate(`${source.courseBase(courseSlug)}/seq/${sequenceId}#item=${id}`, { replace: true });
  }

  const currentIndex = $derived(
    sequence && currentItemId !== null ? sequence.items.findIndex((it) => it.id === currentItemId) : -1,
  );

  // Flat course-wide ordering: every item paired with its sequence id, in display order.
  // Used by Previous/Next so they advance across sequence (and block) boundaries.
  type FlatRef = { itemId: number; sequenceId: number; title: string };
  const flatItems = $derived<FlatRef[]>(
    course
      ? course.blocks.flatMap((b) =>
          b.sequences.flatMap((s) =>
            s.items.map((it) => ({ itemId: it.id, sequenceId: s.id, title: it.title })),
          ),
        )
      : [],
  );

  const flatIndex = $derived(
    currentItemId === null ? -1 : flatItems.findIndex((x) => x.itemId === currentItemId),
  );

  function gotoFlat(target: FlatRef): Promise<boolean> {
    return navigate(`${source.courseBase(courseSlug)}/seq/${target.sequenceId}#item=${target.itemId}`, { replace: true });
  }

  // D4 footer: three-way primary predicate.
  const isAtFlatEnd = $derived(flatIndex >= 0 && flatIndex === flatItems.length - 1);
  const nextRef = $derived<FlatRef | null>(
    flatIndex >= 0 && flatIndex < flatItems.length - 1 ? flatItems[flatIndex + 1] : null,
  );

  // VR-B: ← on the first item is aria-disabled, so it keeps focus.
  function previous(): void {
    if (flatIndex > 0) void gotoFlat(flatItems[flatIndex - 1]);
  }
  // VR-B: → onto the last item moves focus to Finish once that item shows.
  let finishFor: { itemId: number; nav: Element | null } | null = null;
  function next(e: MouseEvent): void {
    if (flatIndex < 0 || flatIndex >= flatItems.length - 1) return;
    const target = flatItems[flatIndex + 1];
    const nav = (e.currentTarget as Element).closest('footer.player-nav');
    const wish = flatIndex + 1 === flatItems.length - 1 ? { itemId: target.itemId, nav } : null;
    finishFor = wish;
    // A refused move drops it.
    void gotoFlat(target).then((moved) => { if (!moved && wish !== null && finishFor === wish) finishFor = null; });
  }
  $effect(() => {
    const id = currentItemId;
    if (finishFor === null || id !== finishFor.itemId) return;
    const nav = finishFor.nav;
    finishFor = null;
    // Defensive.
    if (isAtFlatEnd) void repairFocus(nav?.querySelector('.finish button'));
  });

  // Blank whitespace-only titles fall back to a plain "Next item" (D93: the
  // round Next button's name).
  const nextTitle = $derived(nextRef && nextRef.title.trim() !== '' ? nextRef.title : '');
  const nextName = $derived(nextTitle ? `Next: ${nextTitle}` : 'Next item');

  function finish(): void {
    navigate(source.courseBase(courseSlug));
  }

  function iconState(itemId: number): ItemMarkState {
    if (itemId === currentItemId) return 'current';
    if (course?.state.items[String(itemId)]?.is_covered) return 'covered';
    return 'not-yet';
  }

  // Page-level error copy (Slice-4 §2), text verbatim from the former branches.
  const errorTitle = $derived.by(() => {
    if (error === null) return '';
    return error.status === 404 || error.status === 403 ? 'Sequence not available' : "Couldn't load";
  });
  const errorMessage = $derived.by(() => {
    if (error === null) return '';
    return error.status === 404 || error.status === 403 ? "This sequence isn't available to you." : error.message;
  });
</script>

{#snippet crumbs(seq: SequenceContent)}
  <nav class="crumbs" aria-label="Breadcrumb">
    <a href={source.courseBase(courseSlug)}
      onclick={(e) => routeClick(e, source.courseBase(courseSlug))}>
      {course?.course.name}
    </a>
    {#if currentBlock}
      <span class="sep" aria-hidden="true">/</span>
      <!-- "1. Title", as the course page numbers its blocks (user, 2026-10-08). -->
      <span class="crumb">{blockNo}. {currentBlock.title}</span>
      <span class="sep" aria-hidden="true">/</span>
    {/if}
    <!-- Ends with the sequence TITLE, in bold (user, 2026-10-08): the course page
         no longer shows S{order} codes, and this crumb now names the page, so
         the visible h1 is gone (it stays for screen readers, below). -->
    <span class="current" aria-current="page">{seq.title}</span>
  </nav>
{/snippet}

<div class="page">
  {#if loading}
    <Skeleton />
  {:else if error}
    <ErrorState variant="page" title={errorTitle} message={errorMessage}>
      {#snippet action()}
        <Button variant="secondary" onclick={() => navigate(source.courseBase(courseSlug))}>Back to course</Button>
      {/snippet}
    </ErrorState>
  {:else if !sequence}
    <ErrorState variant="page" title="Sequence not found">
      {#snippet action()}
        <Button variant="secondary" onclick={() => navigate(source.courseBase(courseSlug))}>Back to course</Button>
      {/snippet}
    </ErrorState>
  {:else if sequence.items.length === 0}
    {@render crumbs(sequence)}
    <h1 class="seq-title sr-only">{sequence.title}</h1>
    <EmptyState title="This sequence has no items yet." />
  {:else}
    {@render crumbs(sequence)}
    <h1 class="seq-title sr-only">{sequence.title}</h1>

    <nav class="strip" aria-label="Items">
      {#each sequence.items as it (it.id)}
        <ItemIcon item={it} state={iconState(it.id)} onclick={() => selectItem(it.id)} />
      {/each}
    </nav>

    <main class="content">
      {#if currentItem && course}
        <ItemRouter item={currentItem} state={course.state} />
      {/if}
    </main>

    <!-- D93 (user, Safari pass): Previous and Next are round arrows in a bar
         pinned to the window's bottom edge, in the page column, with the item
         count between them, so they stay put whatever the item's length. The
         names are in aria-label; the title gives a disabled arrow's reason. -->
    <footer class="player-nav">
      <button
        type="button"
        class="nav-btn prev"
        onclick={previous}
        disabled={flatIndex < 0}
        aria-disabled={flatIndex === 0}
        aria-label="Previous item"
        title={flatIndex < 0 ? 'Loading…' : flatIndex === 0 ? "You're on the first item" : 'Previous item'}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="10,3.5 5.5,8 10,12.5" /></svg>
      </button>
      <span class="counter">Item {currentIndex + 1} of {sequence.items.length}</span>
      {#if isAtFlatEnd}
        <span class="finish"><Button variant="primary" onclick={finish}>Finish sequence</Button></span>
      {:else}
        <button
          type="button"
          class="nav-btn next"
          onclick={next}
          disabled={flatIndex < 0}
          aria-label={nextName}
          title={flatIndex < 0 ? 'Loading…' : nextName}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6,3.5 10.5,8 6,12.5" /></svg>
        </button>
      {/if}
    </footer>
  {/if}
</div>

<style>
  .page { max-width: var(--page-max); margin: 0 auto; padding: var(--space-3); }
  /* D93: room below the sheet for the bottom bar, so the end of an item scrolls
     clear of it, and the same room as the root's scroll padding, so a control
     reached by Tab scrolls clear of the bar too. 72px = the bar's 56px (36px
     arrows, 10px above and below) + 16px. Both only while the bar is on the
     page: the `.player-nav` inside :has() stays scoped. */
  .page:has(.player-nav) { padding-bottom: calc(72px + env(safe-area-inset-bottom, 0px)); }
  :global(html):has(.player-nav) { scroll-padding-bottom: calc(72px + env(safe-area-inset-bottom, 0px)); }
  /* Breadcrumb — scoped to .crumbs so it never reaches the sibling
     <nav class="strip"> Items row. flex-wrap is a mechanism addition
     (Constraint 5b) so a long block title wraps the row, not its own column. */
  /* `baseline`, not `center`: the last crumb is 14px against 12.5px, and
     centring would sit the smaller text visibly low. */
  .crumbs {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 8px; /* ref 2107 */
    font-size: 12.5px; /* ref 2107 */
    color: var(--muted);
    margin-bottom: 14px; /* the gap the removed h1 left (ref 2110) */
  }
  /* Without this the course link inherits the global a{color:var(--primary)}
     and renders blue; ref 2108 shows --muted. The scoped `.crumbs a`
     (specificity 0,2,1) out-specifies the global `a:hover` (0,1,1), so the
     hover underline is re-asserted here explicitly (it will not inherit). */
  .crumbs a { color: var(--muted); text-decoration: none; }
  .crumbs a:hover { color: var(--text); text-decoration: underline; }
  .crumbs .sep { color: var(--faint); }
  .crumbs .current { color: var(--text); font-size: 14px; font-weight: 600; }
  /* The page's h1, for screen-reader heading navigation only: the crumb above
     names the page visually. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  /* D62: the strip stands on the sheet. The marks sit on its bottom edge so
     the current item's tab (ItemMark) can overlap the sheet's top border; the
     12px inset keeps a tab off the sheet's rounded corner, and z-index lifts
     the strip over the sheet. */
  .strip {
    display: flex;
    gap: 6px; /* ref 2112 — no --space token is 6px */
    padding: 0 0 0 12px;
    margin-bottom: 0;
    align-items: flex-end;
    flex-wrap: wrap;
    position: relative;
    z-index: 1;
  }
  /* 12.5px, NOT ref 2117's 11.5px — a deliberate, user-directed deviation
     applied to BOTH mono "N of M" counters so they stay consistent: this one and
     QuizItem's .q-counter sit ~40px apart on this screen, and 11.5px was
     reported as too small to scan on the real stack (2026-09-04). Deviating on
     one alone would have shipped two different sizes for the same kind of
     positional chrome. NOTE this reverses spec:379's converged revA-I3, which
     pinned mono counts product-wide at 11.5px citing mathion-visual-spec.md:250-251
     — a citation that is still normative in the VENDORED handoff, which is
     deliberately not edited; spec §124(c) records the deviation instead.
     THE RULE, split by KIND rather than by scope: a POSITIONAL counter
     ("Item N of M", "Question N of M") is 12.5px; a PROGRESS RATIO
     ({covered}/{total}) stays 11.5px. So CourseCard.svelte:105 keeps 11.5px
     because it is a ratio ("14/22 items"), and so does SequenceLink's `.pct`
     — which is IN this slice, so "CourseCard is the one place left at 11.5px"
     (an earlier revision of this comment, and of spec:124) is FALSE. The two
     families never share a screen: ratios live on CourseList and CourseView,
     positions on the player. */
  /* D93: the item count, a pill between the arrows; the border and shadow
     keep it readable over the white sheet. 12.5px mono pairs it with the quiz
     counter. */
  .counter {
    font-family: var(--font-mono);
    font-size: 12.5px;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    padding: 3px 10px;
    box-shadow: 0 2px 8px rgba(20,24,35,.18);
    pointer-events: auto;
  }
  /* No max-width here — the measure lives on the components that have prose to
     measure (QuizItem, PageItem), not on the player's content slot.
     WHY THE CAP MOVED, precisely, because the first two attempts at this were
     both wrong: ref 2120 is `max-width:68ch` on the quiz column of artboard 2c,
     which is `width:900px` (reference-screens.dc.html:2087) — NOT the 1180px an
     earlier revision of this comment claimed; 1180px is artboard 2d, a different
     screen. Inside 2c the card border and its `padding:16px 20px 20px` leave an
     858px column, so the reference's quiz occupies 76% of its column. The
     reference document sets no root font-size (its whole stylesheet is
     `*{box-sizing}` + `body{margin,background}` + `a{color}` — the <style> block
     is :15-19, its three rules :16-18), so its 68ch resolved at 16px.
     THE FONT IS LOAD-BEARING, and an earlier revision of this comment implied
     the opposite by calling those three rules the document's "entire
     stylesheet": :14 is a <link> to Google Fonts pulling IBM Plex Sans, and
     `ch` is the advance of "0" in the ELEMENT's font. IBM Plex Sans's zero is
     exactly 0.6em, so 68 x 0.6 x 16 = 652.8px (measured live: 652.797px). With
     that link absent the same document falls back to generic sans-serif and the
     element measures 605px — so a reader who believed there was no stylesheet
     beyond three rules would port 605, not 653. Rounded to 652px below.
     Note this app does not touch the root either: --font-size-base:14px is set
     on `body` (base.css:5), never on html/:root, so `rem` is NOT exposed to this
     bug — only units resolving against the INHERITED size, i.e. `ch`. A sweep of
     the whole reference found this was its only such value (revD Part 1). Porting the literal `68ch` into this app,
     whose base is 14px (theme-default.css:67), silently re-resolved it to 571px
     — 61.5% of our 928px column, which is exactly the "2/3 of the width" a user
     reported on the real stack (2026-09-04). The bug was the UNIT, not the cap,
     so the cap is restored at 652px as a px literal in the two components below;
     video and interactive apps stay uncapped because they are UI, not prose, and
     the reference gives them no measure. Do not "simplify" 652px back to a ch
     value: that is the round trip that caused this. */
  /* D56: the white reading sheet. The padding is artboard 2c's card (measured
     above); the crumbs, the strip and the footer stay on the ground. D62: a 2px
     border, shared with the current item's tab. --sheet-pad-x repeats the
     inline padding for QuizItem's edge-to-edge separator (D75); keep the two equal. */
  .content { background: var(--surface); border: 2px solid var(--border); border-radius: var(--radius-lg); padding: 16px 20px 20px; min-height: 200px; --sheet-pad-x: 20px; }
  /* D93: the bar is pinned to the window's bottom edge, in the page column
     (the page's width and side padding), over the content. Only the arrows,
     Finish and the count take clicks, so a slider or option beside them stays
     usable, and a tap on the count never reaches a control hidden under it
     (user). z-index 2 lifts it over the strip (1) as the page scrolls. */
  .player-nav {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 2;
    box-sizing: border-box;
    max-width: var(--page-max);
    margin: 0 auto;
    padding: 10px var(--space-3) calc(10px + env(safe-area-inset-bottom, 0px));
    display: flex;
    justify-content: space-between;
    align-items: center;
    pointer-events: none;
  }
  .finish { pointer-events: auto; }
  /* Round, 36px (user), with a 44px tap area from the ::before: its insets
     count from the 34px padding box (inside the 1px border), so -5px gives 44. */
  .nav-btn {
    position: relative;
    box-sizing: border-box;
    width: 36px;
    height: 36px;
    padding: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    box-shadow: 0 2px 8px rgba(20,24,35,.18);
    color: var(--primary);
    cursor: pointer;
    pointer-events: auto;
  }
  .nav-btn::before { content: ''; position: absolute; inset: -5px; border-radius: 50%; }
  .nav-btn svg { width: 15px; height: 15px; }
  .nav-btn.next { background: var(--primary); border-color: var(--primary); color: var(--primary-text); }
  .nav-btn:disabled { background: var(--disabled-bg); border-color: var(--border-faint); color: var(--faint); box-shadow: none; cursor: not-allowed; }
  /* VR-B: ← on the first item is blocked, not disabled (it keeps focus). */
  .nav-btn[aria-disabled='true'] { background: var(--disabled-bg); border-color: var(--border-faint); color: var(--faint); box-shadow: none; cursor: not-allowed; }
</style>
