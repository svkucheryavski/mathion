import { describe, it, expect } from 'vitest';
import {
  metaReason, structureReason, textReason, deleteVersionReason, duplicateVersionReason, unsavedSuffix,
  MAIN_ADMIN_ONLY, mainOnlyReason,
} from '../lib/editorReasons';

type S = 'created' | 'published' | 'archived';
const v = (state: S, is_disabled: boolean) => ({ state, is_disabled });

// Every function × all six state × disabled combinations (spec §Testing T1).
// State is checked BEFORE is_disabled: "Enable … first" only where enabling unlocks.
const CASES: [S, boolean, { meta: string | null; structure: string | null; text: string | null; del: string | null; dup: string | null }][] = [
  ['created', false, { meta: null, structure: null, text: null, del: null, dup: null }],
  ['created', true, {
    meta: 'Enable the version first', structure: 'Enable the version first', text: 'Enable the version first',
    del: 'Delete — enable the version first', dup: 'Duplicate — enable the version first',
  }],
  ['published', false, {
    meta: 'Only a created version can change its info', structure: null,
    text: null, del: 'Delete — only for a created version', dup: null,
  }],
  ['published', true, {
    meta: 'Only a created version can change its info', structure: 'Enable the version first',
    text: 'Enable the version first', del: 'Delete — only for a created version', dup: 'Duplicate — enable the version first',
  }],
  ['archived', false, {
    meta: 'Only a created version can change its info', structure: 'Archived versions are read-only',
    text: 'Archived versions are read-only', del: 'Delete — only for a created version', dup: null,
  }],
  ['archived', true, {
    meta: 'Only a created version can change its info', structure: 'Archived versions are read-only',
    text: 'Archived versions are read-only', del: 'Delete — only for a created version', dup: 'Duplicate — enable the version first',
  }],
];

const DRAFT = { published_at: null };
const FROZEN = 'This block is published: it can only be corrected, not restructured.';

describe('editorReasons', () => {
  // Archived first, then a published block, then disabled.
  it('structureReason names a published block after an archived version, before a disabled one', () => {
    const PUB = { published_at: '2026-12-03T10:00:00Z' };
    expect(structureReason(v('archived', false), PUB)).toBe('Archived versions are read-only');
    expect(structureReason(v('archived', true), PUB)).toBe('Archived versions are read-only');
    expect(structureReason(v('published', false), PUB)).toBe(FROZEN);
    expect(structureReason(v('published', true), PUB)).toBe(FROZEN);
    expect(structureReason(v('created', true), PUB)).toBe(FROZEN);
    expect(structureReason(v('created', false), PUB)).toBe(FROZEN);
  });

  for (const [state, dis, want] of CASES) {
    it(`${state}${dis ? ' + disabled' : ''}`, () => {
      expect(metaReason(v(state, dis))).toBe(want.meta);
      expect(structureReason(v(state, dis), DRAFT)).toBe(want.structure);
      expect(textReason(v(state, dis))).toBe(want.text);
      expect(deleteVersionReason(v(state, dis))).toBe(want.del);
      expect(duplicateVersionReason(v(state, dis))).toBe(want.dup);
    });
  }

  // Co-admins R5: the tip on a button only the main admin may use.
  it('mainOnlyReason is the sentence for a co-admin and nothing for the main admin', () => {
    expect(MAIN_ADMIN_ONLY).toBe('Only the main admin can do this');
    expect(mainOnlyReason(false)).toBe('Only the main admin can do this');
    expect(mainOnlyReason(true)).toBeNull();
  });

  it('unsavedSuffix appends only when something is dirty', () => {
    expect(unsavedSuffix(true)).toBe(' Unsaved edits may be lost.');
    expect(unsavedSuffix(false)).toBe('');
  });
});
