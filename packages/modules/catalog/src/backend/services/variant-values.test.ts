import { describe, expect, it } from 'vitest';
import { assertVariantValues, assertVariantValuesFree, variantAxesOf, variantProblems, type VariantAxis } from './variant-values.js';

/** Issue #3579 — which values a variant may have. */
const axis = (key: string, valueType: string, options: string[] = []): VariantAxis =>
  ({ key, valueType, options: options.map((value) => ({ value })) }) as never;
const COLOUR = axis('colour', 'enum', ['red', 'blue']);
const AXES = [COLOUR, axis('tags', 'multiselect', ['a', 'b']), axis('lined', 'boolean'), axis('width', 'number'), axis('cut', 'string')];

const refusal = (run: () => void): unknown => {
  try {
    run();
  } catch (err) {
    const { statusCode, code, details } = err as { statusCode: number; code: string; details: unknown };
    return { statusCode, code, details };
  }
  return null;
};

describe('a value that is sent', () => {
  it('is accepted when its axis has it, and when it is missing', () => {
    for (const values of [
      { colour: 'red', tags: 'a', lined: false, width: 0, cut: 'slim' },
      { tags: ['b', 'a'] },
      { colour: '', tags: [], lined: null },
      {},
    ]) expect(refusal(() => assertVariantValues(AXES, values))).toBeNull();
  });

  it('is refused when its key is no axis of the product, naming every such key', () => {
    expect(refusal(() => assertVariantValues(AXES, { colour: 'red', size: 'M', Colour: 'red' }))).toEqual({
      statusCode: 400,
      code: 'ATTRIBUTE_VALUE_REJECTED',
      details: { code: 'not_variant_axis', attributeKeys: 'size, Colour' },
    });
  });

  it.each([
    ['colour', 'Red', 'Red'],
    ['colour', ['red'], 'red'],
    ['tags', ['a', 'c'], 'a, c'],
    ['lined', 'yes', 'yes'],
    ['width', '12', '12'],
    ['cut', { a: 1 }, '{"a":1}'],
  ])('is refused when the axis %s does not have it: %j', (attributeKey, sent, value) => {
    expect(refusal(() => assertVariantValues(AXES, { [attributeKey]: sent }))).toEqual({
      statusCode: 400,
      code: 'ATTRIBUTE_VALUE_REJECTED',
      details: { code: 'variant_value_not_allowed', attributeKey, value },
    });
  });

  it('may be sent again as it is stored, wrong or not, but not changed to another wrong one', () => {
    const stored = { colour: 'gone', size: 'M' };
    expect(refusal(() => assertVariantValues(AXES, { ...stored, cut: 'slim' }, stored))).toBeNull();
    expect(refusal(() => assertVariantValues(AXES, { colour: 'gone too' }, stored))).toMatchObject({ code: 'ATTRIBUTE_VALUE_REJECTED' });
    expect(refusal(() => assertVariantValues(AXES, { size: 'L' }, stored))).toMatchObject({ code: 'ATTRIBUTE_VALUE_REJECTED' });
  });
});

describe('two variants with the same values', () => {
  const axes = [COLOUR, axis('size', 'enum', ['m'])];
  const variant = (id: string, variantAttributeValues: Record<string, unknown>) => ({ id, variantAttributeValues });

  it('are refused only when both are complete', () => {
    const others = [variant('1', { size: 'm', colour: 'red' }), variant('2', { colour: 'blue' })];
    expect(refusal(() => assertVariantValuesFree(axes, { colour: 'red', size: 'm' }, others))).toMatchObject({
      statusCode: 409,
      code: 'VARIANT_COMBINATION_EXISTS',
    });
    expect(refusal(() => assertVariantValuesFree(axes, { colour: 'blue', size: 'm' }, others))).toBeNull();
    expect(refusal(() => assertVariantValuesFree(axes, { colour: 'blue' }, others))).toBeNull();
    expect(refusal(() => assertVariantValuesFree([], {}, [variant('1', {})]))).toBeNull();
  });

  it('are marked with one another, beside what is missing, wrong or unknown', () => {
    const problems = variantProblems(axes, [
      variant('1', { colour: 'red', size: 'm' }),
      variant('2', { colour: 'red', size: 'm', old: 1 }),
      variant('3', { colour: 'gone' }),
      variant('4', { colour: 'blue', size: 'm' }),
    ]);
    const none = { missingAxes: [], wrongValues: [], unknownKeys: [], sameValuesAs: [] };
    expect(Object.fromEntries(problems)).toEqual({
      '1': { ...none, sameValuesAs: ['2'] },
      '2': { ...none, sameValuesAs: ['1'], unknownKeys: ['old'] },
      '3': { ...none, missingAxes: ['size'], wrongValues: ['colour'] },
      '4': none,
    });
  });
});

it('takes the flagged attributes of a set, without Page Builder content', () => {
  const attributes = [
    { ...COLOUR, isVariantAxis: true },
    { ...axis('material', 'enum'), isVariantAxis: false },
    { ...axis('story', 'page_builder'), isVariantAxis: true },
  ];
  expect(variantAxesOf(attributes).map(({ key }) => key)).toEqual(['colour']);
});
