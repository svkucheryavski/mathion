<script lang="ts">
  // D80 (user): the course page's "Teachers" card -- the teachers of the
  // student's run, photo and name only (a teacher's email is their sign-in
  // name; the endpoint never sends it). The caller renders it only when there
  // is a teacher.
  import Avatar from '../ui/Avatar.svelte';
  import type { CourseTeacher } from '../../lib/types';
  let { teachers }: { teachers: CourseTeacher[] } = $props();
</script>

<section class="ctch" aria-labelledby="cv-tch-h">
  <h2 id="cv-tch-h">Teachers</h2>
  <ul>
    {#each teachers as t (t.user_id)}
      <li class="person"><Avatar src={t.photo} /><span>{t.full_name}</span></li>
    {/each}
  </ul>
</section>

<style>
  /* The deadlines card's look (CourseDeadlines), itself the progress card's. */
  .ctch {
    box-sizing: border-box;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
  h2 {
    margin: 0 0 6px;
    font-size: 11.5px;
    font-weight: 400;
    color: var(--muted);
  }
  ul { list-style: none; margin: 0; padding: 0; }
  li { font-size: 13px; overflow-wrap: anywhere; }
  li + li { margin-top: 6px; }
</style>
