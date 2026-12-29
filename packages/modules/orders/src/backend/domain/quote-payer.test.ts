import { describe, expect, it } from 'vitest';
import { namesQuotePayer, quotePayerOf, quotePayerRefusalFor } from './quote-payer.js';

/** Issue #3309 — an order placed from a quote is paid by the payer the quote names. */
const BRANCH = 'branch';
const PAYER = 'payer';
const from = (payerOrganizationId: string | null, accepted = true) =>
  quotePayerOf({
    sourceQuoteRequestId: accepted ? 'quote' : null,
    quoteRequest: { organizationId: BRANCH, payerOrganizationId },
  });

describe('quotePayerOf', () => {
  it('is the payer the quote names, and the buyer as an order spells it', () => {
    expect(from(PAYER)).toEqual({ payerOrganizationId: PAYER });
    expect(from(BRANCH)).toEqual({ payerOrganizationId: null });
  });

  it('sets no rule for a quote without a payer, nor for a basket that is no quote\'s order', () => {
    expect(from(null)).toBeNull();
    expect(from(PAYER, false)).toBeNull();
    expect(quotePayerOf({ sourceQuoteRequestId: null, quoteRequest: null })).toBeNull();
  });
});

describe('namesQuotePayer', () => {
  it.each([
    [from(PAYER), PAYER, true],
    [from(PAYER), 'other', false],
    [from(PAYER), undefined, false],
    [from(BRANCH), undefined, true],
    [from(BRANCH), null, true],
    [from(BRANCH), PAYER, false],
    [null, PAYER, true],
    [null, undefined, true],
  ])('%j, order naming %s: %s', (quotePayer, requested, holds) => {
    expect(namesQuotePayer(quotePayer, requested)).toBe(holds);
  });
});

describe('quotePayerRefusalFor', () => {
  it.each([
    ['no_permission', 'not_permitted'],
    ['payer_terms_need_cart', 'choose_in_cart'],
    ['payer_terms_changed', 'choose_in_cart'],
    ['cart_bought_for_payer', 'choose_in_cart'],
    ['no_link', 'not_usable'],
    ['capability_disabled', 'not_usable'],
    [undefined, 'not_usable'],
  ])('%s -> %s', (reason, refusal) => {
    expect(quotePayerRefusalFor(reason)).toBe(refusal);
  });
});
