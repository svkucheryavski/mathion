import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  preparePhoto, PhotoPrepError, PHOTO_TOO_BIG_FILE, PHOTO_TOO_MANY_PIXELS, PHOTO_UNREADABLE,
} from '../lib/photoPrep';

// Spec §7: the browser makes a 256×256 white-backed JPEG of the middle square.
let picture: { width: number; height: number; loads: boolean; decodes: boolean };
let encoded: Blob | null;
const drawn: { fill: string[]; rects: number[][]; images: number[][]; smoothing: string[]; order: string[] } =
  { fill: [], rects: [], images: [], smoothing: [], order: [] };
let toBlobArgs: unknown[];
let decodes = 0;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  set src(_v: string) {
    queueMicrotask(() => {
      if (!picture.loads) { this.onerror?.(); return; }
      this.naturalWidth = picture.width;
      this.naturalHeight = picture.height;
      this.onload?.();
    });
  }
  decode(): Promise<void> {
    decodes += 1;
    return picture.decodes ? Promise.resolve() : Promise.reject(new Error('EncodingError'));
  }
}

function fakeContext(canvas: HTMLCanvasElement) {
  return {
    // Settings are recorded as they stand when each drawing step runs.
    fillStyle: '#000',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    fillRect(...a: number[]) {
      drawn.order.push(`fill ${canvas.width}x${canvas.height}`); drawn.fill.push(this.fillStyle); drawn.rects.push(a); },
    drawImage(_img: unknown, ...a: number[]) {
      drawn.order.push(`draw ${canvas.width}x${canvas.height}`);
      drawn.smoothing.push(`${this.imageSmoothingEnabled} ${this.imageSmoothingQuality}`);
      drawn.images.push(a);
    },
  };
}

const file = (name: string, type: string, size = 1000) => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

beforeEach(() => {
  picture = { width: 400, height: 300, loads: true, decodes: true };
  encoded = new Blob(['jpeg'], { type: 'image/jpeg' });
  drawn.fill = []; drawn.rects = []; drawn.images = []; drawn.smoothing = []; drawn.order = [];
  decodes = 0;
  vi.stubGlobal('Image', FakeImage);
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    function (this: HTMLCanvasElement) { return fakeContext(this) as unknown as CanvasRenderingContext2D; });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb, ...rest) {
    drawn.order.push('encode');
    toBlobArgs = [this.width, this.height, ...rest];
    cb(encoded);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function refusal(f: File): Promise<string> {
  try {
    await preparePhoto(f);
  } catch (e) {
    expect(e).toBeInstanceOf(PhotoPrepError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('preparePhoto', () => {
  it('makes a 256×256 JPEG of the middle square on white, smoothed', async () => {
    const out = await preparePhoto(file('me.png', 'image/png'));
    expect(out).toBe(encoded);
    expect(drawn.fill).toEqual(['#fff']);
    expect(drawn.rects).toEqual([[0, 0, 256, 256]]);
    expect(drawn.smoothing).toEqual(['true high']);
    expect(drawn.images).toEqual([[50, 0, 300, 300, 0, 0, 256, 256]]);
    // Sized first (resizing clears a canvas), white, the photo on top, then the JPEG.
    expect(drawn.order).toEqual(['fill 256x256', 'draw 256x256', 'encode']);
    expect(toBlobArgs).toEqual([256, 256, 'image/jpeg', 0.85]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture');
  });

  it('enlarges a small picture and takes the middle of a tall one', async () => {
    picture = { width: 100, height: 160, loads: true, decodes: true };
    await preparePhoto(file('me.jpg', 'image/jpeg'));
    expect(drawn.images).toEqual([[0, 30, 100, 100, 0, 0, 256, 256]]);
  });

  it('refuses a file over 25 MB before reading it', async () => {
    expect(await refusal(file('big.jpg', 'image/jpeg', 25 * 1024 * 1024 + 1))).toBe(PHOTO_TOO_BIG_FILE);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('refuses a picture over about 60 megapixels before decoding it', async () => {
    picture = { width: 10000, height: 6001, loads: true, decodes: true };
    expect(await refusal(file('huge.jpg', 'image/jpeg'))).toBe(PHOTO_TOO_MANY_PIXELS);
    expect(decodes).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture');
  });

  it.each([
    ['an SVG', () => file('logo.svg', 'image/svg+xml'), () => {}],
    ['a picture the browser cannot load', () => file('x.heic', 'image/heic'), () => { picture.loads = false; }],
    ['a picture that does not decode', () => file('x.jpg', 'image/jpeg'), () => { picture.decodes = false; }],
    ['a failed encode', () => file('x.png', 'image/png'), () => { encoded = null; }],
    ['an encode that is not JPEG', () => file('x.png', 'image/png'), () => { encoded = new Blob(['p'], { type: 'image/png' }); }],
  ])('refuses %s as unreadable', async (_what, make, setup) => {
    setup();
    expect(await refusal(make())).toBe(PHOTO_UNREADABLE);
  });

  it('the sentences are the owner\'s', () => {
    expect(PHOTO_TOO_BIG_FILE).toBe('Choose a photo under 25 MB.');
    expect(PHOTO_TOO_MANY_PIXELS).toBe('This picture is too large. Choose a smaller photo.');
    expect(PHOTO_UNREADABLE).toBe("This picture can't be read. Choose a JPEG or PNG photo.");
  });

  it('prepares one picture at a time, even across pickers', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstLoaded = new Promise<void>((res) => { releaseFirst = res; });
    let calls = 0;
    vi.stubGlobal('Image', class extends FakeImage {
      set src(_v: string) {
        const n = ++calls;
        order.push(`load ${n}`);
        const go = () => { this.naturalWidth = 400; this.naturalHeight = 300; this.onload?.(); };
        if (n === 1) void firstLoaded.then(go); else queueMicrotask(go);
      }
      decode(): Promise<void> { order.push(`decode ${calls}`); return Promise.resolve(); }
    });
    const first = preparePhoto(file('a.jpg', 'image/jpeg'));
    const second = preparePhoto(file('b.jpg', 'image/jpeg'));
    await Promise.resolve(); await Promise.resolve();
    expect(order).toEqual(['load 1']);
    releaseFirst();
    await first;
    await second;
    expect(order).toEqual(['load 1', 'decode 1', 'load 2', 'decode 2']);
  });

  it('a refused picture does not hold up the next one', async () => {
    await expect(preparePhoto(file('big.jpg', 'image/jpeg', 26 * 1024 * 1024))).rejects.toBeInstanceOf(PhotoPrepError);
    await expect(preparePhoto(file('me.jpg', 'image/jpeg'))).resolves.toBe(encoded);
  });

  it('a picture that never loads is refused after 30 seconds and frees the queue', async () => {
    vi.useFakeTimers();
    try {
      let srcs: string[] = [];
      vi.stubGlobal('Image', class extends FakeImage {
        set src(v: string) {
          srcs.push(v);
          if (srcs.length === 1 || v === '') return;   // the first never fires load or error
          queueMicrotask(() => { this.naturalWidth = 400; this.naturalHeight = 300; this.onload?.(); });
        }
      });
      const stuck = refusal(file('stuck.jpg', 'image/jpeg'));
      const next = preparePhoto(file('next.jpg', 'image/jpeg'));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(srcs).toEqual(['blob:picture']);
      await vi.advanceTimersByTimeAsync(1);
      expect(await stuck).toBe(PHOTO_UNREADABLE);
      expect(srcs[1]).toBe('');                       // the stuck load is cancelled
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture');
      await expect(next).resolves.toBe(encoded);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an encode that never answers is refused after 30 seconds', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(() => {});
      const stuck = refusal(file('x.png', 'image/png'));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await stuck).toBe(PHOTO_UNREADABLE);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a decode that never answers is refused after 30 seconds and frees the queue', async () => {
    vi.useFakeTimers();
    try {
      const srcs: string[] = [];
      let n = 0;
      vi.stubGlobal('Image', class extends FakeImage {
        set src(v: string) {
          srcs.push(v);
          if (v === '') return;
          queueMicrotask(() => { this.naturalWidth = 400; this.naturalHeight = 300; this.onload?.(); });
        }
        decode(): Promise<void> {
          n += 1;
          return n === 1 ? new Promise<void>(() => {}) : Promise.resolve();
        }
      });
      const stuck = refusal(file('stuck.jpg', 'image/jpeg'));
      const next = preparePhoto(file('next.jpg', 'image/jpeg'));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(n).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await stuck).toBe(PHOTO_UNREADABLE);
      expect(srcs).toContain('');
      await expect(next).resolves.toBe(encoded);
    } finally {
      vi.useRealTimers();
    }
  });
});
