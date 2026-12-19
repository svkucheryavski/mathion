import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import Harness from './support/SubmissionCardsHarness.svelte';
import { evaluatedLine } from '../components/runs/SubmissionCards.svelte';
import type { ThreadEvaluation, ThreadSubmissionBase } from '../lib/dashboards';
import { formatLocalWithTz } from '../lib/datetime';

let host: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) { unmount(component); component = null; }
  if (host?.parentNode) host.parentNode.removeChild(host);
});

function sub(o: Partial<ThreadSubmissionBase> = {}): ThreadSubmissionBase {
  return {
    id: 42, submission_number: 3, submitted_at: '2026-06-01T10:00:00Z',
    submitted_by: { user_id: 5, full_name: 'Alice', email: 'alice@example.com', photo: null },
    is_late: false, is_resubmission: false, file_size: 2_400_000, ...o,
  };
}

function ev(o: Partial<ThreadEvaluation> = {}): ThreadEvaluation {
  return {
    id: 11, evaluated_at: '2026-06-02T09:00:00Z', evaluated_by: { user_id: 3, full_name: 'Prof', email: 'prof@example.com', photo: null },
    result: 'minor_revision', score: 72, feedback_text: 'Line 1\nLine 2', has_feedback_file: true, ...o,
  };
}

function render(props: Record<string, unknown>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  component = mount(Harness, { target: host, props: props as { sub: ThreadSubmissionBase } });
  flushSync();
}

const part = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement;
// A row's value without its muted email line.
const value = (dd: Element | null | undefined) => {
  const c = dd?.cloneNode(true) as HTMLElement | undefined;
  c?.querySelector('.sc-email')?.remove();
  return c?.textContent?.trim();
};
const rows = (el: Element) =>
  Array.from(el.querySelectorAll('dt')).map((dt) => [dt.textContent, value(dt.nextElementSibling)]);
const emailOf = (el: Element, key: string) =>
  Array.from(el.querySelectorAll('dt')).find((dt) => dt.textContent === key)
    ?.nextElementSibling?.querySelector('.sc-email')?.textContent ?? null;

describe('SubmissionCards — submissionChips', () => {
  it('no chips for a first, on-time submission', () => {
    render({ sub: sub() });
    expect(part('chips').querySelector('.sc-chip')).toBeNull();
    expect(part('chips').textContent!.trim()).toBe('');
  });
  it('"resubmission" and "late" chips when they apply', () => {
    render({ sub: sub({ is_resubmission: true, is_late: true }) });
    const chips = Array.from(part('chips').querySelectorAll('.sc-chip')).map((c) => c.textContent);
    expect(chips).toEqual(['resubmission', 'late']);
    expect(part('chips').querySelector('.sc-late')!.textContent).toBe('late');
  });
});

describe('SubmissionCards — submissionContent', () => {
  it('rows: Submitted (local, with zone), By, Number', () => {
    render({ sub: sub() });
    expect(rows(part('sub').querySelector('[data-test="submission-content"]')!)).toEqual([
      ['Submitted', formatLocalWithTz('2026-06-01T10:00:00Z')],
      ['By', 'Alice'],
      ['Number', '3'],
    ]);
    expect(emailOf(part('sub'), 'By')).toBe('alice@example.com');
  });
  it('By shows the email once when there is no name, then "—"', () => {
    render({ sub: sub({ submitted_by: { user_id: 5, full_name: null, email: 's5@example.com', photo: null } }) });
    expect(rows(part('sub'))[1]).toEqual(['By', 's5@example.com']);
    expect(emailOf(part('sub'), 'By')).toBeNull();
    unmount(component!); component = null; host.remove();
    render({ sub: sub({ submitted_by: null, submitted_at: null }) });
    expect(rows(part('sub'))[0]).toEqual(['Submitted', '—']);
    expect(rows(part('sub'))[1]).toEqual(['By', '—']);
    expect(emailOf(part('sub'), 'By')).toBeNull();
  });
  it('the file card (D26): "Submission 3", "PDF · 2.3 MB" (1024-based) and a download link', () => {
    render({ sub: sub() });
    const card = part('sub').querySelector('.sc-file') as HTMLElement;
    expect(card.querySelector('.sc-file-name')!.textContent).toBe('Submission 3');
    expect(card.querySelector('.sc-file-meta')!.textContent).toBe('PDF · 2.3 MB');
    const a = card.querySelector('a') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/api/submissions/42/file');
    expect(a.hasAttribute('download')).toBe(true);
    expect(a.getAttribute('aria-label')).toBe('Download submission 3');
  });
});

describe('SubmissionCards — evaluationContent', () => {
  it('Result is a badge with the result\'s own label; Score; pre-wrapped Feedback; Evaluated', () => {
    const e = ev();
    render({ sub: sub(), ev: e, evaluated: evaluatedLine(e) });
    const box = part('ev').querySelector('[data-test="evaluation-content"]') as HTMLElement;
    const badge = box.querySelector('.status-badge') as HTMLElement;
    expect(badge.textContent).toBe('Minor revision');
    expect(badge.getAttribute('data-status')).toBe('needs_revision');
    expect(rows(box).slice(1)).toEqual([
      ['Score', '72'],
      ['Feedback', 'Line 1\nLine 2'],
      ['Evaluated', `Prof · ${formatLocalWithTz('2026-06-02T09:00:00Z')}`],
    ]);
    expect(emailOf(box, 'Evaluated')).toBe('prof@example.com');
  });
  it('"—" for an empty score and for empty or missing feedback', () => {
    render({ sub: sub(), ev: ev({ score: null, feedback_text: '' }), evaluated: { text: 'You · Just now', email: null } });
    expect(rows(part('ev')).slice(1)).toEqual([
      ['Score', '—'], ['Feedback', '—'], ['Evaluated', 'You · Just now'],
    ]);
    expect(emailOf(part('ev'), 'Evaluated')).toBeNull();
  });
  it('the feedback file card only when there is a file', () => {
    render({ sub: sub(), ev: ev(), evaluated: { text: '', email: null } });
    const card = part('ev').querySelector('.sc-file') as HTMLElement;
    expect(card.querySelector('.sc-file-name')!.textContent).toBe('Feedback file');
    expect(card.querySelector('.sc-file-meta')!.textContent).toBe('PDF');
    const a = card.querySelector('a') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/api/evaluations/11/feedback-file');
    expect(a.getAttribute('aria-label')).toBe('Download feedback file');
    unmount(component!); component = null; host.remove();
    render({ sub: sub(), ev: ev({ has_feedback_file: false }), evaluated: { text: '', email: null } });
    expect(part('ev').querySelector('.sc-file')).toBeNull();
  });
  it('evaluatedLine: the name with the email apart; the email once without a name; "—" when missing', () => {
    const when = formatLocalWithTz('2026-06-02T09:00:00Z');
    expect(evaluatedLine(ev())).toEqual({ text: `Prof · ${when}`, email: 'prof@example.com', photo: null });
    expect(evaluatedLine(ev({ evaluated_by: { user_id: 3, full_name: null, email: 'p3@example.com', photo: null }, evaluated_at: null })))
      .toEqual({ text: 'p3@example.com · —', email: null, photo: null });
    expect(evaluatedLine(ev({ evaluated_by: null }))).toEqual({ text: `— · ${when}`, email: null });
  });
  it('photos: the submitter and the evaluator, the silhouette without one, nothing when nobody is named', () => {
    const avatarOf = (id: string, key: string) =>
      Array.from(part(id).querySelectorAll('dt')).find((dt) => dt.textContent === key)!.nextElementSibling!.querySelector('.avatar');
    const prof = { user_id: 3, full_name: 'Prof', email: 'prof@example.com', photo: '/api/users/3/photo?v=b' };
    render({
      sub: sub({ submitted_by: { user_id: 5, full_name: 'Alice', email: 'alice@example.com', photo: '/api/users/5/photo?v=a' } }),
      ev: ev(), evaluated: evaluatedLine(ev({ evaluated_by: prof })),
    });
    expect(avatarOf('sub', 'By')!.querySelector('img')?.getAttribute('src')).toBe('/api/users/5/photo?v=a');
    expect(avatarOf('ev', 'Evaluated')!.querySelector('img')?.getAttribute('src')).toBe('/api/users/3/photo?v=b');
    unmount(component!); component = null; host.remove();
    render({ sub: sub(), ev: ev(), evaluated: evaluatedLine(ev()) });
    expect(avatarOf('sub', 'By')!.querySelector('svg')).not.toBeNull();
    expect(avatarOf('ev', 'Evaluated')!.querySelector('svg')).not.toBeNull();
    unmount(component!); component = null; host.remove();
    render({ sub: sub({ submitted_by: null }), ev: ev(), evaluated: evaluatedLine(ev({ evaluated_by: null })) });
    expect(avatarOf('sub', 'By')).toBeNull();
    expect(avatarOf('ev', 'Evaluated')).toBeNull();
  });
});
