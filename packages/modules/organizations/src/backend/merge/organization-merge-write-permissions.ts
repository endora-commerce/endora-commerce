import { ORGANIZATION_FIELD_SET, type OrganizationMergeFieldCode, type OrganizationMergePreview, type RecordMergePreview } from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import type { FieldWritePermissionReader } from '@endora-commerce/platform/kernel';
import type { MERGE_FIELD_SET_WRITES } from './organization-merge-rules.js';

/**
 * Which offered merge fields the requesting administrator may change
 * (`specs/193-admin-form-extensions/` T107, issue #2094; D-300.28).
 *
 * The start holds the merge's outcome to the organization field set's rules,
 * and refuses a changed key whose `writePermission` the admin lacks `403
 * FIELD_WRITE_FORBIDDEN`. The preview reads the same answer ahead of the
 * choice, so the merge screen can keep the survivor's value on that row rather
 * than learn of the refusal after *Merge*. It is never the control: the start
 * asks again, and validation rules (`422`) are left to it, because they depend
 * on the chosen value.
 */

/**
 * The organization field-set keys that taking the duplicate's value for an
 * offered field changes, as `mergedSurvivorFields` computes the outcome (its
 * test proves the two agree). `fulfilmentStrategy` carries the strategy and its
 * warehouse order together; the fields outside the set (`legalName`,
 * `customerGroupId`, `creditInheritanceMode`) write no key, so no
 * `writePermission` can guard them.
 */
export const MERGE_FIELD_SET_KEYS: Readonly<Record<OrganizationMergeFieldCode, readonly (typeof MERGE_FIELD_SET_WRITES)[number][]>> = {
  name: ['name'],
  legalName: [],
  taxId: ['taxId'],
  vatStatus: ['vatStatus'],
  registeredAddress: ['registeredAddress'],
  customerGroupId: [],
  creditInheritanceMode: [],
  fulfilmentStrategy: ['fulfilmentStrategy', 'fulfilmentStrategyWarehouseOrder'],
};

function keysOf(code: string): readonly string[] {
  return Object.hasOwn(MERGE_FIELD_SET_KEYS, code) ? MERGE_FIELD_SET_KEYS[code as OrganizationMergeFieldCode] : [];
}

/** The field-set key the e-mail union writes: never an offered field, always the union (#2169). */
const EMAIL_UNION_KEY = 'orderConfirmationEmails' satisfies (typeof MERGE_FIELD_SET_WRITES)[number];

/**
 * The preview with `writable` on every offered field: `false` when a key the
 * duplicate's value would change is one `actor` may not change. When
 * `emailUnionChanges` says the union changes the survivor's recipients, the
 * preview also says whether `actor` may change them (`orderConfirmationEmails`,
 * issue #2169), asked in the same question. With no reader (a composition
 * without a form registry) or no actor, the preview is returned unjudged, and
 * the start remains the one place that answers.
 */
export async function withWritableFields(
  preview: RecordMergePreview,
  reader: FieldWritePermissionReader | undefined,
  actor: CommandActor | undefined,
  options: { readonly emailUnionChanges?: boolean } = {},
): Promise<OrganizationMergePreview> {
  if (reader === undefined || actor === undefined) return preview;
  const union = options.emailUnionChanges === true;
  const keys = [...new Set([...preview.fields.flatMap((field) => keysOf(field.code)), ...(union ? [EMAIL_UNION_KEY] : [])])];
  const forbidden =
    keys.length === 0
      ? new Map<string, string>()
      : new Map((await reader.forbiddenFields(ORGANIZATION_FIELD_SET.id, keys, actor)).map((entry) => [entry.key, entry.permission]));
  const unionPermission = forbidden.get(EMAIL_UNION_KEY);
  return {
    ...preview,
    fields: preview.fields.map((field) => ({ ...field, writable: !keysOf(field.code).some((key) => forbidden.has(key)) })),
    ...(union ? { orderConfirmationEmails: unionPermission === undefined ? { writable: true } : { writable: false, permission: unionPermission } } : {}),
  };
}
