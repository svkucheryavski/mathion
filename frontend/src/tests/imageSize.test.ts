// The browser's picture reader on the set the server's reader is tested on too.
import { expect, it } from 'vitest';
import { pictureInfo } from '../lib/imageSize';

const SET = '../backend/tests/fixtures/pictures';
const fs = () => process.getBuiltinModule('node:fs');
const expected: Record<string, [number, number, boolean] | null> = JSON.parse(fs().readFileSync(`${SET}/expected.json`, 'utf8'));

it('browser reader matches the shared set', () => {
  expect(Object.keys(expected)).toHaveLength(59);
  for (const [name, want] of Object.entries(expected)) {
    const got = pictureInfo(new Uint8Array(fs().readFileSync(`${SET}/${name}`)));
    expect(got === null ? null : [got.width, got.height, got.rotated], name).toEqual(want);
  }
});

it('reads nothing from no bytes', () => expect(pictureInfo(new Uint8Array())).toBeNull());
