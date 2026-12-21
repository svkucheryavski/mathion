import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { VERSION_OFF, isVersionOffError } from '../lib/runReasons';

describe('runReasons', () => {
  it('names the version', () => {
    expect(VERSION_OFF).toBe("This run's course version is disabled.");
  });
  it('knows the refused write and the refused publish', () => {
    expect(isVersionOffError(new ApiError(403, 'Run version is disabled'))).toBe(true);
    expect(isVersionOffError(new ApiError(409, 'Cannot publish run on a disabled course version'))).toBe(true);
  });
  it('leaves other refusals alone', () => {
    expect(isVersionOffError(new ApiError(403, 'Run admin or teacher access required'))).toBe(false);
    expect(isVersionOffError(new ApiError(409, 'Run version is disabled'))).toBe(false);
    expect(isVersionOffError(new Error('Run version is disabled'))).toBe(false);
    expect(isVersionOffError(null)).toBe(false);
  });
});
