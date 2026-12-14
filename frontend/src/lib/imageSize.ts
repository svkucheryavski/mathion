// A picture's width, height and JPEG rotation from its header, a mirror of backend/mathion/image_size.py.
import { crc32 } from './pngCheck';

export type Picture = { width: number; height: number; rotated: boolean };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = [0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
// Start-of-frame markers; C4 (DHT), C8 (JPG) and CC (DAC) are not frames.
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const PNG_MAX_SIDE = 2 ** 31 - 1;
const MAX_STEPS = 1000;
const EXIF = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
const EXIF_READ = 1024;

const isBare = (m: number) => m === 0x01 || (m >= 0xd0 && m <= 0xd7);
const startsWith = (b: Uint8Array, at: number, sig: number[]) => sig.every((v, i) => b[at + i] === v);

/** Whether Exif data (after its 6-byte header) holds an orientation of 2-8; broken data means no. */
function rotated(tiff: Uint8Array): boolean {
  if (tiff.length < 8) return false;
  const big = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!big && !(tiff[0] === 0x49 && tiff[1] === 0x49)) return false;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, !big) !== 42) return false;
  const ifd = view.getUint32(4, !big);
  if (ifd + 2 > tiff.length) return false;
  const count = view.getUint16(ifd, !big);
  for (let n = 0; n < count; n++) {
    const at = ifd + 2 + 12 * n;
    if (at + 12 > tiff.length) return false;
    if (view.getUint16(at, !big) === 0x0112 && view.getUint16(at + 2, !big) === 3 && view.getUint32(at + 4, !big) === 1) {
      const value = view.getUint16(at + 8, !big);
      return value >= 2 && value <= 8;
    }
  }
  return false;
}

function jpeg(b: Uint8Array): Picture | null {
  let at = 2;
  let steps = 0;
  let turned = false;
  let exifSeen = false; // only the first Exif segment counts
  for (;;) {
    if (b[at] !== 0xff) return null;
    at += 1;
    let marker = b[at++];
    while (marker === 0xff) { // fill bytes before a marker
      if (++steps > MAX_STEPS) return null;
      marker = b[at++];
    }
    if (++steps > MAX_STEPS) return null;
    if (marker === undefined) return null;
    if (marker === 0x00 || marker === 0xd9 || marker === 0xda) return null;
    if (isBare(marker)) continue;
    if (at + 2 > b.length) return null;
    const length = (b[at] << 8) | b[at + 1];
    at += 2;
    if (length < 2) return null;
    if (SOF.has(marker)) {
      if (length < 8 || at + length - 2 > b.length) return null; // too short, or cut off
      const height = (b[at + 1] << 8) | b[at + 2];
      const width = (b[at + 3] << 8) | b[at + 4];
      return { width, height, rotated: turned };
    }
    const room = length - 2 - EXIF.length;
    if (marker === 0xe1 && !exifSeen && room >= 0 && startsWith(b, at, EXIF)) {
      exifSeen = true;
      const from = at + EXIF.length;
      turned = rotated(b.subarray(from, Math.min(from + Math.min(room, EXIF_READ), b.length)));
    }
    at += length - 2;
  }
}

/** Width, height and JPEG rotation, or null when the header is not a readable PNG, GIF or JPEG. */
export function pictureInfo(b: Uint8Array): Picture | null {
  let pic: Picture | null = null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 33 && startsWith(b, 0, PNG) && startsWith(b, 8, IHDR)
    && crc32(b.subarray(12, 29)) === view.getUint32(29)) {
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    if (Math.max(width, height) > PNG_MAX_SIDE) return null;
    pic = { width, height, rotated: false };
  } else if (b.length >= 13 && [0x47, 0x49, 0x46, 0x38].every((v, i) => b[i] === v)
    && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) {
    pic = { width: view.getUint16(6, true), height: view.getUint16(8, true), rotated: false };
  } else if (b[0] === 0xff && b[1] === 0xd8) {
    pic = jpeg(b);
  }
  if (pic === null || pic.width <= 0 || pic.height <= 0) return null;
  return pic;
}
