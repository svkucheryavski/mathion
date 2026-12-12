import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readArchive } from '../lib/archive/readArchive';
import { READ_CAPS, ReadError, type ReadCaps } from '../lib/olx/readExport';
import { blobKey } from '../lib/olx/types';
import { gzip, tar, type TarSpec } from './support/tarWriter';

const MB = 1024 * 1024;
const DOC = { format: 1, made_by: 'cli-v0.9.1', course: { name: 'C', slug: 'c', description: '' },
  version: { label: 'L', info_md: '', max_quiz_attempts: 3 }, blocks: [] };
const JSON_DOC = JSON.stringify(DOC);

beforeEach(() => {
  const { Blob: NodeBlob, File: NodeFile } = process.getBuiltinModule('node:buffer');
  const { DecompressionStream: NodeDS } = process.getBuiltinModule('node:stream/web');
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
  vi.stubGlobal('DecompressionStream', NodeDS);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function read(entries: TarSpec[], opts: { caps?: Partial<ReadCaps>; gz?: boolean } = {}) {
  const raw = tar(entries);
  const bytes = opts.gz === false ? raw : await gzip(raw);
  const file = new File([bytes as Uint8Array<ArrayBuffer>], 'c-v7.tar.gz');
  return readArchive(file, { ...READ_CAPS, ...opts.caps });
}

async function refusal(entries: TarSpec[], opts: Parameters<typeof read>[1] = {}): Promise<string> {
  try {
    await read(entries, opts);
  } catch (e) {
    expect(e).toBeInstanceOf(ReadError);
    return (e as ReadError).message;
  }
  throw new Error('read did not refuse');
}

const doc = (data: string = JSON_DOC): TarSpec => ({ path: 'mathion-course.json', data });

describe('readArchive', () => {
  it('reads the document and the files, sorted by name', async () => {
    const res = await read([doc(), { path: 'assets/b.png', data: 'PNG!' }, { path: 'assets/a.csv', data: '1,2\n' }]);
    expect(res.body.document).toEqual(DOC);
    expect(res.body.files).toEqual([{ name: 'a.csv', size: 4 }, { name: 'b.png', size: 4 }]);
    expect([...res.blobs.keys()].sort()).toEqual([blobKey('static', 'a.csv'), blobKey('static', 'b.png')]);
    expect(await res.blobs.get(blobKey('static', 'b.png'))!.text()).toBe('PNG!');
  });

  it('reads a plain .tar too', async () => {
    const res = await read([doc()], { gz: false });
    expect(res.body.files).toEqual([]);
  });

  it('skips directories and operating-system clutter', async () => {
    const res = await read([
      { path: 'assets/', type: '5' }, doc(), { path: 'assets/.DS_Store', data: 'x' },
      { path: '__MACOSX/assets/._a.png', data: 'x' }, { path: 'assets/a.png', data: 'PNG!' },
    ]);
    expect(res.body.files).toEqual([{ name: 'a.png', size: 4 }]);
  });

  it('keeps files of any size up to 55 MB; the check notes the site limits', async () => {
    const res = await read([doc(), { path: 'assets/big.png', data: 'x'.repeat(30) }, { path: 'assets/b2.csv', data: 'y'.repeat(2 * MB) }]);
    expect(res.body.files).toEqual([{ name: 'b2.csv', size: 2 * MB }, { name: 'big.png', size: 30 }]);
    expect(await res.blobs.get(blobKey('static', 'big.png'))!.text()).toBe('x'.repeat(30));
    expect(res.blobs.get(blobKey('static', 'b2.csv'))!.size).toBe(2 * MB);
  });

  it('keeps a file of exactly 55 MB', async () => {
    const res = await read([doc(), { path: 'assets/edge.bin.png', data: new Uint8Array(55 * MB).fill(0x78) }], { gz: false });
    expect(res.body.files).toEqual([{ name: 'edge.bin.png', size: 55 * MB }]);
    expect(res.blobs.get(blobKey('static', 'edge.bin.png'))!.size).toBe(55 * MB);
  });

  it('refuses a file over 55 MB without reading it', async () => {
    // the header claims 55 MB + 1; the bytes are never read, so the archive need not hold them
    expect(await refusal([doc(), { path: 'assets/big.png', size: 55 * MB + 1, data: 'x' }]))
      .toBe('The file “big.png” is 56 MB; an archive can carry files up to 55 MB.');
  });

  it('refuses a whitespace-only file of any size', async () => {
    expect(await refusal([doc(), { path: 'assets/w.csv', data: ' '.repeat(2 * MB) + '\n' }]))
      .toBe('The file “w.csv” in the archive is empty, so it cannot be uploaded.');
  });

  it('refuses what is not a Mathion archive', async () => {
    expect(await refusal([{ path: 'assets/a.png', data: 'PNG!' }]))
      .toBe('This file is not a Mathion course archive. Pick a .tar.gz file made by Download on a version.');
    expect(await refusal([doc(), { path: 'course.xml', data: '<course/>' }]))
      .toBe('The archive holds “course.xml”, which is not part of a Mathion course archive.');
    expect(await refusal([doc(), { path: 'assets/img/a.png', data: 'PNG!' }]))
      .toBe('The archive holds “assets/img/a.png”, which is not part of a Mathion course archive.');
  });

  it('refuses an unsafe path', async () => {
    expect(await refusal([doc(), { path: '../evil.png', data: 'x' }]))
      .toBe('The archive has an entry with an unsafe path, so it was not read.');
  });

  it('refuses a damaged or doubled document', async () => {
    const damaged = 'mathion-course.json is damaged, so the archive cannot be imported.';
    expect(await refusal([doc('{"format": 1')])).toBe(damaged);
    expect(await refusal([doc(), doc()])).toBe(damaged);
    expect(await refusal([{ path: 'mathion-course.json', data: new Uint8Array([0x7b, 0xff, 0x7d]) }])).toBe(damaged);
  });

  it('refuses a document that is not an object, too deep, or holds a number out of range', async () => {
    const damaged = 'mathion-course.json is damaged, so the archive cannot be imported.';
    for (const bad of ['[]', 'null', '"x"', '3']) expect(await refusal([doc(bad)])).toBe(damaged);
    const deep = JSON.stringify({ ...DOC, extra: JSON.parse('['.repeat(100) + ']'.repeat(100)) });
    expect(await refusal([doc(deep)])).toBe(damaged);
    expect(await refusal([doc(JSON_DOC.replace('"max_quiz_attempts":3', '"max_quiz_attempts":1e400'))])).toBe(damaged);
  });

  it('reads a document with a very long array', async () => {
    const big = JSON.stringify({ ...DOC, extra: new Array(200000).fill(0) });
    const res = await read([doc(big)]);
    expect((res.body.document as { extra: number[] }).extra).toHaveLength(200000);
  });

  it('reads files placed before the document', async () => {
    const res = await read([{ path: 'assets/a.csv', data: '1,2\n' }, doc()]);
    expect(res.body.files).toEqual([{ name: 'a.csv', size: 4 }]);
  });

  it('names nothing archive-specific when there is no document', async () => {
    const notArchive = 'This file is not a Mathion course archive. Pick a .tar.gz file made by Download on a version.';
    expect(await refusal([{ path: 'c/course.xml', data: '<course/>' }])).toBe(notArchive);
    expect(await refusal([{ path: 'assets/e.csv', data: '' }])).toBe(notArchive);
    expect(await refusal([{ path: 'assets/a.png', data: 'P' }, { path: 'assets/a.png', data: 'P' }])).toBe(notArchive);
  });

  it('refuses a lone surrogate in the document', async () => {
    const bad = JSON_DOC.replace('"L"', '"x\\ud800y"');
    expect(await refusal([doc(bad)])).toBe('mathion-course.json holds text that is not valid (Version: label), so the archive cannot be imported.');
    const badKey = JSON_DOC.replace('"made_by"', '"m\\udc00"');
    expect(await refusal([doc(badKey)])).toBe('mathion-course.json holds text that is not valid (a field name), so the archive cannot be imported.');
    const deep = JSON.stringify({ ...DOC, blocks: [{ title: 'B', slug: 'b', info: '', sequences: [{ title: 'S', slug: 's',
      items: [{ title: 'I', questions: [{ options: [{ text: 'a' }, { text: 'PLACE' }] }] }] }] }] }).replace('PLACE', '\\ud800');
    expect(await refusal([doc(deep)]))
      .toBe('mathion-course.json holds text that is not valid (Block 1 › Sequence 1 › Item 1 › Question 1 › Option 2: text), so the archive cannot be imported.');
    const board = JSON.stringify({ ...DOC, blocks: [{ title: 'B', slug: 'b', info: '', sequences: [{ title: 'S', slug: 's',
      items: [{ title: 'I', questions: [{ board: { items: [{ text: 'PLACE' }] } }] }] }] }] }).replace('PLACE', '\\ud800');
    expect(await refusal([doc(board)]))
      .toBe('mathion-course.json holds text that is not valid (Block 1 › Sequence 1 › Item 1 › Question 1: board.items.0.text), so the archive cannot be imported.');
    const odd = JSON.stringify({ ...DOC, extra: { constructor: ['PLACE'] } }).replace('PLACE', '\\ud800');
    expect(await refusal([doc(odd)]))
      .toBe('mathion-course.json holds text that is not valid (The archive: extra.constructor.0), so the archive cannot be imported.');
    const longKey = 'k'.repeat(300);
    const long = JSON.stringify({ ...DOC, [longKey]: 'PLACE' }).replace('PLACE', '\\ud800');
    expect(await refusal([doc(long)]))
      .toBe(`mathion-course.json holds text that is not valid (The archive: ${'k'.repeat(100)}), so the archive cannot be imported.`);
  });

  it('refuses a body over the text cap even when the document fits', async () => {
    const files = Array.from({ length: 30 }, (_, i) => ({ path: `assets/f${i}.csv`, data: '1' }));
    const cap = new TextEncoder().encode(JSON_DOC).length + 50;
    expect(await refusal([doc(), ...files], { caps: { jsonBytes: cap } }))
      .toBe('The course text is too large to send (over 40 MB), so it cannot be imported.');
  });

  it('refuses a document over the text cap', async () => {
    expect(await refusal([doc()], { caps: { jsonBytes: 10 } }))
      .toBe('The course text is too large to send (over 40 MB), so it cannot be imported.');
  });

  it('refuses a doubled, empty or long-named file', async () => {
    expect(await refusal([doc(), { path: 'assets/a.png', data: 'P' }, { path: 'assets/a.png', data: 'P' }]))
      .toBe('The archive holds the file “a.png” twice.');
    expect(await refusal([doc(), { path: 'assets/e.csv', data: '' }]))
      .toBe('The file “e.csv” in the archive is empty, so it cannot be uploaded.');
    expect(await refusal([doc(), { path: 'assets/w.js', data: ' \n\t ' }]))
      .toBe('The file “w.js” in the archive is empty, so it cannot be uploaded.');
    const long = `${'n'.repeat(260)}.png`;
    expect(await refusal([doc(), { path: `assets/${long}`, longName: true, data: 'P' }]))
      .toMatch(/^The file “n+…” has a name longer than 255 characters, so it cannot be uploaded\.$/);
  });

  it('refuses too many files', async () => {
    expect(await refusal([doc(), { path: 'assets/a.csv', data: '1' }, { path: 'assets/b.csv', data: '2' }],
      { caps: { fileEntries: 1 } }))
      .toBe('The archive holds more than 20 000 files, so it cannot be imported.');
  });

  it('names the .tar fallback when the browser cannot unpack .tar.gz', async () => {
    const bytes = await gzip(tar([doc()]));
    vi.stubGlobal('DecompressionStream', undefined);
    await expect(readArchive(new File([bytes as Uint8Array<ArrayBuffer>], 'c.tar.gz')))
      .rejects.toThrow('This browser cannot open .tar.gz files. Update it, or unpack the archive and pick the .tar file.');
  });

  it('refuses a truncated or damaged archive', async () => {
    const whole = await gzip(tar([doc(), { path: 'assets/a.png', data: 'x'.repeat(2000) }]));
    const file = (b: Uint8Array) => new File([b as Uint8Array<ArrayBuffer>], 'c.tar.gz');
    await expect(readArchive(file(tar([doc()], { end: false }).slice(0, 700))))
      .rejects.toThrow('The archive ends too early. Download it again.');
    await expect(readArchive(file(whole.slice(0, whole.length - 30))))
      .rejects.toThrow(/^The archive (ends too early|is damaged)\. Download it again\.$/);
  });
});

describe('readArchive, a re-packed folder', () => {
  it('says the document sits inside a folder', async () => {
    expect(await refusal([{ path: 'course/mathion-course.json', data: JSON_DOC }, { path: 'course/assets/a.png', data: 'P' }]))
      .toBe('The archive has mathion-course.json inside the folder “course”. Pick the .tar.gz file made by Download, not a re-packed folder.');
  });
});
