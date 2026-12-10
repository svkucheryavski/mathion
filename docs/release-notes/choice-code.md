# Backticks make code in answer choices

An answer choice can now hold code, as question text can: `` `df$a` `` shows
`df$a` as code, and the dollar signs inside it no longer start a formula.
Before, backticks in a choice were plain characters, so `` `df$a` and `df$b` ``
turned the text between the two dollar signs into a formula.

A choice still has no other Markdown. For a literal backtick, write `` \` ``.
Choices imported from Open edX from this version on keep their backticks as
plain characters.

Existing choices, including ones imported from Open edX before, keep their
current look until they are saved again, their block is published, or their
version is duplicated or uploaded from an archive; then a pair of backticks
shows as code.
