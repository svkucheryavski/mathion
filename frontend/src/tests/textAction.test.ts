// The shared underline for clickable text with no box (text actions).
import { describe, it, expect } from 'vitest';
import appHeader from '../components/chrome/AppHeader.svelte?raw';
import superuserShell from '../pages/superuser/SuperuserShell.svelte?raw';
import versions from '../pages/editor/VersionsPage.svelte?raw';
import versionEdit from '../pages/editor/VersionEditPage.svelte?raw';
import blockAcc from '../components/editor/BlockAccordion.svelte?raw';
import seqAcc from '../components/editor/SequenceAccordion.svelte?raw';
import choices from '../components/editor/quiz/ChoiceAnswers.svelte?raw';
import card from '../components/editor/quiz/QuestionCard.svelte?raw';
import board from '../components/editor/quiz/board/BoardAnswers.svelte?raw';
import video from '../components/editor/item/VideoBody.svelte?raw';
import logo from '../components/superuser/fields/LogoPicker.svelte?raw';
import finish from '../components/superuser/FinishCard.svelte?raw';
import colours from '../components/superuser/EditColoursDialog.svelte?raw';
import overview from '../components/runs/RunOverviewTab.svelte?raw';
import roster from '../components/runs/RunRosterTab.svelte?raw';
import groups from '../components/runs/RunGroupsTab.svelte?raw';
import assets from '../components/runs/RunAssetsTab.svelte?raw';
import miniTab from '../components/runs/RunMiniProjectsTab.svelte?raw';
import sidePanel from '../components/runs/DashboardSidePanel.svelte?raw';
import mpModal from '../components/runs/MiniProjectModal.svelte?raw';
import teachList from '../pages/teaching/TeacherRunListPage.svelte?raw';
import runList from '../pages/runs/RunListPage.svelte?raw';
import runDetail from '../pages/runs/RunDetailPage.svelte?raw';
import deadlines from '../components/course/CourseDeadlines.svelte?raw';
import mpDetail from '../pages/MiniProjectDetailPage.svelte?raw';
import app from '../App.svelte?raw';
import crumbs from '../components/runs/TeachingCrumbs.svelte?raw';
import courseCard from '../components/course/CourseCard.svelte?raw';
import seqLink from '../components/course/SequenceLink.svelte?raw';
import mpLink from '../components/course/MiniProjectLink.svelte?raw';
import blockGroup from '../components/course/BlockGroup.svelte?raw';
import accHeader from '../components/editor/AccordionHeader.svelte?raw';
import stepList from '../components/superuser/setup/StepList.svelte?raw';
import button from '../components/ui/Button.svelte?raw';

const fs = () => process.getBuiltinModule('node:fs');

// The opening <a> or <button> nearest before `marker`, with what follows up to the marker.
function control(src: string, marker: string): string {
  const at = src.indexOf(marker);
  expect(at, marker).toBeGreaterThan(-1);
  const opens = [...src.slice(0, at).matchAll(/<(a|button)\s/g)];
  expect(opens.length, marker).toBeGreaterThan(0);
  const part = src.slice(opens[opens.length - 1].index, at);
  expect(part, marker).not.toMatch(/<\/(a|button)>/);
  return part;
}

// The component's <style> block (any attributes), CSS comments removed.
function styleOf(src: string): string {
  const at = src.search(/<style[\s>]/);
  expect(at, 'no <style> block').toBeGreaterThan(-1);
  return src.slice(at).replace(/\/\*[\s\S]*?\*\//g, '');
}

// The component's <style> rules naming `cls`, as "selector { body }" strings.
function rulesNaming(src: string, cls: string): string[] {
  const css = styleOf(src);
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].includes(cls)) out.push(`${m[1].trim()} { ${m[2].trim()} }`);
  }
  return out;
}
// A `.css?raw` import is empty under vitest, so read the file itself.
const base = fs().readFileSync('src/styles/base.css', 'utf8');

const RULES = `.text-action, .text-action:hover, .text-action-label {
  text-decoration-line: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
button.text-action:is(:disabled, [aria-disabled="true"]):not([aria-busy="true"]),
button:is(:disabled, [aria-disabled="true"]):not([aria-busy="true"]) .text-action-label {
  text-decoration-line: none;
}
@media (hover: hover) {
  .text-action:hover:not(:disabled, [aria-disabled="true"], [aria-busy="true"]),
  button:hover:not(:disabled, [aria-disabled="true"], [aria-busy="true"]) .text-action-label {
    text-decoration-thickness: 2px;
  }
}`;

describe('the shared text-action rules', () => {
  it('base.css holds the three rules verbatim', () => {
    expect(base).toContain(RULES);
  });

  it('they sit after a:hover in base.css', () => {
    const hover = base.indexOf('a:hover');
    expect(hover).toBeGreaterThan(-1);
    expect(base.indexOf(RULES)).toBeGreaterThan(hover);
  });
});

// Logout and Sign out are checked rendered, in AppHeader and SuperuserShell's own tests.

describe('authoring places carry the class', () => {
  it.each([
    ['VersionsPage', '>Import from Open edX</button>', versions],
    ['VersionsPage', '>Import a Mathion archive</button>', versions],
    ['VersionsPage', '>{vtitle}</a>', versions],
    ['VersionEditPage', 'Live preview<span', versionEdit],
    ['VersionEditPage', '>version list</a>', versionEdit],
    ['BoardAnswers', '>Change picture…</button>', board],
    ['BoardAnswers', '>Arrange zones…</button>', board],
    ['VideoBody', '>Open in new tab</a>', video],
    ['LogoPicker', '>Remove</button>', logo],
    ['FinishCard', '>Do it now</a>', finish],
    ['FinishCard', '>Keep these values</button>', finish],
    ['EditColoursDialog', '>Course page</a>', colours],
  ])('%s: %s', (_name, marker, src) => {
    // A whole class token, so text-action-label does not count.
    expect(control(src, marker)).toMatch(/class="(?:[^"]*\s)?text-action(?:\s[^"]*)?"/);
  });
});

describe('teaching and student places carry the class', () => {
  it.each([
    ['RunOverviewTab', '>{row.hint}</button>', overview],
    ['RunRosterTab', '>Publish on Overview</button>', roster],
    ['RunRosterTab', '>Import roster</button>', roster],
    ['RunRosterTab', '>Add student</button>', roster],
    ['RunRosterTab', '>Clear filter</button>', roster],
    ['RunRosterTab', '>Clear search</button>', roster],
    ['RunRosterTab', '>Clear selection</button>', roster],
    ['RunRosterTab', '>Dismiss</button>', roster],
    ['RunRosterTab', '>Retry removing {retryFailedIds.length}</button>', roster],
    ['RunRosterTab', '>Retry the {m} not processed</button>', roster],
    ['RunGroupsTab', '>Overview</button>', groups],
    ['RunAssetsTab', '>{a.filename}</a>', assets],
    ['RunAssetsTab', '>{mpVerb}</button>', assets],
    ['RunMiniProjectsTab', '>Enable it in the course editor</a>', miniTab],
    ['RunMiniProjectsTab', '>Enable on Overview</button>', miniTab],
    ['RunMiniProjectsTab', '>Publish on Overview</button>', miniTab],
    ['DashboardSidePanel', '>attach PDF</button>', sidePanel],
    ['DashboardSidePanel', '>Retry</button>', sidePanel],
    ['MiniProjectModal', '>Open Overview</button', mpModal],
    ['TeacherRunListPage', '>{row.run.title}</a>', teachList],
    ['TeacherRunListPage', '>{row.course_name}</a>', teachList],
    ['RunListPage', '>Back to Teaching</a>', runList],
    ['RunListPage', '>{run.title}</a>', runList],
    ['RunListPage', '>{row.run.title}</a>', runList],
    ['RunDetailPage', '>Back to Teaching</a>', runDetail],
    ['CourseDeadlines', '>{label(l)}</a>', deadlines],
    ['MiniProjectDetailPage', '>Download feedback</a>', mpDetail],
    ['App', '>Continue to {leaveTo}</a>', app],
  ])('%s: %s', (_name, marker, src) => {
    expect(control(src, marker)).toMatch(/class="(?:[^"]*\s)?text-action(?:\s[^"]*)?"/);
  });

  it('the roster retry dropdowns keep the ro-retry class', () => {
    expect(roster).toMatch(/<select id="\{uid\}-retry-move" class="ro-retry"/);
    expect(roster).toMatch(/<select id="\{uid\}-retry-cancelled" class="ro-retry"/);
  });
});

describe('navigation stays plain', () => {
  it.each([
    ['TeachingCrumbs', crumbs],
    ['CourseCard', courseCard],
    ['SequenceLink', seqLink],
    ['MiniProjectLink', mpLink],
    ['BlockGroup', blockGroup],
    ['AccordionHeader', accHeader],
    ['StepList', stepList],
    ['AppHeader', appHeader],
    ['SuperuserShell', superuserShell],
  ])('%s has no text-action', (_name, src) => {
    expect(src).not.toContain('text-action');
  });
});

describe('no own underline left', () => {
  const DECL = /text-decoration|text-underline-offset/;
  it.each([
    ['VersionsPage', versions, ['.add-line', '.vtitle']],
    ['VersionEditPage', versionEdit, ['.add-line', '.live-preview', '.banner a']],
    ['BlockAccordion', blockAcc, ['.add-line']],
    ['SequenceAccordion', seqAcc, ['.add-line']],
    ['ChoiceAnswers', choices, ['.ans-add-btn']],
    ['QuestionCard', card, ['.qexpl-add']],
    ['BoardAnswers', board, ['.board-add', '.board-link']],
    ['VideoBody', video, ['.open-link']],
    ['LogoPicker', logo, ['.im-remove']],
    ['FinishCard', finish, ['.fc-link', '.fc-keep']],
  ])('%s', (_name, src, classes) => {
    for (const cls of classes) for (const r of rulesNaming(src, cls)) expect(r).not.toMatch(DECL);
  });

  // The whole <style> of each teaching and student file draws no underline of its own.
  it.each([
    ['RunOverviewTab', overview],
    ['RunGroupsTab', groups],
    ['RunAssetsTab', assets],
    ['RunMiniProjectsTab', miniTab],
    ['DashboardSidePanel', sidePanel],
    ['MiniProjectModal', mpModal],
    ['TeacherRunListPage', teachList],
    ['RunListPage', runList],
    ['RunDetailPage', runDetail],
    ['CourseDeadlines', deadlines],
    ['App', app],
    ['EditColoursDialog', colours],
    ['Button', button],
  ])('%s style', (_name, src) => {
    expect(styleOf(src)).not.toMatch(DECL);
  });

  it('MiniProjectDetailPage: Download feedback has no own underline', () => {
    for (const r of rulesNaming(mpDetail, '.feedback-file')) expect(r).not.toMatch(DECL);
  });

  it('RunRosterTab: only the retry dropdowns keep their own underline', () => {
    const own = rulesNaming(roster, '').filter((r) => DECL.test(r));
    expect(own).toEqual(['select.ro-retry { text-decoration: underline; }']);
    expect(rulesNaming(roster, '.ro-retry[aria-disabled')).toEqual([
      ".ro-retry[aria-disabled='true'] { color: var(--faint); cursor: not-allowed; }",
    ]);
  });

  it('the editor heading keeps its own look for the course name only', () => {
    expect(rulesNaming(versionEdit, '.editor-heading h1 a')).toEqual([
      '.editor-heading h1 a { color: var(--primary); text-decoration: none; }',
      '.editor-heading h1 a:hover { text-decoration: underline; }',
    ]);
    const others = rulesNaming(versionEdit, '.editor-heading').filter((r) => !r.startsWith('.editor-heading h1 a'));
    for (const r of others) expect(r).not.toMatch(DECL);
  });
});
