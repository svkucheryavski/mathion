// A tree fixture's change mark: number 0 and no writer, unless a test says otherwise.
import type { ChangeMark } from '../../lib/types';

export const mark = (no = 0, over: Partial<ChangeMark> = {}): ChangeMark =>
  ({ no, by_id: null, by: null, at: null, ...over });
