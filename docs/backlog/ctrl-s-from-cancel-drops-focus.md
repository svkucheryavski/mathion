---
worth: yes
where: frontend/src/components/editor/quiz/ExplanationModal.svelte:190
added: 2026-12-13
---
# Ctrl+S from Cancel drops focus in the question-text and explanation windows

Ctrl/Cmd+S pressed while focus is on Cancel starts the save, and Cancel becomes `disabled={saving}`, so focus
falls to the page body. The same holds in `QuestionTextModal.svelte:145`. The drag-and-drop item window
(`board/ItemModal.svelte`) avoids it by moving focus to Text first when the save starts from Cancel or ×;
the fix is the same there. Found in the slice 3 Task 3 review (2026-12-13); pre-existing, not part of that task.
