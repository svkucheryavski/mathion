<script lang="ts">
  // Avatar (D7, photos §6): the person's photo, or the drawn silhouette when there is none or it fails to load.
  // Decorative: the name beside it is the label.
  type Props = { src?: string | null; size?: 20 | 24 };
  let { src = null, size = 24 }: Props = $props();

  // Whether the current address failed; any change of address tries again.
  let failed = $derived.by(() => {
    void src;
    return false;
  });
  const showPhoto = $derived(!!src && !failed);
</script>

<span class="avatar" class:small={size === 20} aria-hidden="true">
  {#if showPhoto}
    <!-- One element per address; a late error from an element no longer shown is ignored. -->
    {#each [src] as one (one)}
      <img src={one} alt="" loading="lazy" decoding="async" onerror={(e) => { if (e.currentTarget.isConnected) failed = true; }} />
    {/each}
  {:else}
    <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
      <circle class="fig" cx="8" cy="5.9" r="2.7" />
      <path class="fig" d="M2.6 14.4c.5-3 2.7-4.6 5.4-4.6s4.9 1.6 5.4 4.6z" />
    </svg>
  {/if}
</span>

<style>
  .avatar {
    display: inline-flex;
    flex: 0 0 auto;
    box-sizing: border-box;
    width: var(--avatar);
    height: var(--avatar);
    border-radius: 50%;
    background: var(--avatar-bg);
    border: 1px solid var(--border-strong);
    overflow: hidden;
  }
  .avatar.small { width: 20px; height: 20px; }
  svg, img { width: 100%; height: 100%; }
  img { display: block; object-fit: cover; }
  .fig { fill: var(--avatar-fig); }
</style>
