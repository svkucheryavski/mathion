# Formula answers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Text answer questions get a kind (plain, maths formula, chemical formula); maths formulas are written in Open
edX calculator syntax, drawn under the field, and graded by numeric sampling; chemistry is drawn and matched exactly.

**Architecture:**
- Server: a new package `backend/mathion/formula/` holds pure code: `calc.py` (the grammar), `check.py` (evaluation,
  sampling, tolerance, the save check), `chem.py` (the chemistry match). Two new question columns, `text_kind` and
  `formula`. The quiz routes refuse unreadable maths answers with a 422 before anything is saved.
- Browser: `frontend/src/lib/formula/` holds the same grammar in TypeScript plus a MathML builder and a chemistry
  drawer; `FormulaPreview.svelte` draws under the field. One JSON file of cases is read by both test suites.
- Editor: a new "Edit the answer" dialog for formula questions, opened from the answer's pencil.

**Tech Stack:** Python ≥ 3.12, FastAPI, SQLAlchemy, Pydantic 2, Alembic, Postgres 17, pytest; Svelte 5, TypeScript,
vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-formula-answers-design.md` (approved; commit `44a37416`). Section names
below refer to it; where this plan is silent, the spec decides.

## Global Constraints

- **Dependencies:** none new, Python or JavaScript. No `eval`, no numpy.
- **Running tools:** backend through `backend/.venv` from `backend/` (`.venv/bin/pytest`, `.venv/bin/alembic`); one
  pytest at a time. Frontend green = `npm test` exit 0 with no "Unhandled", `npm run check` 0 errors (11 warnings are
  normal), `zsh frontend/scripts/visual-refresh-gate.sh` ALL PASS (raise `EXPECTED_CHECKS` only if a task adds checks).
- **Private data:** `docs/samples/course.*.tar` and `.superpowers/sdd/2026-12-11-dnd-feasibility/` never go into tests,
  fixtures, commits or Codex. All test data is made up.
- **Review before commit:** each task commits only after its review is clean; Codex runs in a fresh `git archive`
  copy plus the task's diff, never in the repo root. Commits end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Branch `feat/formula-answers`, local only.
- **UI tasks** (8–10) get a real-app pass in agent-browser on the dev servers with a scratch course before their commit.
- **Code comments:** one short plain line. Svelte 5 runes only; component tests use `mount`/`unmount`/`flushSync`.
- **Kinds:** `text_kind` ∈ `plain | math | chem`, not null, server default `plain`; only `text_answer` may be other
  than `plain`.
- **`formula` JSON** (maths only, null otherwise):
  `{"variables": [{"name": str, "low": float, "high": float}], "samples": int, "tolerance": str, "case_sensitive": bool}`.
- **Bounds:** stored as floats, finite, within ±1e100; tolerance matches `^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?%?$` and is
  finite.
- **Defaults:** samples 20, tolerance `"0.001%"`, case_sensitive false, a new variable 1 to 10.
- **Limits:** answer and correct formula 500 characters; depth 100; samples 1–100; at most 20 variables; `fact`
  argument ≤ 1000; integer power refused when `(bit_length(|base|) − 1) × exponent ≥ 1024`; integer product refused
  when the two bit lengths sum − 2 ≥ 65 536; redraws: at most `10 × samples` draws in all.
- **The 422:** top level `{"detail": "Question N: <reason>", "error_code": "formula_unreadable", "question_id": id}`,
  N = 1-based place in the quiz ordered by `order, id`.
- **Labels:** "Text", "Text · maths formula", "Text · chemical formula".

## Review Focus

1. **A maths answer sent as a list or an object** (a crafted request) must get the 422 `formula_unreadable` with no
   attempt counted, never a 500 and never a 0 score. Test in Task 4.
2. **A stored student answer shown after the teacher changed the variables** draws without the unknown-name error and
   without `aria-invalid`. Test in Task 9.
3. **A course downloaded with a maths draft whose formula is empty** uploads again unchanged. Test in Task 6.
4. **Inputs at the limits:** 500 vs 501 characters, depth 100 vs 101, a 500-character `1+1+…+1` chain, `2^2^100`,
   `1e308*1e308`. Each is read or refused the same way in both parsers and never hangs. Cases in Task 1's shared file.
5. **A published block:** a PATCH that changes `text_kind` is 409; one that changes `formula` saves and leaves earlier
   attempts' scores untouched. Test in Task 3.

---

### Task 1: The calculator grammar in Python, and the shared case list

**Files:**
- Create: `backend/mathion/formula/__init__.py` (empty), `backend/mathion/formula/calc.py`
- Create: `backend/tests/fixtures/formula/cases.json`
- Test: `backend/tests/test_formula_calc.py`

**Interfaces:**
- Produces:
  - `FUNCTIONS: frozenset[str]` (the spec's 32 names), `CONSTANTS: frozenset[str]` = `{"pi","e","i","j"}`,
    `MAX_LENGTH = 500`, `MAX_DEPTH = 100`.
  - `class FormulaError(Exception)` with `kind: str` (`too_long | not_ascii | syntax | bracket | unknown_name |
    not_function | too_deep | implicit_product`) and `message: str` (a plain sentence that says what to do).
  - `parse(text: str, names: Collection[str], case_sensitive: bool) -> Node`; `names` are the question's variables.
  - `prefix(node: Node) -> str`, the test form.
  - `names_in(text: str, case_sensitive: bool) -> list[str]`: names a readable formula uses that are not functions or constants, in order of
    first use, lowercased unless `case_sensitive`; raises `FormulaError` when it cannot be read with every name allowed.
  - Node classes (builder's choice of dataclasses), with chains kept as lists: a sum is `first` plus `[(op, term)]`, the
    same for `* /` and `||`; `^` is a list evaluated right to left.

- [ ] **Step 1: Write the shared cases file.** Each case: `{"input", "names", "case_sensitive", "prefix"}` or
  `{"input", "names", "case_sensitive", "error"}` (an error kind). It holds at least every example in the spec's
  "The calculator syntax", including `-3^2` → `(neg (^ 3 2))`, `1+-3^2` → `(+ 1 (^ -3 2))`, `2*-3^2` →
  `(* 2 (^ -3 2))`, `2^-3^2` → `(^ 2 (^ -3 2))`, `--3` → `(neg -3)`, `1--3` → `(- 1 -3)`, `2 e3` → `2e3`,
  `5 %` → `5%`, `1E-3` → `1E-3`, `16.` → `16.`, `2*-.5` → `(* 2 -.5)`, `2*-x` / `2^-x` / `1---3` → `syntax`, `2x` → `implicit_product`, `f(x)` → `not_function`,
  `x²`, `−3`, `x١` → `not_ascii`, `SIN(PI)` (case off) → `(sin pi)`, `Sin(x)` (case on) → `not_function`, `I*R` with
  names `["I","R"]` case on → `(* I R)`, `i^2` with names `["i"]` → variable `i`, 500/501 characters (`too_long` at 501),
  depth 100/101 brackets (`too_deep` at 101), a 500-character `1+1+…+1` chain (reads), `(x` → `bracket`. Prefix rules:
  numbers as typed with spaces removed; a signed literal is one token (`-3`); a leading sign is `(neg …)`/`(pos …)`;
  every operator binary and nested left to right (`^` right to left); names lowercased when case is off; functions as
  `(name arg)`.
- [ ] **Step 2: Write `test_formula_calc.py`**: `test_shared_cases` (each case gives its prefix or its error kind),
  `test_names_in` (`names_in("x^2+y*pi", False)` == `["x","y"]`; `names_in("X+x", False)` == `["x"]`), and
  `test_depth_counts_signs_and_powers` (101 nested `-(…)` and a 101-deep `x^x^…` → `too_deep`; 100 of each reads;
  no RecursionError).
- [ ] **Step 3: Run** `.venv/bin/pytest tests/test_formula_calc.py -q`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement `calc.py`.** Recursive descent following `openedx-calc`: `sum := [sign] product ((+|-)
  product)*`; `product := parallel ((*|/) parallel)*`; `parallel := power (|| power)*`; `power := atom (^ atom)*`;
  `atom := number | function "(" sum ")" | name | "(" sum ")"`; `number := [sign] digits[.digits] | .digits, then
  optional (e|E)[sign]digits, then optional %`, with spaces allowed between these parts but not inside the digits.
  Check length and ASCII before parsing; count depth on every bracket, function argument, sign and `^` operand.
  A name followed by `(` that is not a function is `not_function`; a number or `)` followed by a name or `(` is
  `implicit_product`. Declared names win over constants; with case off, names, functions and constants compare
  lowercased.
- [ ] **Step 5: Run** the test again. Expected: PASS.
- [ ] **Step 6: Commit** `feat(formula): calculator grammar in Python with a shared case list`.

### Task 2: Evaluation, sampling, tolerance, the save check, chemistry

**Files:**
- Create: `backend/mathion/formula/check.py`, `backend/mathion/formula/chem.py`
- Test: `backend/tests/test_formula_check.py`

**Interfaces:**
- Consumes: Task 1's `parse`, `names_in`, `FormulaError`, node classes.
- Produces:
  - `class EvalFailed(Exception)`; `evaluate(node, values: dict[str, float], case_sensitive: bool) -> int | float | complex`.
  - `close_enough(student: complex, correct: complex, tolerance: str) -> bool`.
  - `seed_for(correct: str, formula: dict) -> int`; `sample_points(correct: str, formula: dict) -> list[dict[str, float]]`,
    raising `SettingsError` when the redraw budget runs out.
  - `shape_problem(formula: object) -> str | None` (types, finite numbers, valid names, unique names, ≤ 20, samples
    1–100, tolerance text); `settings_problem(correct: str, formula: dict) -> str | None` (shape, then: the correct
    formula reads with the variables, no case-only twins when case is off, low < high, enough defined points).
  - `default_formula(correct: str) -> dict` (rows from `names_in`, 1 to 10; samples 20; `"0.001%"`; case off).
  - `answer_problem(answer: object, formula: dict) -> str | None` (not a string, too long, or unreadable → the reason).
  - `formula_correct(correct: str, answer: str, formula: dict) -> bool`.
  - `chem.chem_equal(answer: object, correct: str | None) -> bool` (both sides with all whitespace removed; a non-string
    answer is False).

- [ ] **Step 1: Write the failing tests**, among them:
  - `test_equivalent_forms`: `formula_correct("x^2+x", "x*(x+1)", f)` is True; `"x^2"` vs `"x^3"` is False.
  - `test_exact_integers`: `evaluate(parse("fact(200)/(fact(3)*fact(197))", [], False), {}, False)` == 1313400;
    `1E-3` and `16.` are floats, `7` is an int.
  - `test_variable_hides_constant`: `i^2` with variable `i` = 3 gives 9.
  - `test_limits_refuse_before_computing`: `2^2^100`, `fact(1001)`, `fact(2.5)` raise `EvalFailed` quickly.
  - `test_nonfinite_intermediate`: `1/(1e308*1e308)` raises `EvalFailed`; `sqrt(-4)` == 2j; `ln(-1)` is complex;
    `arccosh(0.5)` raises `EvalFailed` (NaN).
  - `test_tolerance_rules`: default `0.001%` uses `max(|s|,|c|)`; `"1%"` uses `|c|`; `"0.01"` is absolute; huge exact
    integers do not raise.
  - `test_seed_stable`: the same settings with `1` vs `1.0`, `-0.0` vs `0.0` and variables in another order give the
    same `seed_for` and the same `sample_points`; `x^2` with one sample and bounds `1e20` vs `1.0000000000000002e20`
    gives different seeds (no rounding merges them).
  - `test_overflow_safe`: bounds `-1e100..1e100` draw finite points; `close_enough` on `1.7e308+1.7e308j` vs itself
    and vs 0 returns without raising.
  - `test_redraw_and_budget`: with `random.Random.uniform` patched to return 5 then 4, `1/(x-5)` redraws once and
    uses 4; `x/0` exhausts the budget and raises `SettingsError` "the ranges do not suit the formula"; `sqrt(x)` with
    x in −10..−1 is fine (complex).
  - `test_settings_problem`: case-only twins with case off, low ≥ high, `inf` bounds, 21 variables, samples 0 and 101,
    a variable named `sin`, bounds beyond ±1e100, tolerance `inf`, `-1%`, `abc`, an unused extra variable (allowed) —
    each with its message or None.
  - `test_answer_problem`: a list, a dict, 501 characters, `2x`, an unknown name → a reason; a valid formula → None;
    an answer that fails at one point is readable but `formula_correct` is False; `formula_correct` with a `None` or
    empty correct formula is False (Live preview of a draft).
  - `test_chem_equal`: `"2H2 + O2 -> 2H2O"` equals `"2H2+O2->2H2O"`; `"Co"` ≠ `"CO"`; `["x"]` is False.
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_formula_check.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** Literals without `.`, `e`, `E` or `%` are `int`; integer power and product limits as in Global
  Constraints, checked before computing; every float or complex result is checked finite (`EvalFailed` otherwise);
  OverflowError, ZeroDivisionError, ValueError, TypeError → `EvalFailed`. `sqrt, log10, log2, ln, arccos, arcsin,
  arctanh` give the complex value outside the real domain (as `numpy.lib.scimath`); the others are real for real input;
  `sec = 1/cos`, `arcsec(x) = arccos(1/x)`, likewise for csc, cot, sech, csch, coth and their inverses; `||` with a zero
  operand → `EvalFailed`. The final value is converted to `complex` (overflow → `EvalFailed`). `close_enough` catches OverflowError and
  returns False; the shape check rejects bounds beyond ±1e100, so `uniform` stays finite. Seed: SHA-256 of
  `json.dumps({"f": correct, "v": sorted([[r["name"], repr(float(r["low"])+0.0), repr(float(r["high"])+0.0)]
  for r in variables]), "s": samples, "c": case_sensitive}, separators=(",", ":"), sort_keys=True)` (whole rows sorted
  by name), first 8 bytes big-endian, fed to `random.Random`;
  each point draws `rng.uniform(low, high)` per variable in sorted-name order; a point where the correct formula fails
  is replaced; stop after `10 × samples` draws. `formula_correct` evaluates both sides at every point; a student
  `EvalFailed` makes the answer wrong; right when `close_enough` holds at every point.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(formula): evaluation, sampling, tolerance and the save check`.

### Task 3: Columns, model, schemas, create and update

**Files:**
- Create: `backend/alembic/versions/<new>_question_text_kind.py` (down_revision = current head `c7e1a4b9d3f6`)
- Modify: `backend/mathion/models.py` (Question), `backend/mathion/schemas.py` (QuestionCreate, QuestionUpdate,
  QuestionResponse), `backend/mathion/api/questions.py` (create, update, `_QUESTION_EDITABLE_PUBLISHED`),
  `backend/mathion/api/versions.py` (publish check)
- Test: `backend/tests/test_formula_questions_api.py`, `backend/tests/test_migration_text_kind.py`

**Interfaces:**
- Consumes: `shape_problem`, `settings_problem`, `default_formula` from Task 2.
- Produces: `Question.text_kind: str`, `Question.formula: dict | None`; the same two fields on the three schemas
  (`text_kind: Literal["plain","math","chem"]` on create, default plain; on update optional but an explicit
  null is refused with `_reject_null` as `text_md` is; `formula: dict | None`). Bounds are stored as floats.

- [ ] **Step 1: Write the failing tests:** migration adds `text_kind` NOT NULL server default `'plain'` and nullable
  JSON `formula`, existing rows read `plain` (`test_existing_rows_are_plain`); create a maths question with and without
  `formula` (missing → `default_formula`); `text_kind` on a choice question → 422; `formula` on chem/plain → 422; a bad
  shape → 422 with the `shape_problem` message even when `correct_text` is empty; a non-empty correct formula with bad
  settings → 422 with the `settings_problem` message; PATCH kind math → plain drops `formula`, plain → math fills it;
  in a published block PATCH `text_kind` → 409, PATCH `formula` → 200 and an earlier attempt's stored score is
  unchanged (`test_published_formula_edit_keeps_scores`); publishing a block with a maths question whose formula is
  empty → 409 as for `correct_text` today, with settings that fail the check → 409 naming the question; PATCH
  `text_kind: null` → 422; PATCH clearing a maths formula to empty → 422 as for plain today (a draft gets an empty
  formula only from create or upload).
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_formula_questions_api.py tests/test_migration_text_kind.py -q`.
  Expected: FAIL.
- [ ] **Step 3: Implement.** Migration as the DnD `question_board` one did. Add `"formula"` (not `"text_kind"`) to
  `_QUESTION_EDITABLE_PUBLISHED`. After merging updates: enforce the kind/type/formula rules, run `shape_problem` on
  every write and `settings_problem` when the correct formula is not empty; 422 with the message. Publish check: maths
  needs `settings_problem` to pass.
- [ ] **Step 4: Run** the tests, then the existing `tests/test_questions_api.py` and `tests/test_block_publish.py`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(formula): text kind and formula settings on questions`.

### Task 4: Grading, the refusal, and the student payload

**Files:**
- Create: `backend/mathion/api/formula_refusal.py`
- Modify: `backend/mathion/quiz.py` (`evaluate_question`), `backend/mathion/api/quiz.py` (submit: order questions by
  `order, id`; refuse before the progress row), `backend/mathion/api/preview.py` (check), `backend/mathion/main.py`
  (handler), `backend/mathion/api/content.py` (`_question`)
- Test: `backend/tests/test_formula_quiz_api.py`

**Interfaces:**
- Consumes: `answer_problem`, `formula_correct`, `chem_equal`.
- Produces:
  - `evaluate_question(..., text_kind: str = "plain", formula: dict | None = None)`.
  - `class FormulaUnreadable(Exception)` with `question_id`, `detail`; `refuse_unreadable(questions: list[Question],
    answers: dict) -> None` raising it for the first maths question whose answer has an `answer_problem`.
  - Student question payload: text questions gain `"text_kind"`; maths ones also
    `"formula": {"names": [...], "case_sensitive": bool}`. Never `correct_text` or ranges.

- [ ] **Step 1: Write the failing tests:** right and wrong maths answers score 1/0; a blank maths answer scores 0/1;
  a maths draft with no correct formula scores 0/1 in Live preview; chemistry exact match; plain
  unchanged (`test_plain_text_unchanged`); an unreadable answer, a list and a dict for a maths question → 422 with the
  exact top-level shape, `Question 2: …` for the second question in shown order, `attempt_count` unchanged and no
  progress row created; the same through `/api/preview/items/{id}/check`; the student content has `text_kind` and
  `formula.names`, never `correct_text`.
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_formula_quiz_api.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** Numbers and null are already refused by `QuizSubmitRequest`'s own validation (a 422
  that counts no attempt); keep it. Call `refuse_unreadable` right after the missing-answers check in both routes; the
  handler in `main.py` returns 422 `{"detail", "error_code": "formula_unreadable", "question_id"}` like `RunChanged`.
- [ ] **Step 4: Run** the new tests and `tests/test_quiz_api.py tests/test_preview_quiz.py tests/test_content.py`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(formula): grade formula answers and refuse unreadable ones`.

### Task 5: Archive format 4 and version clone

**Files:**
- Modify: `backend/mathion/archive/format.py` (`FORMAT = 4`; `ArchiveQuestion.text_kind: str = "plain"`,
  `formula: dict | None = None`), `archive/export.py`, `archive/importing.py` (check and build),
  `backend/mathion/api/version_clone.py`
- Test: `backend/tests/test_formula_archive.py`

**Interfaces:**
- Consumes: `shape_problem`, `settings_problem`.
- Produces: archives carry both fields; formats 1–3 read as plain.

- [ ] **Step 1: Write the failing tests:** round trip of a course with plain, maths and chem questions is exact,
  including a maths draft with an empty correct formula (`test_empty_maths_draft_round_trips`); a format-3 document
  imports text answers as plain; a v4 question with a bad kind, `formula` on a non-maths question, or failing settings
  gives a reason line at its path; clone copies both fields without re-checking (a stored formula that a stricter check
  would refuse still clones).
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_formula_archive.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement**, mirroring how `board` travels. Pass the document's format into `_item`'s checks: format 4
  requires both keys on every question; formats 1–3 must not carry them and import as plain/null. Update the golden
  files and the hard-coded format and key assertions (`test_archive_export.py:40,92-93`, `test_dnd_archive.py:118`,
  `test_own_addresses.py:108`). Add a v4 test: a question missing `text_kind` gives a reason line.
- [ ] **Step 4: Run** the new tests and `tests/test_archive_*.py tests/test_dnd_archive.py tests/test_own_addresses.py`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(formula): carry text kind and formula in archives and clones`.

### Task 6: Open edX import of formularesponse

**Files:**
- Modify: `backend/mathion/olx/quiz.py` (`SUPPORTED`, a `formula` branch in `answer`, `PlanQuestion` gains
  `text_kind: str = "plain"`, `formula: dict | None = None`), `backend/mathion/olx/apply.py:122` (pass both on),
  `backend/mathion/olx/convert.py` (no whole-import refusal for these)
- Test: `backend/tests/test_olx_formula.py`

**Interfaces:**
- Consumes: `settings_problem`, `FormulaError`.
- Produces: `formula_settings(answer: str, samples: str | None, tolerance: str | None, cs: bool) -> dict` in
  `olx/quiz.py`, raising `_Skip` with the reason.

- [ ] **Step 1: Write the failing tests:** `answer="x^2+y" samples="x,y@1,2:3,4#10"` imports as maths with ranges
  x 1–3, y 2–4, samples 10, tolerance `0.001%`, case off; `responseparam type="tolerance" default="1%"` and
  `type="cs"` carry over; `#200` imports with samples 100 and a "changed" note; each of these skips only its question
  with a reason: no `samples`, malformed `samples`, low ≥ high, an answer name missing from `samples`, a name that is a
  function name, case-only twins with case off (but kept with `cs`), 21 variables, an unreadable answer, a tensor name;
  `samples="I,R@…"` with answer `I*R` keeps `I` as a variable.
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_olx_formula.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** the branch; never route `formularesponse` through `string()`.
- [ ] **Step 4: Run** the new tests and `tests/test_olx_*.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(formula): import Open edX formula questions`.

### Task 7: The grammar in TypeScript

**Files:**
- Create: `frontend/src/lib/formula/calc.ts`
- Test: `frontend/src/tests/formulaCalc.test.ts`

**Interfaces:**
- Produces: `parseFormula(text: string, names: string[], caseSensitive: boolean): {ok: true; node: FNode} | {ok:
  false; kind: string; message: string}` (same kinds and messages as Task 1), `prefix(node: FNode): string`,
  `namesIn(text: string, caseSensitive: boolean): string[] | null`, `FUNCTIONS`, `CONSTANTS`, `MAX_LENGTH`, `MAX_DEPTH`.

- [ ] **Step 1: Write the test** reading `../backend/tests/fixtures/formula/cases.json` as `imageSize.test.ts` reads its
  set, asserting every case, plus `namesIn` cases matching Task 1.
- [ ] **Step 2: Run** `npx vitest run src/tests/formulaCalc.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the same grammar and rules as Task 1 (ASCII is checked by char code, not `\w` or `\d`).
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(formula): calculator grammar in TypeScript`.

### Task 8: Drawing: MathML and chemistry

**Files:**
- Create: `frontend/src/lib/formula/mathml.ts`, `frontend/src/lib/formula/chem.ts`,
  `frontend/src/components/formula/FormulaPreview.svelte`
- Test: `frontend/src/tests/formulaDraw.test.ts`, `frontend/src/tests/FormulaPreview.svelte.test.ts`

**Interfaces:**
- Consumes: Task 7.
- Produces:
  - `mathFor(node: FNode): MathMLElement` (built with `createElementNS`, never HTML strings).
  - `chemFor(text: string): {el: MathMLElement; hint: string | null}`.
  - `FormulaPreview` props: `{text: string; kind: 'math' | 'chem'; names: string[]; caseSensitive: boolean;
    checkNames?: boolean (default true); errorId: string}`; it shows the drawing in a box with `tabindex="0"` that
    scrolls sideways, and the error or hint in an element with `id={errorId}`; no live region.

- [ ] **Step 1: Write the failing tests:** `x^2/2` gives `mfrac` with `msup`; `sqrt(x)` `msqrt`; `x_1` `msub`; `pi` π;
  `*` ·; `abs(x)` |x|; `log10(x)` log₁₀; `(-3)^2` drawn with brackets; student text `<img>` appears only as text;
  `chemFor("SO4^2-")` superscript `2−`; `CuSO4*5H2O` with ·; `[Fe(CN)6]^3-`; `e^-`; `->` →; `<->` ⇌; `SO4^-2` gives the
  hint "write 2-"; `FormulaPreview` with an unknown name shows the error, and with `checkNames=false` shows none.
- [ ] **Step 2: Run** `npx vitest run src/tests/formulaDraw.test.ts src/tests/FormulaPreview.svelte.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement**; reuse the global `math` font rule from `content.css`; the box needs only its own class.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Real-app check** of the preview at 400 px and desktop in agent-browser (through Task 9's page if easier;
  then this check moves to Task 9). **Commit** `feat(formula): draw maths and chemical formulas`.

### Task 9: The student quiz

**Files:**
- Modify: `frontend/src/lib/types.ts` (`TextQuestion` gains `text_kind`, `formula?: {names: string[];
  case_sensitive: boolean}`), `frontend/src/components/items/quiz/TextQuestion.svelte`,
  `frontend/src/components/items/QuizItem.svelte`, `frontend/src/components/items/quiz/QuestionList.svelte` (passes a
  `serverErrors: Record<number, string>` by question id to each text field; an edit clears that question's entry),
  `frontend/src/lib/preview/previewSource.ts`
- Create: `frontend/src/lib/formula/problem.ts`
- Test: `frontend/src/tests/TextQuestion.svelte.test.ts`, `frontend/src/tests/QuizItem.svelte.test.ts`,
  `frontend/src/tests/previewSource.test.ts`

**Interfaces:**
- Consumes: Tasks 7–8.
- Produces: `formulaProblem(q: TextQuestion, text: string): string | null` (maths only; null for plain and chem).

- [ ] **Step 1: Write the failing tests:** a maths field has `maxlength="500"`, `autocapitalize="off"`,
  `autocorrect="off"`, `spellcheck="false"`, a preview, `aria-invalid` and `aria-describedby` while unreadable; a chem
  field draws and never blocks; a plain field is unchanged; disabled (submitted, past, revealed) fields draw without
  the unknown-name check (`test_stored_answer_after_variable_change`); the reveal draws the correct formula; Submit is
  disabled with the title "Fix the formula in question 2" while question 2 is unreadable; a 422 with `error_code
  formula_unreadable` shows its `detail` at that question, not as a toast; `previewSource` passes that 422 through
  instead of `PREVIEW_CHANGED`, while other 422s still map to it.
- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `npm run check`, the gate. Expected: green.
- [ ] **Step 5: Real-app pass** (scratch course with a maths, a chem and a plain question; student view at 400 px and
  desktop; Live preview; a forced 422 via a crafted request). **Commit** `feat(formula): formula answers in the student quiz`.

### Task 10: The editor

**Files:**
- Create: `frontend/src/lib/formula/settings.ts`, `frontend/src/components/editor/quiz/FormulaAnswerModal.svelte`
- Modify: `frontend/src/lib/quizAuthoring.ts` (types and bodies gain `text_kind`, `formula`),
  `frontend/src/lib/quizFormat.ts` (`typeLabel(q)` for kind labels, answer hint by kind; used by card chips and
  `QuestionTextModal.svelte:135`), `frontend/src/components/editor/quiz/NewQuestionModal.svelte`
  (kind choice under Text; not part of its dirty test), `frontend/src/components/editor/quiz/KeyAnswer.svelte` (the
  pencil opens the dialog for maths and chem, and for plain while `ctx.canStruct`), `QuestionCard.svelte` (a third L3
  dialog, `l3 === 'answer'`)
- Test: `frontend/src/tests/formulaSettings.test.ts`, `frontend/src/tests/FormulaAnswerModal.svelte.test.ts`,
  `frontend/src/tests/KeyAnswer.svelte.test.ts`, `frontend/src/tests/QuizModals.svelte.test.ts`

**Interfaces:**
- Consumes: Tasks 7–8; the server fields from Task 3.
- Produces: `type FormulaSettings`, `type VarRow = {name: string; low: string; high: string; auto: boolean;
  touched: boolean}`, `syncRows(rows: VarRow[], used: string[], caseSensitive: boolean): VarRow[]` (adds missing names
  1–10 as `auto`, drops `auto && !touched` rows no longer used, keeps the rest; with case off, names match lowercased
  and a row keeps its stored spelling and range), `optionalConstants(text: string, caseSensitive: boolean): string[]`
  (`e i j pi` the formula uses).

- [ ] **Step 1: Write the failing tests:** `syncRows` typing `a`, `al`, `alpha` leaves only `alpha`; a touched row
  stays; an imported `X` row with case off is kept (spelling and range) when the formula uses `x`; both dialogs show
  `FormulaPreview` under the correct-formula field, with the formula-field attributes from Task 9; the dialog saves formula, variables, samples, tolerance and case in one PATCH; the kind choice shows only
  while `canStruct`; switching to plain clears the settings; constants rows are offered off; field errors from the
  server show in the dialog; labels "Text · maths formula" and the kind's hint; a plain answer in a published block
  keeps the inline edit.
- [ ] **Step 2: Run** the four test files. Expected: FAIL.
- [ ] **Step 3: Implement**, following `QuestionTextModal.svelte` for the edit slot and discard question, and
  `board/ItemModal.svelte:98-113` for the published confirmation. Update `quizHarness.svelte.ts:30-35` for the new
  fields and `QuizStructure.svelte.test.ts:769-798` for editing a draft's answer in the dialog.
- [ ] **Step 4: Run** `npm test`, `npm run check`, the gate. Expected: green.
- [ ] **Step 5: Real-app pass** (create each kind, edit variables, switch kinds in a draft block, edit a published
  block's formula, check the student result). **Commit** `feat(formula): edit formula answers`.

### Task 11: Changelog

**Files:**
- Modify: `CHANGELOG.md` (under Unreleased)

- [ ] **Step 1:** Add one plain entry: maths and chemical formula answers, Open edX import of formula questions.
- [ ] **Step 2: Commit** `docs: changelog entry for formula answers`.
