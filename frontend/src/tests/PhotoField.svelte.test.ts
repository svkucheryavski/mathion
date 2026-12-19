import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

vi.mock('../lib/photoPrep', async (orig) => ({
  ...(await orig<typeof import('../lib/photoPrep')>()),
  preparePhoto: vi.fn(),
}));

import PhotoField from '../components/profile/PhotoField.svelte';
import { preparePhoto, PhotoPrepError, PHOTO_TOO_BIG_FILE } from '../lib/photoPrep';
import { settle } from './support/settle';

const SENTENCE = 'People in your courses can see this photo: your teachers, your group, and, if you teach, your students.';
let host: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let changes: unknown[];
let preparing: Promise<boolean>[];
let urls = 0;

function show(photo: string | null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  component = mount(PhotoField, {
    target: host,
    props: { photo, onchange: (c: unknown) => changes.push(c), onpreparing: (p: Promise<boolean>) => preparing.push(p) },
  });
  flushSync();
}

const text = () => (host.textContent ?? '').replace(/\s+/g, ' ');
const buttons = () => Array.from(host.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
const click = (label: string) => {
  Array.from(host.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === label)!.click();
};
const preview = () => host.querySelector('.photo-preview img')?.getAttribute('src') ?? null;

async function pick(name = 'me.jpg') {
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new File(['x'], name, { type: 'image/jpeg' })], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

beforeEach(() => {
  changes = [];
  preparing = [];
  urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:p${++urls}`);
  URL.revokeObjectURL = vi.fn();
  vi.mocked(preparePhoto).mockReset();
  vi.mocked(preparePhoto).mockResolvedValue(new Blob(['j'], { type: 'image/jpeg' }));
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  host?.remove();
});

describe('PhotoField', () => {
  it('without a photo: the silhouette, Choose photo, the sentence', () => {
    show(null);
    expect(host.querySelector('.photo-preview svg')).not.toBeNull();
    expect(buttons()).toEqual(['Choose photo']);
    expect(text()).toContain(SENTENCE);
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('image/*');
  });

  it('with a photo: the round preview, Choose another and Remove', () => {
    show('/api/users/7/photo?v=ab');
    expect(preview()).toBe('/api/users/7/photo?v=ab');
    expect(buttons()).toEqual(['Choose another', 'Remove']);
  });

  it('Choose photo opens the file picker', () => {
    show(null);
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    const opened = vi.spyOn(input, 'click');
    click('Choose photo');
    expect(opened).toHaveBeenCalled();
  });

  it('a chosen picture shows before anything is saved and is reported', async () => {
    show(null);
    await pick();
    expect(preparing).toHaveLength(1);
    await expect(preparing[0]).resolves.toBe(true);
    expect(preview()).toBe('blob:p1');
    expect(changes).toEqual([{ kind: 'new', blob: expect.any(Blob) }]);
    expect(buttons()).toEqual(['Choose another', 'Remove']);
  });

  it('a refused picture says why and changes nothing', async () => {
    vi.mocked(preparePhoto).mockRejectedValue(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    show('/api/users/7/photo?v=ab');
    await pick();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(PHOTO_TOO_BIG_FILE);
    expect(preview()).toBe('/api/users/7/photo?v=ab');
    expect(changes).toEqual([]);
    await expect(preparing[0]).resolves.toBe(false);
  });

  it('Remove of a saved photo asks for its removal', async () => {
    show('/api/users/7/photo?v=ab');
    click('Remove');
    flushSync();
    expect(changes).toEqual([{ kind: 'remove' }]);
    expect(host.querySelector('.photo-preview svg')).not.toBeNull();
    expect(buttons()).toEqual(['Choose photo']);
  });

  it('Remove of a picture only just chosen goes back to nothing to save', async () => {
    show(null);
    await pick();
    click('Remove');
    flushSync();
    expect(changes.at(-1)).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:p1');
  });

  it('one picture is prepared at a time: the picker does not open while one is', async () => {
    let finishFirst!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((res) => { finishFirst = res; }));
    show(null);
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    const opened = vi.spyOn(input, 'click');
    await pick('first.jpg');
    click('Choose photo');
    expect(opened).not.toHaveBeenCalled();
    finishFirst(new Blob(['first'], { type: 'image/jpeg' }));
    await settle();
    click('Choose another');
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('a second good picture replaces the first', async () => {
    const a = new Blob(['a'], { type: 'image/jpeg' });
    const b = new Blob(['b'], { type: 'image/jpeg' });
    vi.mocked(preparePhoto).mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    show(null);
    await pick('a.jpg');
    await pick('b.jpg');
    expect((changes[0] as { blob: Blob }).blob).toBe(a);
    expect((changes[1] as { blob: Blob }).blob).toBe(b);
    expect(vi.mocked(URL.createObjectURL).mock.calls[0][0]).toBe(a);
    expect(vi.mocked(URL.createObjectURL).mock.calls[1][0]).toBe(b);
    expect(preview()).toBe('blob:p2');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:p1');
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:p2');
    unmount(component!);
    component = null;
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:p2');
  });

  it('a refused picture after a good one says so to whoever waits, and keeps the good one', async () => {
    show(null);
    await pick('good.jpg');
    vi.mocked(preparePhoto).mockRejectedValueOnce(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    await pick('bad.jpg');
    await expect(preparing[1]).resolves.toBe(false);
    expect(preview()).toBe('blob:p1');
    expect(changes).toHaveLength(1);
  });

  it('tells screen readers when a photo is chosen or removed', async () => {
    show('/api/users/7/photo?v=ab');
    const status = () => host.querySelector('[role="status"]')?.textContent?.trim();
    expect(status()).toBe('');
    await pick();
    expect(status()).toBe('New photo chosen.');
    click('Remove');
    flushSync();
    expect(status()).toBe('Photo removed.');
  });

  it('lets go of its preview when it goes away', async () => {
    show(null);
    await pick();
    unmount(component!);
    component = null;
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:p1');
  });
});

describe('PhotoField focus and edges', () => {
  const chooseBtn = () => host.querySelector('button') as HTMLButtonElement;

  it('keeps focus on the choose button when a picture lands', async () => {
    show(null);
    const before = chooseBtn();
    before.focus();
    await pick();
    expect(chooseBtn()).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(before.textContent?.trim()).toBe('Choose another');
  });

  it('moves focus to Choose photo after Remove', () => {
    show('/api/users/7/photo?v=ab');
    const remove = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Remove')!;
    remove.focus();
    remove.click();
    flushSync();
    expect(document.activeElement).toBe(chooseBtn());
    expect(chooseBtn().textContent?.trim()).toBe('Choose photo');
  });

  it('Remove while a picture is being prepared drops that picture', async () => {
    let finish!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((res) => { finish = res; }));
    show('/api/users/7/photo?v=ab');
    await pick();
    expect(chooseBtn().getAttribute('aria-busy')).toBe('true');
    expect(chooseBtn().getAttribute('aria-disabled')).toBe('true');
    expect(chooseBtn().disabled).toBe(false);   // keeps focus
    click('Remove');
    flushSync();
    // The dropped picture still finishes before another may start.
    expect(chooseBtn().getAttribute('aria-busy')).toBe('true');
    finish(new Blob(['late'], { type: 'image/jpeg' }));
    await settle();
    expect(chooseBtn().getAttribute('aria-busy')).toBeNull();
    expect(chooseBtn().getAttribute('aria-disabled')).toBeNull();
    await expect(preparing[0]).resolves.toBe(true);
    expect(changes).toEqual([{ kind: 'remove' }]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(host.querySelector('.photo-preview svg')).not.toBeNull();
  });

  it('disabled turns both buttons off', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(PhotoField, { target: host, props: { photo: '/api/users/7/photo?v=ab', disabled: true, onchange: () => {} } });
    flushSync();
    const all = Array.from(host.querySelectorAll('button'));
    expect(all).toHaveLength(2);
    expect(all.every((b) => b.disabled)).toBe(true);
  });

  it('a picture that lands after the field is gone is dropped', async () => {
    let finish!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((res) => { finish = res; }));
    show(null);
    await pick();
    unmount(component!);
    component = null;
    finish(new Blob(['late'], { type: 'image/jpeg' }));
    await settle();
    expect(changes).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('a photo that arrives after removing an unsaved pick is shown', async () => {
    const props = $state({ photo: null as string | null, onchange: (c: unknown) => changes.push(c) });
    host = document.createElement('div');
    document.body.appendChild(host);
    component = mount(PhotoField, { target: host, props });
    flushSync();
    await pick();
    click('Remove');
    flushSync();
    props.photo = '/api/users/7/photo?v=cd';
    flushSync();
    expect(preview()).toBe('/api/users/7/photo?v=cd');
    expect(changes.at(-1)).toBeNull();
  });
});
