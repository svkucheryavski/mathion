import { ApiError } from './api';

// The reason on every control a disabled version turns off.
export const VERSION_OFF = "This run's course version is disabled.";

// The server's answers to a run write on a disabled version.
export function isVersionOffError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return (e.status === 403 && e.detail === 'Run version is disabled')
    || (e.status === 409 && e.detail === 'Cannot publish run on a disabled course version');
}
