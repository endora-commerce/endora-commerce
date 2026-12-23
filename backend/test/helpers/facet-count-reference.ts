import { attributeFilterMatches } from '../../../packages/modules/catalog/src/backend/services/attribute-filter-match.js';
import {
  facetResults,
  isOptionFacet,
  isRangeFacet,
  type FacetAttribute,
  type FacetResult,
  type FacetTally,
} from '../../../packages/modules/catalog/src/backend/services/facet-counts.js';

/**
 * Issue #2853 — the filter panel's counting rule written over product values in memory, as the
 * catalogue counted until PostgreSQL took it over. It is the reference the statement
 * (`facet-counts.sql.ts`) is compared with, not a second implementation anything serves from.
 *
 * `products` are the effective attribute values of the products the listing is cut from. One
 * difference from what used to run: an emptied value (`null`) is left out of a range, where
 * `Number(null)` read as 0.
 */
export function countFacets(
  attributes: readonly FacetAttribute[],
  products: ReadonlyArray<Readonly<Record<string, unknown>>>,
  selected: Readonly<Record<string, readonly string[]>>,
): Map<string, FacetResult> {
  const selection = Object.entries(selected);
  const tally: FacetTally = { options: new Map(), ranges: new Map() };

  for (const values of products) {
    // The one selected key this product fails, if it fails exactly one: it is
    // then counted under that facet alone. Failing two, it is counted nowhere.
    const failed = selection.filter(([key, wanted]) => !attributeFilterMatches(values[key], wanted));
    if (failed.length > 1) continue;

    for (const a of attributes) {
      if (failed.length === 1 && failed[0]![0] !== a.key) continue;
      const value = values[a.key];
      if (value === undefined || value === null) continue;
      if (isOptionFacet(a)) {
        const counts = tally.options.get(a.key) ?? new Map<string, number>();
        tally.options.set(a.key, counts);
        const rendered = Array.isArray(value) ? new Set(value.map((item) => String(item))) : [String(value)];
        for (const option of rendered) counts.set(option, (counts.get(option) ?? 0) + 1);
      } else if (isRangeFacet(a)) {
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(n)) continue;
        const range = tally.ranges.get(a.key) ?? { min: n, max: n };
        tally.ranges.set(a.key, { min: Math.min(range.min, n), max: Math.max(range.max, n) });
      }
    }
  }
  return facetResults(attributes, tally, selected);
}
