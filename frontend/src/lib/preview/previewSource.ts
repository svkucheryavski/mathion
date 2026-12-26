// The preview tab's student source: marks quizzes on the server, keeps everything else in the tab.
import { api, ApiError } from '../api';
import { currentCourse } from '../../stores/currentCourse.svelte';
import { generation, previewChecking, previewKey, previewMeta, readSaved, runCheck } from './previewState.svelte';
import { sameAnswers } from '../quiz/sameAnswer';
import { knownPlacements } from '../dnd/board';
import type { StudentSource } from '../studentSource';
import type {
  Answer, BlockContent, BoardKeyItem, ItemStateEntry, PreviewCheckResponse, QuestionReveal, QuizItem, QuizRevealResponse, StudentBoard,
} from '../types';

export const PREVIEW_CHANGED = 'This quiz changed since the preview loaded. Reload this tab.';
export const PREVIEW_GONE = 'This preview is no longer available. Reload this tab.';
const MAX_ATTEMPTS_DETAIL = 'Max attempts reached';
const QUIZ_CHANGED = 'This quiz changed in another tab or window. Its latest result is shown.';
const SAME_ANSWERS = 'Change at least one answer first.';
const NOTHING_TO_FINISH = 'Nothing to finish yet';
const changed = () => new ApiError(409, QUIZ_CHANGED, 'quiz_changed');

export function quizIn(blocks: BlockContent[], itemId: number): QuizItem | null {
  for (const b of blocks) for (const s of b.sequences) for (const i of s.items) {
    if (i.id === itemId) return i.type === 'quiz' ? i : null;
  }
  return null;
}

// False when the answers no longer fit the quiz: another question set, a choice or board key gone, the wrong kind of answer.
export function answersStillFit(quiz: QuizItem, answers: Record<string, Answer>): boolean {
  const ids = quiz.questions.map((q) => String(q.id));
  if (Object.keys(answers).length !== ids.length || !ids.every((id) => Object.hasOwn(answers, id))) return false;
  return Object.entries(answers).every(([qid, ans]) => {
    const q = quiz.questions.find((x) => String(x.id) === qid);
    if (!q) return false;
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

    submit: async (itemId, answers, _runId, attempt) => {
      const snap = live();
      if (!snap) throw new ApiError(403, PREVIEW_GONE);
      const key = String(itemId);
      // The reply belongs to whoever sent it.
      const user = previewMeta.value?.userId ?? null;
      const slot = `${user}:${itemId}`;
      const had = snap.state.items[key];
      const count = had?.attempt_count ?? 0;
      // Refused as the server refuses: one check at a time, the newest attempt, the limit, a change.
      if (previewChecking.has(slot) || attempt !== count) throw changed();
      if (count >= snap.version.max_quiz_attempts) throw new ApiError(409, MAX_ATTEMPTS_DETAIL);
      if (count > 0 && had?.last_answers && sameAnswers(had.last_answers, answers)) throw new ApiError(409, SAME_ANSWERS);
      let res: PreviewCheckResponse;
      try {
        res = await runCheck(slot, api.post<PreviewCheckResponse>(`/api/preview/items/${itemId}/check`, { answers }));
      } catch (e) {
        throw sentence(e);
      }
      const sameUser = user !== null && previewMeta.value?.userId === user;
      const now = sameUser ? live() : null;
      // Signed out or another admin meanwhile: keep the attempt in the sender's saved state.
      const saved = !now && user !== null && generation() === born && (currentCourse.value === null || !sameUser)
        ? (readSaved(previewKey(user, versionId)) ?? {})
        : null;
      const items = now?.state.items ?? saved;
      // Started over or gone meanwhile: nothing holds this attempt.
      if (!items) throw changed();
      // Written only onto the attempt it was sent for, under the limit as it is now.
      const cur = items[key];
      const max = cur?.max_attempts ?? (now ?? snap).version.max_quiz_attempts;
      const quiz = quizIn((now ?? snap).blocks, itemId);
      if ((cur?.attempt_count ?? 0) !== attempt || attempt >= max || !quiz || !answersStillFit(quiz, answers)) throw changed();
      items[key] ??= blankEntry(max, true);
      const entry = items[key]!;
      entry.attempt_count = attempt + 1;
      entry.max_attempts = max;
      entry.last_answers = answers;
      entry.last_score = { correct: res.score_correct, total: res.score_total };
      entry.last_marks = res.marks;
      entry.last_visited_at = new Date().toISOString();
      entry.is_covered = true;
      if (saved && user !== null) {
        try {
          sessionStorage.setItem(previewKey(user, versionId), JSON.stringify(saved));
        } catch {
          // Blocked storage: nothing keeps this attempt.
          throw changed();
        }
      }
      const done = attempt + 1;
      return {
        item_id: itemId, attempt_count: done, max_attempts: max,
        score_correct: res.score_correct, score_total: res.score_total, can_retry: done < max, marks: res.marks,
      };
    },

    finish: async (itemId, attempt) => {
      const snap = live();
      if (!snap) throw new ApiError(403, PREVIEW_GONE);
      const slot = `${previewMeta.value?.userId ?? null}:${itemId}`;
      const entry = snap.state.items[String(itemId)];
      const count = entry?.attempt_count ?? 0;
      if (previewChecking.has(slot)) throw changed();
      if (!entry || count === 0) throw new ApiError(409, NOTHING_TO_FINISH);
      if (attempt !== count) throw changed();
      const max = snap.version.max_quiz_attempts;
      entry.attempt_count = Math.max(count, max);
      entry.max_attempts = max;
      return {
        item_id: itemId, attempt_count: entry.attempt_count, max_attempts: max,
        score_correct: entry.last_score?.correct ?? 0, score_total: entry.last_score?.total ?? 0,
        last_answers: entry.last_answers ?? {}, marks: entry.last_marks,
      };
    },

    busy: (itemId) => previewChecking.has(`${previewMeta.value?.userId ?? null}:${itemId}`),

    reveal: async (itemId) => {
      const owner = previewMeta.value?.userId ?? null;
      let res: { item_id: number; questions: QuestionReveal[] };
      try {
        res = await api.get<{ item_id: number; questions: QuestionReveal[] }>(`/api/preview/items/${itemId}/reveal`);
      } catch (e) {
        throw sentence(e);
      }
      const snap = currentCourse.value?.slug === slug ? currentCourse.value : null;
      const quiz = snap ? quizIn(snap.blocks, itemId) : null;
      // Another admin's preview opened meanwhile: this reveal is not theirs.
      if ((previewMeta.value?.userId ?? null) !== owner) throw new ApiError(403, PREVIEW_GONE);
      if (!snap || !quiz || !drawable(quiz, res.questions)) throw new ApiError(409, PREVIEW_CHANGED);
      const entry = snap.state.items[String(itemId)];
      // Score and marks follow the saved entry, so a later re-check reaches a reveal already shown.
      const saved = () => (currentCourse.value?.slug === slug && previewMeta.value?.userId === owner
        ? currentCourse.value.state.items[String(itemId)] : undefined) ?? entry;
      const result: QuizRevealResponse = {
        item_id: itemId,
        attempt_count: entry?.attempt_count ?? 0,
        get score_correct() { return saved()?.last_score?.correct ?? 0; },
        get score_total() { return saved()?.last_score?.total ?? 0; },
        get marks() { return saved()?.last_marks ?? null; },
        questions: res.questions.map((q) => ({ ...q, student_answer: entry?.last_answers?.[String(q.id)] ?? null })),
      };
      return result;
    },

    // A preview has no run, so no mini-projects.
    fetchDetail: () => Promise.reject(new ApiError(404, PREVIEW_GONE)),
    courseBase: () => `/preview/v/${versionId}`,
    miniProjectHref: () => `/preview/v/${versionId}`,
    showBackToCourses: false,
  };
}
