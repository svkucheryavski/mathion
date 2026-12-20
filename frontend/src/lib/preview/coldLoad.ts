// The preview's only course fetch: content, the tab's saved state re-marked, then the store.
import { api, ApiError } from '../api';
import { currentCourse } from '../../stores/currentCourse.svelte';
import { previewKey, previewMeta, readSaved } from './previewState.svelte';
import { quizIn } from './previewSource';
import { knownPlacements } from '../dnd/board';
import type { Answer, ItemStateEntry, PreviewCheckResponse, PreviewContent, QuizItem } from '../types';

export type ColdLoad = { ok: true } | { ok: false; kind: 'disabled' | 'unavailable' | 'retry' };

type Outcome = 'ok' | 'disabled' | 'unavailable' | 'retry';

function contentFailure(e: unknown): 'disabled' | 'unavailable' | 'retry' {
  if (!(e instanceof ApiError)) return 'retry';
  if (e.status === 403 && e.detail === 'This version is disabled') return 'disabled';
  return e.status === 403 || e.status === 404 || e.status === 422 ? 'unavailable' : 'retry';
}

// False when a saved answer no longer fits its question: a choice or board key gone, or the wrong kind of answer.
function answersStillFit(quiz: QuizItem, answers: Record<string, Answer>): boolean {
  return Object.entries(answers).every(([qid, ans]) => {
    const q = quiz.questions.find((x) => String(x.id) === qid);
    if (!q) return true;
    // By type: the server sends numeric and text questions with an empty options list.
    if (q.type === 'numeric_answer' || q.type === 'text_answer') return typeof ans === 'string';
    // A board answer fits when every placement still fits the board.
    if (q.type === 'drag_and_drop') {
      return typeof ans === 'object' && ans !== null && !Array.isArray(ans)
        && Object.keys(knownPlacements(ans, q.board)).length === Object.keys(ans).length;
    }
    const shown = q.options.map((o) => o.id);
    return Array.isArray(ans) && ans.every((id) => shown.includes(id));
  });
}

async function remark(itemId: string, entry: ItemStateEntry, answers: Record<string, Answer>): Promise<Outcome | 'clear'> {
  try {
    const r = await api.post<PreviewCheckResponse>(`/api/preview/items/${itemId}/check`, { answers });
    entry.last_score = { correct: r.score_correct, total: r.score_total };
    return 'ok';
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 422)) return 'clear';
    return contentFailure(e);
  }
}

type Load = { promise: Promise<ColdLoad> };
let latest: Load | null = null;
let inflight: { key: string; load: Load } | null = null;

// One load per user and version at a time; a load overtaken by a newer one never fills the store.
export function coldLoad(versionId: number, userId: number): Promise<ColdLoad> {
  const key = `${userId}:${versionId}`;
  if (inflight?.key === key) return inflight.load.promise;
  const mine = {} as Load;
  mine.promise = load(versionId, userId, mine).then((r) => (latest !== mine && latest ? latest.promise : r));
  latest = mine;
  const slot = { key, load: mine };
  inflight = slot;
  const done = () => { if (inflight === slot) inflight = null; };
  mine.promise.then(done, done);
  return mine.promise;
}

async function load(versionId: number, userId: number, mine: Load): Promise<ColdLoad> {
  let content: PreviewContent;
  try {
    content = await api.get<PreviewContent>(`/api/preview/versions/${versionId}/content`);
  } catch (e) {
    return { ok: false, kind: contentFailure(e) };
  }

  const known = new Set<string>();
  for (const b of content.blocks) for (const s of b.sequences) for (const i of s.items) known.add(String(i.id));
  const items: Record<string, ItemStateEntry> = {};
  for (const [k, v] of Object.entries(readSaved(previewKey(userId, versionId)) ?? {})) {
    if (known.has(k) && v !== null && typeof v === 'object') items[k] = { ...v, max_attempts: content.version.max_quiz_attempts };
  }

  const outcomes = await Promise.all(Object.entries(items).map(async ([k, entry]): Promise<Outcome> => {
    const quiz = quizIn(content.blocks, Number(k));
    const answers = entry.last_answers;
    if (!quiz || !answers) return 'ok';
    const result = answersStillFit(quiz, answers) ? await remark(k, entry, answers) : 'clear';
    if (result === 'clear') {
      delete items[k];
      return 'ok';
    }
    return result;
  }));
  if (outcomes.includes('disabled')) return { ok: false, kind: 'disabled' };
  if (outcomes.includes('unavailable')) return { ok: false, kind: 'unavailable' };
  if (outcomes.includes('retry')) return { ok: false, kind: 'retry' };
  if (latest !== mine && latest) return latest.promise;

  currentCourse.value = {
    key: `preview:${versionId}`,
    slug: `preview:${versionId}`,
    versionId,
    runId: null,
    isActive: true,
    course: { id: 0, slug: content.course.slug, name: content.course.name },
    version: content.version,
    blocks: content.blocks,
    state: { version_id: versionId, run_id: null, items },
    miniProjectsByBlockId: {},
    teachers: [],
  };
  previewMeta.value = { versionId, userId, label: content.preview_label };
  return { ok: true };
}
