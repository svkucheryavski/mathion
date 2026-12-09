---
worth: yes
where: backend/mathion/api/versions.py:91
added: 2026-12-09
---
# a duplicated version's block info still links the old version's files

Duplicating a version copies its block info text as is, so a link written with the version's full address
(`/assets/<old version id>/…`) still points at the source version. Students in a run of the copy are not
students of the source version, so the link does not open for them; admins do not notice, as their own
clicks work. The same holds for a course imported with such links. Older than publishing by block; noted
by the final whole-branch review of `feat/block-publishing` (Opus, 2026-12-09).

Fix before the beta: when copying, rewrite full addresses of the source version in block info (and in the
other texts, if they hold any) to the copy's id, as file names are kept. A rewritten link in block info
gets its reference when the block is published, which is enough: students see published blocks only.
