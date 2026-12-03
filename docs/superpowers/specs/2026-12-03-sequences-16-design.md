# Up to 16 learning sequences per block — design

Status: approved by the owner (2026-12-03). A small change.

## Why

Some of the owner's colleagues prefer few, long blocks. Today a block holds at most 8 learning
sequences, which is too few for them. The new limit is 16. The limit of 8 blocks per version stays.

## Goals

- A block can hold up to 16 sequences: the editor's "add sequence" works until 16, the 17th is refused.
- The Open edX import accepts chapters with up to 16 subsections; 17 or more is still refused, with the
  same message carrying the new number.
- The course archive upload notes a block with more than 16 sequences (a note, not a refusal, as today).
- A block with 16 sequences reads well on the student course page, in the editor and in the teacher's
  progress table.

## Non-goals

- No change to the 8-blocks limit.
- No new setting: the limit is not configurable per site or per course.
- No layout redesign; only a check that 16 fit (the progress table already scrolls sideways).

## Anti-goals

- A course downloaded from this server must upload again on this server (the owner's top rule).
- Another limit, message or test must not change by accident (the blocks limit shares the same
  messages and tests).

## Constraints

- One constant decides it: `MAX_SEQUENCES` in `backend/mathion/api/blocks.py`, read by
  `archive/importing.py` and `olx/convert.py`. No other code holds the number 8 for sequences.
- No database change: there is no constraint on the count.
- No new dependencies.

## Approaches

1. **Change the constant (chosen).** One line; every check and message already reads it.
2. **A site setting in the superuser panel.** More code, more tests and a question every admin must
   answer, for a need nobody has stated. Rejected.
3. **No limit.** The limit keeps a course readable and the progress table usable. Rejected.

## The change

- `MAX_SEQUENCES = 16`.
- Tests that pin 8 for sequences move to 16 (and 9 → 17):
  - `test_blocks.py`: `test_api_max_8_sequences` becomes `test_api_max_16_sequences`;
  - `test_olx_convert.py::test_sequence_cap`: 17 subsections are refused, and 16 pass;
  - `test_archive_import_check.py`, `test_archive_import_build.py` and `test_archive_roundtrip.py`:
    a block with 17 sequences gets the note "… it has 17 sequences; the editor allows 16 per block …";
    the blocks part of those notes stays at 9 and 8;
  - the frontend fixture in `ArchiveImportModal.svelte.test.ts` quotes the note with 17 and 16.
- `PROJECT.md`: "One block can have between 1 and 16 learning sequences".
- Old plans and specs under `docs/superpowers/` keep their 8: they are history.

## Round trip

Within one version of Mathion, a course with 16 sequences in a block downloads and uploads again,
tested. An older Mathion (limit 8) given that archive shows a note and builds it anyway, as it does
today for any block over its limit.

## Check in the browser

A version with one block of 16 sequences, seen in the editor, on the student course page, in the
sequence player's navigation and in the teacher's progress table: nothing overlaps, numbers up to
16 fit their place, and the table scrolls sideways inside its frame.

## Left to the builder

The exact test names, and which existing test gains the 16-sequence round trip.
