# Underline text actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every clickable text with no box around it is underlined at rest across the app; navigation
is not.

**Architecture:** Three global rules in `frontend/src/styles/base.css` give the look: a class
`text-action` for a whole control and `text-action-label` for the words inside an add button. The
ghost Button carries `text-action` unless a new `plain` prop is set (Logout, Sign out). Each listed
place takes the class and deletes its own underline declarations.

**Tech Stack:** Svelte 5 runes, plain CSS, vitest + jsdom (`?raw` source imports, `mount`/`flushSync`),
the zsh gate `frontend/scripts/visual-refresh-gate.sh`.

**Spec:** `docs/superpowers/specs/2026-12-17-underline-text-actions-design.md` (owner-approved; its
Underlined / Not underlined lists are the authority for which place gets the class).

## Global Constraints

- No new npm packages; Svelte 5 and plain CSS only.
- Look: underline in the text's own colour, `text-decoration-thickness: 1px`,
  `text-underline-offset: 2px`; 2px thickness on hover only inside `@media (hover: hover)` and never
  on a disabled, `aria-disabled` or `aria-busy` control.
- A disabled or `aria-disabled` **button** loses the underline and keeps its current disabled colour;
  a busy button (`aria-busy="true"`) keeps it; a **link** never loses it.
- Add buttons: only the words are underlined, the `+` (`<span aria-hidden="true">+</span>`) is not.
- Each place keeps its colour, cursor, size, spacing, focus ring and class names; only
  `text-decoration`, `text-decoration-thickness` and `text-underline-offset` declarations are
  removed, and a rule left empty is deleted.
- Nothing changes in course text (`.prose`), student answers, navigation or the site (`site/`).
- Code comments: one short line.
- Gate: `cd /Users/svkucheryavski/Documents/Developing/mathion/frontend && zsh scripts/visual-refresh-gate.sh > ../.superpowers/sdd/2026-12-17-underline-text-actions/gate.log 2>&1; echo "exit $?"; grep -E "^FAIL" ../.superpowers/sdd/2026-12-17-underline-text-actions/gate.log; tail -1 ../.superpowers/sdd/2026-12-17-underline-text-actions/gate.log`.
  From Task 1 on it ends `VISUAL-REFRESH GATE: ALL PASS (N checks)`; bump `EXPECTED_CHECKS`
  (line 90) by the checks a task adds.
- Frontend green: `npm test -- --run` exits 0 with no `Unhandled` line; `npm run check` 0 errors.

## Review Focus

1. A scoped component rule left with any `text-decoration*` declaration silently beats the global
   class: the source scan in Task 3/4 fails on any such declaration in a moved place's rules.
2. Version name while the page saves (`aria-disabled="true"` link): keeps the 1px underline, no
   hover thickening (Task 2 rule test + Task 3 browser step).
3. Busy ghost Delete (disabled + `aria-busy`): keeps the underline (Task 2 rule test + Button test).
4. Global `a:hover` shorthand resetting thickness on a hovered link: the hover rule's selector
   outranks `a:hover` (Task 2 rule test pins the exact selector).
5. 1400px+ zoom (115%) and Safari: browser steps in Tasks 2-4 at 1500px and 1200px wide, Chromium
   and WebKit.

---

### Task 1: The style gate passes again on main (no product change)

The gate fails on main (7 FAIL lines, 3295 of 3297 checks): merged drag-and-drop and backlog-round
work changed what it pins. Re-pin to the merged code; change no `.svelte`/`.css`/`.ts` app file.

**Files:**
- Modify: `frontend/scripts/visual-refresh-gate.sh` only.

- [ ] **Step 1: Run the gate, record the failures**
  Run the Gate command. Expected: exit 1 with these FAIL lines:
  `--app-zoom definers … sources: ['src/tests/DragDropQuestion.svelte.test.ts', 'src/tests/ZonesModal.svelte.test.ts']`;
  `QuizItem.svelte markup pin broken`; `SingleChoiceQuestion.svelte markup pin broken`;
  `MultiChoiceQuestion.svelte markup pin broken`; `SingleChoiceQuestion rule inventory differs`;
  `MultiChoiceQuestion rule inventory differs`; `the prose class outside the content surfaces (1 files)`.
- [ ] **Step 2: For each failure, find the merged commit that caused it** (`git log -S` on the new
  text) and confirm it is on main. Ledger one line per failure: cause commit, what changed.
- [ ] **Step 3: Re-pin**
  - `--app-zoom` sources (`:808-817`): the scan's file list drops `src/tests/**` (tests stub the
    zoom on `documentElement` with `setProperty`; they are not app code).
  - QuizItem (cause `b61bee2b`, the drag-and-drop branch): replace its SIG with the signature the
    FAIL line prints.
  - SingleChoiceQuestion and MultiChoiceQuestion (cause `8fdf1662`): their signatures did not
    change. Add `"span:opt-text": "{@attach scrollStop(null, opt.text_html, \x27x\x27)}"` to each
    file's `attachOn` (the `\x27` escapes keep the apostrophes inside the single-quoted `node -e`
    payload, `:1318`) (`:1473-1480`, next to the `div:text.prose.compact` entry), and add
    `.opt-text:focus-visible` with `outline-offset:-2px` (`SingleChoiceQuestion.svelte:162`) to
    both rule inventories.
  - `CONTENT_SURFACES` (line ~6070): add `src/components/items/quiz/DragDropQuestion.svelte` (it
    renders authored text with `prose`, like the other question types).
  - `EXPECTED_CHECKS` stays 3297 (no check is added; the base run's 3295 is two checks skipped by
    failing branches). Any other count is explained in the ledger before the number changes.
- [ ] **Step 4: Mutation check** each re-pin: a disposable copy of the script sits beside the
  original in `frontend/scripts/` (it resolves its own path, `:81-82`), logs go under
  `.superpowers/sdd/2026-12-17-underline-text-actions/`. Run the copy once unchanged (green control),
  then revert one pinned value at a time and see that re-pin's own FAIL line. Delete the copy
  afterwards. Expected: each re-pin catches its own drift.
- [ ] **Step 5: Run the gate.** Expected: `VISUAL-REFRESH GATE: ALL PASS (N checks)`, exit 0.
- [ ] **Step 6: Commit** (after review and owner OK)
  `git add frontend/scripts/visual-refresh-gate.sh && git commit -m "test(gate): re-pin the style gate to merged drag-and-drop and backlog work"`

### Task 2: The shared underline style and the ghost Button

**Files:**
- Modify: `frontend/src/styles/base.css` (insert directly after line 51, the `a[data-new-tab]::after`
  rule, before the "Header lockup" comment)
- Modify: `frontend/src/components/ui/Button.svelte` (new prop `plain`, class)
- Modify: `frontend/src/components/chrome/AppHeader.svelte:45` (Logout `plain`)
- Modify: `frontend/src/pages/superuser/SuperuserShell.svelte:214` (Sign out `plain`)
- Create: `frontend/src/tests/textAction.test.ts`
- Modify: `frontend/src/tests/Button.svelte.test.ts`, `frontend/scripts/visual-refresh-gate.sh`

**Interfaces:**
- Produces: global classes `text-action` (on the clickable element) and `text-action-label` (on a
  `<span>` around a button's words); Button prop `plain?: boolean` (default `false`).

- [ ] **Step 1: Write the failing tests**
  In `textAction.test.ts`, read base.css with
  `process.getBuiltinModule('node:fs').readFileSync('src/styles/base.css', 'utf8')` (as
  `imageSize.test.ts:6-7` does; a `.css?raw` import is empty under vitest), and assert it contains,
  verbatim:
  ```css
  .text-action, .text-action:hover, .text-action-label {
    text-decoration-line: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
  }
  button.text-action:is(:disabled, [aria-disabled="true"]):not([aria-busy="true"]),
  button:is(:disabled, [aria-disabled="true"]):not([aria-busy="true"]) .text-action-label {
    text-decoration-line: none;
  }
  @media (hover: hover) {
    .text-action:hover:not(:disabled, [aria-disabled="true"], [aria-busy="true"]),
    button:hover:not(:disabled, [aria-disabled="true"], [aria-busy="true"]) .text-action-label {
      text-decoration-thickness: 2px;
    }
  }
  ```
  and that these come after `a:hover` in the file.
  In `Button.svelte.test.ts`: `it('a ghost button is a text action')` (mount ghost →
  `classList.contains('text-action')`); `it('a plain ghost button is not')` (`plain` → false);
  `it('boxed variants are not')` (primary, secondary, danger → false); `it('a busy ghost keeps the
  class')` (`loading` + `disabled` → true, `aria-busy="true"`).
  In `textAction.test.ts`: AppHeader and SuperuserShell sources pass `plain` to the Logout and Sign
  out Buttons (`/<Button variant="ghost" plain[^>]*>Logout</`, same for Sign out).
- [ ] **Step 2: Run** `npm test -- --run src/tests/textAction.test.ts src/tests/Button.svelte.test.ts`.
  Expected: FAIL (rules and prop missing).
- [ ] **Step 3: Implement** the three rules in base.css with a one-line comment; Button:
  `plain = false` prop and `class:text-action={variant === 'ghost' && !plain}`; `plain` on Logout and
  Sign out.
- [ ] **Step 4: Run** the two test files, then the whole suite and `npm run check`. Expected: PASS,
  exit 0, 0 errors. `SuperuserShell.svelte.test.ts:205` (`data-variant` ghost) still passes.
- [ ] **Step 5: Gate.** It fails on the hashless rule order (3 new rules). Add them to `WANT_ORDER`
  first (after `a[data-new-tab]:after`), rerun, then insert the printed entries into the sorted
  `WANT_FULL` (Codex measured the declaration hashes, in document order, as `a9fb2589`, `99cace9f`,
  `98e62ed4`; use what the run prints). Add a history comment line (`+3 rules (71 -> 74)`). Add a
  source pin on `Button.svelte`: the `class:text-action={variant === 'ghost' && !plain}` directive
  and the `plain = false` default (the search text holds apostrophes, so pass it to zsh in double
  quotes); mutation-check that removing the directive FAILs it. Bump
  `EXPECTED_CHECKS` by the checks added and ledger it. No markup pin covers Button, AppHeader or
  SuperuserShell; CourseView's ghost pin (`:3713`) stays unchanged.
  Mutation-check: change `1px` to `2px` in base.css → the inventory check FAILs; restore. Expected:
  ALL PASS.
- [ ] **Step 6: Browser pass** (dev servers, scratch course): a dialog's Cancel, the student course
  page's Expand all, Login's Back show the underline; Logout and Sign out do not; a busy Delete in
  the unfinished-imports list keeps it (leave one unfinished Open edX import in the scratch course
  and hold its `POST /api/versions/{id}/olx-import/discard` request with the browser tool's request
  routing while looking). Chromium and WebKit, 1500px and 1200px. Screenshots read and
  compared.
- [ ] **Step 7: Commit** (after review and owner OK)
  `git commit -m "feat(ui): a shared underline for text actions; ghost buttons carry it"`

### Task 3: Authoring and superuser screens

**Files (modify):** `pages/editor/VersionsPage.svelte` (`.add-line` ×3, `.vtitle`),
`pages/editor/VersionEditPage.svelte` (`.add-line`, Live preview, `.editor-heading a` rules, banner
link rules :838-839), `components/editor/BlockAccordion.svelte`, `components/editor/SequenceAccordion.svelte`,
`components/editor/quiz/ChoiceAnswers.svelte`, `components/editor/quiz/QuestionCard.svelte`,
`components/editor/quiz/board/BoardAnswers.svelte` (`.board-add` ×2, `.board-link`),
`components/editor/item/VideoBody.svelte` (`.open-link`), `components/superuser/fields/LogoPicker.svelte`
(`.im-remove`), `components/superuser/FinishCard.svelte` (`.fc-link`, `.fc-keep`),
`components/superuser/EditColoursDialog.svelte` (the "Course page" sample);
tests `src/tests/addGlyph.test.ts`, `src/tests/textAction.test.ts`; the gate.

**Interfaces:** Consumes `text-action`, `text-action-label` (Task 2).

- [ ] **Step 1: Write the failing tests**
  - `addGlyph.test.ts`: the six text add buttons (VersionEditPage "Add block", VersionsPage "Add
    version", BlockAccordion "Add sequence", SequenceAccordion "Add item", ChoiceAnswers "Add answer",
    QuestionCard "Add explanation") plus BoardAnswers "Add zone" and "Add item" expect
    `<span aria-hidden="true">+</span> <span class="text-action-label">${label}</span>`; QuizBody
    "Add question" and RunAssetsTab "Upload" keep the old expectation.
  - `textAction.test.ts`, `describe('authoring places carry the class')`: per file, the element with
    the label has `text-action` in its `class` (VersionsPage: "Import from Open edX", "Import a
    Mathion archive", the `vtitle` link; VersionEditPage: Live preview, the disabled-version banner
    link; BoardAnswers: "Change picture…", "Arrange zones…"; VideoBody "Open in new tab"; LogoPicker
    Remove; FinishCard "Do it now", "Keep these values"; EditColoursDialog "Course page").
  - `textAction.test.ts`, `describe('no own underline left')`: for each file above, no rule naming the
    moved classes (`.add-line`, `.ans-add-btn`, `.qexpl-add`, `.vtitle`, `.live-preview`,
    `.board-add`, `.board-link`, `.open-link`,
    `.im-remove`, `.fc-link`, `.fc-keep`, the banner link selector) contains `text-decoration` or
    `text-underline-offset`; in `VersionEditPage` `.editor-heading h1 a` keeps `none` and
    `.editor-heading h1 a:hover` keeps `underline`, and no other `.editor-heading` rule has
    `text-decoration` (Live preview then takes its colour from base.css `a`, unchanged).
  - Keep `BoardAnswers.svelte.test.ts:100` passing (`.board-add, .board-ask` selector stays whole).
- [ ] **Step 2: Run** `npm test -- --run src/tests/addGlyph.test.ts src/tests/textAction.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement**: add the class or the label span; delete the places' `text-decoration*`
  declarations at rest, hover and disabled; delete rules left empty; narrow `.editor-heading a` and
  `.editor-heading a:hover` to the course-name link.
- [ ] **Step 4: Run** the suite and `npm run check`. Expected: exit 0, no Unhandled, 0 errors.
- [ ] **Step 5: Gate**: re-pin the rows this changes (`.vtitle` :3995-3996, `.editor-heading a`
  :4044-4045 to the `h1 a` selectors; the `.add-line` rows check unchanged declarations and stay);
  add one positive pin per changed place where
  a `none` pin was removed (rule: a `none` assertion is paired with a positive one). The `.banner a`
  pins (:4056-4057) check the old underline; their rule is deleted, so replace them with a source
  check that the banner `<a>` carries `text-action`. Update `EXPECTED_CHECKS` by the net change and
  ledger it. Mutation-check one re-pin. Expected: ALL PASS.
- [ ] **Step 6: Browser pass** on a scratch course (Chromium + WebKit, 1500px and 1200px): versions
  page (names, add and import lines; a save keeps the names underlined, the add lines go faint and
  plain), editor (Add block/sequence/item, Live preview underlined, the course-name heading not),
  quiz card (Add answer, Add explanation, Change picture…, Arrange zones…, Add zone/item; with a
  picture present, hold the board PATCH during a zone deletion and see the disabled Add zone plain),
  the setup wizard (on a finished dev site the setup page redirects to the dashboard, so route
  `GET /api/superuser/{token}/setup`: fetch the real response and override only `wizard_on: true`,
  `step: 2`, `steps[1].done = false`, `steps[3].done = false`; enter through the Set up page, choose
  a valid PNG, wait for its check, see Remove, Back and Keep the defaults; remove the pending file,
  then, with the route still on, reach the Dashboard by its pill (Set up first: it sets the session
  mark that stops the Dashboard sending you back) and see Do it now and Keep these values. Only look at Back,
  Keep the defaults, Do it now and Keep these values, never click them: Back, the skip action and
  Keep these values write the real setup state), colours dialog sample. Screenshots
  read and compared across engines.
- [ ] **Step 7: Commit** (after review and owner OK)
  `git commit -m "feat(ui): underline the authoring and superuser text actions"`

### Task 4: Teaching and student screens

**Files (modify):** `components/runs/RunOverviewTab.svelte` (`.ov-hint-link`),
`components/runs/RunRosterTab.svelte` (`.ro-link`, `.ro-text-btn`, `.ro-retry` split),
`components/runs/RunGroupsTab.svelte`, `components/runs/RunAssetsTab.svelte` (`.linklike`,
`.a-name a`), `components/runs/RunMiniProjectsTab.svelte` (`.linklike`), `components/runs/DashboardSidePanel.svelte` (`.sp-link`),
`components/runs/MiniProjectModal.svelte` (`.linklike` "Open Overview" and its `:hover` rule),
`pages/teaching/TeacherRunListPage.svelte` (`.teach-table td a`), `pages/runs/RunListPage.svelte`
(`.runs-table td a`, Back to Teaching), `pages/runs/RunDetailPage.svelte` (Back to Teaching),
`components/course/CourseDeadlines.svelte` (deadline links), `pages/MiniProjectDetailPage.svelte`
(`.feedback-file`), `App.svelte` ("Continue to …"); tests `src/tests/textAction.test.ts`; the gate.

**Interfaces:** Consumes `text-action` (Task 2).

- [ ] **Step 1: Write the failing tests** in `textAction.test.ts`:
  `describe('teaching and student places carry the class')` (each element above by its label or
  class) and `describe('no own underline left')` for these files, with one exception: RunRosterTab
  keeps `text-decoration: underline` on `select.ro-retry` only; its `.ro-retry` base and
  `[aria-disabled='true']` rules keep `color` and `cursor` but no `text-decoration`; all four retry
  controls keep the `ro-retry` class (`RunRosterTab.table.svelte.test.ts:364,406` stay green).
  Also `describe('navigation stays plain')` (a guard, green before and after): none of
  `runs/TeachingCrumbs`, `course/CourseCard`, `course/SequenceLink`, `course/MiniProjectLink`,
  `course/BlockGroup`, `editor/AccordionHeader`, `superuser/setup/StepList` contains `text-action`,
  and `chrome/AppHeader` and `pages/superuser/SuperuserShell` contain no `text-action` (their ghost
  Buttons pass `plain`).
- [ ] **Step 2: Run** `npm test -- --run src/tests/textAction.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as in Task 3 Step 3; split `.ro-retry` as stated.
- [ ] **Step 4: Run** the suite and `npm run check`. Expected: exit 0, no Unhandled, 0 errors.
- [ ] **Step 5: Gate**: re-pin `.ro-link`/`.ro-retry` (:5451, :5459 underline check moves to
  `select.ro-retry`, its `color: inherit` check stays; :5027-5030 and :5900-5903 stay), CourseDeadlines
  `a` (:6047); the teaching-table rows (:4962-4991) pin no link underline and stay; pair each removed `none` pin with a positive one; bump
  `EXPECTED_CHECKS`. Expected: ALL PASS.
- [ ] **Step 6: Browser pass** on a scratch course with a run (Chromium + WebKit, 1500px and 1200px,
  and 400px for the student course page and a mini-project page): teaching list names, run tabs'
  text actions, roster banner (retry buttons underlined, retry dropdowns unchanged, Dismiss, Clear
  selection), overview hints, side panel, mini-project dialog's Open Overview, student deadline links,
  Download feedback. Screenshots read and compared across engines.
- [ ] **Step 7: Commit** (after review and owner OK)
  `git commit -m "feat(ui): underline the teaching and student text actions"`

### After Task 4

Whole-branch review (two Opus while Fable is out, then Codex), owner's Safari look one step at a
time, then finishing-a-development-branch.
