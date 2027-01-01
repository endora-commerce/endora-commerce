import { describe, expect, it } from 'vitest';
import { attributeFilterClause, attributeFilterSpellings, type FilterAttribute } from './admin-list-attribute-filter.js';

/**
 * `specs/208-quote-line-editing/` T035 (R-8, Q-12, S1, S8) — the admin list attribute clause, without a
 * database: the stored spellings, one `exists` for every variant-level key, the variant visibility
 * predicate inside it, exact key lookup and bound parameters only.
 */
const attr = (key: string, valueType: string, over: Partial<FilterAttribute> = {}): FilterAttribute => ({
  key,
  valueType: valueType as FilterAttribute['valueType'],
  isFilterable: true,
  isVariantAxis: false,
  options: [],
  ...over,
});
const ATTRS: FilterAttribute[] = [
  attr('brand', 'string'),
  attr('watts', 'number'),
  attr('dimmable', 'boolean'),
  attr('finish', 'multiselect', { options: [{ value: 'oak' }] }),
  attr('size', 'select', { isVariantAxis: true, options: [{ value: 'l' }, { value: 'm' }] }),
  attr('colour', 'enum', { isVariantAxis: true, options: [{ value: 'red' }] }),
  attr('secret', 'string', { isFilterable: false }),
];
const all = async () => ATTRS;
const noVariantRule = () => null;

describe('admin list attribute filter (spec 208 T035)', () => {
  it('expands numbers and booleans to every stored spelling', () => {
    expect(attributeFilterSpellings(ATTRS[1]!, '60.0')).toEqual([60, '60.0', '60']);
    expect(attributeFilterSpellings(ATTRS[2]!, 'true')).toEqual([true, 'true']);
    expect(() => attributeFilterSpellings(ATTRS[1]!, 'sixty')).toThrow(/must be a number/);
    expect(() => attributeFilterSpellings(ATTRS[1]!, ' ')).toThrow(/must be a number/);
    expect(() => attributeFilterSpellings(ATTRS[2]!, 'yes')).toThrow(/true or false/);
    expect(() => attributeFilterSpellings(ATTRS[3]!, 'pine')).toThrow(/not an option/);
  });

  it('accepts only decimal numbers: hex, binary, octal and other Number() spellings are refused', () => {
    for (const bad of ['0x10', '0X10', '0b1', '0o7', '1_000', '.', '+', '-', '1e', 'e5', '- 1', 'Infinity', '1e999']) {
      expect(() => attributeFilterSpellings(ATTRS[1]!, bad), bad).toThrow(/must be a number/);
    }
    expect(attributeFilterSpellings(ATTRS[1]!, '-1.5')).toEqual([-1.5, '-1.5']);
    expect(attributeFilterSpellings(ATTRS[1]!, '+2')).toEqual([2, '+2', '2']);
    expect(attributeFilterSpellings(ATTRS[1]!, '.5')).toEqual([0.5, '.5', '0.5']);
    expect(attributeFilterSpellings(ATTRS[1]!, '5.')).toEqual([5, '5.', '5']);
    expect(attributeFilterSpellings(ATTRS[1]!, '1e3')).toEqual([1000, '1e3', '1000']);
    expect(attributeFilterSpellings(ATTRS[1]!, '2.5E-1')).toEqual([0.25, '2.5E-1', '0.25']);
  });

  it('answers null without a filter and never reads the attributes', async () => {
    let read = false;
    expect(await attributeFilterClause(undefined, async () => ((read = true), ATTRS), noVariantRule)).toBeNull();
    expect(await attributeFilterClause([], async () => ((read = true), ATTRS), noVariantRule)).toBeNull();
    expect(read).toBe(false);
  });

  it("ORs a key's values in scalar and array form, as bound jsonb documents", async () => {
    const clause = await attributeFilterClause([{ key: 'brand', values: ['acme', 'zeta'] }], all, noVariantRule);
    expect(clause).toEqual({
      sql: '("products"."attribute_values" @> ?::jsonb or "products"."attribute_values" @> ?::jsonb or "products"."attribute_values" @> ?::jsonb or "products"."attribute_values" @> ?::jsonb)',
      params: ['{"brand":"acme"}', '{"brand":["acme"]}', '{"brand":"zeta"}', '{"brand":["zeta"]}'],
    });
  });

  it('puts every variant-level key into one exists, with the variant visibility predicate', async () => {
    const clause = await attributeFilterClause(
      [
        { key: 'brand', values: ['acme'] },
        { key: 'size', values: ['l'] },
        { key: 'colour', values: ['red'] },
      ],
      all,
      () => ({ sql: '"pv"."id" in (select 1 where ?)', params: ['rule'] }),
    );
    if (!clause) throw new Error('expected a clause');
    expect(clause.sql.match(/exists \(/g)).toHaveLength(1);
    expect(clause.sql).toContain('"pv"."deleted_at" is null');
    expect(clause.sql).toContain('"pv"."id" in (select 1 where ?)');
    expect(clause.params).toEqual(['{"brand":"acme"}', '{"brand":["acme"]}', '{"size":"l"}', '{"size":["l"]}', '{"colour":"red"}', '{"colour":["red"]}', 'rule']);
    expect(clause.sql).not.toMatch(/acme|red/);
  });

  it('matches nothing when every variant is hidden; reads the rule only for a variant-level key', async () => {
    expect(await attributeFilterClause([{ key: 'size', values: ['l'] }], all, () => false)).toBe(false);
    let asked = false;
    await attributeFilterClause([{ key: 'brand', values: ['x'] }], all, () => ((asked = true), null));
    expect(asked).toBe(false);
  });

  it.each(['secret', 'nope', '__proto__', 'constructor', 'toString', 'brand.x'])('refuses %s as not filterable', async (key) => {
    await expect(attributeFilterClause([{ key, values: ['x'] }], all, noVariantRule)).rejects.toMatchObject({
      statusCode: 400,
      code: 'FILTER_NOT_ALLOWED',
    });
  });
});
