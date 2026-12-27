import type { CustomFieldAdminAccess, ScopedValuesData } from '@endora-commerce/contracts';

/**
 * Issue #1336 (feature 175 FR-036, OD-8) — the attribute admin access level as the product editor
 * applies it. `edit` is an input; `read` shows the value with no input and says why; `hidden` is
 * left out of the Attributes tab, the content cards and the scope map. It is the admin panel's
 * convenience, not access control (FR-007): nothing here changes what a save sends beyond the
 * fields the operator changed, and no write path reads the level.
 */

/** An attribute as the editor's reads carry it; a read without the level is an older one (`edit`). */
export interface AttributeAccessSubject {
  readonly isRequired?: boolean | undefined;
  readonly adminAccess?: CustomFieldAdminAccess | undefined;
}

/**
 * The level the editor applies to one attribute. **A required attribute is `edit` whatever its
 * level** (feature 175 SD-2): the definition service refuses a required attribute that is not
 * editable, so the server stores no such row, and should a read carry one anyway the editor keeps
 * the field on screen and fillable. Hiding it, or showing it read-only, would leave the completeness
 * summary, the scope map and the required check before a save pointing at a value nobody can fill.
 */
export function editorAdminAccess(attribute: AttributeAccessSubject): CustomFieldAdminAccess {
  if (attribute.isRequired === true) return 'edit';
  return attribute.adminAccess ?? 'edit';
}

/** The level of an editor field path: `attribute:<key>` by its read entry, every other path `edit`. */
export function fieldAdminAccess(data: ScopedValuesData | null | undefined, path: string): CustomFieldAdminAccess {
  if (!data || !path.startsWith('attribute:')) return 'edit';
  const key = path.slice('attribute:'.length);
  const attribute = data.attributes.find((candidate) => candidate.key === key);
  return attribute ? editorAdminAccess(attribute) : 'edit';
}

/** Whether the editor leaves the field path out. */
export function isHiddenField(data: ScopedValuesData | null | undefined, path: string): boolean {
  return fieldAdminAccess(data, path) === 'hidden';
}
