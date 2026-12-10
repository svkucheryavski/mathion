import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('..', import.meta.url));
const NAV = ['index.html', 'authoring.html', 'teaching.html', 'learning.html', 'running.html', 'developing.html'];
const GITHUB = 'https://github.com/svkucheryavski/mathion';
const BETA = 'Mathion is in beta: an update can still change or break how things work. Do not use it in production yet.';
const FOOTER = 'Author: Sergey Kucheryavskiy. Mathion is open source (Apache License 2.0). Source code and bug reports: GitHub.';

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
// GitHub Pages is case-sensitive, macOS is not: compare each name exactly.
function existsExact(rel) {
  let dir = site;
  for (const part of rel.split('/')) {
    if (!existsSync(dir) || !readdirSync(dir).includes(part)) return false;
    dir = join(dir, part);
  }
  return true;
}
// The release key's fingerprint, as deploy/install.sh pins it.
const FPR = readFileSync(join(site, '..', 'deploy/install.sh'), 'utf8').match(/^EXPECTED_PRIMARY_FPR="([0-9A-F]{40})"/m)[1];
// The stylesheet without comments, so selectors read cleanly.
const css = () => read('assets/site.css').replace(/\/\*[\s\S]*?\*\//g, '');
const FPR_SPACED = (() => { const g = FPR.match(/.{4}/g); return `${g.slice(0, 5).join(' ')}  ${g.slice(5).join(' ')}`; })();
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
// The page's own text, without the shared nav and footer.
const mainOf = (html) => html.match(/<main[\s\S]*?<\/main>/)?.[0] ?? '';
// The html from the element with id `from` up to the element with id `to`.
function between(html, from, to) {
  const a = html.indexOf(`id="${from}"`);
  const b = html.indexOf(`id="${to}"`, a);
  return a < 0 || b < 0 ? '' : html.slice(a, b);
}
// The picture addresses in every srcset.
const srcset = (html) => attrs(html, 'srcset').flatMap((v) => v.split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean));

test('all six pages exist', () => {
  for (const p of NAV) assert.ok(pages.includes(p), `no ${p}`);
});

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
    assert.deepEqual(marked, [page], 'the current page is marked, and only it');
    assert.equal(attrs(nav[0], 'href')[0], 'index.html', 'Home comes first');
  });

  test(`${page}: the beta notice follows the header`, () => {
    const note = html.match(/<\/header>\s*<aside class="beta-note" aria-label="Beta notice">([\s\S]*?)<\/aside>/);
    assert.ok(note, 'no beta notice right after the header');
    // The wrap holds it all; only the sign is hidden, and it is drawn as text, not emoji.
    assert.equal(note[1], `<div class="wrap"><span aria-hidden="true">⚠&#xFE0E;</span> ${BETA}</div>`);
  });

  test(`${page}: local links and pictures exist`, () => {
    for (const ref of [...attrs(html, 'href'), ...attrs(html, 'src'), ...srcset(html)]) {
      if (/^(https?:|mailto:)/.test(ref)) continue;
      const [file, anchor] = ref.split('#');
      const target = file || page;
      assert.ok(existsExact(target), `${ref}: no ${target} (names are case-sensitive)`);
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

  test(`${page}: table headers and labels work for screen readers`, () => {
    assert.doesNotMatch(html, /<th>\s*<\/th>/, 'an empty header cell');
    for (const body of html.match(/<tbody>[\s\S]*?<\/tbody>/g) ?? []) {
      for (const th of body.match(/<th\b[^>]*>/g) ?? []) assert.match(th, /scope="row"/, th);
    }
    for (const tag of html.match(/<[a-z]+\b[^>]*\saria-label=[^>]*>/g) ?? []) {
      assert.match(tag, /^<(a|aside|button|nav|section)\b|\srole=/, `aria-label has no effect here: ${tag}`);
    }
  });

  if (page !== 'running.html') {
    test(`${page}: the install command and key are only on Running a server`, () => {
      assert.doesNotMatch(html, new RegExp(`\\bcurl\\s|${FPR.slice(0, 4)}\\s*${FPR.slice(4, 8)}`));
    });
  }

  test(`${page}: footer text`, () => {
    const footer = html.match(/<footer[\s\S]*?<\/footer>/);
    assert.ok(footer, 'no footer');
    assert.equal(text(footer[0]).replace(/\s+/g, ' ').trim(), FOOTER);
  });
}

test('students read of only one mini-project deadline', () => {
  // Raw html, so alt text and attributes count too.
  const html = read('learning.html');
  for (const word of [/hard\s+deadline/i, /soft\s+deadline/i, /\bgrace\b(?!\s+mensah)/i]) assert.doesNotMatch(html, word);
});

test('running links to the self-hosting guide', () => {
  assert.ok(attrs(read('running.html'), 'href').includes(`${GITHUB}/blob/main/docs/self-hosting.md`));
});

test('home points to the install on Running a server', () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /class="cmd"/, 'Home has a command block');
  assert.ok(attrs(byId(html, 'install'), 'href').includes('running.html#installing'), '#install lacks the link');
});

test('ids are unique on every page', () => {
  for (const page of pages) {
    const all = attrs(read(page), 'id');
    const twice = all.filter((id, i) => all.indexOf(id) !== i);
    assert.deepEqual(twice, [], `${page}: ids used twice`);
  }
});

test('the contents menu follows the order of the sections', () => {
  for (const page of pages) {
    const html = read(page);
    const toc = html.match(/<nav class="toc"[\s\S]*?<\/nav>/);
    if (!toc) continue;
    const listed = attrs(toc[0], 'href').map((h) => h.slice(1));
    const sections = [...mainOf(html).matchAll(/<h2\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(listed, sections, `${page}: menu order`);
  }
});

test('pictures state the shape of their files', () => {
  for (const page of pages) {
    for (const tag of read(page).match(/<img\b[^>]*>/g) ?? []) {
      const src = attrs(tag, 'src')[0];
      let w, h;
      if (src.endsWith('.png')) {
        const png = readFileSync(join(site, src));
        [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      } else if (src.endsWith('.svg')) {
        [, , w, h] = read(src).match(/viewBox="([^"]+)"/)[1].trim().split(/[\s,]+/).map(Number);
      } else continue;
      const [aw, ah] = [Number(attrs(tag, 'width')[0]), Number(attrs(tag, 'height')[0])];
      assert.ok(Math.abs(aw / ah - w / h) < 0.01 * (w / h), `${page}: ${src} is ${w}x${h}, the page says ${aw}x${ah}`);
    }
  }
});

test('every page with copy buttons loads their script', () => {
  for (const page of pages) {
    const html = read(page);
    if (html.includes('data-copy=')) assert.match(html, /<script type="module" src="assets\/gallery\.js"><\/script>/, page);
  }
});

test('the self-hosting guide names where the fingerprint is published', () => {
  const md = readFileSync(join(site, '..', 'docs/self-hosting.md'), 'utf8');
  assert.ok(md.includes('https://mathion.org/running.html#verify'));
});

test('the beta notice keeps its tint and line, and wraps', () => {
  // Every rule that names .beta-note, as written: an added padding, font-size or no-wrap fails here.
  const rules = [...css().matchAll(/([^{}]*\.beta-note[^{}]*)\{([^}]*)\}/g)].map(([, sel, body]) => [
    sel.trim(),
    body.trim().replace(/\s+/g, ' '),
  ]);
  assert.deepEqual(rules, [
    ['.beta-note', 'background: var(--gold-soft); border-bottom: 1px solid var(--gold); color: var(--text); font-size: 0.9375rem; text-align: center;'],
    ['.beta-note .wrap', 'padding-top: 0.5em; padding-bottom: 0.5em;'],
  ]);
  assert.match(css(), /--gold-soft\s*:\s*#FDF4DF\s*;/, 'the tint is defined');
});

test('the readme says it is a beta under its title', () => {
  const readme = readFileSync(join(site, '..', 'README.md'), 'utf8');
  assert.match(readme, /^# Mathion\n\n> \*\*Beta\.\*\* An update can still change or break how things work\. Do not use\n> Mathion in production yet\.\n\n[^>\s]/, 'a blank line ends the quote');
});

test('the readme and the guide point to the site at mathion.org', () => {
  for (const f of ['README.md', 'docs/self-hosting.md']) {
    const text = readFileSync(join(site, '..', f), 'utf8');
    assert.ok(!text.includes('svkucheryavski.github.io'), f);
  }
  assert.ok(readFileSync(join(site, '..', 'README.md'), 'utf8').includes('https://mathion.org/'));
});

// The package names each dependency list declares.
function dependencies() {
  const repo = join(site, '..');
  const py = readFileSync(join(repo, 'backend/pyproject.toml'), 'utf8').match(/^dependencies\s*=\s*\[([\s\S]*?)^\]/m)[1];
  const python = [...py.matchAll(/"([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
  const npm = Object.keys(JSON.parse(readFileSync(join(repo, 'frontend/package.json'), 'utf8')).dependencies ?? {});
  const mod = readFileSync(join(repo, 'cli/go.mod'), 'utf8');
  const go = [...mod.matchAll(/^require\s*\(([\s\S]*?)^\)/gm)]
    .flatMap((m) => m[1].split('\n'))
    .concat([...mod.matchAll(/^require\s+([^\s(].*)$/gm)].map((m) => m[1]))
    .filter((l) => l.trim() && !l.includes('// indirect'))
    .map((l) => l.trim().split(/\s+/)[0]);
  return { python, npm, go };
}

test('developing thanks every direct dependency with a link', () => {
  const thanks = between(read('developing.html'), 'thanks', 'forking');
  const links = [...thanks.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);
  const linked = links.filter((a) => /^https:\/\/\S+$/.test(attrs(a, 'href')[0] ?? '')).map((a) => text(a).trim().toLowerCase());
  const { python, npm, go } = dependencies();
  assert.ok(python.length > 5 && npm.length > 0 && go.length > 2, 'dependency lists not read');
  for (const name of [...python, ...npm, ...go]) {
    assert.ok(linked.includes(name.toLowerCase()), `no link names ${name}`);
  }
});

test('developing names the license, links to the issues and declines pull requests', () => {
  const main = mainOf(read('developing.html'));
  assert.ok(text(main).includes('Apache License 2.0'), 'the license is not named outside the footer');
  assert.ok(attrs(main, 'href').includes(`${GITHUB}/blob/main/LICENSE`), 'no link to the license');
  assert.ok(attrs(main, 'href').includes(`${GITHUB}/issues`), 'no link to GitHub Issues');
  assert.match(text(main), /pull requests are not accepted/i);
});

test('the long pages keep the side gutters and the top padding', () => {
  const rules = [...css().matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  for (const r of rules.filter((r) => r.sel === '.doc')) {
    assert.doesNotMatch(r.body, /padding(-left|-right)?\s*:/, `.doc must not set side padding: ${r.body}`);
  }
  const wraps = rules.filter((r) => r.sel === '.wrap');
  for (const r of wraps.slice(1)) assert.doesNotMatch(r.body, /padding\s*:/, `a later .wrap must not reset all padding: ${r.body}`);
});

test('Taking a course shows the desktop layout only', () => {
  for (const tag of read('learning.html').match(/<img src="img\/[^>]*>/g)) {
    assert.ok(Number(attrs(tag, 'width')[0]) >= 1024, `not a desktop picture: ${tag.slice(0, 60)}`);
  }
});

test('every picture in img/ is shown on a page', () => {
  const html = pages.map(read).join('\n');
  for (const f of readdirSync(join(site, 'img')).filter((f) => !f.startsWith('.'))) assert.ok(html.includes(`img/${f}"`), `${f} is not used`);
});

test('text and spacing in em, widths and heights in px', () => {
  // The screen-reader helper keeps its 1px box.
  const text = css().replace(/\.visually-hidden\s*\{[^}]*\}/, '');
  const spacing = /^(font-size|font|line-height|margin(-(top|right|bottom|left))?|padding(-(top|right|bottom|left))?|gap|row-gap|column-gap)$/;
  const box = /^((min-|max-)?(width|height)|grid-template-columns)$/;
  const rest = text.replace(/(^|\})\s*body\s*\{[^}]*\}/, '$1');
  for (const [, prop, value] of rest.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/g)) {
    if (spacing.test(prop)) assert.doesNotMatch(value, /\dpx\b/, `${prop}: ${value.trim()}`);
    if (box.test(prop)) assert.doesNotMatch(value, /\d(r?em)\b/, `${prop}: ${value.trim()}`);
  }
  const body = text.match(/(^|\})\s*body\s*\{([^}]*)\}/)[2];
  assert.match(body, /font-size\s*:\s*16px\s*;/, 'body sets the base size in px');
});

test('every class in the stylesheet is used', () => {
  const sheet = css().replace(/url\([^)]*\)/g, '');
  const html = pages.map(read).join('\n');
  const js = read('assets/gallery.js');
  const names = new Set([
    ...[...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)),
    ...[...js.matchAll(/className = '([^']*)'|classList\.add\('([^']*)'\)/g)].flatMap((m) => (m[1] ?? m[2]).split(/\s+/)),
  ]);
  for (const name of new Set([...sheet.matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]))) {
    assert.ok(names.has(name), `.${name} is not used`);
  }
});

test('the stylesheet loads nothing from elsewhere', () => {
  for (const [, ref] of read('assets/site.css').matchAll(/url\(\s*['"]?([^'")]+)/g)) assert.ok(local(ref), ref);
  assert.doesNotMatch(read('assets/site.css'), /@import/);
});

test('running keeps the install and key check of the live page', () => {
  const html = read('running.html').replace(/<!--[\s\S]*?-->/g, '');
  const section = between(html, 'installing', 'https');
  const install = text(section);
  const verify = text(byId(html, 'verify'));
  for (const s of [
    'curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh | sudo sh',
    'curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh -o install.sh',
    'sudo sh install.sh',
  ]) assert.ok(install.includes(s), `#install lacks: ${s}`);
  for (const s of [
    "sed -n '/BEGIN PGP PUBLIC KEY BLOCK/,/END PGP PUBLIC KEY BLOCK/p' install.sh | gpg --show-keys",
    FPR_SPACED,
    FPR,
    'If it prints a different fingerprint, stop.',
  ]) assert.ok(verify.includes(s), `#verify lacks: ${s}`);
  assert.equal(text(byId(html, 'cmd-install')).trim(),
    'curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh | sudo sh', 'the install command');
  assert.equal(text(byId(html, 'cmd-read')).trim(), [
    'curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh -o install.sh',
    '# review what it does',
    'less install.sh',
    'sudo sh install.sh',
  ].join('\n'), 'the read-it commands, line for line');
  for (const tag of section.match(/<[^>]+>/g) ?? []) {
    assert.doesNotMatch(tag, /\shidden(?=[\s>=\/])|display:\s*none|visually-hidden/, `install text is hidden: ${tag}`);
  }
});

test('teaching says progress belongs to the course version, not the run', () => {
  const t = text(read('teaching.html')).replace(/\s+/g, ' ');
  assert.ok(!t.includes('students, progress and reports'), 'a run does not own progress');
  assert.ok(t.includes("A student's progress belongs to the course version"), 'progress belongs to the version');
});
