<script lang="ts">
  import { CHEM_EXAMPLE, CHEM_NOTATION, CHEM_STUDENT_MATCH } from '../../lib/quizFormat';

  let { id, student = false }: { id: string; student?: boolean } = $props();
</script>

<!-- How to type a chemical formula; the field names it in aria-describedby. -->
<div class={["chem-help", { student }]} {id}>
  <p>For example: <code>{CHEM_EXAMPLE}</code></p>
  <p>{CHEM_NOTATION}</p>
  {#if student}<p>{CHEM_STUDENT_MATCH}</p>{/if}
</div>

<style>
  .chem-help { display: flex; flex-direction: column; gap: 2px; font-size: 12px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
  .chem-help p { margin: 0; }
  .student { margin-top: var(--space-1); }   /* the field's column has no gap */
  .chem-help code { font-size: 12px; color: var(--text-2); }
</style>
