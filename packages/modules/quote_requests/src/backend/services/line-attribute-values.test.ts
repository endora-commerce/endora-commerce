import { describe, expect, it } from 'vitest';
import { displayAttributeValue, mergedAttributeValues, type AttributeValueOption } from './line-attribute-values.js';

/**
 * `specs/208-quote-line-editing/` T009 — the product+variant attribute merge
 * and the display of a stored value, extracted from the PDF data builder so the
 * admin line catalogue reads attributes by the same rule.
 */

const COLOURS: AttributeValueOption[] = [
  { value: 'red', label: { 'en-US': 'Red', 'pl-PL': 'Czerwony' }, labelDefault: 'Red' },
  { value: 'blue', label: {}, labelDefault: 'Blue' },
];

describe('mergedAttributeValues', () => {
  it("overlays the variant's own values on the product's", () => {
    expect(
      mergedAttributeValues(
        { attributeValues: { colour: 'red', ean: '590' } },
        { variantAttributeValues: { colour: 'blue', size: 'L' } },
      ),
    ).toEqual({ colour: 'blue', ean: '590', size: 'L' });
  });

  it('reads the product alone without a variant, and nothing for a product the catalogue no longer has', () => {
    expect(mergedAttributeValues({ attributeValues: { ean: '590' } })).toEqual({ ean: '590' });
    expect(mergedAttributeValues({ attributeValues: null }, { variantAttributeValues: null })).toEqual({});
    expect(mergedAttributeValues(undefined, { variantAttributeValues: { size: 'L' } })).toEqual({});
  });
});

describe('displayAttributeValue', () => {
  it('resolves an option label in the language, falling back to the default label, then the value', () => {
    expect(displayAttributeValue('red', COLOURS, 'pl-PL')).toBe('Czerwony');
    expect(displayAttributeValue('red', COLOURS, 'pl')).toBe('Czerwony');
    expect(displayAttributeValue('red', COLOURS, 'de-DE')).toBe('Red');
    expect(displayAttributeValue('blue', COLOURS, 'pl-PL')).toBe('Blue');
    expect(displayAttributeValue('green', COLOURS, 'pl-PL')).toBe('green');
  });

  it('joins several values with ", " and leaves empty ones out', () => {
    expect(displayAttributeValue(['red', 'blue', null], COLOURS, 'en-US')).toBe('Red, Blue');
  });

  it('words a boolean as yes/no in the language and formats a number', () => {
    expect(displayAttributeValue(true, [], 'pl-PL')).toBe('Tak');
    expect(displayAttributeValue(false, [], 'en-US')).toBe('No');
    expect(displayAttributeValue(1234.5, [], 'en-US')).toBe('1,234.5');
    expect(displayAttributeValue(Number.NaN, [], 'en-US')).toBe('');
  });

  it("picks a per-locale value in the reader's language, else the default locale's", () => {
    expect(displayAttributeValue({ 'pl-PL': 'Stal', 'en-US': 'Steel' }, [], 'pl-PL')).toBe('Stal');
    expect(displayAttributeValue({ 'pl-PL': 'Stal', 'en-US': 'Steel' }, [], 'de-DE')).toBe('Steel');
    expect(displayAttributeValue({ 'pl-PL': 'Stal' }, [], 'de-DE')).toBe('Stal');
    expect(displayAttributeValue({ 'pl-PL': 1 }, [], 'pl-PL')).toBe('');
  });

  it('answers "" for no value', () => {
    expect(displayAttributeValue(null, COLOURS, 'en-US')).toBe('');
    expect(displayAttributeValue(undefined, COLOURS, 'en-US')).toBe('');
  });
});
