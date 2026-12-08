import {
  CATALOG_HOOKABLE_ACTIONS,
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
import {
  PRODUCT_BULK_UPDATE_ITEM_ACTION,
  PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION,
  type ProductDuplicateHookData, type ProductUrlKeysHookData } from '../commands/product-hook-data.js';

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
 * - WP-P2 (T110, D-300.35) — three more **rule-check-only** writers, each
 *   scoped (FR-124), so the Content section's `name`, `description` and
 *   `urlKey` can be held by every bus write of them:
 *   - `product.duplicate`, a scoped **create**: the Global copy, then every
 *     Channel and Channel × language scope it copies a value to. A copied
 *     override is held to validation at its own scope; the derived slug is
 *     held too, and nothing is `changed`, so `writePermission` never stops a
 *     duplicate (D-300.50, R-27.9);
 *   - `product.scoped_values.copy_to_channels` — one entry per target scope;
 *   - `product.url_keys.update` — one entry per key it wrote.
 * - WP-P3 (T112, D-300.36) — `product.scopes.update`, the Availability
 *   section's per-channel write (`PATCH …/scopes`, and per product the bulk
 *   scoped-status edit), a scoped **rule-check-only** writer of `status`,
 *   `audience` and `window`: one entry per scope it changes — the Global
 *   window, each Channel, each Channel × language status. D-300.36 made it
 *   rule-check-only because the bulk edit ran it, and that run is reversible
 *   (D-300.8). `specs/202-product-visibility-rules/` T049 declares
 *   `product.scopes.update` hookable (`CATALOG_HOOKABLE_ACTIONS.productScopesUpdate`,
 *   the website rule's reactivation hook), so it is registered on that ref, and
 *   the bulk edit's per-product channel status runs under its own unhookable
 *   action, `product.bulk_update.scoped_status` (FR-113), registered here as a
 *   scoped rule-check-only writer of `status`.
 *
 * - WP-P7b (T113, D-300.35, D-300.88) — the attribute family: the update and
 *   the bulk edit's item list it, and name as changed exactly the members
 *   `ProductUpdateHookData.changedAttributeKeys` names, so an edit of one
 *   attribute is not held to another's rule (D-300.11). Every projection returns
 *   a language-scoped member (`{ "<lang>": value }`) as one flat array of its
 *   non-empty values, so a length bound or a pattern is held on each language's
 *   value, and an all-empty map holds no value to bound. A member takes no
 *   `required` (D-300.92): whether it applies to a product is the attribute
 *   set's, data.
 *
 * `writes` lists only what the projection returns (I-5). The duplicate and the
 * copy also copy gallery and attachment values, composites that admit no rule,
 * and do not project them. `product-writers.test.ts` derives every bus write of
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
const UPDATE_WRITES = [
  'attributeSetId',
  'name',
  'description',
  'status',
  'audience',
  'window',
  'categories',
  ATTRIBUTE_FAMILY,
] as const satisfies readonly ProductFieldKey[];
/** What a bulk edit's product write can change: status, visibility, attribute set, categories and attribute values. */
const BULK_ITEM_WRITES = ['attributeSetId', 'status', 'audience', 'categories', ATTRIBUTE_FAMILY] as const satisfies readonly ProductFieldKey[];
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

const isLanguageMap = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '';

/**
 * A member's value as the field-rule check reads it (D-300.35): a language-scoped member
 * (`{ "<lang>": value }`, a multiselect's `{ "<lang>": [..] }` included) is one flat array of its
 * languages' values with `undefined`, `null` and `''` dropped — the check holds an array element by
 * element, and skips a nested array — so `[]` when every language is blank. Any other value as
 * stored.
 */
function memberValue(value: unknown): unknown {
  return isLanguageMap(value) ? Object.values(value).flat().filter((element) => !isBlank(element)) : value;
}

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
  for (const [key, value] of Object.entries(product.attributeValues ?? {})) values[`${ATTRIBUTE_MEMBER}${key}`] = memberValue(value);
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

/**
 * The duplicate's Global projection: the copy as created. It writes what the create writes, and
 * the publication window it copies; the gallery and the attachments are composites it copies and
 * does not project (no rule can bind a composite, D-300.35).
 */
const DUPLICATE_WRITES = [...CREATE_WRITES, 'window'] as const satisfies readonly ProductFieldKey[];
/** What the copy to other channels carries: a text field, or a text attribute (R21); gallery and attachment texts are composites. */
const COPY_WRITES = ['name', 'description', ATTRIBUTE_FAMILY] as const satisfies readonly ProductFieldKey[];
const URL_KEYS_WRITES = ['urlKey'] as const satisfies readonly ProductFieldKey[];
/** What the scopes write changes of the set: the Channel and Channel × language status, the channel audience and window, the Global window. */
const SCOPES_WRITES = ['status', 'audience', 'window'] as const satisfies readonly ProductFieldKey[];
/** What the bulk edit's channel status changes: one Channel or Channel × language status. */
const BULK_SCOPED_STATUS_WRITES = ['status'] as const satisfies readonly ProductFieldKey[];

/**
 * The field set's keys an update's `changedFields` names, among what this writer writes, and — for
 * the family — each member `changedAttributeKeys` names, never the family itself.
 */
function changedOf(changedFields: readonly string[], changedAttributeKeys: readonly string[], writes: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const field of changedFields) {
    const key = CHANGED_FIELD_KEYS[field];
    if (key !== undefined && writes.includes(key)) keys.add(key);
  }
  if (writes.includes(ATTRIBUTE_FAMILY)) for (const code of changedAttributeKeys) keys.add(`${ATTRIBUTE_MEMBER}${code}`);
  return [...keys];
}

function updateProjection(writes: readonly ProductFieldKey[]) {
  return (data: unknown) => {
    const { product, changedFields, changedAttributeKeys, categoryIds } = data as ProductUpdateHookData;
    // `?? []`: a hook data built before WP-P7b carries no codes, and then names no member.
    return { after: pick(recordValues(product, categoryIds), writes), changed: changedOf(changedFields, changedAttributeKeys ?? [], writes) };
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

/** Whether `writes` lists `key`, or the family a member `key` belongs to. */
const writesKey = (writes: readonly string[], key: string): boolean =>
  writes.includes(key) || (key.startsWith(ATTRIBUTE_MEMBER) && writes.includes(ATTRIBUTE_FAMILY));

/** A scope's cells (`ProductScopedValuesHookScope.after`) under the field set's keys, among what `writes` lists. */
function scopeValues(after: Readonly<Record<string, unknown>>, writes: readonly string[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(after)) {
    const key = path.startsWith('attribute:') ? `${ATTRIBUTE_MEMBER}${path.slice('attribute:'.length)}` : SCOPED_PATH_KEYS[path];
    if (key === undefined || !writesKey(writes, key)) continue;
    values[key] = isInherit(value) ? undefined : key.startsWith(ATTRIBUTE_MEMBER) ? memberValue(value) : value;
  }
  return values;
}

/** One projection per saved scope: the values the scope's cells leave, and the keys they wrote. */
function scopedProjectionOf(writes: readonly ProductFieldKey[]) {
  return (data: unknown): FieldScopedProjection[] =>
    (data as ProductScopedValuesHookData).scopes.map((saved) => {
      const values = scopeValues(saved.after, writes);
      return { scope: scopeLabel(saved.scope), after: pick(values, writes), changed: Object.keys(values) };
    });
}
const scopedProjection = scopedProjectionOf(SCOPED_WRITES);

/**
 * `product.duplicate` (D-300.35, D-300.50): a **create** at every scope it copies — the Global
 * copy from its record, then each Channel and Channel × language scope it holds values at — so
 * every copied value, a copied override included, is held to validation at its own scope, and
 * `required` binds the Global entry only (FR-124). `changed` names what the duplicate's request
 * supplies, which is nothing: a copied value is not the actor's choice and the derived URL key is
 * not either, so `writePermission` never stops a duplicate (R-27.9).
 */
function duplicateProjection(data: unknown): FieldScopedProjection[] {
  const { product, categoryIds, scopes } = data as ProductDuplicateHookData;
  return [
    { scope: null, after: pick(recordValues(product, categoryIds), DUPLICATE_WRITES), changed: [] },
    ...scopes.map((copied) => ({ scope: scopeLabel(copied.scope), after: pick(scopeValues(copied.after, DUPLICATE_WRITES), DUPLICATE_WRITES), changed: [] })),
  ];
}

/**
 * `product.url_keys.update` (D-300.35): the keys `PUT …/url-keys`, the CSV import and the
 * connector port wrote, one entry per scope, as the scoped save projects its `urlKey` cell.
 */
function urlKeysProjection(data: unknown): FieldScopedProjection[] {
  return (data as ProductUrlKeysHookData).scopes.map((written) => {
    const values = scopeValues(written.after, URL_KEYS_WRITES);
    return { scope: scopeLabel(written.scope), after: pick(values, URL_KEYS_WRITES), changed: Object.keys(values) };
  });
}

/**
 * The module-local refs of the rule-check-only writers WP-P2 registers (T110): never published,
 * never in the manifest's `hookableActions` — a hook registered on one is refused at composition
 * (`UndeclaredHookableActionError`). Each Command supplies its hook data for the field-rule check
 * alone.
 */
export const PRODUCT_DUPLICATE_RULE_CHECK = hookableAction<ProductDuplicateHookData>('product.duplicate', 'product', ['beforeCommit']);
export const PRODUCT_SCOPED_VALUES_COPY_RULE_CHECK = hookableAction<ProductScopedValuesHookData>(
  'product.scoped_values.copy_to_channels',
  'product',
  ['beforeCommit'],
);
export const PRODUCT_URL_KEYS_UPDATE_RULE_CHECK = hookableAction<ProductUrlKeysHookData>('product.url_keys.update', 'product', ['beforeCommit']);
/**
 * WP-P3 (T112, D-300.36): the bulk edit's per-product channel status, module-local likewise
 * (`specs/202-product-visibility-rules/` FR-113 — the scopes Command under an unhookable action).
 */
export const PRODUCT_BULK_UPDATE_SCOPED_STATUS_RULE_CHECK = hookableAction<ProductScopedValuesHookData>(
  PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION,
  'product',
  ['beforeCommit'],
);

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
    // WP-P2 (T110, D-300.35): the remaining bus writers of name, description and urlKey.
    { on: PRODUCT_DUPLICATE_RULE_CHECK, ruleCheckOnly: true, scoped: true, mode: 'create', writes: DUPLICATE_WRITES, project: duplicateProjection },
    {
      on: PRODUCT_SCOPED_VALUES_COPY_RULE_CHECK,
      ruleCheckOnly: true,
      scoped: true,
      mode: 'update',
      writes: COPY_WRITES,
      project: scopedProjectionOf(COPY_WRITES),
    },
    { on: PRODUCT_URL_KEYS_UPDATE_RULE_CHECK, ruleCheckOnly: true, scoped: true, mode: 'update', writes: URL_KEYS_WRITES, project: urlKeysProjection },
    // WP-P3 (T112, D-300.36): the remaining bus writer of status (and of the composites audience and window).
    { on: CATALOG_HOOKABLE_ACTIONS.productScopesUpdate, scoped: true, mode: 'update', writes: SCOPES_WRITES, project: scopedProjectionOf(SCOPES_WRITES) },
    {
      on: PRODUCT_BULK_UPDATE_SCOPED_STATUS_RULE_CHECK,
      ruleCheckOnly: true,
      scoped: true,
      mode: 'update',
      writes: BULK_SCOPED_STATUS_WRITES,
      project: scopedProjectionOf(BULK_SCOPED_STATUS_WRITES),
    },
  ],
};

/** What the family's member source reads: every attribute definition, through the module's one attribute read model. */
export interface ProductAttributeKeysReader {
  listAll(): Promise<readonly { readonly key: string }[]>;
}

/**
 * `specs/193-admin-form-extensions/` WP-P7a (D-300.86) — the registration with
 * the attribute family's live members: every attribute definition's key,
 * prefixed (`attributeValues.color`). The operator screen's detail asks it,
 * only for a form with a row on a member, to say which member rows name an
 * attribute that no longer exists. It reads through `CatalogAttributeReadService`
 * (`catalogAttributeReadPort`), whose `emFactory` forks an `EntityManager` per
 * read; the effective forms and the field-rule check never ask it.
 */
export function productFieldSetRegistrationWith(attributes: () => ProductAttributeKeysReader): FieldSetRegistration {
  return {
    ...productFieldSetRegistration,
    familyMembers: {
      [ATTRIBUTE_FAMILY]: async () => (await attributes().listAll()).map((attribute) => `${ATTRIBUTE_MEMBER}${attribute.key}`),
    },
  };
}
