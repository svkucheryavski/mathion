<script lang="ts">
  import { session } from '../../stores/session.svelte';
  import { currentRoute, defaultLandingPath } from '../../lib/router.svelte';
  import { routeClick } from '../../lib/routeClick';
  import { logout } from '../../lib/auth.svelte';
  import SiteLogo from './SiteLogo.svelte';
  import Button from '../ui/Button.svelte';
  import Avatar from '../ui/Avatar.svelte';
  import ProfileDialog from './ProfileDialog.svelte';

  const brandHref = $derived(defaultLandingPath(session.user));
  const isAuthoringActive = $derived(currentRoute.path.startsWith('/courses'));
  const isTeachingActive  = $derived(currentRoute.path.startsWith('/teaching'));
  const displayName = $derived(session.user?.full_name ?? session.user?.email ?? '');
  let editing = $state(false);

  function onLogout(): void {
    void logout();
  }
</script>

<header class="app-header">
  <nav aria-label="Primary">
    <a class="brand"
       href={brandHref}
       onclick={(e) => routeClick(e, brandHref)}>
      <SiteLogo size="header" />
    </a>

    <div class="links">
      {#if session.user?.has_course_admin}
        <a href="/courses"
           aria-current={isAuthoringActive ? 'page' : undefined}
           onclick={(e) => routeClick(e, '/courses')}>Authoring</a>
      {/if}
      {#if session.user?.has_run_teacher || session.user?.has_main_admin}
        <a href="/teaching"
           aria-current={isTeachingActive ? 'page' : undefined}
           onclick={(e) => routeClick(e, '/teaching')}>Teaching</a>
      {/if}
    </div>

    <div class="right">
      <button type="button" class="name" onclick={() => { editing = true; }}><Avatar src={session.user?.photo} /><span class="text">{displayName}</span><span class="vh">, your profile</span></button>
      <Button variant="ghost" plain onclick={onLogout}>Logout</Button>
    </div>
  </nav>
</header>

{#if editing}<ProfileDialog onClose={() => { editing = false; }} />{/if}

<style>
  /* 44px bar; border sits inside the height (box-sizing) per spec §4. */
  .app-header {
    box-sizing: border-box;
    height: 44px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  /* The bar spans the window; its row sits in the page column (--page-max), so
     the logo and Logout line up with the page edges. */
  nav {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    max-width: var(--page-max);
    margin: 0 auto;
    padding: 0 var(--space-3);
    height: 100%;
  }
  /* SuperuserShell.svelte copies this bar and nav pills (its Dashboard, Users
     and Courses pills, D23); change both. The logo or lockup is SiteLogo's
     (Branding D4); the name text gives way first, then an uploaded logo shrinks. */
  .brand {
    display: inline-flex;
    align-items: center;
    flex: none;
    text-decoration: none;
  }
  .brand:has(> :global(img)) {
    flex-shrink: 1;
    min-width: 0;
    max-width: min(264px, 44vw);
  }
  .links { display: flex; gap: var(--space-2); flex: none; }
  /* Narrow phones: tighter gaps keep the photo and Logout in the bar. */
  @media (max-width: 479px) {
    nav { gap: var(--space-2); }
    .links { gap: var(--space-1); }
  }
  /* Nav pills: inactive = muted, no chrome. */
  .links a {
    text-decoration: none;
    color: var(--muted);
    padding: 4px 10px;
    /* 4px is a literal here (matches no token: --radius is 5, --radius-pill 3). */
    border-radius: 4px;
    --ring: var(--gold-text); /* D60: the nav's own amber, 6.8:1 on white (--gold is 2.17:1) */
  }
  /* Active pill = gold. */
  .links a[aria-current="page"] {
    color: var(--gold-text);
    background: var(--gold-soft);
    font-weight: 500;
  }
  /* Forced colours drop the fill, and the weight alone is too faint: ring it, like a picked card. */
  @media (forced-colors: active) {
    .links a[aria-current="page"] { outline: 2px solid; outline-offset: -2px; }
  }
  /* Takes the rest of the row; its floor is the photo and Logout: the name's text gives way first. */
  .right {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1 0 0;
    min-width: min-content;
    justify-content: flex-end;
  }
  /* A photo and plain-text button that opens Your profile; a long name gets an ellipsis at 400px (Branding D4). */
  .name {
    display: inline-grid;
    grid-template-columns: max-content minmax(0, 1fr);
    align-items: center;
    gap: 6px;
    position: relative; /* clips the hidden .vh text, which would widen the page */
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: 12.5px;
    color: var(--muted);
    cursor: pointer;
    --ring: var(--muted);
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
  }
  .text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .name:hover { color: var(--text); }
  .name:hover .text { text-decoration: underline; text-underline-offset: 2px; }
</style>
