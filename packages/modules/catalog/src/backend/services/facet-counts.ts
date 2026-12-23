import type { AttributeValueType } from '@endora-commerce/contracts';

/** One filterable attribute, as far as counting it goes. */
export interface FacetAttribute {
  key: string;
  valueType: AttributeValueType;
  /**
   * The values the attribute's definition offers (a select's options) — what
   * a selected value at `0` is checked against before it is echoed. Absent or
   * empty for an attribute that takes free values.
   */
  options?: ReadonlyArray<{ value: string }> | undefined;
}

/**
 * The most selected values at `0` echoed for one attribute that has no option
 * list, and the longest such value. The query string is the caller's and the
 * anonymous answer is shared, so an echo without a bound would let any caller
 * publish options of its own choosing into every visitor's panel. The numbers
 * are the platform's existing bound on an `in` list of field values
 * (`customFieldFilterSchema.in`: at most 50 values of at most 200 characters,
 * 200 also being the longest option value a definition accepts); the listing
 * parser has none of its own to reuse.
 */
export const SELECTED_ECHO_MAX_VALUES = 50;
export const SELECTED_ECHO_MAX_LENGTH = 200;

/** What `String` renders a boolean value as, i.e. every value a boolean filter can match. */
const BOOLEAN_VALUES: ReadonlySet<string> = new Set(['true', 'false']);

/**
 * The selected values of `a` that are echoed at `0` when nothing counted
 * carries them: a value the attribute can take — one of its options, or
 * `true` / `false` for a boolean — and, for an attribute with no option list,
 * the first {@link SELECTED_ECHO_MAX_VALUES} of no more than
 * {@link SELECTED_ECHO_MAX_LENGTH} characters.
 */
function echoable(a: FacetAttribute, selected: readonly string[]): string[] {
  if (a.valueType === 'boolean') return selected.filter((v) => BOOLEAN_VALUES.has(v));
  if (a.options !== undefined && a.options.length > 0) {
    const known = new Set(a.options.map((o) => o.value));
    return selected.filter((v) => known.has(v));
  }
  return selected.filter((v) => v.length <= SELECTED_ECHO_MAX_LENGTH).slice(0, SELECTED_ECHO_MAX_VALUES);
}

/** A facet's counted shape: options with counts, or a numeric range. */
export type FacetResult =
  | { options: Array<{ value: string; count: number }> }
  | { range: { min: number; max: number } };

const OPTION_TYPES: ReadonlySet<AttributeValueType> = new Set<AttributeValueType>([
  'enum',
  'select',
  'multiselect',
  'boolean',
  'string',
]);
const RANGE_TYPES: ReadonlySet<AttributeValueType> = new Set<AttributeValueType>(['number', 'price', 'date']);

export const isOptionFacet = (a: FacetAttribute): boolean => OPTION_TYPES.has(a.valueType);
export const isRangeFacet = (a: FacetAttribute): boolean => RANGE_TYPES.has(a.valueType);

/** What was counted, by attribute key: an option's text to its products, and a range's bounds. */
export interface FacetTally {
  options: Map<string, Map<string, number>>;
  ranges: Map<string, { min: number; max: number }>;
}

/**
 * Issue #1380 — the filter panel's counts, **disjunctive**: an option of facet
 * X counts the products that pass every selected filter except X's own and
 * carry that option. That is the listing's own rule — OR within a key, AND
 * across keys — so the number beside an option is the number of products the
 * listing shows with every other facet's selection kept and that option as its
 * own facet's only selected value. A range facet is taken the same way: under
 * every selection but its own.
 *
 * The counting itself is one statement (`facet-counts.sql.ts`, issue #2853).
 * This is its last step, over what was counted. What is returned, per attribute
 * key, and what is left out:
 *  - an option is the value rendered as `String` renders it, as the listing
 *    filter compares it; a multiselect contributes each of its items, and a
 *    product counts **once** per option however often an item repeats;
 *  - an emptied value (`null`) is no option, and no number of a range;
 *  - a selected value is returned — with `0` when nothing under the other
 *    selections carries it — so the panel keeps it checked and deselectable,
 *    provided it is a value the attribute can take (see {@link echoable}):
 *    the selection is the caller's text, and the answer is shared;
 *  - a facet is omitted when no option has a count and nothing in it is
 *    selected, and a range facet when no product carries a finite number;
 *  - a facet's options are in one fixed order, by value, numbers compared as
 *    numbers ("2" before "10"), so they do not move as the selection changes
 *    the set read or the order it was read in. A selected value at `0` takes
 *    its place in that order. The option's label is its value, so the order
 *    is the one the panel shows.
 */
export function facetResults(
  attributes: readonly FacetAttribute[],
  tally: FacetTally,
  selected: Readonly<Record<string, readonly string[]>>,
): Map<string, FacetResult> {
  const out = new Map<string, FacetResult>();
  for (const a of attributes) {
    if (isOptionFacet(a)) {
      const counts = new Map(tally.options.get(a.key));
      const missing = (selected[a.key] ?? []).filter((value) => !counts.has(value));
      for (const value of echoable(a, missing)) counts.set(value, 0);
      if (counts.size === 0) continue;
      out.set(a.key, {
        options: [...counts]
          .map(([value, count]) => ({ value, count }))
          // The collation holds some different texts equal (`é` in its two encodings); those go by code unit.
          .sort((x, y) => x.value.localeCompare(y.value, undefined, { numeric: true }) || (x.value < y.value ? -1 : 1)),
      });
      continue;
    }
    const range = tally.ranges.get(a.key);
    if (range !== undefined) out.set(a.key, { range });
  }
  return out;
}
