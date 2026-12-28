import type { ScopeLevel } from '@endora-commerce/contracts';
import type { EffectiveValueScope, SqlExpression } from './effective-value.sql.js';
import { isOptionFacet, isRangeFacet, type FacetAttribute, type FacetTally } from './facet-counts.js';
import type { ListingCondition, ListingFragment } from './product-availability.sql.js';

/**
 * Issue #2853 — the filter panel's counts as **one statement that answers with counts**, so what
 * reaches the process grows with the number of distinct values and not with the number of
 * products. The rule is the disjunctive one `facet-counts.ts` states.
 *
 * One pass over the products, in three steps:
 *  1. `l` — the products the caller's `from` and `where` admit, each with its effective value per
 *     attribute ({@link effectiveValues}).
 *  2. `m` — with a selection only: which selected filters the product fails, by the listing's own
 *     condition (`matches`). A product failing two is counted nowhere, one failing exactly one is
 *     counted under that facet alone.
 *  3. one grouping set per attribute over the **raw** `jsonb` value. How a value reads as an
 *     option is not restated here: {@link FacetCountsStatement.tally} renders each distinct value
 *     as JavaScript does and adds up those that read the same (`1`, `1.0` and `"1"`). A
 *     multiselect is grouped as a whole list and split there.
 *
 * The steps are subqueries with `offset 0`, not CTEs: PostgreSQL then neither works a value out
 * again at every use (4.1 s against 1.3 s for 12 attributes and 2 selections over 240 000
 * products) nor writes the products to a temporary file to read them twice (40 to 80 MB).
 *
 * A range takes its numbers' `min` and `max` in SQL. A stored value of another kind may still be a
 * number to JavaScript's `Number` (`""`, `"0x10"`, `true`): a plain decimal string is cast here,
 * any other candidate is grouped like an option and judged by `Number` in the process. Every cast
 * is guarded by a `case`, so no stored value can fail the statement.
 */

export interface FacetSqlAttribute extends FacetAttribute {
  scopeLevels: readonly ScopeLevel[];
}

export interface FacetCountsRow {
  k: number;
  /** `jsonb` as text: the driver must not decide what a string value parses to. */
  v: string;
  n: number;
}

export interface FacetCountsStatement {
  sql: string;
  params: unknown[];
  tally: (rows: readonly FacetCountsRow[]) => FacetTally;
}

/** What rounds to a finite double: from here on `JSON.parse` answers `Infinity`. */
const DOUBLE_LIMIT = '1.7976931348623158079e308';
/** `k` of the one row that carries every range's `min` and `max`. */
const RANGES = -1;

const typeOf = (v: string) => `jsonb_typeof(${v})`;
const textOf = (v: string) => `(${v} #>> '{}')`;
// No `?` in a pattern: it would read as a placeholder.
const isPlainDecimal = (v: string) => `${textOf(v)} ~ '^[+-]{0,1}[0-9]{1,30}([.][0-9]{1,30}){0,1}$'`;

/** The number of a range attribute's value, where SQL can tell it exactly. */
function numberOf(v: string): string {
  return (
    `(case ${typeOf(v)} ` +
    `when 'number' then (case when abs(${v}::numeric) < ${DOUBLE_LIMIT} then ${v}::numeric end) ` +
    `when 'string' then (case when ${isPlainDecimal(v)} then ${textOf(v)}::numeric end) end)`
  );
}

/**
 * Whether a range attribute's value that {@link numberOf} leaves out may be a number to
 * `Number`. A superset, so a date or a word is not carried out of the database one by one.
 */
function maybeNumber(v: string): string {
  return (
    `(case ${typeOf(v)} when 'boolean' then true when 'array' then true ` +
    `when 'string' then not (${isPlainDecimal(v)}) and ${textOf(v)} !~ '[0-9]-' ` +
    `and (${textOf(v)} !~ '[a-df-zA-DF-Z]' or ${textOf(v)} ~ '0[xXoObB][0-9a-fA-F]') ` +
    `else false end)`
  );
}

/**
 * `select v0, v1, …`: the effective value of every attribute (`effective-value.sql.ts`' chain) of
 * each product of `from products p <joins> where <where>`.
 *
 * **Change both.** This is a second statement of the chain in `effectiveAttributeSql`
 * (`effective-value.sql.ts`), which the listing filters by; that file says why, and
 * `backend/test/integration/catalog/facet-count-sql-parity.test.ts` holds the two to one answer.
 *
 * Three levels, because PostgreSQL keeps whatever sits above a correlated subquery on one process:
 * the Global values are taken out of the attribute bag in the innermost one, which may run in
 * parallel; the override rows are read in the next, once per product rather than twice per
 * attribute, and only for a product that has any; the last lays them over. `offset 0` keeps the
 * planner from folding the levels back together. Reading all override rows once and joining them
 * is no faster over a whole catalogue that uses overrides, and costs a listing of 60 products
 * 350 ms instead of 3 ms.
 */
function effectiveValues(
  attributes: readonly FacetSqlAttribute[],
  scope: EffectiveValueScope,
  joins: ListingFragment,
  where: ListingFragment,
): ListingFragment {
  const { channelId, languageCode } = scope;
  const perChannel = attributes.filter((a) => a.scopeLevels.includes('C')).map((a) => a.key);
  const perLanguage =
    languageCode === null
      ? []
      : attributes.filter((a) => a.scopeLevels.includes('C') && a.scopeLevels.includes('CL')).map((a) => a.key);
  const globals: ListingFragment = {
    sql:
      `select p.id, ${attributes.map((_, i) => `p.attribute_values -> ?::text as v${i}`).join(', ')} ` +
      `from products p ${joins.sql} where ${where.sql}`,
    params: [...attributes.map((a) => a.key), ...joins.params, ...where.params],
  };
  if (perChannel.length === 0) return globals;

  const list = (keys: readonly string[]) => keys.map(() => '?').join(',');
  const rows = (filter: string) =>
    `coalesce(jsonb_object_agg(o.attribute_key, o.value -> 'v') filter (where ${filter}), '{}'::jsonb)`;
  const language =
    perLanguage.length === 0
      ? { sql: 'o.language_code is null', params: [] }
      : {
          sql:
            `(o.language_code is null or ` +
            `(lower(o.language_code) = lower(?::text) and o.attribute_key in (${list(perLanguage)})))`,
          params: [languageCode, ...perLanguage],
        };
  // A present row answers whatever it holds: an empty override is JSON `null`, not SQL `NULL`.
  const laidOver = attributes.map((a, i) =>
    a.scopeLevels.includes('C')
      ? { sql: `coalesce(b.overrides -> ?::text, b.v${i}) as v${i}`, params: [a.key] }
      : { sql: `b.v${i}`, params: [] },
  );
  return {
    sql:
      `select ${laidOver.map((v) => v.sql).join(', ')} from (select g.*, ` +
      `case when exists (select 1 from product_value_overrides e where e.product_id = g.id) then ` +
      // The channel × language row wins over the channel's.
      `(select ${rows('o.language_code is null')} || ${rows('o.language_code is not null')} ` +
      `from product_value_overrides o where o.product_id = g.id and o.channel_id = ? ` +
      `and o.attribute_key in (${list(perChannel)}) and ${language.sql}) end as overrides ` +
      `from (${globals.sql} offset 0) g offset 0) b`,
    params: [
      ...laidOver.flatMap((v) => v.params),
      ...[channelId, ...perChannel],
      ...language.params,
      ...globals.params,
    ],
  };
}

/**
 * The statement counting `attributes` over the products of `from products p <joins> where <where>`,
 * under `selected`. `null` when no attribute is counted.
 */
export function facetCountsStatement(input: {
  attributes: readonly FacetSqlAttribute[];
  selected: Readonly<Record<string, readonly string[]>>;
  scope: EffectiveValueScope;
  joins: ListingFragment;
  where: ListingFragment;
  /** The listing's attribute filter over an expression holding the effective value. */
  matches: (value: SqlExpression, wanted: readonly string[]) => ListingCondition;
}): FacetCountsStatement | null {
  const { selected, scope, joins, where, matches } = input;
  const read = input.attributes.filter(
    (a) => isOptionFacet(a) || isRangeFacet(a) || Object.hasOwn(selected, a.key),
  );
  const at = read.map((a, i) => ({ a, i, v: `v${i}`, filtered: Object.hasOwn(selected, a.key) }));
  const counted = at.filter(({ a }) => isOptionFacet(a) || isRangeFacet(a));
  if (counted.length === 0) return null;
  const ranges = counted.filter(({ a }) => isRangeFacet(a));

  const params: unknown[] = [];
  const bind = (fragment: ListingFragment): string => {
    params.push(...fragment.params);
    return fragment.sql;
  };
  const flags: string[] = [];

  const filters = at.filter(({ filtered }) => filtered);
  const failures = filters.map(({ i }) => `f${i}`).join(' + ');
  for (const { a, i, v } of filters) {
    const condition = matches({ sql: () => `l.${v}`, params: [] }, selected[a.key]!);
    flags.push(`(case when ${bind({ sql: condition.sql('l'), params: condition.params })} then 0 else 1 end) as f${i}`);
  }
  const products = `(${bind(effectiveValues(read, scope, joins, where))} offset 0) l`;
  const source =
    filters.length === 0 ? products : `(select l.*, ${flags.join(', ')} from ${products} offset 0) m where ${failures} <= 1`;
  /** Passes every selected filter but this attribute's own. */
  const admitted = ({ i, filtered }: { i: number; filtered: boolean }) =>
    filters.length === 0 ? [] : [`${failures} = ${filtered ? `f${i}` : '0'}`];
  const when = (conditions: string[], then: string) =>
    conditions.length === 0 ? then : `case when ${conditions.join(' and ')} then ${then} end`;

  const groups = counted.map((c) => ({
    i: c.i,
    column: `${when([...admitted(c), ...(isRangeFacet(c.a) ? [maybeNumber(c.v)] : [])], c.v)} as g${c.i}`,
  }));
  const value = `coalesce(${groups.map(({ i }) => `g${i}`).join(', ')})`;
  const numbers = ranges.map((c) => `${when(admitted(c), numberOf(c.v))} as r${c.i}`);
  const bounds = ranges.flatMap(({ i }) => [`min(r${i})::text`, `max(r${i})::text`]);
  /** The one row over every product, which carries the ranges' bounds. */
  const overall = `${groups.map(({ i }) => `grouping(g${i})`).join(' + ')} = ${groups.length}`;
  const sql =
    // One `grouping()` per column: a single call takes 31 at most.
    `select case ${groups.map(({ i }) => `when grouping(g${i}) = 0 then ${i}`).join(' ')} else ${RANGES} end as k, ` +
    (ranges.length === 0
      ? `${value}::text as v, `
      : `case when ${overall} then to_jsonb(array[${bounds.join(', ')}])::text else ${value}::text end as v, `) +
    `count(*)::int as n from (select ${[...groups.map((g) => g.column), ...numbers].join(', ')} from ${source}) g ` +
    `group by grouping sets (${groups.map(({ i }) => `(g${i})`).join(', ')}${ranges.length === 0 ? '' : ', ()'}) ` +
    // An emptied value is no option; asked per group, not per product. SQL `NULL` fails it too.
    `having jsonb_typeof(${value}) <> 'null'${ranges.length === 0 ? '' : ` or ${overall}`}`;

  const byIndex = new Map(counted.map(({ a, i }) => [i, a]));
  return {
    sql,
    params,
    tally: (rows) => {
      const tally: FacetTally = { options: new Map(), ranges: new Map() };
      const widen = (key: string, stored: unknown): void => {
        const n = typeof stored === 'number' ? stored : Number(stored);
        if (!Number.isFinite(n)) return;
        const range = tally.ranges.get(key);
        tally.ranges.set(key, { min: Math.min(n, range?.min ?? n), max: Math.max(n, range?.max ?? n) });
      };
      for (const row of rows) {
        const stored: unknown = JSON.parse(row.v);
        if (row.k === RANGES) {
          const bounds = stored as Array<string | null>;
          ranges.forEach(({ a }, at) => {
            for (const bound of bounds.slice(2 * at, 2 * at + 2)) if (bound !== null) widen(a.key, bound);
          });
          continue;
        }
        const a = byIndex.get(row.k)!;
        if (isRangeFacet(a)) {
          widen(a.key, stored);
          continue;
        }
        const counts = tally.options.get(a.key) ?? new Map<string, number>();
        tally.options.set(a.key, counts);
        // A product counts once per option, however often a list repeats it.
        const rendered = Array.isArray(stored) ? new Set(stored.map((item) => String(item))) : [String(stored)];
        for (const option of rendered) counts.set(option, (counts.get(option) ?? 0) + row.n);
      }
      return tally;
    },
  };
}
