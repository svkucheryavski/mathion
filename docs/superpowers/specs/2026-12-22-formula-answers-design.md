# Formula answers — design

Date: 2026-12-22. Status: approved by the owner section by section; revised after review (Opus ×2, Fable, Codex).

## Why

Open edX has a "math expression input": the student types a formula, sees it drawn, and any equivalent formula
counts as right. Mathion has no such question, so imported Open edX maths formula questions are skipped today, and
teachers cannot ask for a formula. The owner wants it before the beta, with as little new machinery as possible,
built on the existing Text answer.

## Goals

- A Text answer gets a **kind**: plain (today's), maths formula, or chemical formula.
- Students type formulas in Open edX's calculator style (`x^2/(1+sqrt(x))`), never LaTeX, so imported questions and
  student habits carry over.
- Below the field, the typed formula is drawn as the student types; a formula that cannot be read says why.
- Maths formulas are checked like Open edX: any equivalent formula counts (numeric sampling).
- Chemical formulas are checked by exact match, ignoring spaces, with capital letters counting.
- Open edX maths formula questions import as maths formula questions and behave as they did in Open edX.

## Non-goals

- No LaTeX input, no symbolic algebra, no "simplify" or "expand" checks (a student may answer `x*(x+1)` when the
  teacher wrote `x^2+x`; both count, as in Open edX).
- No equivalence checking for chemistry (balanced or reordered equations are not recognised); no import of Open
  edX chemistry questions (they use a custom checker), which stay skipped as today.
- No formula drawing on teacher pages (answers tables, dashboards): they show the text as typed.
- No new libraries, Python or JavaScript.

## Anti-goals

- The preview and the checker must never disagree: a formula the preview draws as valid must be read the same way by
  the server. Drift here marks students wrong for what they saw drawn correctly.
- The checker must stay safe on hostile input: no unbounded time or memory, no `eval`.
- Plain Text answers must not change behaviour in any way.

## Approaches considered

1. **A small calculator-to-MathML drawer in the browser + a Python evaluator on the server (chosen by the owner).**
   The browser parses calculator syntax and builds MathML, which browsers draw natively. The server has its own
   parser of the same grammar, used only to check answers. One shared list of test formulas keeps the two in step.
2. Browser turns calculator syntax into LaTeX, the server's LaTeX converter draws it. Needs a server call on every
   pause in typing and a new endpoint students can reach; more moving parts.
3. Everything on the server. Same parser in Python, still a server call per keystroke.

First proposal was exact matching only (A), with equivalence (B) later. The owner chose B for maths now, because
imported Open edX questions would otherwise accept fewer answers than they did in Open edX.

## The calculator syntax (Open edX's, from `openedx-calc`)

Mathion accepts exactly Open edX's grammar, so an imported answer parses and a student's habits carry over. Checked
against `openedx-calc`'s `calc.py`:

- Numbers: `7`, `0.33`, `.34`, `16.`, `1e3`, `1E-3`, `2.5e+2`; the only suffix is `%` (times 0.01). As in Open edX,
  spaces may sit between a number's parts (`2 e3` is 2000, `5 %` is 0.05), but not inside the digits.
- A number may carry its own sign, and that sign belongs to the number, so it binds tighter than `^`. A sign that is
  not part of a number may only start the whole expression or a bracket. This gives Open edX's results:
  `-3^2` = −9 (the leading sign applies to `3^2`), `1+-3^2` = 10 and `2*-3^2` = 18 (the number is −3),
  `2^-3^2` = 2^9, `--3` = 3, `1--3` = 4. `2*-x`, `2^-x` and `1---3` cannot be read; for the common `e^-x` the
  preview says "write e^(-x)". A signed number raised to a power is drawn with brackets, `(−3)²`, so the drawing shows
  what is computed.
- Operators, lowest to highest: `+ -`, `* /` (left to right), `||` (parallel: 1/(1/a+1/b+…); a zero among them gives
  an undefined value), `^` (right to left: `2^3^2` = 2^9).
- Only round brackets group. **No implicit multiplication**: `2x`, `2(x+1)` and `x y` cannot be read; `xy` is one
  name. The preview says "put * between 2 and x" for the common case. `f(x)` with a name that is not a function
  cannot be read ("f is not a function").
- Functions: sin cos tan sec csc cot sqrt log10 log2 ln exp arccos arcsin arctan arcsec arccsc arccot abs fact
  factorial sinh cosh tanh sech csch coth arcsinh arccosh arctanh arcsech arccsch arccoth.
- Constants: `pi`, `e`, `i`, `j` (i and j are the imaginary unit). A variable of the question with the same name
  hides the constant, as in Open edX (an imported question may use `i` as an index).
- Names: an ASCII letter, then ASCII letters, digits or `_`, then optional primes: `x`, `R_1`, `v0`, `x'`. The whole
  formula is ASCII: letters, digits, signs and spaces (no `é`, no `²`, no `−`); anything else cannot be read. My call: Open edX's tensor names (`U_{ij}^{k}`) are left out; an
  imported answer using them is skipped with a reason.
- Capital letters: by default they do not count, for variables, functions and constants alike (`X` = `x`,
  `SIN(PI)` = `sin(pi)`), as in Open edX; a question can make them count, and then functions and constants must be
  written in lowercase (`Sin` cannot be read), also as in Open edX. With capitals not counting, a question cannot
  have two variables that differ only in case (`x` and `X`): saving refuses it, import skips it with a reason.

## The chemical syntax

Drawn only, checked by exact match. My call for what is drawn, following Open edX's chemistry input:

- A leading coefficient (`2H2O`), elements with counts as subscripts (`H2O`, `C6H12O6`), round or square brackets
  with counts (`Ca(OH)2`, `[Fe(CN)6]`), charges as superscripts written with `^`, count first then sign (`Na^+`,
  `SO4^2-`, `Fe^3+`, the electron `e^-`), a hydrate dot written `*` (`CuSO4*5H2O`, drawn as ·), states
  `(s) (l) (g) (aq)`, `+` between species, and the arrows `->` and `<->` (drawn as → and ⇌).
- A charge written sign first (`SO4^-2`) is drawn as typed with a hint "write 2-"; anything else the drawer does not
  know is shown as typed with a hint. Chemistry is never refused: hints never stop a student from submitting, the
  answer is checked as typed, and the author's formula saves whenever it is not empty, drawable or not.
- Checking: spaces are removed from both sides, then the strings must be equal; capital letters count
  (`Co` ≠ `CO`).

## How a maths formula is checked (Open edX's method)

Each maths formula question stores, beside the correct formula (today's `correct_text`):

- **variables**: each name with a low and high value (at most 20 variables). In the editor, whenever the correct
  formula reads, names in it that are not functions or constants are added as rows with 1 to 10; rows already there
  keep their ranges. An added row whose range was never changed goes away when the formula stops using its name
  (so typing `alpha` leaves no `a`, `al`, …); rows the author added or changed stay until the author removes them.
  The author can change ranges, add a row (a variable the correct formula does not use, as Open edX allows; a
  student who types it is graded as usual, normally wrong, not refused) and remove a row the formula does not use. If the formula
  uses `e`, `i`, `j` or `pi`, the editor offers each as an optional variable row, off by default (on, it hides the
  constant). Import keeps every name in `samples`.
- **samples**: how many random points to try; 20 for a new question (my call), the imported value otherwise.
- **tolerance**: `0.001%` by default (Open edX's default). As in Open edX's `compare_with_tolerance`: exactly
  `0.001%` is relative to the larger of the two values; any other value ending in `%` is relative to the correct
  value; any other number is absolute.
- **capital letters count**: off by default.

Checking: draw the sample points, evaluate both formulas at each with complex arithmetic (as Open edX does, so
`sqrt` of a negative works), and the answer is right when every point matches within tolerance (Open edX's
`compare_with_tolerance`, including its rules for infinity and undefined values).

The sample points (my call, owner confirmed: the same answer always gets the same result):

- A generator seeded from the question's content only, never its id: SHA-256 of a canonical text of the correct
  formula, the variables sorted by name with their ranges written in a fixed number form (so `1` and `1.0` give the
  same text), samples and case. The seed feeds Python's `random.Random`; variables are drawn in sorted-name order.
  So a cloned, downloaded-and-uploaded or imported question draws the same points, whatever order the stored JSON
  keeps. Only the server draws points.
- (Open edX draws fresh points; with a correct answer this makes no difference, but a near-miss can pass once and
  fail once there.)
- Points where the **correct** formula is undefined (NaN) or infinite, or fails to evaluate, are redrawn, up to a
  fixed limit; if the limit runs out, the question cannot be saved (the editor says the ranges do not suit the
  formula). Open edX does not redraw: there such a point marks every answer wrong. Because the points depend on
  content only, a saved question never hits the limit when grading.

Answers:

- **A formula that cannot be read is not graded** (as in Open edX, where it does not use an attempt). "Cannot be
  read" means: longer than 500 characters, a syntax error, an unmatched bracket, a name that is neither a variable
  of the question nor a function or constant, or nesting deeper than the limit. The quiz's Submit answer button is
  off while any maths question shows such an error, and its tooltip says "Fix the formula in question N". The
  server refuses the same cases, and a maths answer the request format reads as a list of numbers or a dictionary of
  strings, with a 422 shaped like the existing
  `run_changed` error: top-level `{"detail": "Question N: …", "error_code": "formula_unreadable", "question_id": …}`,
  where N is the question's place in the quiz as shown (the submit endpoint loads questions ordered by `order`, then
  `id`, as preview does); the quiz shows the message at that
  question, not as a general toast, and Live preview passes it through instead of its "this quiz changed" message.
  Any other value the request format cannot read (a number, null, a list of words) gets the request's ordinary
  422, as for every question type; the student page never sends one, and no attempt is counted (owner, 2026-12-22).
  Nothing is saved and no attempt is counted, in the quiz and in the Live preview check alike.
- An empty answer is wrong (not refused), as today; the quiz already asks for every question to be answered.
- A point where the student's formula fails to evaluate (overflow, `fact` of a non-whole number) counts as not
  matching, so the answer is wrong, not refused. (My call; Open edX refuses it instead. The formula itself was
  readable, so it is graded.)

Students receive, with each maths question, its kind, its variable names and the case setting, so the preview can
flag an unknown name before submitting. Open edX reveals the same in its error message. The correct formula is never
sent before the reveal.

## Safety of the evaluator

Own recursive-descent parser in Python and TypeScript (no `eval`, no libraries); only the Python side evaluates.

- Length: 500 characters for a maths answer, checked by the server before parsing; maths and chemistry answer
  fields have `maxlength="500"`. Chemistry answers are only compared with all spaces removed, never parsed by the server, and
  plain answers are unchanged.
- Chains: a run of the same operators (`1+1+…+1`) is kept as one list and evaluated in a loop, so a 500-character
  chain is not 250 levels deep; only the test printer nests it. The shared list includes such a chain.
- Depth: every nested step counts (a bracket, a function argument, a sign, the right side of `^`), capped at 100 in
  both parsers, so no input reaches Python's recursion limit. The shared test list includes inputs just under and
  over the cap.
- Numbers as in Open edX: whole-number literals stay exact integers and everything else is a float or a complex
  number, with Open edX's limits, so `fact(200)/(fact(3)*fact(197))` works and nothing hangs: an integer power over
  the float range, an integer product over 65,536 bits, and `fact` of more than 1000 are errors, each checked from
  the sizes of the operands before computing (as Open edX does, so `2^2^100` is refused, not computed).
- Every float or complex result along the way must be finite: an infinite or NaN intermediate value (`1e308*1e308`)
  is "fails to evaluate" at once, so `1/(1e308*1e308)` does not quietly become 0. The final value of each formula
  is converted to a complex number before the tolerance comparison; one too large to convert fails to evaluate.
  Python's OverflowError, ZeroDivisionError and ValueError are all treated as "fails to evaluate".
- Samples at most 100, redraws bounded, variables at most 20.
- Ranges: bounds are stored as plain numbers (floats) and lie within ±10^100 (my call), so drawing a point can never
  overflow. Tolerance is a finite, non-negative number in plain or scientific notation, optionally followed by `%`.
- A comparison that would overflow (huge complex values) counts as not matching.

## Where formulas are drawn

- Student quiz: under the answer field while typing; the student's own answer and the correct answer after the
  reveal. Same component in Live preview and on past quiz pages.
- Question editor: under the correct-formula field, so the author sees what students will see.
- Not on teacher pages. Plain Text answers show no preview.
- Below the field, not beside it, so it works at 400px phone width; a long formula scrolls inside its box, which can
  take keyboard focus (`tabindex="0"`) so it can be scrolled without a mouse.
- Drawing: `a/b` as a stacked fraction, `x^2` as a superscript, `sqrt` as a root sign, `x_1` as a subscript,
  `pi` as π, `*` as a centred dot, `abs(x)` as |x|, `log10` as log₁₀, other functions by name. The MathML is built
  as elements, never as HTML from the student's text. The page's existing maths font and MathML styles are reused.
- Formula fields (both kinds) turn off phone auto-capitals, autocorrect and spell check, so iOS does not turn `sin`
  into `Sin` or `'` into `’`.
- A stored answer shown in a disabled field (after submitting, on past quiz pages, the revealed correct formula) is
  drawn without the unknown-name check, since the variables may have changed since it was typed.
- Screen readers: the preview is not announced on every keystroke (no live region); an error sits in its own element
  tied to the field (`aria-describedby`, and `aria-invalid` on the field while it shows).

## Data and compatibility

- Question gains `text_kind` (`plain` | `math` | `chem`, not null, database default `plain`, so every existing
  question stays plain) and `formula` (JSON: variables with ranges, samples, tolerance, case; present for maths
  only, null otherwise). One migration. Every create, update and upload enforces: a kind other than plain only on
  `text_answer`; `formula` only and always on maths.
- The kind is a second choice inside Text answer, not new entries in the type picker (owner: "re-use our Text
  answer but have different type of Texts"). The question type stays `text_answer`. Labels follow today's "Text":
  "Text", "Text · maths formula", "Text · chemical formula". The answer hint under the field ("Case-insensitive,
  trimmed match.") follows the kind.
- Editing: the new-question dialog has the kind choice. For maths and chemistry, and for a plain answer in an
  unpublished block (so a plain question can become a formula one), the answer's pencil opens one
  dialog, "Edit the answer", holding the correct formula with its preview and, for maths, the variable rows,
  samples, tolerance and case, saved together in one request. The kind choice is in that dialog too, but only while
  the question's block is unpublished; switching away from maths drops the `formula` settings, switching to maths
  fills them from the correct formula. In a published block the kind cannot change; the correct formula and the
  `formula` settings can, like `correct_text` today (so `formula` joins the fields a published block may edit, and
  `text_kind` does not). Changing them does not regrade answers already given, as today. In a published block, plain
  Text answers keep today's inline edit.
- The shape of the `formula` settings (names, finite numbers, types) is checked on every write, empty formula or
  not. The check: the correct formula reads, uses only its variables, each variable is a valid name and not a function
  name, no two variables differ only in case (when case is off), unique names, at most 20 variables, each with finite low < high within ±10^100, samples 1–100, a valid tolerance (see Safety), and enough defined sample points. It runs
  whenever a maths question is saved with a non-empty correct formula, and on upload; publishing also requires the
  correct formula to be present, as it requires `correct_text` today. A draft may hold an empty formula (Live preview scores such a question 0), and upload
  accepts what a draft may hold, so every downloaded course uploads again. Version clone copies both fields as
  they are, without re-checking (they were checked when saved).
- Course download/upload (archive) carries `text_kind` and `formula`; archive format goes to 4. Archives of format
  1–3 import every text answer as plain; a format-4 archive must give a valid kind and settings for each question.
  Round trip stays exact (owner's rule).
- Open edX import: `formularesponse` is handled by its own branch (not the `stringresponse` path) and becomes a
  maths formula question with its answer, `samples` (`x,y@1,2:3,4#10` = x from 1 to 3, y from 2 to 4, 10 points),
  tolerance (`responseparam type="tolerance"`, default `0.001%`) and case (`type` holding `cs`). A question that
  would fail the check is skipped on its own with the reason in the import report, never failing the whole import:
  an answer the grammar cannot read, a missing or malformed `samples`, a range with low ≥ high, an answer name
  missing from `samples`, a `samples` name that is not a valid name or is a function name, names that differ only
  in case when case does not count, more than 20 variables, or no defined points. My call:
  samples above 100 are lowered to 100 with a note in the report.
- Where the code changes, so none is missed: the student question payload (`api/content.py` `_question`) gains the
  kind, variable names and case; `evaluate_question` (`quiz.py`) receives the kind and settings from both callers
  (`api/quiz.py` submit and `api/preview.py` check), and both run the 422 refusal; the past-quiz view reuses the
  same question list, so it gets the same payload; on the client, `QuizItem.svelte` (the error at the question) and
  `previewSource.ts` (pass the refusal through) handle the new error code.

## Shared test list

One file of formula cases, read by both the Python and the TypeScript tests: each case is an input, the variable
names and case setting, and either the expected parse (as a bracketed prefix form, e.g. `(/ (^ x 2) 2)`) or the
expected error kind. Both parsers print the same prefix form, so any drift fails a test on one side. The form is
fixed so both sides print it alike: numbers as typed with any spaces removed (never re-printed as floats), a signed number as one
literal (`-3`) and a leading sign as `(neg …)` or `(pos …)`, every operator binary and nested, names lowercased when case is off,
`%` as part of the literal (`5%`). The list covers every example in "The calculator syntax", the depth cap, the
case rules, and non-ASCII input (`x²`, `−3`, Arabic-Indic digits).

## Left to the builder

File layout, component names, the exact error wording (plain, short, says what to do), the editor layout of the
variable rows, and the MathML details for each node.
