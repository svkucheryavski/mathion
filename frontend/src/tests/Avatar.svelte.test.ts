import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import Avatar from '../components/ui/Avatar.svelte';
const theme = process.getBuiltinModule('node:fs').readFileSync('src/styles/theme-default.css', 'utf8');

let host: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
afterEach(() => { if (component) unmount(component); component = null; host?.remove(); });

describe('Avatar (D7)', () => {
  it('without a photo is the drawn silhouette: an inline SVG, aria-hidden, no <img>', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(Avatar, { target: host });
    flushSync();
    const el = host.querySelector('.avatar') as HTMLElement;
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(host.querySelector('img')).toBeNull();
    expect(el.querySelector('svg circle')?.getAttribute('r')).toBe('2.7');
    expect(el.querySelector('svg path')?.getAttribute('d')).toBe('M2.6 14.4c.5-3 2.7-4.6 5.4-4.6s4.9 1.6 5.4 4.6z');
  });

  function show(props: Record<string, unknown>) {
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(Avatar, { target: host, props });
    flushSync();
    return host.querySelector('.avatar') as HTMLElement;
  }

  it('with a photo shows it round, decorative and lazy', () => {
    const el = show({ src: '/api/users/3/photo?v=ab' });
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/users/3/photo?v=ab');
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(el.querySelector('svg')).toBeNull();
  });

  it('falls back to the silhouette when the picture fails to load', () => {
    const el = show({ src: '/api/users/3/photo?v=ab' });
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('svg')).not.toBeNull();
  });

  it('a null photo is the silhouette', () => {
    expect(show({ src: null }).querySelector('svg')).not.toBeNull();
  });

  it('is 24px by default and 20px in running text', () => {
    expect(theme).toMatch(/--avatar:\s*24px;/);
    expect(show({}).classList.contains('small')).toBe(false);
    unmount(component!); component = null; host.remove();
    expect(show({ size: 20 }).classList.contains('small')).toBe(true);
  });

  it('a late load error from the old photo does not hide the new one', () => {
    const props = $state({ src: '/api/users/3/photo?v=a' as string | null });
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(Avatar, { target: host, props });
    flushSync();
    const oldImg = host.querySelector('img')!;
    props.src = '/api/users/3/photo?v=b';
    flushSync();
    oldImg.dispatchEvent(new Event('error'));
    flushSync();
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/users/3/photo?v=b');
  });

  it('tries a failed photo again after another one came in between', () => {
    const props = $state({ src: '/api/users/3/photo?v=a' as string | null });
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(Avatar, { target: host, props });
    flushSync();
    host.querySelector('img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(host.querySelector('img')).toBeNull();
    props.src = '/api/users/3/photo?v=b';
    flushSync();
    props.src = '/api/users/3/photo?v=a';
    flushSync();
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/users/3/photo?v=a');
  });

  it('ignores a late error from an earlier copy of the same photo', () => {
    const props = $state({ src: '/api/users/3/photo?v=a' as string | null });
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(Avatar, { target: host, props });
    flushSync();
    const firstA = host.querySelector('img')!;
    props.src = '/api/users/3/photo?v=b';
    flushSync();
    props.src = '/api/users/3/photo?v=a';
    flushSync();
    expect(host.querySelector('img')).not.toBe(firstA);
    firstA.dispatchEvent(new Event('error'));
    flushSync();
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/users/3/photo?v=a');
  });
});
