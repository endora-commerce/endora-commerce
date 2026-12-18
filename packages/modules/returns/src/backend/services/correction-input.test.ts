import { describe, expect, it } from 'vitest';
import { buildCorrectionInput } from './correction-input.js';

/**
 * Issue #2754 — one builder for the correction a settled case asks for. A
 * settlement after the first VAT invoice and the correction issued straight
 * after that invoice for a complaint settled before it build their input here,
 * so the two documents are the same whichever came first.
 */
describe('buildCorrectionInput (#2754)', () => {
  const agreedAt = new Date('2026-12-10T22:15:00.000Z');

  it('a complaint is a price reduction: no discount, named after its case and the date it was agreed', () => {
    expect(
      buildCorrectionInput({
        rc: { id: 'case-1', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-1' },
        lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '1.29' }],
        total: 6.15,
        deliveryRefund: '0.00',
        surchargeRefund: '0.00',
        agreedAt,
      }),
    ).toEqual({
      orderId: 'order-1',
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, basis: 'price_reduction' }],
      total: 6.15,
      currency: 'PLN',
      idempotencyKey: 'case-1',
      caseReference: 'RMA-1',
      reductionAgreedOn: '2026-12-10',
    });
  });

  it('a complaint without an RMA number names no case, and still its date', () => {
    const input = buildCorrectionInput({
      rc: { id: 'case-2', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: null },
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '0.00' }],
      total: 6.15,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
    });
    expect(input.caseReference).toBeUndefined();
    expect(input.reductionAgreedOn).toBe('2026-12-10');
  });

  it('a return credits the goods with the discount they carry back, and the charges it refunds', () => {
    expect(
      buildCorrectionInput({
        rc: { id: 'case-3', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-3' },
        lines: [
          { orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 11.03, discount: '1.29' },
          { orderItemId: 'B', productName: 'Washer', quantity: 2, amount: 9.66, discount: '0.00' },
        ],
        total: 30.69,
        deliveryRefund: '10.00',
        surchargeRefund: '0.00',
        agreedAt,
      }),
    ).toEqual({
      orderId: 'order-1',
      lines: [
        { orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 11.03, basis: 'returned_goods', discount: 1.29 },
        { orderItemId: 'B', productName: 'Washer', quantity: 2, amount: 9.66, basis: 'returned_goods' },
      ],
      total: 30.69,
      currency: 'PLN',
      idempotencyKey: 'case-3',
      charges: { delivery: 10 },
    });
  });
});
