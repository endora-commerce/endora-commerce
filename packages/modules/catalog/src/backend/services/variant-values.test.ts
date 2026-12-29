import { describe, expect, it } from 'vitest';
import { checkedVariantValues, assertVariantValuesFree, variantAxesBySet, variantProblems, variantsToOffer, type VariantAxis } from './variant-values.js';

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
    ]) expect(refusal(() => checkedVariantValues(AXES, values))).toBeNull();
  });

  it('is refused when its key is no axis of the product, naming every such key', () => {
    expect(refusal(() => checkedVariantValues(AXES, { colour: 'red', size: 'M', Colour: 'red' }))).toEqual({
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
    ['width', '12 cm', '12 cm'],
    ['width', '1,5', '1,5'],
    ['width', '007', '007'],
    ['width', ' 12', ' 12'],
    ['width', '1e3', '1e3'],
    ['width', '1234567890123456', '1234567890123456'],
    ['lined', 1, '1'],
    ['cut', { a: 1 }, '{"a":1}'],
  ])('is refused when the axis %s does not have it: %j', (attributeKey, sent, value) => {
    expect(refusal(() => checkedVariantValues(AXES, { [attributeKey]: sent }))).toEqual({
      statusCode: 400,
      code: 'ATTRIBUTE_VALUE_REJECTED',
      details: { code: 'variant_value_not_allowed', attributeKey, value },
    });
  });

  it('is stored in the form of its axis: a text that is one number as the number, a number as its text', () => {
    expect(checkedVariantValues(AXES, { width: '12', cut: 42 })).toEqual({ width: 12, cut: '42' });
    expect(checkedVariantValues(AXES, { width: '-0.50' })).toEqual({ width: -0.5 });
    expect(checkedVariantValues(AXES, { width: '' })).toEqual({ width: '' });
    // One stored as text before stays as it is until it is sent as another value.
    expect(checkedVariantValues(AXES, { width: '12' }, { width: '12' })).toEqual({ width: '12' });
    expect(checkedVariantValues(AXES, { width: '12' }, { width: 12 })).toEqual({ width: 12 });
  });

  it('may be sent again as it is stored, wrong or not, but not changed to another wrong one', () => {
    const stored = { colour: 'gone', size: 'M' };
    expect(refusal(() => checkedVariantValues(AXES, { ...stored, cut: 'slim' }, stored))).toBeNull();
    expect(refusal(() => checkedVariantValues(AXES, { colour: 'gone too' }, stored))).toMatchObject({ code: 'ATTRIBUTE_VALUE_REJECTED' });
    expect(refusal(() => checkedVariantValues(AXES, { size: 'L' }, stored))).toMatchObject({ code: 'ATTRIBUTE_VALUE_REJECTED' });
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

it('takes the flagged attributes of each set in its order, without Page Builder content', async () => {
  const flagged = [COLOUR, axis('size', 'enum'), axis('story', 'page_builder')].map((view) => ({ ...view, customFieldDefinitionId: view.key }));
  const rows = [
    { attributeSetId: 'a', customFieldDefinitionId: 'size' },
    { attributeSetId: 'b', customFieldDefinitionId: 'colour' },
    { attributeSetId: 'a', customFieldDefinitionId: 'story' },
    { attributeSetId: 'a', customFieldDefinitionId: 'material' },
    { attributeSetId: 'a', customFieldDefinitionId: 'colour' },
  ];
  const axes = await variantAxesBySet({ find: async () => rows } as never, { listByFlag: async () => flagged as never }, ['a', 'b', 'a', null]);
  expect([...axes].map(([id, views]) => [id, views.map(({ key }) => key)])).toEqual([
    ['a', ['size', 'colour']],
    ['b', ['colour']],
  ]);
});

describe('the variants the shop offers', () => {
  const axes = [COLOUR, axis('size', 'enum', ['s', 'm'])];
  const [half, small, twin, medium] = [
    { id: 'half', variantAttributeValues: { colour: 'red' } },
    { id: 'small', variantAttributeValues: { colour: 'red', size: 's' } },
    { id: 'twin', variantAttributeValues: { size: 's', colour: 'red' } },
    { id: 'medium', variantAttributeValues: { colour: 'red', size: 'm' } },
  ];

  it('are the complete ones whose values no other one has', () => {
    expect([...variantsToOffer(axes, [half, small, twin, medium])]).toEqual(['medium']);
    expect([...variantsToOffer(axes, [half, small, medium])]).toEqual(['small', 'medium']);
  });

  it('are all of them when no such one is left, or the product has no axes', () => {
    expect([...variantsToOffer(axes, [half, small, twin])]).toEqual(['half', 'small', 'twin']);
    expect([...variantsToOffer([], [half, small])]).toEqual(['half', 'small']);
    expect(variantsToOffer(axes, []).size).toBe(0);
  });
});
