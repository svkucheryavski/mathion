<script lang="ts">
  import type { Component } from 'svelte';
  import { currentRoute, matchRoute, navigate, defaultLandingPath } from './lib/router.svelte';
  import { routes } from './routes';
  import { installLinkRouter } from './lib/linkRouter';
  import { session } from './stores/session.svelte';
  import Toaster from './components/chrome/Toaster.svelte';
  import AppHeader from './components/chrome/AppHeader.svelte';
  import PoweredBy from './components/chrome/PoweredBy.svelte';
  import Spinner from './components/ui/Spinner.svelte';
  import Login from './pages/Login.svelte';
  import Welcome from './pages/Welcome.svelte';
  import CourseList from './pages/CourseList.svelte';
  import CourseView from './pages/CourseView.svelte';
  import SequencePlayer from './pages/SequencePlayer.svelte';
  import MiniProjectDetailPage from './pages/MiniProjectDetailPage.svelte';
  import PastCoursePage from './pages/PastCoursePage.svelte';
  import NotFound from './pages/NotFound.svelte';
  import VersionsPage from './pages/editor/VersionsPage.svelte';
  import VersionEditPage from './pages/editor/VersionEditPage.svelte';
  import RunListPage from './pages/runs/RunListPage.svelte';
  import RunDetailPage from './pages/runs/RunDetailPage.svelte';
  import RunsRedirect from './pages/runs/RunsRedirect.svelte';
  import TeacherRunListPage from './pages/teaching/TeacherRunListPage.svelte';
  import SuperuserShell from './pages/superuser/SuperuserShell.svelte';
  import PreviewCourseView from './pages/PreviewCourseView.svelte';
  import PreviewSequencePlayer from './pages/PreviewSequencePlayer.svelte';
  import { isPreviewDocument, isPreviewPath } from './lib/preview/previewDocument';
  import { fullLoad } from './lib/preview/pageNav';

  const componentMap: Record<string, Component<Record<string, string>>> = {
    Login: Login as Component<Record<string, string>>,
    Welcome: Welcome as Component<Record<string, string>>,
    CourseList: CourseList as Component<Record<string, string>>,
    CourseView: CourseView as Component<Record<string, string>>,
    SequencePlayer: SequencePlayer as Component<Record<string, string>>,
    MiniProjectDetailPage: MiniProjectDetailPage as Component<Record<string, string>>,
    PastCoursePage: PastCoursePage as Component<Record<string, string>>,
    VersionsPage: VersionsPage as Component<Record<string, string>>,
    VersionEditPage: VersionEditPage as Component<Record<string, string>>,
    RunListPage: RunListPage as Component<Record<string, string>>,
    RunDetailPage: RunDetailPage as Component<Record<string, string>>,
    RunsRedirect: RunsRedirect as Component<Record<string, string>>,
    TeacherRunListPage: TeacherRunListPage as Component<Record<string, string>>,
    SuperuserShell: SuperuserShell as Component<Record<string, string>>,
    PreviewCourseView: PreviewCourseView as Component<Record<string, string>>,
    PreviewSequencePlayer: PreviewSequencePlayer as Component<Record<string, string>>,
  };

  const matched = $derived(matchRoute(routes, currentRoute.path));
  // Branding D11: the footer on every page but the item player (its bottom bar
  // is fixed and see-through), and not while the session loads.
  const inPlayer = $derived(matched?.route.component === 'SequencePlayer'
    || (matched?.route.component === 'PastCoursePage' && matched.params.sequenceId !== undefined));
  const showFooter = $derived(!session.loading && !(session.loggingOut || session.switching) && !inPlayer);
  const onPreview = $derived(isPreviewPath(currentRoute.path));
  // A preview document leaves the preview by a full page load; sign-in is the one in-app exit.
  const leavePreview = $derived(isPreviewDocument() && !onPreview && currentRoute.path !== '/login');
  const leaveTo = $derived(currentRoute.path + currentRoute.search + currentRoute.hash);
  const blocked = $derived(session.loading || session.loggingOut || session.switching);
  // Spec §4: a signed-in person without a name goes to the welcome step first; the page asked for never mounts.
  const nameStepDue = $derived(
    !blocked && session.user !== null && !session.user.full_name?.trim() && !!matched?.route.auth
      && !isPreviewDocument() && matched?.route.component !== 'Welcome',
  );
  const onWelcome = $derived(matched?.route.component === 'Welcome');

  $effect(() => {
    if (leavePreview) fullLoad(leaveTo);
  });

  // The leave frame's link loads its address as a new page; modifier clicks stay the browser's.
  function leaveClick(e: MouseEvent): void {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    fullLoad(leaveTo);
  }

  // C6: plain same-origin links (authored content, the course page's rows) route in-app.
  $effect(() => installLinkRouter());

  // Path-level guard. Hash-only changes do not re-evaluate (intentional).
  $effect(() => {
    if (session.loading || session.loggingOut || session.switching) return;

    // 1. Default route: '/' redirects based on session role flags.
    if (currentRoute.path === '/') {
      if (session.user === null) {
        navigate('/login?next=%2F', { replace: true, force: true });
      } else {
        navigate(defaultLandingPath(session.user), { replace: true });
      }
      return;
    }

    // 2. Auth guard for protected routes — preserved verbatim.
    if (matched && matched.route.auth && session.user === null) {
      const next = encodeURIComponent(
        currentRoute.path + currentRoute.search + currentRoute.hash
      );
      navigate(`/login?next=${next}`, { replace: true, force: true });
      return;
    }

    // 3. The name step.
    if (nameStepDue) {
      const next = encodeURIComponent(currentRoute.path + currentRoute.search + currentRoute.hash);
      navigate(`/welcome?next=${next}`, { replace: true, force: true });
    }
  });
</script>

<!-- Branding D11: one column at least as tall as the window; the page area
     takes what's left, so on a short page the footer sits at the bottom with no
     scrolling. No overflow on either: the window stays the scroller (sticky
     table headers, the player's scroll padding). -->
<div class="shell">
  {#if !blocked && !nameStepDue && !onWelcome && session.user && currentRoute.path !== '/login' && !currentRoute.path.startsWith('/superuser') && !onPreview && !leavePreview}
    <AppHeader />
  {/if}

  <div class="app-page">
    {#if blocked || nameStepDue}
      <div class="loading"><Spinner /></div>
    {:else if leavePreview}
      <div class="loading"><a class="text-action" href={leaveTo} onclick={leaveClick}>Continue to {leaveTo}</a></div>
    {:else if matched}
      {@const Comp = componentMap[matched.route.component]}
      <Comp {...matched.params} />
    {:else}
      <NotFound />
    {/if}
  </div>

  {#if showFooter && !onPreview && !leavePreview}<PoweredBy />{/if}
</div>
{#if !(session.loggingOut || session.switching)}<Toaster />{/if}

<style>
  .shell {
    display: flex;
    flex-direction: column;
    /* vh is the real window; divide out the app zoom. */
    min-height: calc(100vh / var(--app-zoom));
    min-height: calc(100dvh / var(--app-zoom));
  }
  .app-page { flex: 1; }
  .loading { display: flex; justify-content: center; padding: var(--space-6); }
</style>
