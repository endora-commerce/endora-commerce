import { describe, expect, it } from 'vitest';
import { attributeFilterMatches } from './attribute-filter-match.js';
import { countFacets } from './facet-count-reference.testing.js';
import {
  SELECTED_ECHO_MAX_LENGTH,
  SELECTED_ECHO_MAX_VALUES,
  type FacetAttribute,
  type FacetResult,
} from './facet-counts.js';

/**
 * Issue #1380 — the filter panel's counts are disjunctive: an option of facet X
 * counts the products that pass every selected filter **except X's own** and
 * carry that option. OR within a facet, AND across facets — the listing's own
 * rule (`attributeFilterMatches`), so the count beside an option is the number
 * of products the listing shows with every other facet's selection kept and
 * that option as its own facet's only selected value.
 *
 * The rule is held here over the in-memory reference and `facetResults`, the last step it shares
 * with the listing's own counts; `backend/test/integration/catalog/facet-count-sql-parity.test.ts`
 * holds the statement equal to the reference (issue #2853).
 */

const COLOR: FacetAttribute = { key: 'color', valueType: 'enum' };
const SIZE: FacetAttribute = { key: 'size', valueType: 'enum' };
const TAGS: FacetAttribute = { key: 'tags', valueType: 'multiselect' };
const WEIGHT: FacetAttribute = { key: 'weight', valueType: 'number' };
const ROHS: FacetAttribute = { key: 'rohs', valueType: 'boolean' };

const PRODUCTS: ReadonlyArray<Record<string, unknown>> = [
  { color: 'red', size: 'S', weight: 1 },
  { color: 'red', size: 'M', weight: 2 },
  { color: 'blue', size: 'M', weight: 5 },
  { color: 'blue', size: 'L', weight: 9 },
  { color: 'green', size: 'L', weight: 4 },
];

function optionsOf(result: Map<string, FacetResult>, key: string): Record<string, number> | undefined {
  const facet = result.get(key);
  if (facet === undefined) return undefined;
  if (!('options' in facet)) throw new Error(`${key} is not an option facet`);
  return Object.fromEntries(facet.options.map((o) => [o.value, o.count]));
}

describe('countFacets', () => {
  it('counts the whole set when nothing is selected', () => {
    const result = countFacets([COLOR, SIZE], PRODUCTS, {});
    expect(optionsOf(result, 'color')).toEqual({ red: 2, blue: 2, green: 1 });
    expect(optionsOf(result, 'size')).toEqual({ S: 1, M: 2, L: 2 });
  });

  it('F1 — OR within a facet: selecting red leaves the other colours’ counts unchanged', () => {
    const result = countFacets([COLOR, SIZE], PRODUCTS, { color: ['red'] });
    expect(optionsOf(result, 'color')).toEqual({ red: 2, blue: 2, green: 1 });
  });

  it('F2 — AND across facets: with red selected, size counts the red products only', () => {
    const result = countFacets([COLOR, SIZE], PRODUCTS, { color: ['red'] });
    expect(optionsOf(result, 'size')).toEqual({ S: 1, M: 1 });
  });

  it('F3 — two facets selected: each is counted under the other’s selection only', () => {
    const result = countFacets([COLOR, SIZE], PRODUCTS, { color: ['blue'], size: ['M', 'S'] });
    // Colour under size ∈ {M, S}: red(S), red(M), blue(M).
    expect(optionsOf(result, 'color')).toEqual({ red: 2, blue: 1 });
    // Size under colour = blue: M, L — and S, selected, at 0.
    expect(optionsOf(result, 'size')).toEqual({ M: 1, L: 1, S: 0 });
  });

  it('F4 — a selected option at 0 is returned with 0, and its facet is kept', () => {
    // Under colour = green only size L exists; S stays selected and deselectable.
    const result = countFacets([COLOR, SIZE], PRODUCTS, { color: ['green'], size: ['S'] });
    expect(optionsOf(result, 'size')).toEqual({ L: 1, S: 0 });
    // A selected value no product carries at all is returned too.
    const unknown = countFacets([COLOR], PRODUCTS, { color: ['purple'] });
    expect(optionsOf(unknown, 'color')).toEqual({ red: 2, blue: 2, green: 1, purple: 0 });
    // And a facet whose every option dropped to 0 is kept while something in it is selected.
    const emptied = countFacets([COLOR, SIZE], PRODUCTS, { color: ['purple'], size: ['S'] });
    expect(optionsOf(emptied, 'size')).toEqual({ S: 0 });
  });

  it('F5 — a facet with no hits and no selection is omitted', () => {
    const result = countFacets([COLOR, SIZE, ROHS], PRODUCTS, { color: ['purple'] });
    expect(result.has('size')).toBe(false);
    expect(result.has('rohs')).toBe(false);
    expect(result.has('color')).toBe(true);
  });

  it('F6 — a multiselect matches on any item, and a duplicate item counts once', () => {
    const products = [
      { tags: ['eco', 'eco', 'new'], color: 'red' },
      { tags: ['new'], color: 'blue' },
      { tags: [], color: 'blue' },
    ];
    const result = countFacets([TAGS, COLOR], products, {});
    expect(optionsOf(result, 'tags')).toEqual({ eco: 1, new: 2 });
    const selected = countFacets([TAGS, COLOR], products, { tags: ['eco', 'zzz'] });
    expect(optionsOf(selected, 'color')).toEqual({ red: 1 });
    expect(optionsOf(selected, 'tags')).toEqual({ eco: 1, new: 2, zzz: 0 });
  });

  it('F7 — a range excludes its own filter and applies the others', () => {
    const byColor = countFacets([COLOR, WEIGHT], PRODUCTS, { color: ['blue'] });
    expect(byColor.get('weight')).toEqual({ range: { min: 5, max: 9 } });
    // An exact filter on the numeric key itself does not narrow its own range…
    const byWeight = countFacets([COLOR, WEIGHT], PRODUCTS, { weight: ['2'] });
    expect(byWeight.get('weight')).toEqual({ range: { min: 1, max: 9 } });
    // …and narrows the other facets like any other selection.
    expect(optionsOf(byWeight, 'color')).toEqual({ red: 1 });
    // A range with no finite value is omitted.
    expect(countFacets([WEIGHT], [{ weight: 'n/a' }, {}], {}).has('weight')).toBe(false);
    // An emptied value is no number, so it is not a minimum of 0 either (issue #2853).
    expect(countFacets([WEIGHT], [{ weight: null }, { weight: 3 }], {}).get('weight')).toEqual({
      range: { min: 3, max: 3 },
    });
  });

  it('F8 — an option is rendered as the listing filter renders it, numbers and booleans included', () => {
    const products = [
      { rohs: true, weight: 1.5, tags: [3.5, 4, true] },
      { rohs: false, weight: 1e21, tags: [4] },
      { rohs: null, tags: null },
    ];
    const result = countFacets([ROHS, TAGS], products, {});
    expect(optionsOf(result, 'rohs')).toEqual({ true: 1, false: 1 });
    expect(optionsOf(result, 'tags')).toEqual({ '3.5': 1, '4': 2, true: 1 });
    // Every option offered is a value the listing filter matches on, product for product.
    for (const [key, attr] of [['rohs', ROHS], ['tags', TAGS]] as const) {
      const options = optionsOf(countFacets([attr], products, {}), key) ?? {};
      for (const [value, count] of Object.entries(options)) {
        const matching = products.filter((p) => attributeFilterMatches(p[key], [value])).length;
        expect(count, `${key}=${value}`).toBe(matching);
      }
    }
  });

  it('counts each option as what the listing shows with it as its facet’s only selected value', () => {
    const products: Array<Record<string, unknown>> = [];
    const colors = ['red', 'blue', 'green'];
    const sizes = ['S', 'M', 'L'];
    for (let i = 0; i < 60; i++) {
      products.push({
        color: colors[i % 3],
        size: sizes[(i * 7) % 3],
        tags: i % 4 === 0 ? ['a', 'b'] : i % 4 === 1 ? ['b'] : [],
      });
    }
    const selected = { color: ['red', 'green'], tags: ['b'] };
    const result = countFacets([COLOR, SIZE, TAGS], products, selected);
    for (const attr of [COLOR, SIZE, TAGS]) {
      for (const [value, count] of Object.entries(optionsOf(result, attr.key) ?? {})) {
        const listed = products.filter((p) =>
          Object.entries({ ...selected, [attr.key]: [value] }).every(([k, wanted]) =>
            attributeFilterMatches(p[k], wanted),
          ),
        ).length;
        expect(count, `${attr.key}=${value}`).toBe(listed);
      }
    }
  });

  it('F9 — options come in one fixed order, whatever order the products were read in', () => {
    const products = [
      { size: '10', color: 'red' },
      { size: '2', color: 'blue' },
      { size: 'XL', color: 'red' },
      { size: '1', color: 'green' },
      { size: '2', color: 'red' },
    ];
    const orderOf = (input: ReadonlyArray<Record<string, unknown>>, selected: Record<string, string[]> = {}) => {
      const facet = countFacets([SIZE, COLOR], input, selected).get('size');
      if (facet === undefined || !('options' in facet)) throw new Error('size is not an option facet');
      return facet.options.map((o) => o.value);
    };
    // Numeric strings sort naturally: "2" before "10".
    expect(orderOf(products)).toEqual(['1', '2', '10', 'XL']);
    expect(orderOf([...products].reverse())).toEqual(['1', '2', '10', 'XL']);
    // A selected value at 0 takes its sorted place, not the last one.
    const sel = { color: ['blue'], size: ['10', '3'] };
    expect(orderOf(products, sel)).toEqual(['2', '3', '10']);
    expect(orderOf([...products].reverse(), sel)).toEqual(['2', '3', '10']);
  });

  /**
   * A selected value at 0 is echoed so it stays checked and deselectable — but
   * only a value the attribute can take. The query string is the caller's, and
   * the answer is cached for every anonymous visitor: echoing it verbatim would
   * let `?filter[attr.color]=Buy-now-at-evil.example` publish an option.
   */
  it('F9b — two spellings of one letter, equal to the collation, keep one order too', () => {
    const attributes = [{ key: 'name', valueType: 'string' as const }];
    const composed = { name: '\u00e9' };
    const decomposed = { name: 'e\u0301' };
    const orders = [
      [composed, decomposed],
      [decomposed, composed],
    ].map((products) => countFacets(attributes, products, {}).get('name'));
    const fixed = { options: [{ value: 'e\u0301', count: 1 }, { value: '\u00e9', count: 1 }] };
    expect(orders).toEqual([fixed, fixed]);
  });

  it('F10 — echoes a selected value at 0 only when the attribute can take it', () => {
    const color: FacetAttribute = {
      key: 'color',
      valueType: 'enum',
      options: [{ value: 'red' }, { value: 'blue' }, { value: 'green' }, { value: 'purple' }],
    };
    const tags: FacetAttribute = { key: 'tags', valueType: 'multiselect', options: [{ value: 'eco' }] };
    const products = [{ color: 'red', size: 'M', tags: ['eco'] }];

    // A defined option nobody carries is echoed; a value outside the list is not.
    const byList = countFacets([color, SIZE, tags], products, {
      color: ['purple', 'Buy-now-at-evil.example'],
      tags: ['eco', 'zzz'],
    });
    expect(optionsOf(byList, 'color')).toEqual({ red: 1, purple: 0 });
    // Under the colour selection no product is left: `eco` is echoed at 0, `zzz` is not.
    expect(optionsOf(byList, 'tags')).toEqual({ eco: 0 });

    // A boolean takes two values.
    const rohs = countFacets([ROHS], [{ rohs: true }], { rohs: ['false', 'maybe'] });
    expect(optionsOf(rohs, 'rohs')).toEqual({ true: 1, false: 0 });

    // A value counted on a product is never dropped, listed or not.
    const legacy = countFacets([color], [{ color: 'teal' }], { color: ['teal'] });
    expect(optionsOf(legacy, 'color')).toEqual({ teal: 1 });

    // An attribute that is never matched leaves no facet for an unknown value alone.
    expect(countFacets([color], products, { color: ['Buy-now-at-evil.example'] }).get('color')).toEqual({
      options: [{ value: 'red', count: 1 }],
    });
  });

  it('F11 — caps the echo of an attribute with no option list, in number and in length', () => {
    const notes: FacetAttribute = { key: 'notes', valueType: 'string' };
    const junk = Array.from({ length: 2000 }, (_, i) => `junk-${String(i).padStart(4, '0')}`);
    const long = 'x'.repeat(SELECTED_ECHO_MAX_LENGTH + 1);
    const result = countFacets([notes], [{ notes: 'real' }], { notes: [long, ...junk] });
    const options = optionsOf(result, 'notes') ?? {};
    expect(options['real']).toBe(1);
    expect(options[long]).toBeUndefined();
    expect(Object.keys(options).length).toBe(1 + SELECTED_ECHO_MAX_VALUES);
    // Within the caps, a free value at 0 stays checked and deselectable.
    expect(optionsOf(countFacets([notes], [{ notes: 'real' }], { notes: ['typed'] }), 'notes')).toEqual({
      real: 1,
      typed: 0,
    });
    // An option-style attribute whose definition lists no options is capped the same way.
    const bare: FacetAttribute = { key: 'size', valueType: 'enum', options: [] };
    expect(Object.keys(optionsOf(countFacets([bare], [], { size: junk }), 'size') ?? {}).length).toBe(
      SELECTED_ECHO_MAX_VALUES,
    );
  });
});
