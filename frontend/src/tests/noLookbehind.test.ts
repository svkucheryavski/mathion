import { describe, expect, it } from 'vitest';

// Safari before 16.4 cannot compile a lookbehind, and the build targets older Safari.
const fs = () => process.getBuiltinModule('node:fs');
const sources = () => fs().readdirSync('src', { recursive: true })
  .filter((f) => /\.(ts|svelte)$/.test(f) && !/\.test\.ts$/.test(f) && fs().statSync(`src/${f}`).isFile());

describe('app source', () => {
  it('uses no regex lookbehind', () => {
    const found = sources().filter((f) => /\(\?<[!=]/.test(fs().readFileSync(`src/${f}`, 'utf8')));
    expect(found).toEqual([]);
  });
});
