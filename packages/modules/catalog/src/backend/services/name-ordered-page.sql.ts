import { overrideTextSql, type EffectiveValueScope } from './effective-value.sql.js';
import {
  AVAILABILITY_PRODUCT_COLUMNS,
  type AvailabilityCondition,
  type ListingCondition,
  type ListingFragment,
} from './product-availability.sql.js';

/** One row of a page in the name order: the product, and the name it was ordered by. */
export interface NameOrderedRow {
  id: string;
  name: string;
}

export interface NameOrderedPageInput {
  availability: AvailabilityCondition;
  /** Conditions of the listing beside availability and the attribute and text filters. */
  narrowing: readonly ListingCondition[];
  /** The attribute and free-text filters. */
  filters: readonly ListingCondition[];
  /** Where the effective name is read: the request's channel and content language. */
  scope: EffectiveValueScope;
  direction: 'asc' | 'desc';
  /** The last row of the page before; everything strictly after it is read. */
  after?: NameOrderedRow;
  limit: number;
}

/**
 * Issue #2851 — one page of a listing in the order of the effective name, as `(id, name)` rows.
 *
 * No index holds that order, so every match has to be named before the first row is known. Read
 * by `effectiveTextSql` that is two subqueries per match, stated once more for each place the name
 * stands in, and Postgres compiled the statement (JIT) on top: 0.7 s for the first page and 1.4 s
 * for the next one of 40 000 products. Here the override rows are joined once and the name is one
 * column, which the order and the "after this row" condition share.
 *
 * The chain is `effectiveTextSql`'s — the (channel, language) row, else the channel row, else the
 * Global name — and so is the order, `(name, id)` in one direction: a cursor issued by either form
 * continues in the other. `name-ordered-page-parity.test.ts` holds the two together.
 */
export function nameOrderedPageSql(input: NameOrderedPageInput): ListingFragment {
  const { joins, where } = input.availability.joined('p');
  const { channelId, languageCode } = input.scope;
  const conditions = [...input.narrowing, ...input.filters];
  const narrowed = conditions.map((c) => c.sql('p'));
  const narrowedParams = conditions.flatMap((c) => c.params);

  // Issue #3480 — a filter's high cost hides the difference between a good and a bad join order
  // after it, so the filtered products are gathered first, in a statement part of their own.
  const gathered = input.filters.length > 0;
  const head: ListingFragment = gathered
    ? {
        sql:
          `with narrowed as materialized (select ${[...AVAILABILITY_PRODUCT_COLUMNS, 'name'].map((c) => `p.${c}`).join(', ')} ` +
          `from products p where p.deleted_at is null and p.archived_at is null and ${narrowed.join(' and ')}) `,
        params: narrowedParams,
      }
    : { sql: '', params: [] };

  const names: string[] = [];
  const nameJoins: string[] = [];
  const nameParams: unknown[] = [];
  if (languageCode !== null) {
    names.push(`when nl.value is not null then ${overrideTextSql('nl.value')}`);
    // `language_code` is unique as written and compared without case, so two spellings of one
    // language may both have a row: the second one is left out, or the product would be listed twice.
    nameJoins.push(
      `left join product_value_overrides nl on nl.product_id = p.id and nl.attribute_key = 'name' and nl.channel_id = ? ` +
        `and lower(nl.language_code) = lower(?::text) ` +
        `and not exists (select 1 from product_value_overrides nd where nd.product_id = nl.product_id ` +
        `and nd.attribute_key = 'name' and nd.channel_id = nl.channel_id ` +
        `and lower(nd.language_code) = lower(nl.language_code) and nd.id < nl.id)`,
    );
    nameParams.push(channelId, languageCode);
  }
  names.push(`when nc.value is not null then ${overrideTextSql('nc.value')}`);
  nameJoins.push(
    `left join product_value_overrides nc on nc.product_id = p.id and nc.attribute_key = 'name' and nc.channel_id = ? ` +
      `and nc.language_code is null`,
  );
  nameParams.push(channelId);

  const own = [where.sql, ...(gathered ? [] : narrowed)].join(' and ');
  const after = input.after;
  const paged = `${after === undefined ? '' : ` where (n.name, n.id) ${input.direction === 'asc' ? '>' : '<'} (?::text, ?::uuid)`}`;
  return {
    sql:
      `${head.sql}select n.id::text as "id", n.name as "name" from (` +
      `select p.id, (case ${names.join(' ')} else coalesce(p.name, '') end) as name ` +
      `from ${gathered ? 'narrowed' : 'products'} p ${joins.sql} ${nameJoins.join(' ')} where ${own}) n${paged} ` +
      `order by n.name ${input.direction}, n.id ${input.direction} limit ?`,
    params: [
      ...head.params,
      ...joins.params,
      ...nameParams,
      ...where.params,
      ...(gathered ? [] : narrowedParams),
      ...(after === undefined ? [] : [after.name, after.id]),
      input.limit,
    ],
  };
}
