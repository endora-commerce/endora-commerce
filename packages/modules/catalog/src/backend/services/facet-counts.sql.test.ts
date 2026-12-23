import { describe, expect, it } from 'vitest';
import { facetCountsStatement, type FacetSqlAttribute } from './facet-counts.sql.js';

/**
 * Issue #2853 — the shape of the counting statement and the reading of its rows. That it counts
 * what the listing shows is held on PostgreSQL by
 * `backend/test/integration/catalog/facet-count-sql-parity.test.ts`.
 */
const CHANNEL = '11111111-1111-4111-8111-111111111111';
const attribute = (key: string, valueType: FacetSqlAttribute['valueType'], scoped = false): FacetSqlAttribute => ({
  key,
  valueType,
  scopeLevels: scoped ? ['G', 'C', 'CL'] : ['G'],
});

const build = (
  attributes: FacetSqlAttribute[],
  selected: Record<string, string[]> = {},
  languageCode: string | null = 'pl-PL',
) =>
  facetCountsStatement({
    attributes,
    selected,
    scope: { channelId: CHANNEL, languageCode },
    joins: { sql: 'left join t on t.id = p.id and t.x = ?', params: ['JOIN'] },
    where: { sql: 'p.y = ?', params: ['WHERE'] },
    matches: (value, wanted) => ({
      sql: (alias) => `${value.sql(alias)} #>> '{}' in (${wanted.map(() => '?').join(',')})`,
      params: [...value.params, ...wanted],
    }),
  })!;

const placeholders = (sql: string) => (sql.match(/\?/g) ?? []).length;

describe('facetCountsStatement', () => {
  it('binds every value where its placeholder is written', () => {
    const s = build([attribute('color', 'enum', true), attribute('weight', 'number')], { color: ['red', 'blue'] });
    expect(placeholders(s.sql)).toBe(s.params.length);
    expect(s.params).toEqual([
      ...['red', 'blue'],
      'color',
      ...[CHANNEL, 'color'],
      ...['pl-PL', 'color'],
      ...['color', 'weight'],
      'JOIN',
      'WHERE',
    ]);
  });

  it('reads no override rows when no attribute can be overridden, and no language row without a language', () => {
    expect(build([attribute('color', 'enum')]).sql).not.toContain('product_value_overrides');
    const s = build([attribute('color', 'enum', true)], {}, null);
    expect(s.sql).not.toContain('lower(o.language_code)');
    expect(placeholders(s.sql)).toBe(s.params.length);
  });

  it('takes a channel × language row only for an attribute with that level', () => {
    const size: FacetSqlAttribute = { key: 'size', valueType: 'enum', scopeLevels: ['G', 'C'] };
    const s = build([attribute('color', 'enum', true), size]);
    expect(placeholders(s.sql)).toBe(s.params.length);
    expect(s.params).toEqual([
      ...['color', 'size'],
      ...[CHANNEL, 'color', 'size'],
      ...['pl-PL', 'color'],
      ...['color', 'size'],
      ...['JOIN', 'WHERE'],
    ]);
  });

  it('is no statement when nothing is counted', () => {
    expect(build([])).toBeNull();
    expect(build([attribute('page', 'page_builder')])).toBeNull();
  });

  it('counts more attributes than one grouping() call takes', () => {
    const s = build(Array.from({ length: 40 }, (_, i) => attribute(`a${i}`, 'enum')));
    expect(s.sql.match(/when grouping\(/g)).toHaveLength(40);
  });

  it('adds up the values that read the same, and counts a repeated list item once', () => {
    const s = build([attribute('tags', 'multiselect')]);
    const { options } = s.tally([
      { k: 0, v: '["1", 1, "a"]', n: 2 },
      { k: 0, v: '1', n: 3 },
      { k: 0, v: '"A"', n: 1 },
      { k: 0, v: '[]', n: 5 },
    ]);
    expect(Object.fromEntries(options.get('tags')!)).toEqual({ '1': 5, a: 2, A: 1 });
  });

  it('joins a range’s SQL bounds with the values only Number can judge', () => {
    const s = build([attribute('weight', 'number'), attribute('price', 'price')]);
    const { ranges } = s.tally([
      { k: -1, v: '["2.50", "7", null, null]', n: 0 },
      { k: 0, v: '"0x10"', n: 1 },
      { k: 0, v: '"1e999"', n: 1 },
      { k: 0, v: '" "', n: 1 },
    ]);
    expect(Object.fromEntries(ranges)).toEqual({ weight: { min: 0, max: 16 } });
  });
});
