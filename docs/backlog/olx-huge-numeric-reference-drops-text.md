---
worth: yes
where: backend/mathion/olx/html_md.py:129
added: 2026-12-15
---
# A huge numeric reference silently drops the rest of an imported text

`parse_html` feeds Open edX HTML to `HTMLParser(convert_charrefs=True)`, which calls `html.unescape`. A
decimal reference of more than 4300 digits (`&#999…9;`) makes Python's int conversion raise ValueError.
`parse_html` catches it and keeps only what was read so far. So the rest of a page, an explanation, a zone
label or an item message is lost, and the report gets no line. Open edX shows U+FFFD and the rest of the text.

Fix: before `parser.feed`, rewrite decimal references as `_attribute_text` in `olx/dnd.py` already does
(drop leading zeros; more than 8 digits becomes 1114112, which is U+FFFD), and add a test per text kind.
Found by the Opus review of the drag-and-drop slice-4 fix pass; older than that branch. No real export has
such a reference. Fix before the beta (owner, 2026-12-15).
