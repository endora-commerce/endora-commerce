import type { EntityManager } from '@mikro-orm/postgresql';
import { uuidArrayLiteral } from './sql-id-arrays.js';
import {
  createDegradingAdminProductVisibility,
  isUuidShape,
  narrowsAdminProducts,
  SYSTEM_ADMIN_PRODUCT_SCOPE,
  visibilityPredicateClause,
  type AdminProductVisibilityPort,
  type AdminProductVisibilityScope,
  type DegradingAdminProductVisibility,
  type SqlFragment,
  type VisibilityPredicate,
} from '@endora-commerce/contracts';

/**
 * Spec 202 (R-7, TM-3) — whose products an admin read or write of this module may touch.
 *
 * **A required parameter** of every read and write the catalog admin routes use: never optional,
 * never defaulted. Storefront, connector and system callers pass {@link SYSTEM_PRODUCT_SCOPE}
 * explicitly; an admin request passes the scope resolved for its administrator. The
 * architecture test `admin-scope-required.test.ts` holds the signatures.
 */
export type AdminProductReadScope = AdminProductVisibilityScope;

/** Not narrowed, and says why: the caller is not an administrator acting under a role. */
export const SYSTEM_PRODUCT_SCOPE: AdminProductReadScope = SYSTEM_ADMIN_PRODUCT_SCOPE;

/**
 * What this module asks of `product_visibility_rules`: the shared `degrades-without` shell
 * (`createDegradingAdminProductVisibility`, contracts). Absent ⇒ every scope is
 * {@link SYSTEM_PRODUCT_SCOPE} and no predicate is ever asked for. Present ⇒ the port answers, and
 * a failure is **not** caught (TM-3 (4)) — a request whose scope cannot be read answers 5xx, never
 * unfiltered.
 */
export type CatalogAdminProductVisibility = DegradingAdminProductVisibility;

/** `system` and `unrestricted` add no clause at all (SC-003: byte-identical answers). */
export const isNarrowed: (scope: AdminProductReadScope) => boolean = narrowsAdminProducts;

/** The wiring `index.ts` composes: the presence probe in front of the gated port. */
export function createCatalogAdminProductVisibility(deps: {
  isPresent: () => boolean;
  port: () => AdminProductVisibilityPort;
}): CatalogAdminProductVisibility {
  return createDegradingAdminProductVisibility(deps);
}

/**
 * A predicate as a clause for this module's statements. `null` = no clause; `false` = matches
 * nothing (the caller answers empty without asking the database). Exhaustive on purpose: a new
 * predicate kind is a compile error here, never a silent "unrestricted" (TM-3 (3)).
 */
export const predicateClause: (predicate: VisibilityPredicate) => SqlFragment | null | false = visibilityPredicateClause;

/**
 * A scope's predicate as a clause over one product id column, for a statement that counts products:
 * `null` adds nothing, `false` counts none, a fragment narrows (FR-031).
 */
export type ProductVisibilityClause = SqlFragment | null | false;

/** A narrowed scope with no visibility wiring is a composition fault — refuse, never widen. */
export function requireVisibility(
  visibility: CatalogAdminProductVisibility | undefined,
  scope: AdminProductReadScope,
): CatalogAdminProductVisibility | null {
  if (!isNarrowed(scope)) return null;
  if (!visibility) {
    throw new Error('catalog: a narrowed admin product scope reached a service composed without product visibility.');
  }
  return visibility;
}

/**
 * Spec 202 T085a (FR-043, OQ-12; research R-23 decision 4) — the admin product list page or the
 * detail with the "no fixed price" marker: a row the caller sees only through a "≥ 0" condition at
 * price 0 gains `noFixedPrice: true`, in one port read for the whole page (from the flags tables,
 * the generation the list is narrowed by). A scope that narrows nothing gets `rows` back as they
 * are — the same array, no key added, no port asked — so an unrestricted answer stays byte for byte
 * what it was (SC-003); so does a page nothing on is marked. Present and failing, the read is not
 * caught (TM-3 (4)).
 */
export async function withNoFixedPrice<T extends { readonly id: string }>(
  visibility: CatalogAdminProductVisibility | undefined,
  scope: AdminProductReadScope,
  rows: readonly T[],
): Promise<ReadonlyArray<T | (T & { noFixedPrice: true })>> {
  const narrowing = requireVisibility(visibility, scope);
  if (!narrowing || rows.length === 0) return rows;
  const marked = await narrowing.noFixedPrice(scope, rows.map((row) => row.id));
  if (marked.size === 0) return rows;
  return rows.map((row) => (marked.has(row.id) ? { ...row, noFixedPrice: true as const } : row));
}

/**
 * Spec 202 (FR-080) — which of the named products are hidden from the caller, for a service that
 * answers about other products (a link's target, a grouped child, a bundle option). Bound to the
 * caller's scope by the route; {@link NO_PRODUCT_HIDDEN} for a caller that narrows nothing.
 */
export type HiddenProducts = (productIds: readonly string[]) => Promise<ReadonlySet<string>>;

export const NO_PRODUCT_HIDDEN: HiddenProducts = async () => new Set();

/**
 * The product row exists (deleted or not) and `scope` does not let it through — "hidden", as
 * opposed to "missing". `false` for a scope that narrows nothing. For a scope that narrows, an id
 * in any form other than hyphenated 8-4-4-4-12 counts as hidden too (it names nothing the caller
 * may see); a hyphenated id is matched in either case.
 */
export async function isProductHidden(
  em: EntityManager,
  visibility: CatalogAdminProductVisibility | undefined,
  scope: AdminProductReadScope,
  productId: string,
): Promise<boolean> {
  return (await hiddenProductIds(em, visibility, scope, [productId])).size > 0;
}

/**
 * Which of `productIds` have a row (deleted or not) and are hidden from `scope`; empty for a scope
 * that narrows nothing. Spec 202 FR-088 — a deleted row counts: a caller that reads rows by id
 * without the deleted filter (an assistant tool's preview, a bulk write's re-check) must not reach
 * one the rules hide.
 *
 * Closed on the id's spelling: the database reads a UUID in either case, so an id is looked up
 * lower-cased and the set holds both the database's id and the spelling the caller passed — a
 * caller's `hidden.has(id)` holds for either. An id in any form other than hyphenated 8-4-4-4-12
 * is in the set too (it names nothing the caller may see).
 */
export async function hiddenProductIds(
  em: EntityManager,
  visibility: CatalogAdminProductVisibility | undefined,
  scope: AdminProductReadScope,
  productIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const narrowing = requireVisibility(visibility, scope);
  if (!narrowing || productIds.length === 0) return new Set();
  const clause = predicateClause(narrowing.productPredicate(scope, { productId: '"products"."id"' }));
  if (clause === null) return new Set();
  const rows = await em.execute<Array<{ id: string }>>(
    `select "id" from "products"
      where "id" = any(?::uuid[])${clause === false ? '' : ` and not coalesce((${clause.sql}), false)`}`,
    [uuidArrayLiteral(productIds.filter(isUuidShape).map((id) => id.toLowerCase())), ...(clause === false ? [] : clause.params)],
  );
  const hidden = new Set<string>(rows.map((r) => r.id));
  for (const id of productIds) if (!isUuidShape(id) || hidden.has(id.toLowerCase())) hidden.add(id);
  return hidden;
}

/**
 * Spec 202 FR-088 — one product row as a by-id route sees it, **deleted or not**: `null` when no
 * row has the id; otherwise whether it is soft-deleted and whether `scope` hides it. Several
 * handlers read a deleted row, so a deleted row the rules hide is hidden too. One primary-key
 * lookup; `hidden` is `false` for a scope that narrows nothing.
 */
export async function productStanding(
  em: EntityManager,
  visibility: CatalogAdminProductVisibility | undefined,
  scope: AdminProductReadScope,
  productId: string,
): Promise<{ readonly deleted: boolean; readonly hidden: boolean } | null> {
  const narrowing = requireVisibility(visibility, scope);
  const clause = narrowing ? predicateClause(narrowing.productPredicate(scope, { productId: '"products"."id"' })) : null;
  const [row] = await em.execute<Array<{ deleted: boolean; hidden: boolean }>>(
    `select "deleted_at" is not null as "deleted", ${hiddenExpression(clause)} as "hidden" from "products" where "id" = ?`,
    [...(clause ? clause.params : []), productId],
  );
  return row ? { deleted: row.deleted === true, hidden: row.hidden === true } : null;
}

/**
 * The variant row under its parent, deleted or not (the variant routes' handlers read either):
 * `null` when there is none, otherwise whether `scope` hides it.
 */
export async function variantStanding(
  em: EntityManager,
  visibility: CatalogAdminProductVisibility | undefined,
  scope: AdminProductReadScope,
  productId: string,
  variantId: string,
): Promise<{ readonly hidden: boolean } | null> {
  const narrowing = requireVisibility(visibility, scope);
  const clause = narrowing ? predicateClause(narrowing.variantPredicate(scope, { variantId: '"product_variants"."id"' })) : null;
  const [row] = await em.execute<Array<{ hidden: boolean }>>(
    `select ${hiddenExpression(clause)} as "hidden" from "product_variants" where "id" = ? and "parent_product_id" = ?`,
    [...(clause ? clause.params : []), variantId, productId],
  );
  return row ? { hidden: row.hidden === true } : null;
}

/** "Not let through" as a select expression; an unknown answer is hidden (fail-closed). */
function hiddenExpression(clause: SqlFragment | null | false): string {
  if (clause === null) return 'false';
  if (clause === false) return 'true';
  return `not coalesce((${clause.sql}), false)`;
}
