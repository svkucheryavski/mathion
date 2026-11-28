<script lang="ts">
  // The thin bar over a preview page.
  import Button from '../ui/Button.svelte';

  let { courseName, label, onStartOver }: { courseName: string; label: string; onStartOver: () => void } = $props();
</script>

<div class="preview-bar" role="region" aria-label="Preview">
  <div class="words">
    <p class="what">Preview of {courseName} · {label} — nothing is saved</p>
    <p class="hint">Reload this tab to see your latest saved edits. Close it to end the preview.</p>
  </div>
  <Button variant="secondary" onclick={onStartOver}>Start over</Button>
</div>

<style>
  .preview-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    padding: var(--space-2) var(--space-4);
    background: var(--gold-soft);
    border-bottom: 1px solid var(--border-ground);
    color: var(--gold-text);
  }
  .words { min-width: 0; }
  .what { margin: 0; font-weight: 600; }
  .hint { margin: 0; font-size: 13px; }
</style>
