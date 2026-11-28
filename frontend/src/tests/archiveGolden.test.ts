// Golden contract of the course archive: a real Download, read by the browser's reader, measures what Download measured.
// To update after a change: GOLDEN_UPDATE=1 pytest tests/test_archive_golden.py, then that file and this one again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readArchive } from '../lib/archive/readArchive';
import { READ_CAPS, ReadError } from '../lib/olx/readExport';
import { blobKey } from '../lib/olx/types';

const GOLDEN = 'src/tests/fixtures/archive-golden';
const fs = () => process.getBuiltinModule('node:fs');

type Numbers = { doc: number; compact: number; unpacked: number; files: { name: string; size: number }[] };
const numbers = (): Numbers => JSON.parse(fs().readFileSync(`${GOLDEN}/numbers.json`, 'utf8')) as Numbers;
const archive = () => new File([fs().readFileSync(`${GOLDEN}/course.tar.gz`)], 'c-v1.tar.gz');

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

describe('the golden course archive', () => {
  it('reads a real Download into the same files and the same compact body length', async () => {
    const n = numbers();
    const res = await readArchive(archive());
    expect(res.body.files).toEqual(n.files);
    expect(new TextEncoder().encode(JSON.stringify(res.body)).length).toBe(n.compact);
    for (const f of n.files) expect(res.blobs.get(blobKey('static', f.name))!.size).toBe(f.size);
    expect(n.files.some((f) => f.name.length === 255)).toBe(true);   // the pax long name
  });

  it("passes at exactly Download's measures and refuses one byte under the text cap", async () => {
    const n = numbers();
    const text = Math.max(n.doc, n.compact);
    await expect(readArchive(archive(), { ...READ_CAPS, jsonBytes: text, decompressed: n.unpacked })).resolves.toBeTruthy();
    await expect(readArchive(archive(), { ...READ_CAPS, jsonBytes: text - 1 })).rejects.toBeInstanceOf(ReadError);
  });
});
