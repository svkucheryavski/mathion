// Where to go after signing in or after the welcome step (spec §4 `next`).
import { defaultLandingPath, matchRoute, safeNext } from './router.svelte';
import { routes } from '../routes';
import type { User } from './types';

/** A same-site page other than sign-in or welcome, or the person's landing page. */
export function nextPath(raw: string | null, user: User): string {
  const landing = defaultLandingPath(user);
  if (!raw || raw === '/') return landing;
  // Exactly one leading slash before normalising...
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return landing;
  try {
    decodeURIComponent(raw);  // before normalising, which can drop a bad segment
  } catch {
    return landing;
  }
  const safe = safeNext(raw, location.origin, '');
  // ...and after (/x/..//y becomes //y).
  if (!safe.startsWith('/') || safe.startsWith('//')) return landing;
  const path = new URL(safe, location.origin).pathname;
  let matched;
  try {
    matched = matchRoute(routes, path);
  } catch {
    return landing;           // a segment that does not decode
  }
  if (!matched || matched.route.component === 'Login' || matched.route.component === 'Welcome') return landing;
  return safe;
}
