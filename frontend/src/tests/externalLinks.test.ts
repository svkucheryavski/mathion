import { describe, it, expect } from 'vitest';
import { externalLinks, opensInNewTab } from '../lib/externalLinks';

// jsdom's origin is http://localhost:3000; same-origin hrefs are built from it, never hard-coded.
const here = location.origin;

function attach(href: string): HTMLAnchorElement {
  const el = document.createElement('div');
  const a = document.createElement('a');
  a.setAttribute('href', href);
  a.textContent = 'x';
  el.append(a);
  externalLinks('<p>unused</p>')(el);
  return a;
}

describe('externalLinks (Polish 2 D58, D59)', () => {
  it.each([
    ['https to another origin', 'https://example.org/x'],
    ['http to another origin', 'http://example.org'],
    ['an uppercase scheme (the renderer keeps scheme case)', 'HTTPS://EXAMPLE.ORG/A'],
    ['a protocol-relative host', '//cdn.example.org/x'],
    ['a course file, relative', '/assets/12/notes.pdf'],
    ['a run file, relative', '/api/runs/3/assets/data.csv'],
    ['a course file, same-origin absolute', `${here}/assets/12/notes.pdf`],
    ['a run file, same-origin absolute', `${here}/api/runs/3/assets/data.csv`],
  ])('%s opens in a new tab with rel=noopener noreferrer', (_label, href) => {
    const a = attach(href);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each([
    ['a Mathion page, same-origin absolute', `${here}/courses/demo`],
    ['a Mathion page, relative', '/courses/x'],
    ['an anchor', '#section-2'],
    ['mailto', 'mailto:a@b.org'],
    ['tel', 'tel:+4512345678'],
    ['an href that does not parse', 'http://[bad'],
  ])('%s stays in the tab', (_label, href) => {
    const a = attach(href);
    expect(a.hasAttribute('target')).toBe(false);
    expect(a.hasAttribute('rel')).toBe(false);
    expect(a.hasAttribute('data-new-tab')).toBe(false);
  });

  it('leaves an anchor without href alone', () => {
    const el = document.createElement('div');
    el.innerHTML = '<a name="top">top</a>';
    externalLinks('')(el);
    expect(el.querySelector('a')!.hasAttribute('target')).toBe(false);
  });

  it('opensInNewTab is the same test', () => {
    expect(opensInNewTab('https://example.org')).toBe(true);
    expect(opensInNewTab('/assets/1/a.pdf')).toBe(true);
    expect(opensInNewTab('/courses/x')).toBe(false);
  });
});

describe('externalLinks — the new tab is said by CSS (beta pass F4)', () => {
  it('externalLinks marks the link and adds no text node', () => {
    const a = attach('https://example.org/x');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.getAttribute('data-new-tab')).toBe('');
    expect(a.textContent).toBe('x');
    expect(a.childNodes).toHaveLength(1);
  });
  it('externalLinks run twice marks once', () => {
    const el = document.createElement('div');
    el.innerHTML = '<a href="https://example.org/x">x</a>';
    externalLinks('a')(el);
    externalLinks('b')(el);
    const a = el.querySelector('a')!;
    expect(a.getAttribute('data-new-tab')).toBe('');
    expect(a.textContent).toBe('x');
  });
  it('a link that stays in the tab is not marked', () => {
    const a = attach('/courses/1');
    expect(a.hasAttribute('data-new-tab')).toBe(false);
  });
  it('an old note left by an earlier run is removed; other hidden spans stay', () => {
    const el = document.createElement('div');
    el.innerHTML = '<a href="https://example.org/x">x<span class="vh">y</span><span class="vh new-tab-note"> (opens in a new tab)</span></a>';
    externalLinks('a')(el);
    expect(el.querySelectorAll('a .new-tab-note')).toHaveLength(0);
    expect(el.querySelector('a')!.textContent).toBe('xy');
  });
});
