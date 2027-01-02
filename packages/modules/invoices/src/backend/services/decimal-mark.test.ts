import { describe, expect, it } from 'vitest';
import { withDecimalMark } from './decimal-mark.js';

/** Issue #2520 — the fee named on a corrective invoice takes the decimal mark of the document's language. */
describe('withDecimalMark', () => {
  it.each([
    ['pl', '1234,50'],
    ['en', '1234.50'],
    ['de', '1234,50'],
    ['fr', '1234,50'],
    ['ar', '1234.50'],
    ['fa', '1234.50'],
  ])('writes the mark of %s and groups nothing', (language, expected) => {
    expect(withDecimalMark('1234.50', language)).toBe(expected);
  });
});
