import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('..', import.meta.url));
const NAV = ['authoring.html', 'teaching.html', 'learning.html', 'running.html', 'developing.html'];
const GITHUB = 'https://github.com/svkucheryavski/mathion';
const FOOTER = 'Mathion is open source (Apache License 2.0). Source code and bug reports: GitHub.';
// Pages the nav links to before their task writes them; Task 6 empties this list.
const NOT_YET = new Set(NAV.filter((p) => !existsSync(join(site, p))));

const pages = readdirSync(site).filter((f) => f.endsWith('.html'));
const read = (f) => readFileSync(join(site, f), 'utf8');
const shotFiles = new Set(JSON.parse(read('shots.json')).shots.map((s) => s.file));

function text(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
// Double-quoted, single-quoted or bare attribute values.
const attrs = (html, name) =>
  [...html.matchAll(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'g'))].map(
    (m) => m[1] ?? m[2] ?? m[3],
  );
const local = (ref) => !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
// The inner html of the element whose id is given, up to its closing tag.
function byId(html, id) {
  const open = html.match(new RegExp(`<(\\w+)[^>]*\\sid="${id}"[^>]*>`));
  if (!open) return '';
  const tag = open[1];
  let depth = 1;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
  re.lastIndex = open.index + open[0].length;
  for (let m; (m = re.exec(html)); ) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.index + open[0].length, m.index);
  }
  return '';
}
const ids = (html) => new Set(attrs(html, 'id'));
// The picture addresses in every srcset.
const srcset = (html) => attrs(html, 'srcset').flatMap((v) => v.split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean));

test('there is a home page', () => assert.ok(pages.includes('index.html')));

for (const page of pages) {
  const html = read(page);

  test(`${page}: title, language and nav`, () => {
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<title>[^<]+<\/title>/);
    const nav = html.match(/<nav class="top"[\s\S]*?<\/nav>/);
    assert.ok(nav, 'no top nav');
    for (const p of NAV) assert.ok(nav[0].includes(`href="${p}"`), `nav lacks ${p}`);
    assert.ok(nav[0].includes(`href="${GITHUB}"`), 'nav lacks GitHub');
    const marked = [...nav[0].matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g)].map((m) => attrs(m[0], 'href')[0]);
    assert.deepEqual(marked, NAV.includes(page) ? [page] : [], 'the current page is marked, and only it');
  });

  test(`${page}: local links and pictures exist`, () => {
    for (const ref of [...attrs(html, 'href'), ...attrs(html, 'src'), ...srcset(html)]) {
      if (/^(https?:|mailto:)/.test(ref)) continue;
      const [file, anchor] = ref.split('#');
      if (NOT_YET.has(file)) continue;
      const target = file || page;
      assert.ok(existsSync(join(site, target)), `${ref}: no ${target}`);
      if (anchor) assert.ok(ids(read(target)).has(anchor), `${ref}: no id ${anchor} in ${target}`);
      if (file.startsWith('img/')) assert.ok(shotFiles.has(file.slice(4)), `${ref} is not in shots.json`);
    }
  });

  test(`${page}: pictures have alt text`, () => {
    for (const img of html.match(/<img\b[^>]*>/g) ?? []) {
      assert.ok((attrs(img, 'alt')[0] ?? '').trim(), img);
    }
  });

  test(`${page}: links are https and everything loads from the site`, () => {
    for (const ref of attrs(html, 'href')) assert.ok(local(ref) || /^(https|mailto):/.test(ref), ref);
    for (const ref of [...attrs(html, 'src'), ...srcset(html)]) assert.ok(local(ref), `loads from elsewhere: ${ref}`);
    for (const tag of html.match(/<link\b[^>]*>/g) ?? []) {
      const href = attrs(tag, 'href')[0];
      assert.ok(href && local(href), tag);
    }
    assert.doesNotMatch(html, /<style|\sstyle\s*=/, 'styles belong in site.css');
  });

  test(`${page}: copy buttons point at a command`, () => {
    const id = ids(html);
    for (const ref of attrs(html, 'data-copy')) assert.ok(id.has(ref), `data-copy ${ref} has no id`);
  });

  test(`${page}: a gallery has its parts and a caption per picture`, () => {
    if (!html.includes('data-gallery')) return;
    for (const part of ['class="slides"', 'class="caption"', 'class="dots"', 'arrow prev', 'arrow next']) {
      assert.ok(html.includes(part), `gallery lacks ${part}`);
    }
    const list = html.match(/<ul class="slides">([\s\S]*?)<\/ul>/)?.[1] ?? '';
    const slides = list.match(/<li\b[^>]*>/g) ?? [];
    assert.ok(slides.length > 1, 'no slides');
    for (const li of slides) assert.ok((attrs(li, 'data-caption')[0] ?? '').trim(), li);
  });

  test(`${page}: footer text`, () => {
    const footer = html.match(/<footer[\s\S]*?<\/footer>/);
    assert.ok(footer, 'no footer');
    assert.equal(text(footer[0]).replace(/\s+/g, ' ').trim(), FOOTER);
  });
}

test('the Teaching and Taking a course pages exist', () => {
  for (const p of ['teaching.html', 'learning.html']) assert.ok(pages.includes(p), `no ${p}`);
});

test('students read of only one mini-project deadline', () => {
  // Raw html, so alt text and attributes count too.
  const html = read('learning.html');
  for (const word of [/hard\s+deadline/i, /soft\s+deadline/i, /\bgrace\b(?!\s+mensah)/i]) assert.doesNotMatch(html, word);
});

test('the stylesheet loads nothing from elsewhere', () => {
  for (const [, ref] of read('assets/site.css').matchAll(/url\(\s*['"]?([^'")]+)/g)) assert.ok(local(ref), ref);
  assert.doesNotMatch(read('assets/site.css'), /@import/);
});

test('home keeps the install and key check of the live page', () => {
  const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
  const install = text(byId(html, 'install'));
  const verify = text(byId(html, 'verify'));
  for (const s of [
    'curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh | sudo sh',
    'curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh -o install.sh',
    'sudo sh install.sh',
  ]) assert.ok(install.includes(s), `#install lacks: ${s}`);
  for (const s of [
    "sed -n '/BEGIN PGP PUBLIC KEY BLOCK/,/END PGP PUBLIC KEY BLOCK/p' install.sh | gpg --show-keys",
    'F006 02DF E1BF 8CD2 B321  FC72 AD21 D4AD 294C 31A0',
    'F00602DFE1BF8CD2B321FC72AD21D4AD294C31A0',
    'If it prints a different fingerprint, stop.',
  ]) assert.ok(verify.includes(s), `#verify lacks: ${s}`);
  for (const tag of byId(html, 'install').match(/<[^>]+>/g) ?? []) {
    assert.doesNotMatch(tag, /\shidden(?=[\s>=\/])|display:\s*none|visually-hidden/, `install text is hidden: ${tag}`);
  }
});
