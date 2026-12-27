import { describe, expect, it } from 'vitest';
import { PRODUCT_SUMMARY_MAX_LENGTH, productSummaryText, shortenAtWord } from './index.js';

/**
 * Feature 163, T196 — the product card's summary is one rule for the
 * storefront's listing (`catalog`) and the page editor's preview (`cms`'
 * admin). Its full behaviour is held where the catalogue uses it
 * (`packages/modules/catalog/src/backend/services/product-summary-text.test.ts`);
 * this pins the shared export.
 */
describe('productSummaryText (shared)', () => {
  it('is exported with its limit and turns a description into one plain line', () => {
    expect(PRODUCT_SUMMARY_MAX_LENGTH).toBe(160);
    expect(productSummaryText('<p>Solid <strong>oak</strong> &amp; steel.</p>')).toBe('Solid oak & steel.');
    expect(productSummaryText(null)).toBeNull();
  });
});

describe('shortenAtWord (#3213)', () => {
  it('answers a text that fits as it is', () => {
    expect(shortenAtWord('one two', 7)).toBe('one two');
  });

  it('cuts at the end of a word and marks the cut, the ellipsis included in the limit', () => {
    expect(shortenAtWord('one two three', 9)).toBe('one two…');
    expect(shortenAtWord('one two three', 8)).toBe('one two…');
    expect(shortenAtWord('one two three', 7)).toBe('one…');
  });

  it('takes a line break for the end of a word, and leaves no comma before the ellipsis', () => {
    expect(shortenAtWord('one,\ntwo three', 8)).toBe('one…');
  });

  it('cuts a text without a space where the room ends', () => {
    expect(shortenAtWord('a'.repeat(300), 160)).toBe(`${'a'.repeat(159)}…`);
  });

  it('never leaves half of an emoji', () => {
    expect(shortenAtWord('aa😀bbb', 4)).toBe('aa…');
  });
});
