<script lang="ts">
  // A block's state pill and its Publish or Unpublish, drawn into the header row; its question opens on a row under it.
  import { getContext, onDestroy, type Snippet } from 'svelte';
  import Button from '../ui/Button.svelte';
  import TreeAskRow from './TreeAskRow.svelte';
  import { DIRTY_REGISTRY_KEY, type DirtyRegistry } from '../../lib/dirtyRegistry.svelte';
  import { firstUsable, focusAfter, settleTo, withdraw, type Ask, type InPlaceAsk } from '../../lib/askInPlace.svelte';
  import { sendChecked } from '../../lib/changedElsewhere.svelte';
  import { withLastChange } from '../../lib/changeMarks';
  import { publishBlock } from '../../lib/checkedWrites';
  import { publishText, unpublishBlock, unpublishText } from '../../lib/blockPublishing';
  import { mainOnlyReason, unsavedSuffix } from '../../lib/editorReasons';
  import { failureText } from '../../lib/api';
  import { formatLocalShortDate } from '../../lib/datetime';
  import { pushToast } from '../../stores/toasts.svelte';
  import { session } from '../../stores/session.svelte';
  import type { AdminTreeBlock, AdminTreeVersion, ChangeMark } from '../../lib/types';

  type Props = {
    block: AdminTreeBlock;
    n: number;
    isNext: boolean;
    isLast: boolean;
    isFirstBlockOfVersion: boolean;
    version: AdminTreeVersion;
    isMainAdmin: boolean;
    busy: boolean;
    ask: InPlaceAsk;
    // Reloads the tree; resolves once it landed.
    onDone: () => void | Promise<void>;
    // Buttons only while the block is at the focus; its question goes when it leaves.
    atFocus?: boolean;
    // Draws the block's header row with the state pill and, when shown, the button.
    header: Snippet<[status: Snippet, action: Snippet | undefined]>;
  };
  let {
    block, n, isNext, isLast, isFirstBlockOfVersion, version, isMainAdmin, busy, ask, onDone, atFocus = true, header,
  }: Props = $props();

  const dirty = getContext<DirtyRegistry | undefined>(DIRTY_REGISTRY_KEY);
  let alive = true;
  onDestroy(() => { alive = false; });
  const still = (vid: number) => alive && version.id === vid;
  // A resend withdrawn under R49: nothing sent, nothing to say; the tree reloads.
  const STALE = new Error('stale');

  let sending = $state(false);
  let pubEl = $state<HTMLButtonElement>();
  let unpubEl = $state<HTMLButtonElement>();
  const key = $derived(`publish-${block.id}`);
  const headerEl = () => document.getElementById(`block-${block.id}-header`);
  const trigger = () => firstUsable(pubEl, unpubEl, headerEl());
  // When the block itself goes, its header goes too.
  const away = () => firstUsable(headerEl(), document.querySelector('[data-action="course-link"]'));

  const published = $derived(block.published_at !== null);
  const open = $derived(!version.is_disabled && version.state !== 'archived');
  const canPublish = $derived(atFocus && open && isNext && !published);
  const canUnpublish = $derived(atFocus && open && isLast && published);
  const mainTip = $derived(mainOnlyReason(isMainAdmin));

  async function publish() {
    if (busy || sending || !canPublish) return;
    const savedVid = version.id;
    const id = block.id;
    const title = block.title;
    const num = n;
    const first = isFirstBlockOfVersion;
    const bm = block.tree_change;
    const sm = version.change;
    // The first block also freezes the settings: name whoever changed either last.
    const when = (x: ChangeMark) => (x.at ? Date.parse(x.at) : 0);
    const m = first && when(sm) > when(bm) ? sm : bm;
    // Both numbers this confirm opened on (Rule 2); a refusal names one of them.
    let blockBase = bm.no;
    let settingsBase = sm.no;
    const q: Ask = {
      warning: () => withLastChange(`${publishText(num, title, first)}${unsavedSuffix(dirty?.isAnyDirty() ?? false)}`, m, session.user?.id ?? null),
      confirmLabel: 'Publish', tone: 'primary', layout: 'row', confirmDataAction: 'confirm-publish-block', key,
    };
    // R49: the same version, and this block still the next one (and first or not, as asked).
    const same = () => still(savedVid) && !busy && canPublish && block.id === id && isFirstBlockOfVersion === first;
    const a = await ask.ask(q);
    if (a === 'cancel') { void focusAfter(trigger); return; }
    if (a !== 'confirm') return;
    if (sending || !same()) {
      withdraw(ask, q, trigger);
      return;
    }
    let ok = false;
    let shown: Ask = q;
    let back = false;
    sending = true;
    try {
      const r = await sendChecked({
        // No cancel target: Publish is greyed until the send ends; finally focuses it.
        ask, key, own: q, base: blockBase, kind: 'publish', layout: 'row', cancelTarget: () => null,
        send: (_b, answered) => {
          // "Publish anyway?" waited: the subject may have changed meanwhile.
          if (answered && !same()) return Promise.reject(STALE);
          if (answered?.unit === 'settings') settingsBase = answered.no;
          else if (answered) blockBase = answered.no;
          return publishBlock(id, blockBase, first ? settingsBase : undefined);
        },
        still: () => still(savedVid) && atFocus,
        onAsk: (x) => { shown = x; },
      });
      if (r.kind !== 'done') {
        back = true;
        if (still(savedVid)) await onDone();
        return;
      }
      if (still(savedVid)) await onDone();
      pushToast(`Block ${num} published`, 'success');
      ok = true;
    } catch (e) {
      back = shown !== q;   // a failed "Publish anyway": its question is settled already
      if (e !== STALE) pushToast(failureText(e, 'Could not publish'), 'error');
      if (still(savedVid)) await onDone();
    } finally {
      sending = false;
      // Success: the block's header (its Unpublish is not a place to land on).
      void settleTo(ask, shown, ok ? headerEl : trigger);
      if (back && still(savedVid)) void focusAfter(trigger);
    }
  }

  async function unpublish() {
    if (busy || sending || !canUnpublish || !isMainAdmin) return;
    const savedVid = version.id;
    const id = block.id;
    const num = n;
    const q: Ask = {
      warning: unpublishText(num, block.title),
      confirmLabel: 'Unpublish', tone: 'danger', layout: 'row', confirmDataAction: 'confirm-unpublish-block', key,
    };
    const a = await ask.ask(q);
    if (a === 'cancel') { void focusAfter(trigger); return; }
    if (a !== 'confirm') return;
    if (!still(savedVid) || busy || sending || !canUnpublish || !isMainAdmin || block.id !== id) {
      withdraw(ask, q, trigger);
      return;
    }
    let ok = false;
    sending = true;
    try {
      await unpublishBlock(id);
      if (still(savedVid)) await onDone();
      pushToast(`Block ${num} unpublished`, 'success');
      ok = true;
    } catch (e) {
      pushToast(failureText(e, 'Could not unpublish'), 'error');
      if (still(savedVid)) await onDone();
    } finally {
      sending = false;
      void settleTo(ask, q, ok ? headerEl : trigger);
    }
  }
</script>

{#snippet pill()}
  <span class={['pub-pill', { on: published }]}>
    {#if published && block.published_at}Published {formatLocalShortDate(block.published_at)}{:else}Draft{/if}
  </span>
{/snippet}

{#snippet button()}
  {#if canPublish}
    <Button variant="primary" data-action="block-publish" aria-label={`Publish block ${n}`} bind:element={pubEl} disabled={busy || sending} onclick={() => void publish()}>Publish</Button>
  {/if}
  {#if canUnpublish}
    <Button variant="secondary" data-action="block-unpublish" bind:element={unpubEl} disabled={busy || sending || mainTip !== null} title={mainTip ?? undefined} onclick={() => void unpublish()}>Unpublish</Button>
  {/if}
{/snippet}

<!-- The button leaves the row while its own question is open. -->
{@render header(pill, ask.current?.key !== key && (canPublish || canUnpublish) ? button : undefined)}
<!-- Always mounted: its teardown dismisses an open question. -->
<TreeAskRow {ask} askKey={key} live={atFocus} fallback={away} />

<style>
  /* As the version badges (VersionBadges .vbadge): grey Draft, green Published. */
  .pub-pill {
    font-size: 11px;
    font-weight: 500;
    padding: 3px 8px;
    border-radius: 3px;
    white-space: nowrap;
    background: var(--state-created-bg);
    color: var(--state-created-fg);
  }
  .pub-pill.on { background: var(--state-published-bg); color: var(--state-published-fg); }
</style>
