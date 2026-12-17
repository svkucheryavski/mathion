---
worth: yes
where: frontend/src/components/editor/quiz/board/BoardPicture.svelte:35
added: 2026-12-17
---
# DnD empty picture box hides its text and button at an extreme stored frame

An imported question with no picture but with zones keeps its stored frame. When that frame is very
flat or tall (e.g. 10000 × 10; the server accepts any size up to its limit), the empty box
(`BoardPicture.svelte:35`, clipped by `overflow: hidden` at :52) is too thin to show "No picture yet"
or its Choose picture… button. Keyboard focus can still land on that hidden button: after deleting the
last zone or item (`BoardAnswers.svelte`, delete path) and as `closeDialog`'s fallback.

Raised by Codex in the picture-first final review (2026-12-17) and ruled there as an empty-box
display question, not a focus fix. Whatever fix is picked should keep the button visible while it
has focus. Only unusual Open edX imports reach it.
