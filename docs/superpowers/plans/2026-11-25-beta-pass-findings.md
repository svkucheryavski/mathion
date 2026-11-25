# Beta Pass Findings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the six findings the owner chose to fix from the 2026-11-25 beta browser pass.

**Architecture:** Six independent, small changes: one CSS column rule (F1), one backend date check on mini-project saves (F3), the new-tab note moved from a hidden span to CSS alternative text (F4), a default focus ring in the app frame page (F5), the app frame taken out of the page zoom (F6), and hover tips that stay open under the pointer and show full names (T6).

**Tech Stack:** FastAPI + SQLAlchemy (backend), Svelte 5 runes + TypeScript (frontend), vitest + jsdom, pytest, `frontend/scripts/visual-refresh-gate.sh`.

**As built (read first):** the ledger records where the build differs from the task text below: Task 2 refusals are 422 from `_date_violations` (tests named `_422`); Task 4's ring sits in `@layer mathion-host`; Task 6 changed only the Users tips (the owner kept the Progress tips pass-through), with a hand-over and scrolling tips (spec D14 rev 14).

**Spec:** The owner's decisions in `.superpowers/sdd/2026-11-25-beta-browser-pass/progress.md` (lines "Owner decisions"), which this plan copies below. There is no separate spec document.

- F1 FIX: give the Assets "Uploaded by" column a minimum width, as Chrome already gives it (about 10rem; raised to 11rem by the owner after the Safari check, 2026-11-25).
- F3 FIX: a PATCH of a published mini-project re-checks the publish date rules for the fields being changed. A text edit after the hard deadline has passed still saves.
- F4 FIX: the "(opens in a new tab)" note becomes CSS `::after` alternative text instead of a `user-select: none` span.
- F5 FIX: the app frame page gets a default `:focus-visible` ring. YouTube stays as it is.
- F6 FIX: in Safari at zoom 1.15 the app content is 15% bigger than its frame. Fix it by measurement in both engines, not by browser name.
- Hover tips FIX: a tip stays open while the pointer moves onto it, and long names wrap instead of being cut.
- Kept (no task): F2 (Esc through Safari's date picker), stale tip on reload, Esc keeps a tip closed, no ring inside YouTube.

## Global Constraints

- No new dependencies (npm or Python).
- Svelte 5 runes only; component tests use `mount`/`unmount`/`flushSync` from `svelte`, not @testing-library.
- Code comments: one short plain line, few claims.
- Python only through `backend/.venv/bin/python -I`. Never two pytest processes at once.
- FE tests: `cd frontend && npm test -- <files>` (the script pins `TZ=Europe/Copenhagen`). Green = exit 0 and no "Errors"/"Unhandled" line.
- Visual gate: `zsh frontend/scripts/visual-refresh-gate.sh` (ALL PASS). Every CSS rule this plan adds or changes gets its pin updated or added there.
- Per task: Opus (high) + Fable reviews until both are clean on the same state, then Codex (high), then the owner's OK, then commit. Trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Browser checks: Chrome by me in agent-browser; Safari-only checks go to the owner one step at a time. Dev servers stay on 127.0.0.1.

## Review Focus

1. A published mini-project whose hard deadline has passed: the form re-sends all three dates unchanged with an edited assignment text. The save must succeed (T2 test `test_patch_published_unchanged_dates_after_deadline_saves`).
2. A locked mini-project extended past the run's end date must be refused. The extend-only message still comes first when both rules fail (T2 test `test_patch_locked_extension_past_run_end_409`).
3. A link whose text wraps over two lines: nothing visible is added, and selection and copy skip the note (T3 test `externalLinks marks the link and adds no text node`).
4. Moving the pointer from a chip across the 4px gap onto its tip keeps the tip open, and leaving the tip closes it. A keyboard-focus tip still returns after a mouse-out (T6 tests).
5. Below 1400px (`--app-zoom: 1`), the app frame and the 800px "larger screen" note are unchanged (T5 gate pin plus browser check at 1280px).

---

### Task 1: F1 — the Uploaded-by column keeps its width in Safari

**Files:**
- Modify: `frontend/src/components/runs/RunAssetsTab.svelte:956-960`
- Modify: `frontend/scripts/visual-refresh-gate.sh:5168`

- [ ] **Step 1: Change the gate pin first.** The line for `\.num\.a-by` gets `'min-width:11rem'` added: `d '\.num\.a-by' '' 'min-width:11rem' 'white-space:normal' 'overflow-wrap:anywhere'`.
- [ ] **Step 2: Run the gate.** Expected: FAIL on the `.num.a-by` line.
- [ ] **Step 3: Add `min-width: 11rem;` to `.num.a-by`** in RunAssetsTab.svelte.
- [ ] **Step 4: Run the gate and `npm test -- src/tests/RunAssetsTab`.** Expected: ALL PASS, and the tests green.
- [ ] **Step 5: Browser check.** Chrome: Assets on run 12 at 1000px. The email column is at least 176px wide and the filename keeps 12rem with no sideways scroll. Safari (owner): the same view, and the email breaks into about 5 lines.
- [ ] **Step 6: Review loop, then commit** `fix(ui): the Uploaded-by column keeps 11rem in Safari`.

### Task 2: F3 — saving a published mini-project re-checks its dates

**Files:**
- Modify: `backend/mathion/api/mini_projects.py` (`patch_mini_project`, about lines 160-180)
- Test: `backend/tests/test_mini_projects.py`
- Modify: `docs/superpowers/specs/2026-04-27-phase7b-mini-projects-design.md:214` (the editable-fields row says published saves re-check the date rules)

**Interfaces:**
- Produces: `_published_date_violations(run: Run, mp: MiniProject, updates: dict, now: datetime) -> list[str]` in `mini_projects.py`. It is called only when `mp.is_published`, after the existing locked checks, and on a non-empty result the PATCH raises `HTTPException(409, "; ".join(violations))`.

The rules apply to a field only when it is **changed**: present in `updates` and different from the stored value after `to_utc_aware`. The comparisons use the merged values (new where changed, stored otherwise), and each fires only when one of its fields changed. Messages, exactly:
- hard changed to `None`: `Hard deadline must be set`. Resubmission changed to `None`: `Resubmission deadline must be set`.
- hard changed and `<= now`: `Hard deadline must be in the future`.
- hard changed and `.date() > run.end_date`: `Hard deadline must be before run end ({run.end_date.isoformat()})`.
- resubmission changed and `.date() > run.end_date`: `Resubmission deadline must be before run end ({run.end_date.isoformat()})`.
- soft or hard changed, and soft > hard: `Soft deadline must be before hard deadline`.
- hard or resubmission changed, and hard > resubmission: `Hard deadline must be before resubmission deadline`.

These match the dialog's own bullets in `MiniProjectModal.svelte:189-226`, so the error banner reads the same. Drafts (`is_published` false) stay free. The publish endpoint's messages are unchanged.

- [ ] **Step 1: Write the failing tests** in `test_mini_projects.py`. Each test publishes the mini-project first, through the API or by setting `is_published=True` with valid deadlines inside the seeded run.
  - `test_patch_published_hard_past_run_end_409`: PATCH `hard_deadline` to the run end + 10 days → 409, `"Hard deadline must be before run end ("` in the detail, and the stored hard deadline is unchanged.
  - `test_patch_published_resub_past_run_end_409`: the same for `resubmission_deadline`.
  - `test_patch_published_soft_after_hard_409`: soft set after the stored hard → 409 `Soft deadline must be before hard deadline`.
  - `test_patch_published_hard_after_resub_409`: hard set after the stored resubmission, still inside the run → 409 `Hard deadline must be before resubmission deadline`.
  - `test_patch_published_hard_in_past_409`: hard set to yesterday → 409 `Hard deadline must be in the future`.
  - `test_patch_published_null_hard_409`: hard set to `null` → 409 `Hard deadline must be set`.
  - `test_patch_published_unchanged_dates_after_deadline_saves`: the stored hard deadline is moved to the past directly in the DB, then a PATCH sends `assignment_md` plus all three stored dates unchanged → 200 and the text saved.
  - `test_patch_locked_extension_past_run_end_409`: locked (first_submitted_at set) and the hard deadline extended past the run end → 409 with the run-end message. Shortening a locked deadline still gives `can only be extended`.
  - `test_patch_draft_dates_stay_free`: unpublished, hard after the run end → 200.
- [ ] **Step 2: Run** `cd backend && .venv/bin/python -I -m pytest tests/test_mini_projects.py -q`. Expected: the new 409 tests FAIL (200 today). The unchanged-dates and draft tests pass.
- [ ] **Step 3: Implement `_published_date_violations`** and call it in `patch_mini_project` before any `setattr`.
- [ ] **Step 4: Run the file, then the mini-project files** (`tests/test_mini_projects.py tests/test_concurrency_mini_project.py tests/test_student_mini_projects.py tests/test_dashboard_mini_projects.py tests/test_mini_project_notifications.py`). Expected: all pass.
- [ ] **Step 5: Spec line.** In the 7b spec row at :214, add "published, unlocked: date edits re-check the publish date rules (beta pass F3, 2026-11-25)".
- [ ] **Step 6: Browser check (Chrome).** On run 12 (ended 2026-07-31) Block 3, a published mini-project whose stored hard deadline is 2026-12-10 (left there by the pass). Set it to 2026-12-11 and Save. The error banner reads `Hard deadline must be before run end (2026-07-31)` and nothing is saved. Then edit only the assignment text and Save: it succeeds, because the dates are unchanged. Afterwards, clear MP 52's hard deadline in the DB (back to none) and ledger it.
- [ ] **Step 7: Review loop, then commit** `fix(api): saving a published mini-project re-checks its dates`.

### Task 3: F4 — the new-tab note as CSS alternative text

**Files:**
- Modify: `frontend/src/lib/externalLinks.ts:30-44`
- Modify: `frontend/src/styles/base.css:50-51`
- Test: `frontend/src/tests/externalLinks.test.ts`, plus the `.new-tab-note` assertions in `PageItem.svelte.test.ts`, `TextQuestion.svelte.test.ts`, `NumericQuestion.svelte.test.ts`, `SingleChoiceQuestion.svelte.test.ts` and `MultiChoiceQuestion.svelte.test.ts`.

**Interfaces:**
- Produces: links that open in a new tab carry `data-new-tab=""` and no child note span. `base.css` has `a[data-new-tab]::after { content: "" / " (opens in a new tab)"; }` and the `.new-tab-note` rule is removed.

- [ ] **Step 1: Rewrite the tests.** In `externalLinks.test.ts`:
  - `externalLinks marks the link and adds no text node`: an external link gets `target="_blank"`, `rel="noopener noreferrer"` and `data-new-tab`, and `a.textContent` equals the authored text.
  - `externalLinks run twice marks once`: still one attribute and unchanged text.
  - The existing "same-origin link untouched" cases keep their assertions with `data-new-tab` absent.

  In the five component tests, replace `.new-tab-note` look-ups with `a.hasAttribute('data-new-tab')`.
- [ ] **Step 2: Run** `npm test -- src/tests/externalLinks.test.ts src/tests/PageItem.svelte.test.ts src/tests/TextQuestion.svelte.test.ts src/tests/NumericQuestion.svelte.test.ts src/tests/SingleChoiceQuestion.svelte.test.ts src/tests/MultiChoiceQuestion.svelte.test.ts`. Expected: FAIL (no attribute, and the span text is still there).
- [ ] **Step 3: Implement.** `externalLinks` sets `data-new-tab` instead of appending the span. If it finds an old `.new-tab-note` child, it removes it, because a node rendered before the change can be patched again. Replace the base.css rule with the `::after` rule above. Its comment: `/* Read by screen readers; copy, selection and find skip generated text. */`.
- [ ] **Step 4: Run the same tests and the gate.** Expected: green, and ALL PASS. If the gate pins base.css lines, add a pin for the new rule.
- [ ] **Step 5: Browser check.** Chrome: the selection text of the paragraph is the whole paragraph without the note. In the accessibility tree (`agent-browser snapshot`), the link's name ends with "(opens in a new tab)". Safari (owner): the triple-click selects the whole paragraph. The VoiceOver reading goes to `beta-voiceover-pass.md` as one new line.
- [ ] **Step 6: Review loop, then commit** `fix(ui): the new-tab note is CSS alternative text, so selection runs past links`.

### Task 4: F5 — a focus ring inside interactive apps

**Files:**
- Modify: `frontend/src/lib/interactiveHost.ts:33` (the host `<style>`)
- Test: `frontend/src/tests/interactiveHost.test.ts`

**Interfaces:**
- Produces: the host style gains `:where(:focus-visible){outline:2px solid #1d4ed8;outline-offset:2px}`. The `:where()` keeps it at zero specificity, so an app's own focus style wins. The CSP is unchanged, since `style-src 'unsafe-inline'` already allows it.

- [ ] **Step 1: Write the failing test** `buildAppSrcdoc gives focus a default ring the app can override`: the srcdoc contains `:where(:focus-visible){outline:2px solid #1d4ed8;outline-offset:2px}` before the app `<script>`.
- [ ] **Step 2: Run** `npm test -- src/tests/interactiveHost.test.ts`. Expected: FAIL.
- [ ] **Step 3: Add the rule** to the host `<style>` string.
- [ ] **Step 4: Run the test and `src/tests/InteractiveFrame.svelte.test.ts`.** Expected: green.
- [ ] **Step 5: Browser check.** Chrome: Tab into the Sine explorer, and the slider shows the 2px blue ring. Safari (owner): ⌥Tab into the app, and the amplitude slider shows the ring.
- [ ] **Step 6: Review loop, then commit** `fix(ui): interactive apps show a focus ring by default`.

### Task 5: F6 — app frames leave the page zoom

**Files:**
- Modify: `frontend/src/components/items/InteractiveFrame.svelte` (the `.frame iframe` rule)
- Modify: `frontend/scripts/visual-refresh-gate.sh` (pin for the iframe rule)
- Test: `frontend/src/tests/InteractiveFrame.svelte.test.ts`

**Interfaces:**
- Produces: `.frame iframe { zoom: calc(1 / var(--app-zoom, 1)); }`. The frame's own effective zoom is 1 in both engines. Its box still fills the 16:9 container, because `width`/`height: 100%` percentages are not scaled by zoom. App content then renders at 100% in Chrome and Safari alike. Today Chrome shows it at 115% and Safari at 115% plus overflow.

- [ ] **Step 1: Probe before changing anything else.** Add the rule uncommitted.
  - Chrome at 1512×1000 (zoom 1.15): measure `iframe.getBoundingClientRect()` against its `.frame` parent. The widths must be equal within 1px, the app must show no scrollbars, and the slider row must be visible.
  - Chrome at 1280×800 (zoom 1): no change from today.
  - Safari (owner, one step): at a window ≥1400px, reload `seq/66`. Are the app's scrollbars gone, and does it still fill its box?

  If the frame box no longer fills the container in either engine, stop and ledger a Ruling. The fallback is a parent-posted width message that counter-zooms the child page.
- [ ] **Step 2: Write the test and the gate pin.** Add the gate line for `.frame iframe` with `'zoom:calc(1 / var(--app-zoom, 1))'`, run the gate, and expect it to FAIL before the rule is kept and PASS after. The jsdom test asserts only that the iframe is still inside `.frame`; computed zoom isn't available in jsdom, so the gate is the pin.
- [ ] **Step 3: Run** the gate, `npm test -- src/tests/InteractiveFrame.svelte.test.ts src/tests/InteractiveAppItem.svelte.test.ts`. Expected: ALL PASS and green.
- [ ] **Step 4: Browser check.** Both engines at 1280px and 1512px: no scrollbars in the app, and the box is unchanged. Below 800px the "larger screen" note is unchanged. The editor preview of the app at 1512px fits too.
- [ ] **Step 5: Review loop, then commit** `fix(ui): app frames leave the page zoom, so Safari shows no scrollbars`.

### Task 6: Hover tips you can move onto, with full names

**Files:**
- Create: `frontend/src/lib/tipHover.ts`
- Modify: `frontend/src/pages/superuser/SuperuserUsers.svelte:180-220, 336-339, 412-427`
- Modify: `frontend/src/components/runs/RunProgressTab.svelte:222-276, 507-509` and its `.pg-tip` CSS
- Modify: `frontend/src/lib/superuser.ts:266-277` (the tip lines use full names)
- Modify: `frontend/scripts/visual-refresh-gate.sh` (pins that name `pointer-events:none` for `.u-tip`/`.pg-tip`)
- Test: `frontend/src/tests/tipHover.test.ts` (new), `SuperuserUsers.svelte.test.ts`, `RunProgressTab.svelte.test.ts`, and the `roleChips` tests in the superuser lib test file

**Interfaces:**
- Produces: `export function tipHover(close: () => void, delayMs = 150): { leaveAnchor(): void; enterTip(): void; leaveTip(): void; cancel(): void }` in `lib/tipHover.ts`.
  - `leaveAnchor` schedules `close` after `delayMs`.
  - `enterTip` cancels a scheduled close.
  - `leaveTip` calls `close` at once.
  - `cancel` drops a pending close; it is used on a new show, on Escape and on unmount.
- Both components pass their existing mouse-out function (`restoreTip`) as `close`, so a keyboard-focus tip still comes back after the pointer leaves. Chips and headers call `leaveAnchor` on mouseleave. The tip `<div>` gets `onmouseenter={enterTip}` and `onmouseleave={leaveTip}`. `pointer-events: none` is removed from `.u-tip` and `.pg-tip`. The tips stay `aria-hidden="true"`.
- `roleChips`: `tips` are built from the full `named` lines, so a chip's tip lists `course_name · title` uncut. Long names wrap inside the existing 320px max-width with `overflow-wrap: anywhere`. The ten-line cap and "… and N more" stay, and so does the repeat tag `(run N)`.

- [ ] **Step 1: Write the failing tests.**
  - `tipHover.test.ts` (fake timers):
    - `leaveAnchor closes after the delay`
    - `enterTip within the delay keeps it open`
    - `leaveTip closes at once`
    - `cancel drops a pending close`
  - SuperuserUsers:
    - `a chip tip stays open while the pointer moves onto it`: mouseenter the chip, mouseleave it, mouseenter the `.u-tip` within 150ms, advance 200ms, and the tip is still there.
    - `leaving the tip closes it`.
    - The existing focus and Escape tests keep passing unchanged.
  - RunProgressTab: the same two tests for a sequence header and `.pg-tip`.
  - roleChips: `a long course and run name is not cut in the tip`: a 40-character course name appears whole in `chip.tip`, with no `…`.
- [ ] **Step 2: Run** `npm test -- src/tests/tipHover.test.ts src/tests/SuperuserUsers.svelte.test.ts src/tests/RunProgressTab.svelte.test.ts` plus the superuser lib test file. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `tipHover.ts`, wire both components, remove `cut` from the tip lines (delete `cut` and `graphemes` if nothing else uses them), and update the gate pins.
- [ ] **Step 4: Run the same tests, the whole FE suite (`npm test`) and the gate.** Expected: green and ALL PASS.
- [ ] **Step 5: Spec line.** In the superuser Users spec's D14 note, add "rev: tips show full names and can be hovered (beta pass, 2026-11-25)". Find the file with `grep -ln "D14" docs/superpowers/specs/*superuser*`.
- [ ] **Step 6: Browser check.** Chrome at 1512px: hover the Teacher (3) chip on Users, move onto the tip, and it stays. The names are whole and wrap. Leave it, and it closes. Do the same on a Progress header. Safari (owner): the same on Users.
- [ ] **Step 7: Review loop, then commit** `fix(ui): hover tips stay open under the pointer and show full names`.

---

## After the last task

Whole-branch review (fresh Opus + Fable, then Codex), then the owner's merge call. After that comes cleanup:
- Stop the dev servers.
- Delete course teaching-smoke-101, the long-email user and its RunTeacher rows on runs 8, 12 and 13, and the run 12 asset files.
- Close the agent-browser sessions and delete the pass workspace.
