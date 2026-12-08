import type {
  CatalogProductRecord,
  ProductCreateHookData,
  ProductOutbox,
  ProductScopedValuesHookScope,
  ProductUpdateHookData,
  ScopeRef,
} from '@endora-commerce/contracts';
import type { Product } from '../entities/product.entity.js';
import { toCatalogProductRecord } from '../services/catalog-product-read.service.js';
import { opValue, type ScopedSavePlan } from '../services/scoped-values-save.service.js';

/**
 * The hook data and outbox data of `catalog`'s four hookable actions
 * (`specs/193-admin-form-extensions/` FR-112, `contracts/hookable-writers.md` §3;
 * the refs are `PRODUCT_HOOKABLE_ACTIONS` in `@endora-commerce/contracts`).
 *
 * The bus calls them only when a present hook is registered on the action, after
 * `run` and before the commit. Hook data is held in memory and may carry values;
 * outbox data is ids and field names only (`specs/conventions/audit-state.md`
 * list 1).
 */

/**
 * `specs/193-admin-form-extensions/` D-300.8 (`contracts/hookable-writers.md` §3.1) — the
 * action each product write of a bulk edit runs under, on the inline and the queued path.
 * It is the `product.update` write — the same audit state, `product.updated.v1` and
 * `ProductUpdateHookData` — under its own action, which is **never** declared hookable: the
 * bulk edit is reversible, so no module hook may see it (176 §6). It becomes a rule-check-only
 * writer of the product field set (WP-P1). Module-local on purpose: it is not a ref in
 * `PRODUCT_HOOKABLE_ACTIONS` and not in the manifest's `hookableActions`.
 */
export const PRODUCT_BULK_UPDATE_ITEM_ACTION = 'product.bulk_update.item';

/**
 * Spec 202 (FR-059) and `specs/193-admin-form-extensions/` FR-113 — the bulk edit's Restore of one
 * product, inline and queued: the `product.restore` write under an action of its own, which is
 * **never** declared hookable. The bulk run is reversible (its undo archives the product again),
 * so no module hook may act on it; `catalog` refuses, per product, a restore that would switch on
 * a product on a governed sales channel instead (`PRODUCT_REACTIVATION_GOVERNED`). The product
 * editor's and the API's single Restore stay the hookable `product.restore`.
 */
export const PRODUCT_BULK_UPDATE_RESTORE_ACTION = 'product.bulk_update.restore';

/**
 * The same for the bulk edit's channel / channel × language status of one product: the
 * `product.scopes.update` write under an action of its own, never hookable (its undo restores the
 * stored cell). The refusal of a channel status that would switch the product on at a governed
 * channel it is on runs inside it. The product editor's and the API's scope write stay the
 * hookable `product.scopes.update`.
 */
export const PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION = 'product.bulk_update.scoped_status';

/**
 * `specs/193-admin-form-extensions/` WP-P2, T110 (D-300.35, D-300.50, R-27.1) — the hook data
 * of `product.duplicate`, a **scoped rule-check-only** `create` writer of the product field set.
 * Module-local: the action is not hookable, so no module hook ever sees it; the platform's
 * field-rule check alone reads it.
 *
 * - `product` and `categoryIds` — the copy as created: its Global values, the "(copy)" name and
 *   the slug the duplicate derives included;
 * - `scopes` — every value the duplicate copied at Channel and Channel × language, in the
 *   scoped save's shape (`name`, `description`, `attribute:<key>`, `window`, `audience`), so a
 *   copied override is held to validation at its own scope (FR-045, FR-124).
 */
export interface ProductDuplicateHookData {
  readonly product: CatalogProductRecord;
  readonly categoryIds: readonly string[];
  readonly scopes: readonly ProductScopedValuesHookScope[];
}

/**
 * `specs/193-admin-form-extensions/` WP-P2, T110 — the hook data of `product.url_keys.update`
 * (`PUT …/url-keys`, the CSV import, the connector port), a scoped rule-check-only writer: one
 * entry per key it wrote, in the scoped save's shape (`urlKey`: the normalised key, or
 * `{ inherit: true }` for a removed one). A key an integration's write skipped as taken is not
 * written, so it is not listed. Module-local.
 */
export interface ProductUrlKeysHookData {
  readonly productId: string;
  readonly scopes: readonly ProductScopedValuesHookScope[];
}

/** A copied value override row: `languageCode` `null` is the Channel value. */
export interface CopiedValueOverride {
  readonly attributeKey: string;
  readonly channelId: string;
  readonly languageCode: string | null;
  /** The stored `{ v }` envelope's value; `null` is a deliberately empty override. */
  readonly value: unknown;
}

/** A copied channel scope row, as `product_channel_scopes` holds it. */
export interface CopiedChannelRow {
  readonly channelId: string;
  readonly windowOverridden: boolean;
  readonly publishFrom: Date | string | null;
  readonly publishUntil: Date | string | null;
  readonly visibility: string | null;
  readonly allowedOrganizationIds: readonly string[] | null;
}

const isoOf = (value: Date | string | null): string | null => (value === null ? null : value instanceof Date ? value.toISOString() : value);

/**
 * The duplicate's copied Channel and Channel × language values, one entry per scope that holds
 * any, keyed like the scoped save's cell paths. Only what the copy holds **as its own** is
 * listed: an inheriting cell is no value written at that scope.
 */
export function duplicateHookScopes(
  overrides: readonly CopiedValueOverride[],
  channelRows: readonly CopiedChannelRow[],
): ProductScopedValuesHookScope[] {
  const scopes = new Map<string, { scope: ScopeRef; after: Record<string, unknown> }>();
  const entry = (channelId: string, languageCode: string | null): Record<string, unknown> => {
    const key = `${channelId}/${languageCode ?? ''}`;
    let found = scopes.get(key);
    if (found === undefined) {
      const scope: ScopeRef = languageCode === null ? { level: 'channel', channelId } : { level: 'channel_language', channelId, languageCode };
      found = { scope, after: {} };
      scopes.set(key, found);
    }
    return found.after;
  };
  for (const row of overrides) {
    const path = row.attributeKey === 'name' || row.attributeKey === 'description' ? row.attributeKey : `attribute:${row.attributeKey}`;
    entry(row.channelId, row.languageCode)[path] = row.value;
  }
  for (const row of channelRows) {
    const after = entry(row.channelId, null);
    if (row.windowOverridden) after['window'] = { from: isoOf(row.publishFrom), until: isoOf(row.publishUntil) };
    if (row.visibility !== null) after['audience'] = { visibility: row.visibility, allowedOrganizationIds: [...(row.allowedOrganizationIds ?? [])] };
  }
  return [...scopes.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .filter(([, { after }]) => Object.keys(after).length > 0)
    .map(([, { scope, after }]) => ({ scope, after, changedFields: [] }));
}

export function productDuplicateHookData(
  product: Product,
  categoryIds: readonly string[],
  scopes: readonly ProductScopedValuesHookScope[],
): ProductDuplicateHookData {
  return { product: toCatalogProductRecord(product), categoryIds: [...categoryIds], scopes: [...scopes] };
}

export function productCreateHookData(product: Product, categoryIds: readonly string[]): ProductCreateHookData {
  return { product: toCatalogProductRecord(product), categoryIds: [...categoryIds] };
}

/**
 * `changedAttributeKeys` — the attribute codes the write set, changed or removed
 * (`specs/193-admin-form-extensions/` WP-P7b, D-300.35), from
 * {@link changedAttributeKeysOf}; the projection holds those members only.
 */
export function productUpdateHookData(
  product: Product,
  changedFields: readonly string[],
  categoryIds: readonly string[] | undefined,
  changedAttributeKeys: readonly string[],
): ProductUpdateHookData {
  return {
    product: toCatalogProductRecord(product),
    changedFields: [...changedFields],
    changedAttributeKeys: [...changedAttributeKeys],
    ...(categoryIds !== undefined ? { categoryIds: [...new Set(categoryIds)] } : {}),
  };
}

/** A JSON form with object keys sorted recursively, so equal values compare equal whatever their key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * The attribute codes whose stored value differs between `before` and `after` — set, changed or
 * removed — in code-point order. Values compare canonically, object keys sorted, so a language
 * map or a multiselect re-sent unchanged, in any key order, is no change.
 */
export function changedAttributeKeysOf(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): string[] {
  const own = (values: Readonly<Record<string, unknown>>, key: string): unknown =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => canonical(own(before, key)) !== canonical(own(after, key)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function productOutbox(productId: string, changedFields: readonly string[]): ProductOutbox {
  return { productId, changedFields: [...changedFields] };
}

/**
 * One scope's entry of the scoped hook data: what the plan's cells leave at the
 * scope, keyed by their field path, and the fields they changed. `extra` adds what
 * the save writes beside the plan (the SEO cells, keyed `seo:<field>`), whose
 * `changedFields` then replaces the plan's.
 */
export function scopedValuesHookScope(
  plan: ScopedSavePlan,
  extra?: { readonly after: Readonly<Record<string, unknown>>; readonly changedFields: readonly string[] },
): ProductScopedValuesHookScope {
  const after: Record<string, unknown> = {};
  for (const cell of plan.cells) after[cell.path] = opValue(cell.op);
  if (extra) Object.assign(after, extra.after);
  return { scope: plan.scope, after, changedFields: [...(extra?.changedFields ?? plan.changedFields)] };
}
