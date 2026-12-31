import { describe, expect, it } from 'vitest';
import { rewrittenValues, withoutOrganizationName } from './opportunity-text-erasure.js';

/** Issue #3914 — the pure decisions of the text erasure. */
describe('withoutOrganizationName', () => {
  it.each([
    ['ORD-1 — Jan Kowalski', 'ORD-1'],
    ['ORD-1 — Jan, edited by hand', 'ORD-1'],
    ['ORD-1', 'ORD-1'],
    ['ORD-12 — Jan Kowalski', 'ORD-12 — Jan Kowalski'],
    ['Office chairs — ORD-1', 'Office chairs — ORD-1'],
  ])('%s → %s', (title, expected) => {
    expect(withoutOrganizationName(title, ['', 'ORD-1'])).toBe(expected);
  });
});

describe('rewrittenValues', () => {
  it('empties the field on both sides and keeps the rest', () => {
    expect(rewrittenValues({ before: { description: 'a', currency: 'PLN' }, after: { description: 'b' } }, 'description', () => null)).toEqual({
      before: { description: null, currency: 'PLN' },
      after: { description: null },
    });
  });

  it('answers null when there is nothing to change', () => {
    expect(rewrittenValues({ before: null, after: { title: 'x' } }, 'description', () => null)).toBeNull();
    expect(rewrittenValues({ before: null, after: { description: null } }, 'description', () => null)).toBeNull();
    expect(rewrittenValues({ before: null, after: { title: 'x' } }, 'title', (title) => title)).toBeNull();
  });
});
