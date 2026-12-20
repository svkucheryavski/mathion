import { api, ApiError } from './api';
import { session, clearSession } from '../stores/session.svelte';
import { clearCourse } from '../stores/currentCourse.svelte';
import { clearToasts } from '../stores/toasts.svelte';
import { clearAllDrafts, dropDraftsNotOwnedBy } from '../stores/quizDrafts.svelte';
import { bumpSession, setSessionBusy } from './events';
import { navigate } from './router.svelte';
import type { User } from './types';
import type { BrandingPublic } from './branding.svelte';

export async function bootstrapSession(): Promise<void> {
  try {
    const u = await api.get<User>('/api/auth/me', { skipAuthRedirect: true });
    session.user = u;
    dropDraftsNotOwnedBy(u.id);
  } catch (e: unknown) {
    if (e instanceof ApiError && e.status === 401) {
      session.user = null;
    } else {
      // Network error or 5xx — leave user=null, surface a toast for visibility.
      session.user = null;
      const msg = e instanceof ApiError ? e.displayMessage : 'Could not contact server.';
      const { pushToast } = await import('../stores/toasts.svelte');
      pushToast(msg, 'error');
    }
  } finally {
    session.loading = false;
  }
}

export async function requestPin(email: string): Promise<void> {
  await api.post('/api/auth/request-pin', { email });
}

// Cancels the PIN checks still running when a Log out starts.
let pinChecks = new AbortController();

export async function verifyPin(
  email: string,
  pin: string,
  duration_days: 1 | 7 | 30,
): Promise<User> {
  const { signal } = pinChecks;
  const { user } = await api.post<{ user: User }>(
    '/api/auth/verify-pin',
    { email, pin, duration_days },
    { skipAuthRedirect: true, signal },
  );
  signal.throwIfAborted();
  bumpSession();
  clearCourse();                     // it may be another account's
  session.user = user;
  dropDraftsNotOwnedBy(user.id);
  return user;
}

/** The public sign-in config (Settings D10b): nothing else is public. */
export type AuthConfig = {
  send_pin_enabled: boolean; longest_sign_in_days: number; max_file_mb: number; max_total_mb: number;
  branding: BrandingPublic; // Branding D13, for the dev server's fallback
};

export async function getAuthConfig(): Promise<AuthConfig> {
  // Public endpoint; never 401s, so no skipAuthRedirect needed.
  return api.get<AuthConfig>('/api/auth/config');
}

/** The one Log out: block the app, send the request, clean up whatever its outcome, then show /login. */
export async function logout(): Promise<void> {
  if (session.loggingOut) return;
  session.loggingOut = true;
  setSessionBusy(true);
  bumpSession();
  pinChecks.abort();
  pinChecks = new AbortController();
  try {
    await api.post('/api/auth/logout', undefined, { skipAuthRedirect: true });
  } catch {
    // The local clean-up below runs anyway.
  }
  try {
    clearSession();
    clearCourse();
    clearToasts();
    clearAllDrafts();
    await navigate('/login', { replace: true, force: true });
  } finally {
    setSessionBusy(false);
    session.loggingOut = false;
  }
}
