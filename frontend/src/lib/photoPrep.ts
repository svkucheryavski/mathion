// Spec §7: the browser turns a chosen picture into a 256×256 JPEG of its middle square.

export const PHOTO_TOO_BIG_FILE = 'Choose a photo under 25 MB.';
export const PHOTO_TOO_MANY_PIXELS = 'This picture is too large. Choose a smaller photo.';
export const PHOTO_UNREADABLE = "This picture can't be read. Choose a JPEG or PNG photo.";

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_PIXELS = 60_000_000;
const SIZE = 256;
const QUALITY = 0.85;
const STEP_LIMIT_MS = 30_000;   // a browser may cancel a load without telling

/** A refusal whose message is the sentence to show. */
export class PhotoPrepError extends Error {}

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.onload = img.onerror = null;
      img.src = '';                 // cancel the load
      reject(new PhotoPrepError(PHOTO_UNREADABLE));
    }, STEP_LIMIT_MS);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); reject(new PhotoPrepError(PHOTO_UNREADABLE)); };
    img.src = url;
  });
}

function decode(img: HTMLImageElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      img.src = '';                 // cancel the decode
      reject(new PhotoPrepError(PHOTO_UNREADABLE));
    }, STEP_LIMIT_MS);
    img.decode().then(
      () => { clearTimeout(timer); resolve(); },
      () => { clearTimeout(timer); reject(new PhotoPrepError(PHOTO_UNREADABLE)); },
    );
  });
}

function encode(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), STEP_LIMIT_MS);
    canvas.toBlob((b) => { clearTimeout(timer); resolve(b); }, 'image/jpeg', QUALITY);
  });
}

// One picture at a time across the app: a phone cannot hold two large ones decoded.
let queue: Promise<unknown> = Promise.resolve();

export function preparePhoto(file: File): Promise<Blob> {
  const run = queue.then(() => prepare(file));
  queue = run.catch(() => undefined);
  return run;
}

async function prepare(file: File): Promise<Blob> {
  if (file.size > MAX_BYTES) throw new PhotoPrepError(PHOTO_TOO_BIG_FILE);
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) throw new PhotoPrepError(PHOTO_UNREADABLE);
  const url = URL.createObjectURL(file);
  try {
    // An <img> applies the photo's rotation; a huge picture is refused before it is drawn.
    const img = await load(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) throw new PhotoPrepError(PHOTO_UNREADABLE);
    if (w * h > MAX_PIXELS) throw new PhotoPrepError(PHOTO_TOO_MANY_PIXELS);
    await decode(img);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new PhotoPrepError(PHOTO_UNREADABLE);
    ctx.fillStyle = '#fff';             // a transparent PNG must not turn black
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const side = Math.min(w, h);
    ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
    const blob = await encode(canvas);
    // A browser without a JPEG encoder answers PNG.
    if (!blob || blob.type !== 'image/jpeg') throw new PhotoPrepError(PHOTO_UNREADABLE);
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}
