import {
  PRODUCT_FIELD_SET,
  PRODUCT_HOOKABLE_ACTIONS,
  hookableAction,
  type CatalogProductRecord,
  type FieldKeyOf,
  type ProductCreateHookData,
  type ProductScopedValuesHookData,
  type ProductUpdateHookData,
  type ScopeRef,
} from '@endora-commerce/contracts';
import type { FieldScopedProjection, FieldSetRegistration } from '@endora-commerce/platform/kernel';
import { PRODUCT_BULK_UPDATE_ITEM_ACTION } from '../commands/product-hook-data.js';

/**
 * The writers of the product field set (`specs/193-admin-form-extensions/`
 * WP-P1, FR-041, FR-081, FR-113, FR-124; `contracts/field-rules.md` §2) —
 * the product Commands that change a field of `PRODUCT_FIELD_SET`, each with a
 * pure projection from its hook data to the field values under the field set's
 * keys. Registered with `ctx.fieldSets`, so the platform's field-rule check can
 * run first in each writer's `beforeCommit` phase once a field invites a
 * server-enforced kind.
 *
 * - `product.create` — the admin create, the API-key upsert of a new SKU, the
 *   aggregate port's create.
 * - `product.update` — the admin `PATCH`, the API-key upsert of an existing
 *   SKU, the aggregate port's `update` and `setCustomFieldValues`.
 * - `product.scoped_values.save` and `product.scoped_values.import` — scoped:
 *   one projection per saved scope (FR-124), so a rule applies to the value at
 *   every scope it is saved at; the platform binds a tightened `required` to
 *   the global value (`scope: null`) only.
 * - `product.bulk_update.item` — each product write of a bulk edit, inline and
 *   queued. A stored-revert undo reverses it, so it is **not** hookable
 *   (D-300.8): a **rule-check-only** writer, which admits the field-rule check
 *   alone (FR-113). Its undo, `product.bulk_update.undo`, is not a writer.
 *
 * `writes` lists only what the projection returns (I-5). The attribute-value
 * family is written by the global update and the bulk edit too, but
 * `ProductUpdateHookData.changedFields` names `attributeValues` alone, not the
 * members that changed, so neither projects a member's change and neither lists
 * the family: it is written, and not projected, there. That is one of the
 * reasons every product field invites presentation kinds only for now
 * (`product-form.ts`); `product-writers.test.ts` derives every bus write of
 * `catalog` from its sources and classifies it against the set (D-300.49).
 */

type ProductFieldKey = FieldKeyOf<typeof PRODUCT_FIELD_SET>;

/** The family key and its members' prefix. */
const ATTRIBUTE_FAMILY = 'attributeValues.*' satisfies ProductFieldKey;
const ATTRIBUTE_MEMBER = 'attributeValues.';

/**
 * `product.bulk_update.item` — module-local, never a published ref and never in
 * the manifest's `hookableActions`: a hook registered on it is refused at
 * composition (`UndeclaredHookableActionError`). Its Command supplies
 * `ProductUpdateHookData` for the field-rule check alone.
 */
export const PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK = hookableAction<ProductUpdateHookData>(
  PRODUCT_BULK_UPDATE_ITEM_ACTION,
  'product',
  ['beforeCommit'],
);

/** `ProductUpdateHookData.changedFields` (the `PATCH`'s names) → the field set's keys. */
const CHANGED_FIELD_KEYS: Readonly<Record<string, ProductFieldKey>> = {
  name: 'name',
  description: 'description',
  status: 'status',
  attributeSetId: 'attributeSetId',
  visibility: 'audience',
  allowedOrganizationIds: 'audience',
  publicationWindow: 'window',
  categoryIds: 'categories',
};

/**
 * A scoped save's cell paths (`ProductScopedValuesHookScope.after`) → the field
 * set's keys. `attribute:<key>` is the family member `attributeValues.<key>`;
 * the gallery, attachment, packaging-unit, SEO and order-rule cells are no field
 * of the set, or a composite no single cell writes.
 */
const SCOPED_PATH_KEYS: Readonly<Record<string, ProductFieldKey>> = {
  name: 'name',
  description: 'description',
  status: 'status',
  window: 'window',
  audience: 'audience',
  urlKey: 'urlKey',
  'product.attributeSetId': 'attributeSetId',
  'product.categoryIds': 'categories',
};

const CREATE_WRITES = [
  'type',
  'attributeSetId',
  'name',
  // The global URL key the create derives from the name (`allocateUniqueSlug`): held to
  // validation like every written key, and kept out of `changed`, because the actor did not
  // choose it, so it never meets `writePermission` (D-300.35, as D-300.31 keeps provisioning's
  // fixed values out).
  'urlKey',
  'description',
  'status',
  'audience',
  'categories',
  ATTRIBUTE_FAMILY,
] as const satisfies readonly ProductFieldKey[];
const UPDATE_WRITES = ['attributeSetId', 'name', 'description', 'status', 'audience', 'window', 'categories'] as const satisfies readonly ProductFieldKey[];
/** What a bulk edit's product write can change: status, visibility, attribute set and categories (and attribute values, not projected). */
const BULK_ITEM_WRITES = ['attributeSetId', 'status', 'audience', 'categories'] as const satisfies readonly ProductFieldKey[];
const SCOPED_WRITES = [
  'attributeSetId',
  'name',
  'urlKey',
  'description',
  'status',
  'audience',
  'window',
  'categories',
  ATTRIBUTE_FAMILY,
] as const satisfies readonly ProductFieldKey[];

const iso = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : value;

/** The field values a product record holds, under the field set's keys; the family as its members. */
function recordValues(product: CatalogProductRecord, categoryIds: readonly string[] | undefined): Record<string, unknown> {
  const values: Record<string, unknown> = {
    type: product.type,
    attributeSetId: product.attributeSetId,
    name: product.name,
    // The global URL key is the product's slug.
    urlKey: product.slug,
    description: product.description,
    status: product.status,
    audience: { visibility: product.visibility, allowedOrganizationIds: [...(product.allowedOrganizationIds ?? [])] },
    window: { from: iso(product.publishFrom), until: iso(product.publishUntil) },
    // Absent when the write named no category set: the hook data does not carry one then.
    categories: categoryIds === undefined ? undefined : [...categoryIds],
  };
  for (const [key, value] of Object.entries(product.attributeValues ?? {})) values[`${ATTRIBUTE_MEMBER}${key}`] = value;
  return values;
}

/**
 * Only the keys `writes` names — a literal key always (`undefined` when the
 * write left it alone), and, for the family, every member the values hold.
 */
function pick(values: Readonly<Record<string, unknown>>, writes: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of writes) {
    if (key === ATTRIBUTE_FAMILY) {
      for (const [member, value] of Object.entries(values)) if (member.startsWith(ATTRIBUTE_MEMBER)) out[member] = value;
    } else {
      out[key] = values[key];
    }
  }
  return out;
}

/** The field set's keys an update's `changedFields` names, among what this writer writes. */
function changedOf(changedFields: readonly string[], writes: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const field of changedFields) {
    const key = CHANGED_FIELD_KEYS[field];
    if (key !== undefined && writes.includes(key)) keys.add(key);
  }
  return [...keys];
}

function updateProjection(writes: readonly ProductFieldKey[]) {
  return (data: unknown) => {
    const { product, changedFields, categoryIds } = data as ProductUpdateHookData;
    return { after: pick(recordValues(product, categoryIds), writes), changed: changedOf(changedFields, writes) };
  };
}

/** A diagnostic label for a saved scope; `null` is the global value, the only one a tightened `required` binds. */
function scopeLabel(scope: ScopeRef): string | null {
  if (scope.level === 'global') return null;
  return scope.level === 'channel' ? `channel:${scope.channelId}` : `channel:${scope.channelId}/${scope.languageCode}`;
}

/** `{ inherit: true }` removes the scope's own value: no value is saved there. */
const isInherit = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && (value as { inherit?: unknown }).inherit === true;

/** One projection per saved scope: the values the scope's cells leave, and the keys they wrote. */
function scopedProjection(data: unknown): FieldScopedProjection[] {
  return (data as ProductScopedValuesHookData).scopes.map((saved) => {
    const values: Record<string, unknown> = {};
    for (const [path, value] of Object.entries(saved.after)) {
      const key = path.startsWith('attribute:') ? `${ATTRIBUTE_MEMBER}${path.slice('attribute:'.length)}` : SCOPED_PATH_KEYS[path];
      if (key !== undefined) values[key] = isInherit(value) ? undefined : value;
    }
    return { scope: scopeLabel(saved.scope), after: pick(values, SCOPED_WRITES), changed: Object.keys(values) };
  });
}

/** What `registerModule` hands `ctx.fieldSets`. */
export const productFieldSetRegistration: FieldSetRegistration = {
  set: PRODUCT_FIELD_SET,
  writers: [
    {
      on: PRODUCT_HOOKABLE_ACTIONS.create,
      mode: 'create',
      writes: CREATE_WRITES,
      project: (data) => {
        const { product, categoryIds } = data as ProductCreateHookData;
        const after = pick(recordValues(product, categoryIds), CREATE_WRITES);
        // A create holds every written key; `changed` names what the actor chose, for
        // `writePermission` alone — everything it set but the derived URL key.
        const changed = Object.keys(after).filter((key) => key !== 'urlKey' && after[key] !== undefined);
        return { after, changed };
      },
    },
    { on: PRODUCT_HOOKABLE_ACTIONS.update, mode: 'update', writes: UPDATE_WRITES, project: updateProjection(UPDATE_WRITES) },
    { on: PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave, scoped: true, mode: 'update', writes: SCOPED_WRITES, project: scopedProjection },
    { on: PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport, scoped: true, mode: 'update', writes: SCOPED_WRITES, project: scopedProjection },
    {
      on: PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK,
      ruleCheckOnly: true,
      mode: 'update',
      writes: BULK_ITEM_WRITES,
      project: updateProjection(BULK_ITEM_WRITES),
    },
  ],
};
