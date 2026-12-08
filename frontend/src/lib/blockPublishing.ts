// Texts and calls of publishing by block.
import { api } from './api';
import type { AdminTreeBlock, Version } from './types';

/** A version's state as the versions page and the New run dialog say it. */
export function versionStateLabel(state: string, blockCount: number, publishedCount: number): string {
  if (state === 'archived') return 'Archived';
  if (state === 'created') return 'Draft';
  if (publishedCount >= blockCount) return 'Published';
  return `${publishedCount} of ${blockCount} ${blockCount === 1 ? 'block' : 'blocks'} published`;
}

/** The Publish confirm; a version's first block adds the runs sentence. */
export function publishText(n: number, title: string, first: boolean): string {
  const runs = first ? ' This version can then be chosen for new runs.' : '';
  return `Publish block ${n} "${title}"? Students in every run of this version see it at once. After that it can only be corrected, not restructured.${runs}`;
}

/** The Unpublish confirm. */
export function unpublishText(n: number, title: string): string {
  return `Unpublish block ${n} "${title}"? Students no longer see it, and it can be changed freely again.`;
}

/** Unpublish sends no number: the server checks student work instead. */
export const unpublishBlock = (blockId: number) => api.post<Version>(`/api/blocks/${blockId}/unpublish`);

/** The Archive confirm's note on unpublished blocks and runs, or ''. */
export function archiveNote(blocks: Pick<AdminTreeBlock, 'published_at'>[], runCount: number | null): string {
  const nums = blocks.flatMap((b, i) => (b.published_at === null ? [i + 1] : []));
  if (nums.length === 0) return '';
  const list = nums.length === 1 ? `Block ${nums[0]} is` : `Blocks ${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]} are`;
  const runs = !runCount ? '' : runCount === 1 ? ' 1 run uses it.' : ` ${runCount} runs use it.`;
  return `${list} not published and never will be in this version.${runs}`;
}
