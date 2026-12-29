import { describe, expect, it } from 'vitest';
import { describeVariant, type DescribedAttribute } from './variant-description.js';

const LANGUAGES = new Map([
  ['pl-PL', { yes: 'Tak', no: 'Nie' }],
  ['en-US', { yes: 'Yes', no: 'No' }],
]);

const attribute = (key: string, position: number, more: Partial<DescribedAttribute> = {}): [string, DescribedAttribute] => [
  key,
  { key, position, label: {}, labelDefault: key, options: [], ...more },
];

const attributes = new Map([
  attribute('size', 2, { label: { 'pl-PL': 'Rozmiar', 'en-US': 'Size' } }),
  attribute('color', 1, {
    label: { 'pl-PL': 'Kolor' },
    labelDefault: 'Colour',
    options: [{ value: 'red', label: { 'pl-PL': 'Czerwony' }, labelDefault: 'Red' }] as never,
  }),
  attribute('lined', 3, { labelDefault: 'Lined' }),
  attribute('length', 4, { labelDefault: 'Length' }),
]);

const labels = (values: Record<string, unknown>) =>
  describeVariant({ id: 'v', sku: 'SHIRT-RED-M', variantAttributeValues: values }, attributes, LANGUAGES).labels;

describe('describeVariant (issue #3558)', () => {
  it('names the attributes and options in each language, in the order of the attribute set', () => {
    expect(labels({ size: 'M', color: 'red' })).toEqual({
      'pl-PL': 'Kolor: Czerwony · Rozmiar: M',
      'en-US': 'Colour: Red · Size: M',
    });
  });

  it('says yes and no, writes numbers and joins several values as the language does', () => {
    expect(labels({ lined: true, length: 1.5 })).toEqual({
      'pl-PL': 'Lined: Tak · Length: 1,5',
      'en-US': 'Lined: Yes · Length: 1.5',
    });
    expect(labels({ color: ['red', 'blue'] })['en-US']).toBe('Colour: Red, blue');
  });

  it('keeps the key of an attribute that is gone, last, and leaves an empty value out', () => {
    expect(labels({ gone: 'x', size: 'M', color: '' })['en-US']).toBe('Size: M · gone: x');
    expect(labels({ size: 'M', color: [] })['en-US']).toBe('Size: M');
    expect(labels({ color: [] })['en-US']).toBe('SHIRT-RED-M');
  });

  it('takes another region of the language before the default text', () => {
    const only = new Map([['pl', { yes: 'Tak', no: 'Nie' }]]);
    const variant = { id: 'v', sku: 'S', variantAttributeValues: { color: 'red' } };
    expect(describeVariant(variant, attributes, only).labels).toEqual({ pl: 'Kolor: Czerwony' });
  });

  it('names a variant without values by its SKU', () => {
    expect(labels({})).toEqual({ 'pl-PL': 'SHIRT-RED-M', 'en-US': 'SHIRT-RED-M' });
  });
});
