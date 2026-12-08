import { describe, it, expect } from 'vitest';
import { archiveNote } from '../lib/blockPublishing';
import type { AdminTreeBlock, AdminTreeVersion } from '../lib/types';

const PUB = '2026-12-03T10:00:00Z';
const blocks = (...published: boolean[]) =>
  published.map((p, i) => ({ id: 10 + i, order: i + 1, published_at: p ? PUB : null }) as AdminTreeBlock);

describe('archiveNote', () => {
  it('says nothing when every block is published and no run is counted', () => {
    expect(archiveNote(blocks(true, true), null)).toBe('');
    expect(archiveNote(blocks(true, true), 0)).toBe('');
    expect(archiveNote([], 3)).toBe('');
  });

  it('one unpublished block', () => {
    expect(archiveNote(blocks(true, true, true, false), 0)).toBe('Block 4 is not published and never will be in this version.');
  });

  it('two unpublished blocks', () => {
    expect(archiveNote(blocks(true, true, true, false, false), 0)).toBe('Blocks 4 and 5 are not published and never will be in this version.');
  });

  it('three unpublished blocks', () => {
    expect(archiveNote(blocks(true, true, true, false, false, false), 0)).toBe('Blocks 4, 5 and 6 are not published and never will be in this version.');
  });

  it('adds the runs: one, two, none, unknown', () => {
    const b = blocks(true, false);
    expect(archiveNote(b, 1)).toBe('Block 2 is not published and never will be in this version. 1 run uses it.');
    expect(archiveNote(b, 2)).toBe('Block 2 is not published and never will be in this version. 2 runs use it.');
    expect(archiveNote(b, 0)).toBe('Block 2 is not published and never will be in this version.');
    expect(archiveNote(b, null)).toBe('Block 2 is not published and never will be in this version.');
  });

  it('numbers blocks by their place in the list, not their stored order', () => {
    const b = blocks(true, false).map((x, i) => ({ ...x, order: 40 + i }));
    expect(archiveNote(b, 0)).toBe('Block 2 is not published and never will be in this version.');
  });
});

describe('type contract: the admin tree sends no block counts', () => {
  it('count tree.blocks instead', () => {
    const v = {} as AdminTreeVersion;
    // @ts-expect-error — the admin tree's version has no published_block_count
    expect(v.published_block_count).toBeUndefined();
  });
});
