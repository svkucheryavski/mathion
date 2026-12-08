// Texts of publishing by block.
import type { AdminTreeBlock } from './types';

/** The Archive confirm's note on unpublished blocks and runs, or ''. */
export function archiveNote(blocks: Pick<AdminTreeBlock, 'published_at'>[], runCount: number | null): string {
  const nums = blocks.flatMap((b, i) => (b.published_at === null ? [i + 1] : []));
  if (nums.length === 0) return '';
  const list = nums.length === 1 ? `Block ${nums[0]} is` : `Blocks ${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]} are`;
  const runs = !runCount ? '' : runCount === 1 ? ' 1 run uses it.' : ` ${runCount} runs use it.`;
  return `${list} not published and never will be in this version.${runs}`;
}
