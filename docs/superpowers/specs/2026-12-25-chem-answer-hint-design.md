# Chemistry answer hint (short design)

Approved by the owner on 2026-12-25.

## Why

A chemical formula answer is checked by exact match (spaces removed, capital letters count), so the notation
decides the mark: `Fe+3` or `<=>` is marked wrong even when the chemistry is right. Students see no hint under a
chemistry field today; teachers see only "Exact match: capital letters count, spaces do not."

## Goals

- Show how to type a chemical formula: one example as typed, then one short line naming the notation.
- Students see it under their chemistry answer field while they can still answer; teachers see it in the answer
  dialog and the New question dialog, under the existing "Exact match…" line.
- Students also read "Spaces do not matter, capital letters do."

Non-goals: no maths example (its field already names an unreadable formula), no site guide page, no change to
checking.

## Approaches

- **Small gray text under the field (picked by the owner).** Always visible, the same text everywhere.
  A quiz with several chemistry questions repeats it; accepted, each question reads on its own.
- A collapsed "How to type a formula" toggle: quieter, but one more click and easy to miss.
- A symbol list on mathion.org only: students never see it while answering.

## Design

- Text, kept in one place (`frontend/src/lib/quizFormat.ts`):
  - "Example: `[Co(H2O)6]^2+(aq) + 4Cl^-(aq) <-> [CoCl4]^2-(aq) + 6H2O(l)`" (the example in mono; 471px at 12px, so it fits the 480px student field on one line);
  - "A number after an element is its count (H2O). A charge goes after ^, count first (Fe^3+, e^-). States are
    (s), (l), (g), (aq). * joins a hydrate (CuSO4*5H2O). -> and <-> are the arrows."
  - students only: "Spaces do not matter, capital letters do."
- One small component draws it; the field's `aria-describedby` names it, so a screen reader reads it with the
  field.
- Gray 12px, like the existing hints; the example wraps at its spaces and never scrolls the page at 400px.
- The example draws without a hint in the chemistry drawer (checked 2026-12-25).

Left to the builder: the component's name and file, the exact markup and spacing.
