export type VersionLifecycleState = 'created' | 'published' | 'archived';

export type VersionPermissions = {
  canEditVersionMeta: boolean;
  canEditStructure:   boolean;
  canEditTextFields:  boolean;
  canAddBlock:        boolean;
  canArchive:         boolean;
  canDisable:         boolean;
  canEnable:          boolean;
  canDeleteVersion:   boolean;
};

export function versionPermissions(v: { state: VersionLifecycleState; is_disabled: boolean }): VersionPermissions {
  const created = v.state === 'created' && !v.is_disabled;
  const published = v.state === 'published' && !v.is_disabled;
  const archived = v.state === 'archived' && !v.is_disabled;
  return {
    canEditVersionMeta: created,
    canEditStructure:   created,
    canEditTextFields:  created || published,
    canAddBlock:        created || published,
    canArchive:         published,
    canDisable:         !v.is_disabled && (created || published || archived),
    canEnable:          v.is_disabled,
    canDeleteVersion:   created,
  };
}

/** The version's rights inside one block: a published block keeps its structure. */
export function blockPermissions(
  v: { state: VersionLifecycleState; is_disabled: boolean },
  b: { published_at: string | null },
): VersionPermissions {
  const open = !v.is_disabled && v.state !== 'archived';
  return { ...versionPermissions(v), canEditStructure: open && b.published_at === null, canEditTextFields: open };
}
