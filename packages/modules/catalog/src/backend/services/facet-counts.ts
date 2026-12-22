import type { AttributeValueType } from '@endora-commerce/contracts';
import { attributeFilterMatches } from './attribute-filter-match.js';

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

/**
 * Issue #1380 — the filter panel's counts, **disjunctive**: an option of facet
 * X counts the products that pass every selected filter except X's own and
 * carry that option. That is the listing's own rule — OR within a key, AND
 * across keys, each key judged by {@link attributeFilterMatches} — so the
 * number beside an option is the number of products the listing shows with
 * every other facet's selection kept and that option as its own facet's only
 * selected value. A range facet is taken the same way:
 * under every selection but its own.
 *
 * `products` are the effective attribute values (feature 163, FR-017 b) of
 * the products the listing is cut from — availability, the category and the
 * text match already applied. The selection is applied here, per facet,
 * because each facet needs a different subset of it: one pass over the
 * products, `O(products × (selected + attributes))`, and no statement.
 *
 * What is returned, per attribute key, and what is left out:
 *  - an option is the value rendered as `String` renders it, as the listing
 *    filter compares it; a multiselect contributes each of its items, and a
 *    product counts **once** per option however often an item repeats;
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
export function countFacets(
  attributes: readonly FacetAttribute[],
  products: ReadonlyArray<Readonly<Record<string, unknown>>>,
  selected: Readonly<Record<string, readonly string[]>>,
): Map<string, FacetResult> {
  const selection = Object.entries(selected);
  const optionCounts = new Map<string, Map<string, number>>();
  const ranges = new Map<string, { min: number; max: number }>();
  for (const a of attributes) {
    if (OPTION_TYPES.has(a.valueType)) optionCounts.set(a.key, new Map());
  }

  for (const values of products) {
    // The one selected key this product fails, if it fails exactly one: it is
    // then counted under that facet alone. Failing two, it is counted nowhere.
    let failed: string | null = null;
    let failures = 0;
    for (const [key, wanted] of selection) {
      if (attributeFilterMatches(values[key], wanted)) continue;
      failures += 1;
      failed = key;
      if (failures > 1) break;
    }
    if (failures > 1) continue;

    for (const a of attributes) {
      if (failures === 1 && failed !== a.key) continue;
      const value = values[a.key];
      const counts = optionCounts.get(a.key);
      if (counts !== undefined) {
        if (value === undefined || value === null) continue;
        const rendered = Array.isArray(value) ? new Set(value.map((item) => String(item))) : [String(value)];
        for (const option of rendered) counts.set(option, (counts.get(option) ?? 0) + 1);
      } else if (RANGE_TYPES.has(a.valueType)) {
        // As the panel has always read a range: `Number` of whatever is stored.
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(n)) continue;
        const range = ranges.get(a.key);
        if (range === undefined) ranges.set(a.key, { min: n, max: n });
        else {
          if (n < range.min) range.min = n;
          if (n > range.max) range.max = n;
        }
      }
    }
  }

  const out = new Map<string, FacetResult>();
  for (const a of attributes) {
    const counts = optionCounts.get(a.key);
    if (counts !== undefined) {
      const missing = (selected[a.key] ?? []).filter((value) => !counts.has(value));
      for (const value of echoable(a, missing)) counts.set(value, 0);
      if (counts.size === 0) continue;
      out.set(a.key, {
        options: [...counts]
          .map(([value, count]) => ({ value, count }))
          .sort((x, y) => x.value.localeCompare(y.value, undefined, { numeric: true })),
      });
      continue;
    }
    const range = ranges.get(a.key);
    if (range !== undefined) out.set(a.key, { range });
  }
  return out;
}
