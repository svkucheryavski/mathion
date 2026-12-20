<script lang="ts">
  // A card of the Past courses list: a past run, or a version the student has left.
  import { dateRange } from '../../lib/dateRange';
  import { pastBase, pastRef } from '../../lib/pastSource';
  import { cardProgress } from '../../lib/progress';
  import { routeClick } from '../../lib/routeClick';
  import type { PastCourse } from '../../lib/types';

  let { past }: { past: PastCourse } = $props();
  const href = $derived(pastBase(past.course.slug, pastRef(past)));
  const progress = $derived(cardProgress(past.covered_items, past.total_items));
</script>

<a class="card" {href} onclick={(e) => routeClick(e, href)}>
  <div class="body">
    <h3>{past.course.name}</h3>
    {#if past.run}<p class="run">{past.run.title} · {dateRange(past.run.start_date, past.run.end_date)}</p>{/if}
    <span class="bar" aria-hidden="true"><span class="bar-fill" style:width="{progress.pct}%"></span></span>
    <span class="count">{progress.text}</span>
  </div>
  <div class="footer">Past course</div>
</a>

<style>
  /* CourseCard's look. */
  .card { display: flex; flex-direction: column; border: 1px solid var(--border-strong); border-radius: var(--radius); background: var(--surface); overflow: hidden; color: var(--text); text-decoration: none; }
  .card:hover { border-color: var(--primary); }
  .body { flex: 1; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  h3 { font-size: 14.5px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
  .run { margin: 0; font-size: 12.5px; color: var(--text-2); overflow-wrap: anywhere; }
  /* Cards of one row keep their bars in line. */
  .bar { display: block; height: 4px; flex: none; margin-top: auto; background: var(--border-soft); border-radius: var(--radius-pill); overflow: hidden; }
  .bar-fill { display: block; height: 100%; background: var(--primary); }
  .count { font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); }
  .footer { padding: 8px 14px; border-top: 1px solid var(--border-soft); background: var(--surface-3); font-size: 12px; color: var(--muted); }
</style>
