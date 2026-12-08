// Disabled-reason strings for the authoring surfaces (Slice-5a spec §4), in one
// place. State is checked BEFORE is_disabled, so "Enable the version first"
// appears only when enabling would actually unlock the action.
import type { VersionLifecycleState } from './versionPermissions';
import { ApiError } from './api';

type V = { state: VersionLifecycleState; is_disabled: boolean };

/** Version info (label / info / attempts) — created versions only. */
export function metaReason(v: V): string | null {
  if (v.state !== 'created') return 'Only a created version can change its info';
  if (v.is_disabled) return 'Enable the version first';
  return null;
}

export const FROZEN_BLOCK = 'This block is published: it can only be corrected, not restructured.';

/** Create / reorder / delete of sequences and items inside one block. */
export function structureReason(v: V, b: { published_at: string | null }): string | null {
  if (v.state === 'archived') return 'Archived versions are read-only';
  if (b.published_at !== null) return FROZEN_BLOCK;
  if (v.is_disabled) return 'Enable the version first';
  return null;
}

/** Block title/info and sequence title — published text stays editable. */
export function textReason(v: V): string | null {
  if (v.state === 'archived') return 'Archived versions are read-only';
  if (v.is_disabled) return 'Enable the version first';
  return null;
}

/** The Delete slot on a Versions-page row (ref 1498). */
export function deleteVersionReason(v: V): string | null {
  if (v.state !== 'created') return 'Delete — only for a created version';
  if (v.is_disabled) return 'Delete — enable the version first';
  return null;
}

/** The Duplicate slot on a Versions-page row (ref 1498). */
export function duplicateVersionReason(v: V): string | null {
  return v.is_disabled ? 'Duplicate — enable the version first' : null;
}

/** Co-admins R5: the tip on a button only the main admin may use. */
export const MAIN_ADMIN_ONLY = 'Only the main admin can do this';
export function mainOnlyReason(isMainAdmin: boolean): string | null {
  return isMainAdmin ? null : MAIN_ADMIN_ONLY;
}
/** The server refused a main-only action: the caller is no longer the main admin. */
export function refusedAsNotMain(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403 && e.detail === MAIN_ADMIN_ONLY;
}

/** The tip on Course admins while the create form is open. */
export const CREATE_OPEN_FIRST = 'Create or cancel the new version first';

/** R51: every navigation question, and the D10 quiz-edit question. */
export const DISCARD_CONTINUE = 'Discard unsaved changes and continue?';
/** R51: every close or Esc question: closing is the action itself. */
export const DISCARD = 'Discard unsaved changes?';

/** D3: appended to the question of an action that can close or unmount a draft. */
export function unsavedSuffix(anyDirty: boolean): string {
  return anyDirty ? ' Unsaved edits may be lost.' : '';
}
