// Module-scoped reactive store for the version currently open in the admin
// editor. Holds the full AdminTree (course + version + blocks/sequences/items)
// fetched from `/api/versions/{vid}/admin-tree`. Read by VersionEditPage and its
// subtree (BlockAccordion, SequenceAccordion, the item modal); loaded and
// cleared only by VersionEditPage. No other page may call clearEditorVersion.
//
// Single-flight: concurrent calls for the same versionId share one in-flight
// promise. `force: true` bypasses this for post-mutation refetches.
//
// Stale-guard: a `token` counter increments on every load and on clear; only
// the request whose token still equals the current token writes its result.
// This keeps a slow response for an older versionId from clobbering a newer
// one, and lets `clearEditorVersion` invalidate any in-flight request.
//
// Outcome contract (D-C1): `loadAdminTree` resolves to one of three explicit
// outcomes so callers can distinguish "discarded — your refetch was
// invalidated by a newer navigation/clear" from "error — the GET actually
// failed". Without this, a page that calls save() → refetch → unmount races
// onDestroy(clearEditorVersion()) and would otherwise mistake the discarded
// refetch for a refetch failure (value === null after clear) and toast the
// misleading "refresh failed — reload to see latest" message.
//
// `hold` (overwrite protection): called after the fetch, before storing; true
// stores nothing and answers 'held'. Such a load takes no token, so it never
// discards a load already running; every load has a start number, and no load
// stores a tree that started before the one the store holds.
//
// `quiet` (the close reload): never sets `loading`, and a failure keeps the
// old tree and sets no error. It takes no token either, like a held load.

import { api, ApiError } from '../lib/api';
import type { AdminTree } from '../lib/types';

export type LoadResult = 'ok' | 'error' | 'discarded' | 'held';

export const currentEditorVersion = $state<{
  value: AdminTree | null;
  loading: boolean;
  error: string | null;
}>({ value: null, loading: false, error: null });

let inflight: { versionId: number; token: number; promise: Promise<LoadResult> } | null = null;
let token = 0;
let started = 0;       // start numbers, every load
let storedStart = 0;   // the start number of the tree held
let cleared = 0;
let latestVid: number | null = null;   // the version the last load without hold asked for

// The editor page's repair for a stored tree that removed the focused control (owner, 2026-12-09).
let focusNet: (() => void) | null = null;
export function setTreeFocusNet(fn: (() => void) | null): void { focusNet = fn; }
// A page drops only its own net: the next page may have set its own already.
export function dropTreeFocusNet(fn: () => void): void { if (focusNet === fn) focusNet = null; }
// Stores a tree; one macrotask later, after every caller's own focus handling, the net runs if the focus was removed.
function storeTree(tree: AdminTree): void {
  const was = document.activeElement;
  currentEditorVersion.value = tree;
  const net = focusNet;
  if (!net || !was || was === document.body) return;
  setTimeout(() => { if (focusNet === net && !was.isConnected) net(); }, 0);
}

export async function loadAdminTree(
  versionId: number,
  opts: { force?: boolean; hold?: () => boolean; quiet?: boolean } = {},
): Promise<LoadResult> {
  if (opts.hold || opts.quiet) return heldLoad(versionId, opts.hold ?? (() => false), !!opts.quiet);
  if (!opts.force && inflight && inflight.versionId === versionId) {
    return inflight.promise;
  }
  const myToken = ++token;
  const myStart = ++started;
  latestVid = versionId;
  currentEditorVersion.loading = true;
  currentEditorVersion.error = null;

  const promise: Promise<LoadResult> = (async () => {
    try {
      const tree = await api.get<AdminTree>(`/api/versions/${versionId}/admin-tree`);
      if (myToken !== token || storedStart > myStart) return 'discarded';
      storeTree(tree);
      storedStart = myStart;
      return 'ok';
    } catch (e) {
      if (myToken !== token || storedStart > myStart) return 'discarded';
      currentEditorVersion.error =
        e instanceof ApiError ? e.displayMessage : 'Could not load version.';
      return 'error';
    } finally {
      if (myToken === token) {
        currentEditorVersion.loading = false;
        if (inflight && inflight.token === myToken) inflight = null;
      }
    }
  })();

  inflight = { versionId, token: myToken, promise };
  return promise;
}

async function heldLoad(versionId: number, hold: () => boolean, quiet: boolean): Promise<LoadResult> {
  const myStart = ++started;
  const myClear = cleared;
  const gone = () => myClear !== cleared || storedStart > myStart || (latestVid !== null && latestVid !== versionId);
  try {
    const tree = await api.get<AdminTree>(`/api/versions/${versionId}/admin-tree`);
    if (gone()) return 'discarded';
    if (hold()) return 'held';
    storeTree(tree);
    currentEditorVersion.error = null;
    storedStart = myStart;
    return 'ok';
  } catch (e) {
    if (gone()) return 'discarded';
    if (!quiet) currentEditorVersion.error = e instanceof ApiError ? e.displayMessage : 'Could not load version.';
    return 'error';
  }
}

export function clearEditorVersion(): void {
  token++;
  cleared++;
  storedStart = 0;
  latestVid = null;
  inflight = null;
  currentEditorVersion.value = null;
  currentEditorVersion.error = null;
  currentEditorVersion.loading = false;
}
