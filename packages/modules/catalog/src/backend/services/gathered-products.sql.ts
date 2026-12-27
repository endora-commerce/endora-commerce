import { AVAILABILITY_PRODUCT_COLUMNS, type ListingCondition, type ListingFragment } from './product-availability.sql.js';

export interface GatheredProductsInput {
  /** Conditions of the listing beside availability and the attribute and text filters. */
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
 * The category is a part of its own too: its size is known, so a small category's products are
 * read by id and the filter is asked of them alone, not of the whole catalogue. Without a category
 * the caller decides: a statement that stops at a page's last row is faster without this.
 */
export function gatheredProductsSql({ narrowing, filters, columns }: GatheredProductsInput): ListingFragment {
  const present = 'p.deleted_at is null and p.archived_at is null';
  const own = narrowing.map((c) => c.sql('p'));
  const listed = own.length > 0;
  return {
    sql:
      `with ${listed ? `listed as materialized (select p.id from products p where ${[present, ...own].join(' and ')}), ` : ''}` +
      `narrowed as materialized (select ${[...AVAILABILITY_PRODUCT_COLUMNS, ...columns].map((c) => `p.${c}`).join(', ')} ` +
      `from ${listed ? 'listed l join products p on p.id = l.id' : 'products p'} ` +
      `where ${[present, ...filters.map((c) => c.sql('p'))].join(' and ')}) `,
    params: [...narrowing.flatMap((c) => c.params), ...filters.flatMap((c) => c.params)],
  };
}

/** {@link gatheredProductsSql} as a condition on a product's id, for a statement that states its own `from`. */
export function gatheredProductsCondition(input: Omit<GatheredProductsInput, 'columns'>): ListingCondition {
  const gathered = gatheredProductsSql({ ...input, columns: [] });
  return { sql: (alias) => `${alias}.id in (${gathered.sql}select id from narrowed)`, params: gathered.params };
}
