import { describe, expect, it } from 'vitest';
import { buildCorrectionInput } from './correction-input.js';

type BuildInput = Parameters<typeof buildCorrectionInput>[0] & { timeZone: string };
/** The shop's time zone the agreed date is a calendar day in (review of #2756, point 4). */
const build = (input: BuildInput) => buildCorrectionInput(input);
const timeZone = 'Europe/Warsaw';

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
      build({
        rc: { id: 'case-1', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-1' },
        lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '1.29' }],
        total: 6.15,
        deliveryRefund: '0.00',
        surchargeRefund: '0.00',
        agreedAt,
        timeZone,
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
    const input = build({
      rc: { id: 'case-2', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: null },
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '0.00' }],
      total: 6.15,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
      timeZone,
    });
    expect(input.caseReference).toBeUndefined();
    expect(input.reductionAgreedOn).toBe('2026-12-10');
  });

  it('a return credits the goods with the discount they carry back, and the charges it refunds', () => {
    expect(
      build({
        rc: { id: 'case-3', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-3' },
        lines: [
          { orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 11.03, discount: '1.29' },
          { orderItemId: 'B', productName: 'Washer', quantity: 2, amount: 9.66, discount: '0.00' },
        ],
        total: 30.69,
        deliveryRefund: '10.00',
        surchargeRefund: '0.00',
        agreedAt,
        timeZone,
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
      // Issue #2787 (Q-7) — a return's correction names the case and the day it
      // was settled, after the invoice as before it.
      caseReference: 'RMA-3',
      returnedOn: '2026-12-10',
      charges: { delivery: 10 },
    });
  });

  // Review of #2756, point 4 — the day is the shop's, not UTC's: 00:30 in
  // Warsaw on the 1st is still the 30th in UTC.
  it("names the shop's calendar day the reduction was agreed on, not the UTC one", () => {
    const input = build({
      rc: { id: 'case-4', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-4' },
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '0.00' }],
      total: 6.15,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      // 00:30 on 1 December in Warsaw (UTC+1).
      agreedAt: new Date('2026-11-30T23:30:00.000Z'),
      timeZone,
    });
    expect(input.reductionAgreedOn).toBe('2026-12-01');
    // And 00:30 on 1 June (UTC+2, summer time).
    expect(
      build({
        rc: { id: 'case-5', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-5' },
        lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '0.00' }],
        total: 6.15,
        deliveryRefund: '0.00',
        surchargeRefund: '0.00',
        agreedAt: new Date('2026-05-31T22:30:00.000Z'),
        timeZone,
      }).reductionAgreedOn,
    ).toBe('2026-06-01');
  });

  // Issue #2787 — the reason a returned line is credited for: the fee withheld
  // on it (a gross amount, informational) and the complaints a line returned in
  // full folds in.
  it('names the fee a return withheld, and the complaints a line folds in, without changing the credit', () => {
    const input = build({
      rc: { id: 'case-6', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: null },
      lines: [
        {
          orderItemId: 'A',
          productName: 'Bolt',
          quantity: 1,
          amount: 9.03,
          discount: '0.00',
          withheld: '2.00',
          includedComplaints: [{ caseReference: 'RMA-1', agreedOn: '2026-12-01' }],
        },
        { orderItemId: 'B', productName: 'Washer', quantity: 1, amount: 4.83, discount: '0.00', withheld: '0.00' },
      ],
      total: 13.86,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt: new Date('2026-11-30T23:30:00.000Z'),
      timeZone,
    });
    expect(input.lines).toEqual([
      {
        orderItemId: 'A',
        productName: 'Bolt',
        quantity: 1,
        amount: 9.03,
        basis: 'returned_goods',
        includedComplaints: [{ caseReference: 'RMA-1', agreedOn: '2026-12-01' }],
        fee: { amount: 2 },
      },
      { orderItemId: 'B', productName: 'Washer', quantity: 1, amount: 4.83, basis: 'returned_goods' },
    ]);
    expect(input.total).toBe(13.86);
    expect(input.caseReference).toBeUndefined();
    expect(input.returnedOn).toBe('2026-12-01');
  });

  it('a complaint names no fee and no return day', () => {
    const input = build({
      rc: { id: 'case-7', kind: 'complaint', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-7' },
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: '0.00', withheld: '1.00' }],
      total: 6.15,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
      timeZone,
    });
    expect(input.lines[0]).not.toHaveProperty('fee');
    expect(input.returnedOn).toBeUndefined();
  });

  // Issue #2787 (PR 2) — goods a VAT invoice already covers, never delivered:
  // the correction zeroing them says the parcel was refused.
  it('says a refused parcel was never delivered, on a return only', () => {
    const refused = build({
      rc: { id: 'case-8', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-8', deliveryRefused: true },
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 12.3, discount: '0.00' }],
      total: 12.3,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
      timeZone,
    });
    expect(refused).toMatchObject({ deliveryRefused: true, returnedOn: '2026-12-10', caseReference: 'RMA-8' });
    const delivered = build({
      rc: { id: 'case-9', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-9' },
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 12.3, discount: '0.00' }],
      total: 12.3,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
      timeZone,
    });
    expect(delivered).not.toHaveProperty('deliveryRefused');
  });
  // Issue #2787 (PR 3) — the operator classifies what was withheld. A fee
  // stays on the invoice and the line names it with the operator's reason; a
  // line settled before 0.117.0 has none, and the invoices module says why.
  // Damages are outside VAT: the line credits the goods in full and names no
  // fee; the debit note documents the amount.
  it('names the reason the operator gave for a fee, and none for a legacy line', () => {
    const input = build({
      rc: { id: 'case-10', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-10' },
      lines: [
        { orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 8, discount: '0.00', withheld: '2.00', deductionKind: 'fee', deductionReason: 'Missing packaging' },
        { orderItemId: 'B', productName: 'Washer', quantity: 1, amount: 4, discount: '0.00', withheld: '1.00' },
      ],
      total: 12,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
      timeZone,
    });
    expect(input.lines[0]).toMatchObject({ amount: 8, fee: { amount: 2, reason: 'Missing packaging' } });
    expect(input.lines[1]).toMatchObject({ amount: 4, fee: { amount: 1 } });
    expect(input.lines[1]!.fee).not.toHaveProperty('reason');
    expect(input.total).toBe(12);
  });

  it('credits a line withholding damages in full, names no fee, and counts the damages in the total', () => {
    const input = build({
      rc: { id: 'case-11', kind: 'return', orderId: 'order-1', currency: 'PLN', rmaNumber: 'RMA-11' },
      lines: [
        { orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 80, discount: '0.00', withheld: '20.00', deductionKind: 'damages', deductionReason: 'Scratched housing' },
        { orderItemId: 'B', productName: 'Washer', quantity: 1, amount: 15, discount: '0.00', withheld: '5.00', deductionKind: 'fee', deductionReason: 'Opened' },
      ],
      total: 95,
      deliveryRefund: '0.00',
      surchargeRefund: '0.00',
      agreedAt,
      timeZone,
    });
    expect(input.lines[0]).toEqual({ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 100, basis: 'returned_goods' });
    expect(input.lines[1]).toMatchObject({ amount: 15, fee: { amount: 5, reason: 'Opened' } });
    expect(input.total).toBe(115);
  });
});
