import { describe, it, expect } from 'vitest';

// Owner 2026-12-19: text fields get a darker outline than other controls, so an empty one is easy to find.
const fs = process.getBuiltinModule('node:fs');
const theme = fs.readFileSync('src/styles/theme-default.css', 'utf8');
const FIELDS: [string, number][] = [
  ['components/chrome/OwnNameDialog.svelte', 1],
  ['components/editor/AssetSidebar.svelte', 1],
  ['components/editor/CourseAdminsModal.svelte', 1],
  ['components/editor/ItemEditorModal.svelte', 1],
  ['components/editor/NewItemModal.svelte', 1],
  ['components/editor/VersionSettingsModal.svelte', 1],
  ['components/editor/item/VideoBody.svelte', 1],
  ['components/editor/quiz/InlineInput.svelte', 1],
  ['components/editor/quiz/KeyAnswer.svelte', 1],
  ['components/editor/quiz/NewQuestionModal.svelte', 1],
  ['components/editor/quiz/board/BackgroundModal.svelte', 1],
  ['components/editor/quiz/board/ItemModal.svelte', 1],
  ['components/editor/quiz/board/ZonesModal.svelte', 1],
  ['components/items/quiz/NumericQuestion.svelte', 1],
  ['components/items/quiz/TextQuestion.svelte', 1],
  ['components/runs/DashboardSidePanel.svelte', 2],
  ['components/runs/MiniProjectModal.svelte', 1],
  ['components/runs/NewRunModal.svelte', 1],
  ['components/runs/RosterImportModal.svelte', 2],
  ['components/runs/RunProgressTab.svelte', 1],
  ['components/runs/RunRosterTab.svelte', 2],
  ['components/runs/RunSubmissionTab.svelte', 1],
  ['components/runs/RunTeachersTab.svelte', 1],
  ['components/superuser/AdminEmailField.svelte', 1],
  ['components/superuser/DeleteCourseDialog.svelte', 1],
  ['components/superuser/EditAccountDialog.svelte', 1],
  ['components/superuser/EditCourseDialog.svelte', 1],
  ['components/superuser/NewAccountDialog.svelte', 1],
  ['components/superuser/fields/CourseFields.svelte', 1],
  ['components/superuser/fields/EmailFields.svelte', 1],
  ['components/superuser/fields/LimitsFields.svelte', 1],
  ['components/superuser/fields/SignInFields.svelte', 1],
  ['components/superuser/fields/SiteNameField.svelte', 1],
  ['components/ui/InlineName.svelte', 1],
  ['components/ui/Input.svelte', 1],
  ['pages/Welcome.svelte', 1],
  ['pages/editor/VersionsPage.svelte', 1],
  ['pages/superuser/SuperuserUsers.svelte', 1],
];

describe('text field border', () => {
  it('the theme has a field border darker than the other controls', () => {
    expect(theme).toMatch(/--border-field:\s*#B9C2CF;/);
    expect(theme).toMatch(/--border-strong:\s*#DDE1E9;/);
  });

  it.each(FIELDS)('%s draws its %i text field rule(s) with the field border', (file, rules) => {
    expect(fs.readFileSync(`src/${file}`, 'utf8').split('var(--border-field)').length - 1).toBe(rules);
  });

  it.each(FIELDS)('%s draws a field it marks invalid with a red border', (file) => {
    const src = fs.readFileSync(`src/${file}`, 'utf8');
    if (src.includes('aria-invalid')) expect(src).toMatch(/\[aria-invalid=['"]true['"]\]\s*\{[^}]*var\(--danger\)/);
  });
});
