// The preview tab's student source: marks quizzes on the server, keeps everything else in the tab.
import { api, ApiError } from '../api';
import { currentCourse } from '../../stores/currentCourse.svelte';
import { generation, previewKey, previewMeta, readSaved } from './previewState.svelte';
import type { StudentSource } from '../studentSource';
import type { BlockContent, BoardKeyItem, ItemStateEntry, PreviewCheckResponse, QuestionReveal, QuizItem, StudentBoard } from '../types';

export const PREVIEW_CHANGED = 'This quiz changed since the preview loaded. Reload this tab.';
export const PREVIEW_GONE = 'This preview is no longer available. Reload this tab.';
const MAX_ATTEMPTS_DETAIL = 'Max attempts reached';
const QUIZ_CHANGED = 'This quiz changed in another tab or window. Its latest result is shown.';

export function quizIn(blocks: BlockContent[], itemId: number): QuizItem | null {
  for (const b of blocks) for (const s of b.sequences) for (const i of s.items) {
    if (i.id === itemId) return i.type === 'quiz' ? i : null;
  }
  return null;
}

function optionIds(q: QuizItem['questions'][number]): number[] {
  return 'options' in q ? q.options.map((o) => o.id) : [];
}

function sentence(e: unknown): unknown {
  if (e instanceof ApiError) {
    if (e.status === 422 && e.errorCode === 'formula_unreadable') return e;   // shown at its question
    if (e.status === 409 || e.status === 422) return new ApiError(409, PREVIEW_CHANGED);
    if (e.status === 403 || e.status === 404) return new ApiError(403, PREVIEW_GONE);
  }
  return e;
}

// One key row per board item, naming only the board's zones; its messages are text or absent.
function boardKeyFits(board: StudentBoard, key: BoardKeyItem[] | null | undefined): boolean {
  const text = (v: unknown) => v == null || typeof v === 'string';
  if (!Array.isArray(key) || !key.every((k) => Array.isArray(k?.zones) && text(k.right_html) && text(k.wrong_html))) return false;
  const rows = new Set(key.map((k) => k.key));
  const zones = new Set(board.zones.map((z) => z.key));
  return rows.size === key.length && rows.size === board.items.length
    && board.items.every((i) => rows.has(i.key)) && key.every((k) => k.zones.every((z) => zones.has(z)));
}

// True when the page can draw this answer key: same questions, same types, options and board keys it shows.
function drawable(quiz: QuizItem, questions: QuestionReveal[]): boolean {
  if (questions.length !== quiz.questions.length) return false;
  return questions.every((r) => {
    const q = quiz.questions.find((x) => x.id === r.id);
    if (!q || q.type !== r.type) return false;
    if (q.type === 'drag_and_drop') return boardKeyFits(q.board, r.board_key);
    const shown = optionIds(q);
    return r.correct_option_ids.every((id) => shown.includes(id));
  });
}

function blankEntry(max: number, covered: boolean): ItemStateEntry {
  return {
    is_covered: covered, time_spent: 0, last_visited_at: null, attempt_count: 0,
    max_attempts: max, last_score: null, last_answers: null, last_marks: null,
  };
}

export function createPreviewSource(versionId: number): StudentSource {
  const slug = `preview:${versionId}`;
  const born = generation();
  const sending = new Map<string, number>();
  // The snapshot this source may write into: this generation's preview snapshot only.
  const live = () => (generation() === born && currentCourse.value?.slug === slug ? currentCourse.value : null);

  return {
    key: (s) => s,
    readOnly: false,
    load: () => Promise.resolve(),

    track: async (itemId, payload) => {
      const snap = live();
      if (!snap) return;
      const key = String(itemId);
      snap.state.items[key] ??= blankEntry(snap.version.max_quiz_attempts, false);
      const entry = snap.state.items[key]!;
      entry.time_spent += payload.time_spent;
      entry.last_visited_at = new Date().toISOString();
      if (payload.is_covered === true) entry.is_covered = true;
    },

    submit: async (itemId, answers) => {
      const snap = live();
      if (!snap) throw new ApiError(403, PREVIEW_GONE);
      const max = snap.version.max_quiz_attempts;
      const key = String(itemId);
      // The reply belongs to whoever sent it.
      const user = previewMeta.value?.userId ?? null;
      const slot = `${user}:${itemId}`;
      const inFlight = sending.get(slot) ?? 0;
      if ((snap.state.items[key]?.attempt_count ?? 0) + inFlight >= max) throw new ApiError(409, MAX_ATTEMPTS_DETAIL);
      sending.set(slot, inFlight + 1);
      let res: PreviewCheckResponse;
      try {
        res = await api.post<PreviewCheckResponse>(`/api/preview/items/${itemId}/check`, { answers });
      } catch (e) {
        throw sentence(e);
      } finally {
        const left = (sending.get(slot) ?? 1) - 1;
        if (left > 0) sending.set(slot, left);
        else sending.delete(slot);
      }
      const sameUser = user !== null && previewMeta.value?.userId === user;
      const now = sameUser ? live() : null;
      // Signed out or another admin meanwhile: keep the attempt in the sender's saved state.
      const saved = !now && user !== null && generation() === born && (currentCourse.value === null || !sameUser)
        ? (readSaved(previewKey(user, versionId)) ?? {})
        : null;
      const items = now?.state.items ?? saved ?? snap.state.items;
      // Never past the limit, as the server's guarded increment.
      const count = Math.min(max, (items[key]?.attempt_count ?? 0) + 1);
      if (now || saved) {
        items[key] ??= blankEntry(max, true);
        const entry = items[key]!;
        entry.attempt_count = count;
        entry.max_attempts = max;
        entry.last_answers = answers;
        entry.last_score = { correct: res.score_correct, total: res.score_total };
        entry.last_marks = res.marks;
        entry.last_visited_at = new Date().toISOString();
        entry.is_covered = true;
      }
      if (saved && user !== null) {
        try {
          sessionStorage.setItem(previewKey(user, versionId), JSON.stringify(saved));
        } catch {
          // Blocked storage: nothing to keep it in.
        }
      }
      return {
        item_id: itemId, attempt_count: count, max_attempts: max,
        score_correct: res.score_correct, score_total: res.score_total, can_retry: count < max, marks: res.marks,
      };
    },

    // Task 5 builds these; until then preview cannot finish and is never busy.
    finish: () => Promise.reject(new ApiError(409, QUIZ_CHANGED, 'quiz_changed')),
    busy: () => false,

    reveal: async (itemId) => {
      let res: { item_id: number; questions: QuestionReveal[] };
      try {
        res = await api.get<{ item_id: number; questions: QuestionReveal[] }>(`/api/preview/items/${itemId}/reveal`);
      } catch (e) {
        throw sentence(e);
      }
      const snap = currentCourse.value?.slug === slug ? currentCourse.value : null;
      const quiz = snap ? quizIn(snap.blocks, itemId) : null;
      if (!snap || !quiz || !drawable(quiz, res.questions)) throw new ApiError(409, PREVIEW_CHANGED);
      const entry = snap.state.items[String(itemId)];
      return {
        item_id: itemId,
        attempt_count: entry?.attempt_count ?? 0,
        score_correct: entry?.last_score?.correct ?? 0,
        score_total: entry?.last_score?.total ?? 0,
        questions: res.questions.map((q) => ({ ...q, student_answer: entry?.last_answers?.[String(q.id)] ?? null })),
      };
    },

    // A preview has no run, so no mini-projects.
    fetchDetail: () => Promise.reject(new ApiError(404, PREVIEW_GONE)),
    courseBase: () => `/preview/v/${versionId}`,
    miniProjectHref: () => `/preview/v/${versionId}`,
    showBackToCourses: false,
  };
}
