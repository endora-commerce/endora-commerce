import { AVAILABILITY_PRODUCT_COLUMNS, type ListingCondition, type ListingFragment } from './product-availability.sql.js';

export interface GatheredProductsInput {
  /** What the listing is narrowed to beside its filters: a category, or the channel's products without one. */
  narrowing: readonly ListingCondition[];
  /** The attribute and free-text filters. */
  filters: readonly ListingCondition[];
  /** Product columns the caller reads beside `id` and those of the availability condition. */
  columns: readonly string[];
}

/**
 * The `with` clause of a listing's statement that gathers the products its filters match, as
 * `narrowed`, before the channel is joined to them.
 *
 * Postgres cannot estimate a filter over an effective value. Left in one statement with the
 * channel, a text search in a category of 40 000 products was expected to match 4 products, matched
 * 8 889, and had every one compared with every product of the channel: 50 s (issue #3552, the
 * plan of #3480). In a part of its own the filter has no say in how the channel is joined.
 *
 * What the listing is narrowed to is a part of its own too: a category, or the whole channel where
 * there is none. Its size is known, and the filter is asked of those products alone, not of the
 * whole catalogue. `offset 0` keeps the read of each by its id: joined freely, 50 000 listed
 * products were compared with 50 000 matches, 60 s.
 */
export function gatheredProductsSql({ narrowing, filters, columns }: GatheredProductsInput): ListingFragment {
  const present = 'p.deleted_at is null and p.archived_at is null';
  return {
    sql:
      `with listed as materialized (select p.id from products p where ${[present, ...narrowing.map((c) => c.sql('p'))].join(' and ')}), ` +
      `narrowed as materialized (select m.* from listed l cross join lateral ` +
      `(select ${[...AVAILABILITY_PRODUCT_COLUMNS, ...columns].map((c) => `p.${c}`).join(', ')} from products p ` +
      `where p.id = l.id and ${[present, ...filters.map((c) => c.sql('p'))].join(' and ')} offset 0) m) `,
    params: [...narrowing.flatMap((c) => c.params), ...filters.flatMap((c) => c.params)],
  };
}

/** {@link gatheredProductsSql} as a condition on a product's id, for a statement that states its own `from`. */
export function gatheredProductsCondition(input: Omit<GatheredProductsInput, 'columns'>): ListingCondition {
  const gathered = gatheredProductsSql({ ...input, columns: [] });
  return { sql: (alias) => `${alias}.id in (${gathered.sql}select id from narrowed)`, params: gathered.params };
}
