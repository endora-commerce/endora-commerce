import { describe, expect, it } from 'vitest';
import type { CartItemRecord, CartRecord } from '@endora-commerce/contracts';
import { changedCart, changedLine } from './cart-placement-changes.js';

/** Issue #3526 — what of a cart an order was allowed and priced on, and what is only bookkeeping. */
describe('a cart compared with the one an order was judged on', () => {
  const cart = {
    id: 'c', status: 'active', customerAccountId: 'a', organizationId: 'o', salesChannelId: 's', approvalStatus: 'approved',
    appliedPromotionCode: null, buyingForOrganizationId: null, buyingForTerms: null, sourceQuoteRequestId: null, version: 1,
  } as unknown as CartRecord;
  const line = {
    id: 'l', productId: 'p', variantId: null, quantity: 2, unitPrice: '10.0000', currency: 'PLN', packagingUnitId: null,
    packagingUnitName: null, packagingUnitBaseQuantity: null, quoteSeededQuantity: null, agreedUnitPrice: null,
    agreedCurrency: null, quoteRequestId: null, priceSource: 'base', recomputedUnitPrice: null,
  } as unknown as CartItemRecord;

  it.each([
    { status: 'completed' }, { customerAccountId: 'b' }, { organizationId: 'b' }, { salesChannelId: 'b' },
    { approvalStatus: 'pending' }, { appliedPromotionCode: 'X' }, { buyingForOrganizationId: 'b' },
    { buyingForTerms: 'payer' }, { sourceQuoteRequestId: 'q' },
  ])('is another with %j', (change) => {
    expect(changedCart(cart, { ...cart, ...change } as CartRecord)).toBe(true);
  });

  it.each([
    { productId: 'b' }, { variantId: 'v' }, { quantity: 3 }, { unitPrice: '9.0000' }, { currency: 'EUR' },
    { packagingUnitId: 'u' }, { packagingUnitName: 'Box' }, { packagingUnitBaseQuantity: 6 }, { quoteSeededQuantity: 2 },
    { agreedUnitPrice: '9.0000' }, { agreedCurrency: 'PLN' }, { quoteRequestId: 'q' }, { priceSource: 'catalogue' },
  ])('holds another line with %j', (change) => {
    expect(changedLine(line, { ...line, ...change } as CartItemRecord)).toBe(true);
  });

  it('is the same after a page was opened or its shown prices were worked out again', () => {
    expect(changedCart(cart, { ...cart, version: 2, lastActivityAt: new Date(), updatedAt: new Date() })).toBe(false);
    expect(changedLine(line, { ...line, variantId: undefined as never, recomputedUnitPrice: '9.0000', updatedAt: new Date() })).toBe(false);
  });
});
