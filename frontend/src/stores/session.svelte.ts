import type { User } from '../lib/types';
import { rememberTeachingStatus } from '../lib/teachingFilter';
import { bumpSession } from '../lib/events';

export const session = $state<{
  user: User | null;
  loading: boolean;
  /** On while Log out runs: the app shows only its loading state. */
  loggingOut: boolean;
}>({
  user: null,
  loading: true,
  loggingOut: false,
});

export function clearSession(): void {
  bumpSession();
  session.user = null;
  session.loading = false;
  // The next user starts from the default Teaching filter.
  rememberTeachingStatus('active');
}
