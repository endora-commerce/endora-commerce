import { describe, expect, it } from 'vitest';
import {
  adminOrderPreviewResponseSchema,
  orderChargeLineSchema,
  orderPreviewTotalResponseSchema,
  orderVatMethodSchema,
} from '../src/index.js';

/**
 * Issue #904 — the contract fields the delivery and the payment surcharge carry
 * their VAT in. They are additive: an answer without them, such as an older
 * server's, still parses.
 */
describe('order charge lines (#904)', () => {
  it('names the VAT methods, with taxed charges and with a discount that lowers the VAT (#926)', () => {
    expect(orderVatMethodSchema.options).toEqual(['per_rate', 'per_rate_charges', 'per_rate_discount']);
  });

  it('holds one stored part of a charge as two-place decimal strings', () => {
    const line = { kind: 'delivery', rate: '0.23', gross: '10.66', net: '8.67' };
    expect(orderChargeLineSchema.parse(line)).toEqual(line);
    expect(orderChargeLineSchema.safeParse({ ...line, kind: 'discount' }).success).toBe(false);
    expect(orderChargeLineSchema.safeParse({ ...line, gross: 10.66 }).success).toBe(false);
  });

  const summary = {
    subtotal: 150,
    taxTotal: 25,
    deliveryTotal: 15.99,
    paymentSurcharge: 0,
    discountTotal: 0,
    total: 190.99,
    currency: 'PLN',
  };
  const additive = {
    deliveryNet: 13.75,
    paymentSurchargeNet: 0,
    vatRows: [{ taxRate: 0.23, netTotal: 108.67, vatAmount: 24.99, grossTotal: 133.66 }],
  };

  it('keeps the checkout preview parsing with and without the net charge fields', () => {
    const base = { ...summary, belowMinimumLines: [] };
    expect(orderPreviewTotalResponseSchema.safeParse(base).success).toBe(true);
    const parsed = orderPreviewTotalResponseSchema.parse({ ...base, ...additive });
    expect([parsed.deliveryNet, parsed.paymentSurchargeNet, parsed.vatRows]).toEqual([
      additive.deliveryNet,
      additive.paymentSurchargeNet,
      additive.vatRows,
    ]);
  });

  it('keeps the admin preview summary parsing with and without the net charge fields', () => {
    const base = { lines: [], summary, messages: [] };
    expect(adminOrderPreviewResponseSchema.safeParse(base).success).toBe(true);
    const parsed = adminOrderPreviewResponseSchema.parse({ ...base, summary: { ...summary, ...additive } });
    expect(parsed.summary.deliveryNet).toBe(13.75);
    expect(parsed.summary.vatRows).toEqual(additive.vatRows);
  });
});
