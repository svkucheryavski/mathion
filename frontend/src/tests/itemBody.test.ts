import { describe, it, expect, afterEach, vi } from 'vitest';
import { reportSaveFailure } from '../lib/itemBody';
import { ApiError } from '../lib/api';
import { loadAdminTree } from '../stores/currentEditorVersion.svelte';
import { toasts, clearToasts } from '../stores/toasts.svelte';

vi.mock('../stores/currentEditorVersion.svelte', () => ({ loadAdminTree: vi.fn() }));

afterEach(() => { clearToasts(); vi.mocked(loadAdminTree).mockClear(); });

describe('reportSaveFailure (fix-pass review)', () => {
  it('an offline save toasts OFFLINE_MESSAGE', () => {
    reportSaveFailure(new TypeError('Failed to fetch'), 1, () => false);
    expect(toasts.list.map((t) => t.message)).toEqual(['Could not reach server. Check your connection.']);
  });
  it('any other error toasts Save failed', () => {
    reportSaveFailure(new Error('x'), 1, () => false);
    expect(toasts.list.map((t) => t.message)).toEqual(['Save failed']);
  });
  it('a 412 shows its sentence and does not reload the tree', () => {
    const e = new ApiError(412, 'Someone else changed this meanwhile.', 'changed_elsewhere', {});
    reportSaveFailure(e, 1, () => true);
    expect(toasts.list.map((t) => t.message)).toEqual(['Someone else changed this meanwhile.']);
    expect(loadAdminTree).not.toHaveBeenCalled();
  });
  it('a 409 still reloads the tree', () => {
    reportSaveFailure(new ApiError(409, 'Version is published'), 1, () => true);
    expect(loadAdminTree).toHaveBeenCalledWith(1, { force: true });
  });
});
