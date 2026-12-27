// TypeScript mirrors of backend Pydantic shapes.
// If a backend response shape changes, every consumer breaks at `svelte-check` time.

// ---- Auth ----
export type User = {
  id: number;
  email: string;
  full_name: string | null;
  is_superuser: boolean;
  is_disabled: boolean;
  photo: string | null;
  has_course_admin: boolean;   // backend always populates via _user_response_with_flags
  has_main_admin: boolean;     // main admin of at least one course, or a superuser
  has_run_teacher: boolean;
};

// ---- Course list ----
export type CourseListItem = {
  course: { id: number; slug: string; name: string; description: string; is_admin: boolean; is_main_admin: boolean };
  version_id: number | null;
  version_state: 'created' | 'published' | 'archived' | null;
  covered_items: number;
  total_items: number;
  is_active: boolean;
  is_admin: boolean;        // may author: main admin, co-admin or superuser
  is_main_admin: boolean;   // main admin or superuser
};

// ---- Course tree (`/api/versions/:id/content`) ----
export type VersionContent = {
  course: { name: string; slug: string };
  version: {
    id: number;
    state: 'created' | 'published' | 'archived';
    info_html: string;
    max_quiz_attempts: number;
  };
  blocks: BlockContent[];
};

// ---- Live preview (`/api/preview/...`) ----
export type PreviewContent = VersionContent & { preview_label: string };

export type PreviewCheckResponse = {
  item_id: number;
  score_correct: number;
  score_total: number;
  marks: Marks;
};

export type BlockContent = {
  id: number;
  title: string;
  slug: string;
  order: number;
  info: string;
  info_html: string;
  sequences: SequenceContent[];
  // Live preview only: unpublished blocks carry null.
  published_at?: string | null;
};

export type SequenceContent = {
  id: number;
  title: string;
  slug: string;
  order: number;
  items: Item[];
};

// The three completion states an item can be shown in. Shared by `ItemIcon`
// (which puts the class on its button) and the presentational `ItemMark`
// (which paints the box). "not started" is prose only — never a literal value.
export type ItemMarkState = 'covered' | 'current' | 'not-yet';
// The marks ItemMark can draw: every item type, plus `sequence` (the open book
// on a sequence's row in the student course view, user 2026-10-08).
export type ItemMarkType = Item['type'] | 'sequence';

// ---- Items: discriminated union over backend Item.type ----
export type Item =
  | StaticPageItem
  | VideoItem
  | QuizItem
  | MiniProjectItem
  | InteractiveAppItem;

type ItemBase = {
  id: number;
  sequence_id: number;
  title: string;
  slug: string;
  order: number;
};

export type StaticPageItem = ItemBase & {
  type: 'static_page';
  content_md: string;
  content_html: string;
};

export type VideoItem = ItemBase & {
  type: 'video';
  video_url: string;
};

export type QuizItem = ItemBase & {
  type: 'quiz';
  questions: Question[];
};

export type MiniProjectItem = ItemBase & {
  type: 'mini_project';
};

export type InteractiveAppItem = ItemBase & {
  type: 'interactive_app';
  script_url: string | null;
};

// ---- Questions: discriminated union ----
export type Question =
  | SingleChoiceQuestion
  | MultipleChoiceQuestion
  | NumericQuestion
  | TextQuestion
  | DragDropQuestion;

// A student's answer: option ids, typed text, or item key to zone key.
export type Answer = number[] | string | Record<string, string>;

/** How one question of an attempt did; the server sends only these words. */
export type Mark = 'correct' | 'partial' | 'incorrect';
/** Question id -> mark; a question worth no points has none. */
export type Marks = Record<string, Mark>;

type QuestionBase = {
  id: number;
  text_md: string;
  text_html: string;
  order: number;
};

export type SingleChoiceQuestion = QuestionBase & {
  type: 'single_choice';
  options: { id: number; text: string; text_html: string }[];
};

export type MultipleChoiceQuestion = QuestionBase & {
  type: 'multiple_choice';
  options: { id: number; text: string; text_html: string }[];
};

export type NumericQuestion = QuestionBase & {
  type: 'numeric_answer';
};

export type TextKind = 'plain' | 'math' | 'chem';

export type TextQuestion = QuestionBase & {
  type: 'text_answer';
  text_kind?: TextKind;                                // absent reads as plain
  formula?: { names: string[]; case_sensitive: boolean };   // maths only
};

// Zone geometry is in hundredths of a percent of the picture (0 to 10000).
export type StudentZone = {
  key: string;
  number: number;
  label: string;
  description: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type StudentBoardItem = { key: string; text_html: string };

export type StudentBoard = {
  frame: { width: number; height: number };
  background: { url: string | null; description: string } | null;
  zones: StudentZone[];
  items: StudentBoardItem[];
  one_per_zone: boolean;
  show_labels: boolean;
  show_borders: boolean;
};

export type DragDropQuestion = QuestionBase & {
  type: 'drag_and_drop';
  board: StudentBoard;
};

export type BoardKeyItem = { key: string; zones: string[]; right_html: string; wrong_html: string };

// ---- State (`/api/versions/:id/state`) ----
// MyVersionResponse: which version and run the student is in.
export type PastCourseRef = { kind: 'run' | 'version'; id: number };

export type MyVersion = {
  course_slug: string;
  course_id: number;
  version_id: number;
  is_active: boolean;
  run_id: number | null;
  past?: PastCourseRef | null;   // where a student who has left can still read the course
};

/** A past run, or with `run` null a version the student has left. */
export type PastCourse = {
  course: CourseListItem['course'];
  version_id: number;
  run: { id: number; title: string; start_date: string; end_date: string } | null;
  total_items: number;
  covered_items: number;
  notice: 'newer_version' | 'earlier_run' | 'left' | null;   // null for the current course
  is_current: boolean;
};

export type VersionState = {
  version_id: number;
  run_id: number | null;     // the run this progress belongs to; null for no run
  items: Record<string, ItemStateEntry>; // key is item_id as string
};

// Mirrors ItemStateResponse (backend/mathion/schemas.py) field for field. It
// used to declare `time_spent_seconds` / `score_correct` / `score_total`, which
// the API never sent; nothing read them until the course page's quiz chip,
// which then showed "Quiz –" for every student (student-view review r1).
export type ItemStateEntry = {
  is_covered: boolean;
  time_spent: number;
  last_visited_at: string | null; // ISO datetime
  attempt_count: number;
  max_attempts: number;
  last_score: { correct: number; total: number } | null; // latest quiz attempt
  last_answers: Record<string, Answer> | null;
  last_marks: Marks | null;                // hidden with the answers
  grade_changed?: boolean;                 // the saved answers would now earn another grade (a key was fixed)
};

// ---- Quiz submit ----
export type QuizSubmitRequest = {
  answers: Record<string, Answer>;
  run_id: number | null;
  user_id: number | null;
  attempt: number;                         // the attempt count the page showed
};

export type QuizSubmitResponse = {
  item_id: number;
  attempt_count: number;
  max_attempts: number;
  score_correct: number;
  score_total: number;
  can_retry: boolean;
  marks: Marks;
};

// ---- Quiz finish ----
export type QuizFinishResponse = {
  item_id: number;
  attempt_count: number;
  max_attempts: number;
  score_correct: number;
  score_total: number;
  last_answers: Record<string, Answer>;
  marks: Marks | null;
};

// ---- Quiz reveal ----
export type QuestionReveal = {
  id: number;
  type: Question['type'];
  text_html: string;
  explanation_html: string | null;
  correct_option_ids: number[];
  correct_numeric: number | null;
  correct_text: string | null;
  student_answer: Answer | null;
  board_key?: BoardKeyItem[] | null;
};

export type QuizRevealResponse = {
  item_id: number;
  run_id?: number | null;    // left out by a preview
  attempt_count: number;
  score_correct: number;
  score_total: number;
  questions: QuestionReveal[];
  marks?: Marks | null;                    // none for attempts saved before marks
};

// ---- Toasts ----
export type Toast = {
  id: number;
  message: string;
  kind: 'info' | 'error' | 'success';
};

// ---- Validation errors (FastAPI 422) ----
export type ValidationErrorDetail = {
  loc: (string | number)[];
  msg: string;
  type: string;
};

// ---- Admin tree (`/api/versions/:id/admin-tree`) ----
// CourseResponse — single-course payload from /api/courses/by-slug/{slug}.
export type Course = {
  id: number;
  slug: string;
  name: string;
  description: string;
  is_admin: boolean;        // may author: main admin, co-admin or superuser
  is_main_admin: boolean;   // main admin or superuser
};

// Overwrite protection: a unit's number and its last writer (null: none since the upgrade, or account gone).
export type ChangeMark = { no: number; by_id: number | null; by: string | null; at: string | null };

// VersionResponse — list/detail payload from /api/courses/{cid}/versions and
// /api/versions/{vid}. AdminTreeVersion adds `content_updated_at` for the
// admin-tree response only; do not conflate the two.
export type Version = {
  id: number;
  course_id: number;
  state: 'created' | 'published' | 'archived';
  is_disabled: boolean;
  info_md: string;
  info_html: string;
  max_quiz_attempts: number;
  label: string;
  created_at: string;
  published_at: string | null;
  archived_at: string | null;
  // The admin list only; missing reads as 0 (older is harmless).
  tree_change?: ChangeMark | null;
  block_count: number;
  published_block_count: number;
};

// The tree sends no block counts: count its blocks.
export type AdminTreeVersion = Omit<Version, 'block_count' | 'published_block_count'> & {
  content_updated_at: string;
  change: ChangeMark;         // the settings
  tree_change: ChangeMark;    // the whole version
  run_count: number | null;   // the main admin only
};

export type AdminTreeItem = {
  id: number;
  sequence_id: number;
  title: string;
  slug: string;
  order: number;
  type: 'static_page' | 'video' | 'quiz' | 'interactive_app';
  content_md: string | null;
  content_html: string | null;
  video_url: string | null;
  script_url: string | null;
  questions_count: number;
  change: ChangeMark;
};

export type AdminTreeSequence = {
  id: number;
  block_id: number;
  title: string;
  slug: string;
  order: number;
  items: AdminTreeItem[];
  change: ChangeMark;
};

export type AdminTreeBlock = {
  id: number;
  version_id: number;
  title: string;
  slug: string;
  order: number;
  info: string;
  info_html: string;
  sequences: AdminTreeSequence[];
  change: ChangeMark;
  published_at: string | null;
  tree_change: ChangeMark;    // the block's subtree
};

export type AdminTree = {
  course: { id: number; name: string; slug: string; is_main_admin: boolean };
  version: AdminTreeVersion;
  blocks: AdminTreeBlock[];
};

// ---- Run management (Phase 8 frontend) ----
// Backend mirrors from backend/mathion/schemas.py. Course and Version are
// already defined above; do not redefine.

export type RunResponse = {
  id: number;
  version_id: number;
  title: string;
  start_date: string;     // YYYY-MM-DD
  end_date: string;       // YYYY-MM-DD
  groups_enabled: boolean;
  is_published: boolean;
  created_at: string;     // ISO timestamp
};

export type RunCreateRequest = {
  version_id: number;
  title: string;
  start_date: string;
  end_date: string;
  groups_enabled?: boolean;
};

export type RunUpdateRequest = {
  title?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  groups_enabled?: boolean | null;
};

export type RunTeacherResponse = {
  id: number;
  run_id: number;
  user_id: number;
  user_email: string;
  user_full_name: string | null;
  photo: string | null;
  created_at: string;
};

/** A teacher of the student's run, for the course page (D80): never the email. */
export type CourseTeacher = { user_id: number; full_name: string; photo: string | null };

export type GroupResponse = {
  id: number;
  run_id: number;
  name: string;
  is_disabled: boolean;
  student_count: number;
};

export type RunStudentResponse = {
  id: number;
  run_id: number;
  user_id: number;
  user_email: string;
  user_full_name: string | null;
  user_is_disabled: boolean;
  photo: string | null;
  group_id: number | null;
  created_at: string;
};

export type RunStudentBatchRow = {
  name?: string | null;
  email: string;
  group?: string | null;
};

export type RunStudentBatchResultRow = {
  email: string;
  status: 'added' | 'error';
  group_id?: number | null;
  detail?: string | null;
  error_code?: BulkRosterErrorCode | null;
};

export type BulkRosterErrorCode =
  | 'not_in_run'
  | 'capacity_reached'
  | 'internal_error'
  | 'student_already_active_in_course'
  | 'invalid_email';

// One clash in the 409 body of adding a student, publishing a run and changing
// its dates: the student is in another run of the course that has not ended.
export type PublishConflict = {
  user_id: number;
  email: string;
  run_id: number;
  run_title: string;
};

export type BulkOpSummary = { total: number; ok: number; error: number };

export type BulkMoveResultRow = {
  user_id: number;
  status: 'ok' | 'error';
  group_id?: number | null;
  detail?: string | null;
  error_code?: BulkRosterErrorCode | null;
};

export type BulkDeleteResultRow = {
  user_id: number;
  status: 'ok' | 'error';
  detail?: string | null;
  error_code?: BulkRosterErrorCode | null;
};

export type BulkMoveResponse = {
  results: BulkMoveResultRow[];
  summary: BulkOpSummary;
};

export type BulkDeleteResponse = {
  results: BulkDeleteResultRow[];
  summary: BulkOpSummary;
};

// (No shared ChecklistRow type added in T1 — the readiness checklist row shape
// lives locally in T8's RunDetailPage.svelte, where the $derived computes it
// from teachers/groups/students/run. T10 consumes the same prop. Centralizing
// the type here would create drift if either side adds a field.)

// ---- Mini-projects (Phase 8 frontend) ----
// Backend mirrors from backend/mathion/schemas.py:69 (BlockResponse),
// :588 (MiniProjectResponse), :651 (RunAssetResponse).

export type BlockResponse = {
  id: number;
  version_id: number;
  title: string;
  slug: string;
  order: number;
  info: string;
  info_html: string;
  published_at: string | null;
};

export type MiniProjectResponse = {
  id: number;
  run_id: number;
  block_id: number;
  title: string;
  assignment_md: string;
  assignment_html: string;
  soft_deadline: string | null;
  hard_deadline: string | null;
  resubmission_deadline: string | null;
  is_published: boolean;
  first_submitted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type MiniProjectCreate = {
  block_id: number;
  assignment_md: string;
  soft_deadline: string | null;
  hard_deadline: string | null;
  resubmission_deadline: string | null;
};

export type MiniProjectUpdate = Partial<Omit<MiniProjectCreate, 'block_id'>>;

export type RunAssetResponse = {
  id: number;
  run_id: number;
  filename: string;
  file_size: number;
  mime_type: string;
  uploaded_at: string;
  uploaded_by: number | null;
  uploaded_by_email: string | null;
  is_referenced: boolean;
  referenced_by: number[];
};

export type MiniProjectRowStatus = 'draft' | 'published' | 'locked';

// ---- Mini-projects (student) ----
// Mirrors backend Pydantic schemas in backend/mathion/schemas.py
// (StudentMiniProjectListItem, StudentGroupMember, StudentGroupSummary,
// StudentSubmissionHistoryEvaluation, StudentSubmissionHistoryEntry,
// StudentMiniProjectDetail). Field names are snake_case to match the wire
// format; Pydantic `datetime | None` maps to TS `string | null` (ISO).

// LatestStatus — the 7-value union for student-facing mini-project status
// (list + detail). Defined here as the canonical wire-shape type so types.ts
// has no upstream deps; studentMiniProjects.ts re-imports it for
// LATEST_STATUS_META (label + class + glyph) consumed by StatusPill.svelte.
export type LatestStatus =
  | 'pending_group_assignment'
  | 'not_submitted'
  | 'awaiting_evaluation'
  | 'rejected'
  | 'major_revision'
  | 'minor_revision'
  | 'accepted';

export type StudentMiniProjectListItem = {
  mp_id: number;
  block_id: number;
  block_slug: string;
  block_order: number;
  block_title: string;
  // D81 (user): ONE deadline, picked by the server; never the hidden hard one.
  deadline: string | null;             // ISO datetime
  deadline_kind: StudentDeadlineKind | null;
  deadline_open: boolean;              // the deadline's window is still open, status aside (no deadline = true)
  latest_status: LatestStatus;
};

export type StudentDeadlineKind = 'due' | 'resubmit';

export type StudentGroupMember = {
  user_id: number;
  full_name: string;
  is_me: boolean;
  photo: string | null;
};

export type StudentGroupSummary = {
  id: number;
  name: string;
  is_disabled: boolean;
  members: StudentGroupMember[];
};

export type StudentSubmissionHistoryEvaluation = {
  eval_id: number;
  result: 'rejected' | 'major_revision' | 'minor_revision' | 'accepted';
  score: number | null;
  feedback_text: string | null;
  has_feedback_file: boolean;
  evaluated_by_full_name: string;
  evaluated_by_photo: string | null;
  evaluated_at: string;  // ISO datetime
};

export type StudentSubmissionHistoryEntry = {
  submission_id: number;
  submission_number: number;
  filename: string;
  submitted_by_full_name: string;
  submitted_by_photo: string | null;
  submitter_is_me: boolean;
  submitted_at: string;
  file_size: number;
  is_late: boolean;
  is_resubmission: boolean;
  evaluation: StudentSubmissionHistoryEvaluation | null;
};

export type StudentMiniProjectDetail = {
  mp_id: number;
  run_id: number;
  block_id: number;
  block_slug: string;
  block_title: string;
  assignment_html: string;
  deadline: string | null;             // D81: as on the list item
  deadline_kind: StudentDeadlineKind | null;
  deadline_open: boolean;
  group: StudentGroupSummary | null;
  submission_history: StudentSubmissionHistoryEntry[];
  latest_status: LatestStatus;
  can_submit: boolean;
  can_submit_reason_if_not:
    | 'mp_not_visible'
    | 'pending_group_assignment'
    | 'group_disabled'
    | 'already_accepted'
    | 'awaiting_evaluation'
    | 'deadline_passed'
    | 'resubmission_deadline_passed'
    | null;
};

// ---- Exhaustiveness helper ----
export function assertNever(x: never): never {
  throw new Error(`Unhandled discriminant: ${JSON.stringify(x)}`);
}
