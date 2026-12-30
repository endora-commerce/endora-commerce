import { describe, expect, it } from 'vitest';
import { variantAxesToChoose, variantAxisValues } from './variant-choice.js';

/** Issue #377 — what a buyer chooses a variant by. */
const axis = (key: string, valueType: string, options: Array<[value: string, pl: string]> = [], label: Record<string, string> = {}) =>
  ({
    key,
    label,
    labelDefault: key.toUpperCase(),
    valueType,
    options: options.map(([value, pl], index) => ({ value, label: { 'pl-PL': pl }, labelDefault: value.toUpperCase(), sortOrder: options.length - index })),
  }) as never;
const COLOUR = axis('colour', 'enum', [['blue', 'Niebieski'], ['red', 'Czerwony'], ['green', 'Zielony']], { 'pl-PL': 'Kolor' });
const variant = (variantAttributeValues: Record<string, unknown>) => ({ variantAttributeValues });

describe('variantAxesToChoose', () => {
  it('names the axis and its options in the language, in the order of the options, without one nobody offers', () => {
    const offered = [variant({ colour: 'blue' }), variant({ colour: 'red' }), variant({ colour: 'red' })];
    expect(variantAxesToChoose([COLOUR], offered, 'pl-PL')).toEqual([
      { key: 'colour', label: 'Kolor', valueType: 'enum', options: [{ value: 'red', label: 'Czerwony' }, { value: 'blue', label: 'Niebieski' }] },
    ]);
    expect(variantAxesToChoose([COLOUR], offered, 'de-DE')).toMatchObject([
      { label: 'COLOUR', options: [{ label: 'RED' }, { label: 'BLUE' }] },
    ]);
  });

  it('puts numbers by size and other values by their text, and leaves their wording to the reader', () => {
    const axes = [axis('width', 'number'), axis('lined', 'boolean'), axis('cut', 'string')];
    const offered = [
      variant({ width: 10, lined: true, cut: 'slim' }),
      variant({ width: 9.5, lined: false, cut: 'loose' }),
      variant({ width: 0, lined: false }),
    ];
    expect(variantAxesToChoose(axes, offered, 'pl-PL').map(({ options }) => options)).toEqual([
      ['0', '9.5', '10'].map((value) => ({ value, label: null })),
      ['false', 'true'].map((value) => ({ value, label: null })),
      ['loose', 'slim'].map((value) => ({ value, label: null })),
    ]);
  });

  it('takes several values of one variant for one choice, whatever their order', () => {
    const tags = axis('tags', 'multiselect', [['b', 'Be'], ['a', 'A']]);
    const offered = [variant({ tags: ['b', 'a'] }), variant({ tags: ['a', 'b'] }), variant({ tags: 'a' })];
    const [answer] = variantAxesToChoose([tags], offered, 'pl-PL');
    expect(answer!.options).toHaveLength(2);
    expect(answer!.options).toEqual(expect.arrayContaining([{ value: 'a', label: 'A' }, { value: 'a, b', label: 'A, Be' }]));
    expect(variantAxisValues([tags], { tags: ['b', 'a'] })).toEqual({ tags: 'a, b' });
  });
});

describe('variantAxisValues', () => {
  it('has the value of each axis as an option has it, and neither a missing one nor a key that is no axis', () => {
    const axes = [COLOUR, axis('width', 'number'), axis('lined', 'boolean'), axis('cut', 'string')];
    expect(variantAxisValues(axes, { colour: 'red', width: 0, lined: false, cut: '', other: 'x' })).toEqual({ colour: 'red', width: '0', lined: 'false' });
  });
});
