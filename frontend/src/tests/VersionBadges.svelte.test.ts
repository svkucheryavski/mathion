import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import VersionBadges from '../components/editor/VersionBadges.svelte';

let host: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

function render(state: 'created' | 'published' | 'archived', isDisabled: boolean, outlined = false, blockCount = 4, publishedCount = state === 'created' ? 0 : 4) {
  host = document.createElement('div');
  document.body.appendChild(host);
  component = mount(VersionBadges, { target: host, props: { state, isDisabled, outlined, blockCount, publishedCount } });
  flushSync();
  return [...host.querySelectorAll<HTMLElement>('.vbadge')];
}

afterEach(() => {
  if (component) { unmount(component); component = null; }
  if (host?.parentNode) host.parentNode.removeChild(host);
});

const LABEL = { created: 'Draft', published: 'Published', archived: 'Archived' } as const;

describe('VersionBadges (Slice-5a §1.4, D5)', () => {
  for (const state of ['created', 'published', 'archived'] as const) {
    it(`an enabled ${state} version shows one ${state}-toned badge`, () => {
      const badges = render(state, false);
      expect(badges.map((b) => b.textContent)).toEqual([LABEL[state]]);
      expect(badges[0].classList.contains(state)).toBe(true);
      expect(badges[0].classList.contains('off')).toBe(false);
    });

    it(`a disabled ${state} version drops BOTH badges to the disabled tone`, () => {
      const badges = render(state, true);
      expect(badges.map((b) => b.textContent)).toEqual([LABEL[state], 'disabled']);
      for (const b of badges) {
        expect(b.classList.contains('off')).toBe(true);
        expect(b.classList.contains(state)).toBe(false);
      }
    });
  }
  it('outlined (the editor heading, 5c T5): every badge carries the outline; off by default', () => {
    expect(render('created', true, true).every((b) => b.classList.contains('outlined'))).toBe(true);
    unmount(component!); component = null; host.remove();
    expect(render('created', false).some((b) => b.classList.contains('outlined'))).toBe(false);
  });

  it('a version with some blocks published reads "2 of 4 blocks published", published-toned', () => {
    const [b] = render('published', false, false, 4, 2);
    expect([b.textContent, b.classList.contains('published')]).toEqual(['2 of 4 blocks published', true]);
  });

  it('one block, none published, reads "0 of 1 block published"', () => {
    expect(render('published', false, false, 1, 0).map((b) => b.textContent)).toEqual(['0 of 1 block published']);
  });

  it('every block published reads "Published", also with no blocks at all (Review Focus 2)', () => {
    expect(render('published', false, false, 4, 4).map((b) => b.textContent)).toEqual(['Published']);
    unmount(component!); component = null; host.remove();
    expect(render('published', false, false, 0, 0).map((b) => b.textContent)).toEqual(['Published']);
  });
});
