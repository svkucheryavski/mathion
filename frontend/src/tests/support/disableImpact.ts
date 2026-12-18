import { vi } from 'vitest';
import { api } from '../../lib/api';
import type { DisableImpact } from '../../lib/disableImpact';

export const NOBODY: DisableImpact = { students: 0, runs: 0, ended_runs: 0 };

// api.get answers the disable counts with `answer`; every other path goes to the real get.
export function routeImpact(realGet: typeof api.get, answer: () => Promise<DisableImpact> = () => Promise.resolve(NOBODY)) {
  vi.mocked(api.get).mockReset().mockImplementation(((path: string, opts?: unknown) =>
    path.endsWith('/disable-impact') ? answer() : realGet(path, opts as never)) as typeof api.get);
}
