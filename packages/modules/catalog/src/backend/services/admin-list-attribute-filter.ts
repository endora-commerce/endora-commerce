import { ERROR_CODES, type AdminProductAttributeFilters, type CatalogAttributeView, type SqlFragment } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * `specs/208-quote-line-editing/` R-8 (Q-10, Q-12; `contracts/catalog.md` §3) — the admin product list's
 * `filter[attr.<key>]`, as SQL over `"products"`.
 *
 * - The key must name an attribute with `isFilterable = true`, looked up in a `Map` (S8): a key such as
 *   `__proto__` or `constructor` is never a prototype hit. Else `400 FILTER_NOT_ALLOWED`.
 * - Each value is validated by the attribute's type, then expanded to every stored spelling (a number
 *   as a JSON number and as its strings, a boolean as JSON and as a string), each in scalar `{k: v}` and
 *   array `{k: [v]}` form, and OR-ed as `@>` containment — the form a `jsonb_path_ops` GIN index serves.
 * - A product-level key (`isVariantAxis = false`) reads `products.attribute_values`. **Every** variant-level
 *   key goes into **one** `exists (… product_variants …)` over the product's live variants (Q-12: one and
 *   the same variant), with the caller's variant visibility predicate AND-ed in, so a hidden variant
 *   never makes its product match (spec 202 FR-040, S1).
 *
 * Every value is a bound parameter.
 */

/** The alias of `product_variants` inside the variant `exists`. Shaped for the visibility port's column rule. */
export const ATTRIBUTE_FILTER_VARIANT_ID = '"pv"."id"';

/** What decides an attribute's predicate. */
export type FilterAttribute = Pick<CatalogAttributeView, 'key' | 'valueType' | 'isFilterable' | 'isVariantAxis'> & {
  options: ReadonlyArray<{ value: string }>;
};

/** The variant visibility clause over {@link ATTRIBUTE_FILTER_VARIANT_ID}: `null` narrows nothing, `false` hides every variant. */
export type VariantVisibility = SqlFragment | null | false;

/** A decimal number as typed: an optional sign, digits with an optional fraction (or a bare fraction), an optional exponent. */
const DECIMAL_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const pathOf = (key: string): string => `filter[attr.${key}]`;

function invalidValue(key: string, value: string, issue: string): HttpError {
  return new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Invalid value "${value}" for attribute "${key}": ${issue}.`, [
    { path: pathOf(key), issue },
  ]);
}

/** The scalar spellings a value of `attribute` may be stored as, after validating it by type. */
export function attributeFilterSpellings(attribute: FilterAttribute, value: string): ReadonlyArray<string | number | boolean> {
  switch (attribute.valueType) {
    case 'number':
    case 'price': {
      const trimmed = value.trim();
      // Decimal only (sign, fraction, exponent): `Number()` alone also reads `0x10`, `0b1` and `0o7`.
      const n = DECIMAL_NUMBER.test(trimmed) ? Number(trimmed) : Number.NaN;
      if (!Number.isFinite(n)) throw invalidValue(attribute.key, value, 'must be a number');
      return [...new Set<string | number>([n, trimmed, String(n)])];
    }
    case 'boolean': {
      if (value !== 'true' && value !== 'false') throw invalidValue(attribute.key, value, 'must be true or false');
      return [value === 'true', value];
    }
    case 'select':
    case 'enum':
    case 'multiselect': {
      if (attribute.options.length > 0 && !attribute.options.some((o) => o.value === value)) {
        throw invalidValue(attribute.key, value, 'is not an option of this attribute');
      }
      return [value];
    }
    default:
      return [value];
  }
}

/** One key's `(col @> ?::jsonb or …)` and its bound documents. */
function keyPredicate(column: string, attribute: FilterAttribute, values: readonly string[]): SqlFragment {
  const documents: string[] = [];
  for (const value of values) {
    for (const spelling of attributeFilterSpellings(attribute, value)) {
      documents.push(JSON.stringify({ [attribute.key]: spelling }), JSON.stringify({ [attribute.key]: [spelling] }));
    }
  }
  const unique = [...new Set(documents)];
  return { sql: `(${unique.map(() => `${column} @> ?::jsonb`).join(' or ')})`, params: unique };
}

/**
 * The clause the admin list ANDs with its other filters: `null` when no attribute filter is asked,
 * `false` when it can match nothing (every variant hidden while a variant-level key is asked).
 * `variantVisibility` is read only when a variant-level key is present.
 */
export async function attributeFilterClause(
  filters: AdminProductAttributeFilters | undefined,
  attributes: () => Promise<readonly FilterAttribute[]>,
  variantVisibility: () => VariantVisibility,
): Promise<SqlFragment | null | false> {
  if (!filters || filters.length === 0) return null;
  const byKey = new Map((await attributes()).map((a) => [a.key, a] as const));
  const productLevel: SqlFragment[] = [];
  const variantLevel: SqlFragment[] = [];
  for (const { key, values } of filters) {
    const attribute = byKey.get(key);
    if (!attribute || !attribute.isFilterable) {
      throw new HttpError(400, ERROR_CODES.FILTER_NOT_ALLOWED, `Attribute "${key}" is not filterable.`, [
        { path: pathOf(key), issue: 'attribute is not filterable' },
      ]);
    }
    if (attribute.isVariantAxis) variantLevel.push(keyPredicate('"pv"."variant_attribute_values"', attribute, values));
    else productLevel.push(keyPredicate('"products"."attribute_values"', attribute, values));
  }

  const parts = [...productLevel];
  if (variantLevel.length > 0) {
    const visible = variantVisibility();
    if (visible === false) return false;
    const inner = [...variantLevel, ...(visible ? [visible] : [])];
    parts.push({
      sql:
        `exists (select 1 from "product_variants" "pv" where "pv"."parent_product_id" = "products"."id" ` +
        `and "pv"."deleted_at" is null and ${inner.map((f) => f.sql).join(' and ')})`,
      params: inner.flatMap((f) => [...f.params]),
    });
  }
  return { sql: parts.map((f) => f.sql).join(' and '), params: parts.flatMap((f) => [...f.params]) };
}
