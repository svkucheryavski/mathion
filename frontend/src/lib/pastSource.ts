// Where the pages of a past course load from; nothing is sent.
import { currentCourse, loadCourseAs, type CourseRead } from '../stores/currentCourse.svelte';
import { session } from '../stores/session.svelte';
import { api, ApiError } from './api';
import { fetchDetail, fetchListSwallow403 } from './studentMiniProjects';
import { currentRoute, navigate } from './router.svelte';
import { defaultSource, own, type StudentSource } from './studentSource';
import type { CourseTeacher, PastCourse, PastCourseRef, QuizRevealResponse, VersionContent, VersionState } from './types';

export function pastRef(past: PastCourse): PastCourseRef {
  return past.run === null ? { kind: 'version', id: past.version_id } : { kind: 'run', id: past.run.id };
}

/** The address of a past course's page. */
export function pastBase(slug: string, { kind, id }: PastCourseRef): string {
  return `/courses/${slug}/past/${kind}/${id}`;
}

const pastKey = (slug: string, { kind, id }: PastCourseRef) => `${slug}/past/${kind}/${id}`;

/** Its pages load anew: a new run of the course may hide the answers by now. */
export function forgetPast(slug: string, past: PastCourse): void {
  if (currentCourse.value?.key === pastKey(slug, pastRef(past))) currentCourse.value = null;
}

async function readPast(past: PastCourse, slug: string, query: string, signal: AbortSignal): Promise<CourseRead> {
  const { version_id: versionId, run } = past;
  const [content, state, miniProjectsByBlockId, teachers] = await Promise.all([
    api.get<VersionContent>(`/api/versions/${versionId}/content`, { signal }),
    api.get<VersionState>(`/api/versions/${versionId}/state?${query}`, { signal }),
    run === null ? {} : fetchListSwallow403(slug, signal, run.id),
    run === null ? [] : api.get<CourseTeacher[]>(`/api/courses/${encodeURIComponent(slug)}/my-teachers?${query}`, { signal })
      .catch(() => [] as CourseTeacher[]),
  ]);
  return {
    versionId, runId: state.run_id,
    course: { id: past.course.id, slug: content.course.slug, name: content.course.name },
    version: content.version, blocks: content.blocks, state, miniProjectsByBlockId, teachers,
  };
}

/** Opens the normal page if this became the current course while its past page was open. */
async function leadBack(slug: string, base: string): Promise<boolean> {
  const userId = session.user?.id;
  const now = await api.get<PastCourse>(`/api${base}`).catch(() => null);
  const open = currentRoute.path === base || currentRoute.path.startsWith(`${base}/`);
  if (!now?.is_current || !open || session.user?.id !== userId) return false;
  void navigate(`/courses/${slug}`, { replace: true, force: true });
  return true;
}

async function refuse(): Promise<never> {
  throw new Error('A past course is read-only');
}

export function createPastSource(past: PastCourse): StudentSource {
  const ref = pastRef(past);
  const query = ref.kind === 'run' ? `past_run=${ref.id}` : 'left=true';
  const key = (slug: string) => pastKey(slug, ref);
  const courseBase = (slug: string) => pastBase(slug, ref);
  return {
    key,
    readOnly: true,
    load: async (slug) => {
      try {
        await loadCourseAs(key(slug), slug, (s, signal) => readPast(past, s, query, signal));
      } catch (e: unknown) {
        if (!(e instanceof ApiError && e.status === 404 && await leadBack(slug, courseBase(slug)))) throw e;
      }
    },
    track: refuse,
    submit: refuse,
    finish: refuse,
    busy: () => false,
    reveal: (itemId) => own((userId) =>
      api.get<QuizRevealResponse>(`/api/items/${itemId}/reveal?${query}${userId === null ? '' : `&user_id=${userId}`}`)),
    fetchDetail: (slug, blockSlug) => fetchDetail(slug, blockSlug, past.run?.id),
    courseBase,
    miniProjectHref: (slug, blockSlug) => `${courseBase(encodeURIComponent(slug))}/blocks/${encodeURIComponent(blockSlug)}/mini-project`,
    showBackToCourses: defaultSource.showBackToCourses,
  };
}
