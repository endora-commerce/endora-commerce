import { describe, expect, it } from 'vitest';
import { lineNameWithVariant } from './order-line-names.js';

describe('lineNameWithVariant (issue #3558)', () => {
  it('adds the label, and leaves a name without a variant alone', () => {
    expect(lineNameWithVariant('Shirt', 'Size: M')).toBe('Shirt — Size: M');
    expect(lineNameWithVariant('Shirt', null)).toBe('Shirt');
    expect(lineNameWithVariant('', 'Size: M')).toBe('Size: M');
  });

  it('keeps the label when the text is too long', () => {
    expect(lineNameWithVariant('A very long shirt', 'Size: M', 16)).toBe('A very — Size: M');
    expect(lineNameWithVariant('A very long shirt', null, 6)).toBe('A very');
    expect(lineNameWithVariant('Shirt', 'Size: M', 5)).toBe(' — Si');
  });
});
