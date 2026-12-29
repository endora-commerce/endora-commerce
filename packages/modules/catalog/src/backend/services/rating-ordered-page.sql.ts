import type { ListingRatedProducts } from '@endora-commerce/contracts';
import { gatheredProductsSql } from './gathered-products.sql.js';
import type { AvailabilityCondition, ListingCondition, ListingFragment } from './product-availability.sql.js';

/** One rated product of a page in the rating order, with the values it was ordered by. */
export interface RatingOrderedRow {
  id: string;
  /** The score: a whole number, as text. */
  rating: string;
}

export interface RatingOrderedPageInput {
  availability: AvailabilityCondition;
  /** The category listed. It reads nothing of a product but its id, so it narrows the scores before they are ordered. */
  category?: ListingCondition | undefined;
  /** The listing's other conditions beside availability and the attribute and text filters. */
  narrowing: readonly ListingCondition[];
  /** The attribute and free-text filters. */
  filters: readonly ListingCondition[];
  rated: ListingRatedProducts;
  /** The last row of the page before; everything strictly after it is read. */
  after?: RatingOrderedRow;
  limit: number;
}

/**
 * Issue #2678 — the **rated** part of one page of a listing ordered by rating: best score first, the
 * id between equal scores. The products without a rating come after all of these, in the listing's
 * default order, and are the default statement's with {@link unratedCondition}.
 *
 * Over a whole channel the scores are ordered first and the products looked up in that order, one by
 * one, until the page is full: `offset 0` keeps the lookup a lookup. Left to plan it as a join,
 * Postgres expected 28 available products of 100 000, found every one of them and their 20 000
 * scores, and took 160 ms for 25 rows. That is also why nothing of the product itself, its age for
 * one, stands between equal scores: it would have to be read for every rated product first.
 *
 * Under a filter few of the best may match, so the matches are gathered first and their scores
 * ordered.
 */
export function ratingOrderedPageSql(input: RatingOrderedPageInput): ListingFragment {
  const { after, rated, availability, category } = input;
  const start = after === undefined ? '' : ' and (scored.score, scored.id) < (?::bigint, ?::uuid)';
  const scores = `(select scored.id, scored.score from (select product_id as id, score from (${rated.sql}) r) scored where ${category?.sql('scored') ?? 'true'}${start}`;
  const scoreParams = [...rated.params, ...(category?.params ?? []), ...(after === undefined ? [] : [after.rating, after.id])];
  const select = `select rated.id::text as "id", rated.score::text as "rating" from`;
  const order = 'order by rated.score desc, rated.id desc limit ?';
  if (input.filters.length > 0) {
    const head = gatheredProductsSql({ ...input, narrowing: [...(category ? [category] : []), ...input.narrowing], columns: [] });
    const { joins, where } = availability.joined('p');
    return {
      sql: `${head.sql}${select} narrowed p ${joins.sql} join ${scores}) rated on rated.id = p.id where ${where.sql} ${order}`,
      params: [...head.params, ...joins.params, ...scoreParams, ...where.params, input.limit],
    };
  }
  const own = [availability, ...input.narrowing];
  return {
    sql:
      `${select} ${scores} order by scored.score desc, scored.id desc) rated cross join lateral ` +
      `(select 1 from products p where p.id = rated.id and ${own.map((c) => c.sql('p')).join(' and ')} offset 0) listed ${order}`,
    params: [...scoreParams, ...own.flatMap((c) => c.params), input.limit],
  };
}

/** The products {@link ratingOrderedPageSql} leaves out: those without a rating. */
export function unratedCondition(rated: ListingRatedProducts): ListingCondition {
  return {
    sql: (alias) => `${alias}.id not in (select rated.product_id from (${rated.sql}) rated)`,
    params: [...rated.params],
  };
}
