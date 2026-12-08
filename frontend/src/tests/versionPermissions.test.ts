import { describe, it, expect } from 'vitest';
import { blockPermissions, versionPermissions, type VersionLifecycleState } from '../lib/versionPermissions';

const cases: Array<[VersionLifecycleState, boolean, Partial<ReturnType<typeof versionPermissions>>]> = [
  ['created', false, {
    canEditVersionMeta: true, canEditStructure: true, canEditTextFields: true,
    canAddBlock: true, canArchive: false,
    canDisable: true, canEnable: false, canDeleteVersion: true,
  }],
  ['published', false, {
    canEditVersionMeta: false, canEditStructure: false, canEditTextFields: true,
    canAddBlock: true, canArchive: true,
    canDisable: true, canEnable: false, canDeleteVersion: false,
  }],
  ['archived', false, {
    canEditVersionMeta: false, canEditStructure: false, canEditTextFields: false,
    canAddBlock: false, canArchive: false,
    canDisable: true, canEnable: false, canDeleteVersion: false,
  }],
];

describe('versionPermissions', () => {
  for (const [state, is_disabled, expected] of cases) {
    it(`state=${state}, is_disabled=${is_disabled}`, () => {
      const got = versionPermissions({ state, is_disabled });
      for (const k of Object.keys(expected) as Array<keyof typeof expected>) {
        expect(got[k]).toBe(expected[k]);
      }
    });
  }

  it('is_disabled overrides everything except canEnable', () => {
    for (const state of ['created', 'published', 'archived'] as const) {
      const got = versionPermissions({ state, is_disabled: true });
      expect(got.canEnable).toBe(true);
      expect(got.canEditVersionMeta).toBe(false);
      expect(got.canEditStructure).toBe(false);
      expect(got.canEditTextFields).toBe(false);
      expect(got.canAddBlock).toBe(false);
      expect(got.canArchive).toBe(false);
      expect(got.canDisable).toBe(false);
      expect(got.canDeleteVersion).toBe(false);
    }
  });

  it('unknown state value (e.g. typo) fails closed — no permission granted', () => {
    // Defensive: if the API ever returns an unexpected state (or a typo slips
    // past the type narrowing at the boundary), the helper must not falsely
    // grant any action. canEnable stays tied to is_disabled and is unaffected.
    const got = versionPermissions({ state: 'creted' as VersionLifecycleState, is_disabled: false });
    expect(got.canEditVersionMeta).toBe(false);
    expect(got.canEditStructure).toBe(false);
    expect(got.canEditTextFields).toBe(false);
    expect(got.canAddBlock).toBe(false);
    expect(got.canArchive).toBe(false);
    expect(got.canDisable).toBe(false);
    expect(got.canEnable).toBe(false);
    expect(got.canDeleteVersion).toBe(false);
  });
});

describe('blockPermissions', () => {
  const PUB = { published_at: '2026-12-03T10:00:00Z' };
  const DRAFT = { published_at: null };
  // [version state, disabled, block] -> [structure, text]
  const matrix: Array<[VersionLifecycleState, boolean, { published_at: string | null }, boolean, boolean]> = [
    ['created', false, DRAFT, true, true],
    ['created', false, PUB, false, true],
    ['published', false, DRAFT, true, true],
    ['published', false, PUB, false, true],
    ['archived', false, DRAFT, false, false],
    ['archived', false, PUB, false, false],
    ['created', true, DRAFT, false, false],
    ['published', true, DRAFT, false, false],
    ['published', true, PUB, false, false],
    ['archived', true, DRAFT, false, false],
  ];
  for (const [state, is_disabled, b, structure, text] of matrix) {
    it(`${state}${is_disabled ? ' + disabled' : ''}, ${b.published_at ? 'published' : 'unpublished'} block`, () => {
      const got = blockPermissions({ state, is_disabled }, b);
      expect(got.canEditStructure).toBe(structure);
      expect(got.canEditTextFields).toBe(text);
    });
  }

  it('keeps every other right of the version', () => {
    for (const state of ['created', 'published', 'archived'] as const) {
      for (const is_disabled of [false, true]) {
        const v = { state, is_disabled };
        const { canEditStructure: _s, canEditTextFields: _t, ...rest } = blockPermissions(v, { published_at: null });
        const { canEditStructure: _s2, canEditTextFields: _t2, ...want } = versionPermissions(v);
        expect(rest).toEqual(want);
      }
    }
  });
});
