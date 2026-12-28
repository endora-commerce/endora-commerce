import { gatheredProductsSql, type GatheredProductsInput } from './gathered-products.sql.js';
import type { AvailabilityCondition, ListingCondition } from './product-availability.sql.js';

export interface TextSearchPageInput extends Omit<GatheredProductsInput, 'columns'> {
  availability: AvailabilityCondition;
  /** The last row of the page before; everything strictly after it is read. */
  after?: { createdAt: string; id: string };
  limit: number;
}

/**
 * Issue #3552 — the products of one page of a text search in a category, in the listing's
 * default order, newest first, as a condition on a product's id. The rows, their order and the
 * "after this row" condition are the listing's own (`text-search-page.test.ts`); only how they are found differs, see
 * {@link gatheredProductsSql}.
 */
export function textSearchPageCondition(input: TextSearchPageInput): ListingCondition {
  const gathered = gatheredProductsSql({ ...input, columns: ['created_at'] });
  const { joins, where } = input.availability.joined('p');
  const { after } = input;
  return {
    sql: (alias) =>
      `${alias}.id in (${gathered.sql}select p.id from narrowed p ${joins.sql} where ${where.sql}` +
      `${after === undefined ? '' : ' and (p.created_at, p.id) < (?::timestamptz, ?::uuid)'} ` +
      `order by p.created_at desc, p.id desc limit ?)`,
    params: [
      ...gathered.params,
      ...joins.params,
      ...where.params,
      ...(after === undefined ? [] : [after.createdAt, after.id]),
      input.limit,
    ],
  };
}
