import type { EffectiveMember } from '@endora-commerce/contracts';

/**
 * `specs/193-admin-form-extensions/` WP-P7a (FR-123; D-300.86, D-300.87) — what the Attributes
 * tab's notice says about the attribute family's members, as a pure model.
 *
 * A member is live on the product when its key is among the product's attributes (the read's
 * `data.attributes`, the attribute set's order). The editor asks `GET …/attributes/:code` once per
 * editor session for each member key a served entry names, as its target or anchor, that is not
 * live (`declaredFamilyMembers`' `unresolved`). An answered `404` means the attribute no longer
 * exists. Any other answer, or none yet, makes no line: an attribute defined elsewhere is merely
 * dormant on this product, and a line that claims an attribute is gone has to be true.
 */

/** The attribute family's key in `PRODUCT_FIELD_SET`. */
export const ATTRIBUTE_FAMILY = 'attributeValues.*';

const ATTRIBUTE_MEMBER = 'attributeValues.';

/** What the lookup of one attribute code answered: gone (`404`), there, or anything else. */
export type AttributeLookup = 'missing' | 'present' | 'unknown';

/** A member's full key (`attributeValues.color`). */
export const attributeMemberKey = (code: string): string => `${ATTRIBUTE_MEMBER}${code}`;

/** The attribute code a member key names (`attributeValues.color` → `color`). */
export const attributeCodeOf = (key: string): string => (key.startsWith(ATTRIBUTE_MEMBER) ? key.slice(ATTRIBUTE_MEMBER.length) : key);

export interface AttributeMemberNotice {
  /** Member overrides whose attribute no longer exists, by key. */
  readonly missing: readonly string[];
  /** Live members whose served anchor names an attribute that no longer exists. */
  readonly anchorsMissing: readonly { readonly member: string; readonly anchor: string }[];
}

export function attributeMemberNotice(input: {
  readonly members: readonly EffectiveMember[] | undefined;
  readonly live: readonly string[];
  readonly lookups: ReadonlyMap<string, AttributeLookup>;
}): AttributeMemberNotice {
  const live = new Set(input.live);
  const gone = (key: string): boolean => !live.has(key) && input.lookups.get(key) === 'missing';
  const missing: string[] = [];
  const anchorsMissing: { member: string; anchor: string }[] = [];
  for (const member of input.members ?? []) {
    if (member.family !== ATTRIBUTE_FAMILY) continue;
    if (!live.has(member.key)) {
      if (gone(member.key)) missing.push(member.key);
      continue;
    }
    const anchor = member.position === undefined ? undefined : 'before' in member.position ? member.position.before : member.position.after;
    if (anchor !== undefined && gone(anchor)) anchorsMissing.push({ member: member.key, anchor });
  }
  return { missing, anchorsMissing };
}
