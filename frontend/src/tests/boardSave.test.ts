import { describe, it, expect } from 'vitest';
import { ApiError } from '../lib/api';
import { staleBoard } from '../lib/dnd/boardSave';

describe('staleBoard', () => {
  it('a part changed elsewhere, or a zone gone meanwhile, is stale', () => {
    expect(staleBoard(new ApiError(409, 'Someone else changed this meanwhile.'))).toBe(true);
    expect(staleBoard(new ApiError(422, 'zone no longer exists'))).toBe(true);
  });

  it('any other refusal is not', () => {
    expect(staleBoard(new ApiError(409, 'Cannot edit questions in archived versions'))).toBe(false);
    expect(staleBoard(new ApiError(422, "an item's text must not be empty"))).toBe(false);
    expect(staleBoard(new ApiError(412, 'Changed elsewhere', 'changed_elsewhere'))).toBe(false);
    expect(staleBoard(new ApiError(422, [{ loc: ['body'], msg: 'zone no longer exists', type: 'x' }]))).toBe(false);
    expect(staleBoard(new TypeError('offline'))).toBe(false);
  });
});
