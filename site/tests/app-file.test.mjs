import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const FILE = 'files/mathion-interactive-apps.md';
const RULES = ['One file', 'Mount into #app-root', 'Fill it', 'Design for 16:9', 'No network', 'Background'];

test('the app file exists', () => assert.ok(existsSync(at(FILE))));

test('the app file states the rules', () => {
  const md = readFileSync(at(FILE), 'utf8');
  for (const s of ['#app-root', '16:9', 'fetch']) assert.ok(md.includes(s), `missing ${s}`);
  for (const h of ['Narrow screens', 'How the person should describe the app', 'Checklist before you answer']) {
    assert.match(md, new RegExp(`^## ${h}\\s*$`, 'm'), `no section: ${h}`);
  }
  assert.ok(md.includes('800 pixels'), 'narrow-screen width');
  assert.ok((md.split('## Checklist before you answer')[1] ?? '').match(/^\d+\. /gm)?.length >= 8, 'checklist items');
  for (const r of RULES) assert.match(md, new RegExp(`^#+ \\d+\\. ${r.replace(/[#:]/g, '\\$&')}\\s*$`, 'm'), `no rule heading: ${r}`);
});

test('the example is one self-contained js block', () => {
  const md = readFileSync(at(FILE), 'utf8');
  const blocks = [...md.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  assert.equal(blocks.length, 1, 'exactly one js block');
  // The editor's own scan (appSourceScan.ts) must find nothing to warn about.
  assert.doesNotMatch(blocks[0], /\b(import|export)\b|\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//);
  assert.match(blocks[0], /app-root/);
});

test('the Authoring page offers the file as a download', () => {
  const html = readFileSync(at('authoring.html'), 'utf8');
  assert.match(html, new RegExp(`<a\\b[^>]*href="${FILE}"[^>]*\\sdownload\\b|<a\\b[^>]*\\sdownload\\b[^>]*href="${FILE}"`));
});
