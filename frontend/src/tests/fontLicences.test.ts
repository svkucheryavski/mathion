// @vitest-environment node
// The app's fonts ship with their OFL licence texts (backlog: plex-fonts-without-ofl-text).
import { describe, it, expect } from 'vitest';
import { fontLicences } from '../lib/fontLicences';

const fonts = Object.keys(import.meta.glob('../styles/fonts/*.woff2'));
const texts = import.meta.glob('../styles/fonts/*-OFL.txt', {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;

// Each font family, its licence text, and that text's SHA-256.
const families: [prefix: string, licence: string, names: string, sha256: string][] = [
  ['ibm-plex-', 'IBMPlex-OFL.txt', 'Reserved Font Name "Plex"', 'ab7cd8e2999cd65d940ef40ee47210307d1140911166fc172254c5fead19f685'],
  ['STIXTwoMath-', 'STIXTwoMath-OFL.txt', 'STIX', '0c8825913b60d858aacdb33c4ca6660a7d64b0d6464702efbb19313f5765861a'],
];

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('the font licence texts', () => {
  it('cover every font file next to them', () => {
    expect(fonts.length).toBeGreaterThan(0);
    for (const f of fonts) {
      const name = f.split('/').pop()!;
      expect(families.some(([prefix]) => name.startsWith(prefix)), `${name} has no licence entry`).toBe(true);
    }
  });

  it.each(families)('%s fonts have %s, whole, naming the font and the OFL', async (_prefix, licence, names, hash) => {
    const text = texts[`../styles/fonts/${licence}`];
    expect(text, `${licence} is missing`).toBeDefined();
    expect(text).toContain(names);
    expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(await sha256(text), `${licence} was changed`).toBe(hash);
  });
});

describe('the build step that ships them', () => {
  it('copies each licence text into the app\'s fonts folder, unchanged, at build only', () => {
    const plugin = fontLicences({ 'A-OFL.txt': 'text a', 'B-OFL.txt': 'text b' });
    const emitted: { type: string; fileName: string; source: string }[] = [];
    plugin.generateBundle.call({ emitFile: (f) => { emitted.push(f); return f.fileName; } });
    expect(emitted).toEqual([
      { type: 'asset', fileName: 'fonts/A-OFL.txt', source: 'text a' },
      { type: 'asset', fileName: 'fonts/B-OFL.txt', source: 'text b' },
    ]);
    expect(plugin.apply).toBe('build');
  });

  it('stops the build when it finds no licence text', () => {
    const plugin = fontLicences({});
    expect(() => plugin.generateBundle.call({ emitFile: (f) => f.fileName })).toThrow('No font licence texts');
  });
});

describe('the app build', () => {
  it('runs the step on every licence text in the fonts folder, unchanged', async () => {
    const path = '../../vite.config' + '.ts';   // loaded at run time: the config's Node imports have no types here
    const config = (await import(/* @vite-ignore */ path)).default as { plugins: { name?: string }[] };
    const step = config.plugins.find((p) => p.name === 'font-licences') as ReturnType<typeof fontLicences> | undefined;
    expect(step, 'the build has no font-licences step').toBeDefined();
    const emitted: Record<string, string> = {};
    step!.generateBundle.call({ emitFile: (f) => { emitted[f.fileName] = f.source; return f.fileName; } });
    const expected = Object.fromEntries(Object.entries(texts).map(([k, v]) => [`fonts/${k.split('/').pop()}`, v]));
    expect(Object.keys(expected).sort()).toEqual(['fonts/IBMPlex-OFL.txt', 'fonts/STIXTwoMath-OFL.txt']);
    expect(emitted).toEqual(expected);
  });
});
