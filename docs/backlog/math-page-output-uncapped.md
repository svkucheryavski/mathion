---
worth: no
where: backend/mathion/markdown.py
added: 2026-11-24
---
# one text's total MathML is not capped

Each formula's MathML is capped (60 000 characters, math round 2026-11-24), but one Markdown text is not: 170 formulas of 590 `∑` each (about 100 000 characters of Markdown) render to 10.7M characters of HTML, each formula under the cap. Owner's call 2026-11-24: per formula only — only admins write this text and no real page looks like that.

Re-checked 2026-12-10 (owner kept `no`): the same text (about 100 000 characters, 301 KB as UTF-8) still renders to 10.7M characters of HTML, in 0.6 s.
