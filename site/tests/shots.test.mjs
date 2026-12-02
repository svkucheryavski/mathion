import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('..', import.meta.url));
const imgDir = join(site, 'img');
const KEYS = ['file', 'as', 'path', 'width', 'height', 'element', 'online', 'caption'];

function shots() {
  return JSON.parse(readFileSync(join(site, 'shots.json'), 'utf8')).shots;
}

test('every shot has the keys, a unique .png file and a known width', () => {
  const list = shots();
  assert.ok(list.length > 0);
  for (const s of list) {
    for (const k of KEYS) assert.ok(k in s, `${s.file}: missing ${k}`);
    assert.match(s.file, /^[a-z0-9-]+\.png$/);
    assert.ok([1280, 400].includes(s.width), `${s.file}: width ${s.width}`);
    assert.ok(Number.isInteger(s.height) && s.height > 0, `${s.file}: height`);
    assert.ok(s.element === null || typeof s.element === 'string', `${s.file}: element`);
    assert.equal(typeof s.caption, 'string');
  }
  const files = list.map((s) => s.file);
  assert.equal(new Set(files).size, files.length, 'file names repeat');
});

test('every shot is a made-up account and an app address', () => {
  for (const s of shots()) {
    assert.match(s.as, /@example\.org$/, s.file);
    assert.ok(s.path.startsWith('/'), s.file);
  }
});

test('only the video shot needs the internet', () => {
  const online = shots().filter((s) => s.online === true);
  assert.equal(online.length, 1);
  assert.match(online[0].path, /\{item:[^}]*\/how-much-sugar-in-apples\}/);
  assert.ok(shots().every((s) => typeof s.online === 'boolean'));
});

test('img holds exactly the listed pictures', () => {
  const listed = shots().map((s) => s.file).sort();
  const present = readdirSync(imgDir).filter((f) => !f.startsWith('.')).sort();
  assert.deepEqual(present, listed);
});

test('the pictures stay under 8 MB together', () => {
  const total = readdirSync(imgDir).reduce((n, f) => n + statSync(join(imgDir, f)).size, 0);
  assert.ok(total < 8 * 1024 * 1024, `img is ${(total / 1048576).toFixed(1)} MB`);
});

test('no two pictures are the same', () => {
  const seen = new Map();
  for (const f of readdirSync(imgDir)) {
    const sum = createHash('sha256').update(readFileSync(join(imgDir, f))).digest('hex');
    assert.ok(!seen.has(sum), `${f} is the same picture as ${seen.get(sum)}`);
    seen.set(sum, f);
  }
});

test('capture gives the made-up site an https address', () => {
  const py = readFileSync(join(site, 'tools', 'capture.py'), 'utf8');
  assert.match(py, /MATHION_BASE_URL="https:\/\/[a-z.-]+\.example\.org"/);
});

test("capture keeps the owner's own pictures", () => {
  const own = shots().filter((s) => s.own === true).map((s) => s.file).sort();
  assert.deepEqual(own, ['feat-equations.png', 'feat-quiz.png']);
  for (const s of shots()) assert.ok(!('own' in s) || s.own === true, `${s.file}: own is true or absent`);
  const py = readFileSync(join(site, 'tools', 'capture.py'), 'utf8');
  assert.match(py, /if not s\.get\("own"\)/, 'capture.py skips own pictures');
});
