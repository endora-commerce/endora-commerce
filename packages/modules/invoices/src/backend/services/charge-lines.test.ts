import { describe, expect, it } from 'vitest';
import { chargeLinesOf } from './corrective-invoice.js';

/**
 * Issue #876, ruling Q3 on PR #965 — the delivery and surcharge lines a
 * correction credits. By `line_kind` where the invoice records it; on an
 * invoice issued before #904, by position, and only among 0 % lines: a
 * positive line naming no order item at another rate is not a charge this
 * platform ever wrote, so it is never taken for one.
 */
type L = { ordinal: number; orderItemId: string | null; lineKind: string | null; grossValue: string; taxRate: string };
const line = (ordinal: number, over: Partial<L> = {}): L => ({
  ordinal,
  orderItemId: null,
  lineKind: null,
  grossValue: '15.99',
  taxRate: '0.0000',
  ...over,
});

describe('chargeLinesOf (#876, Q3)', () => {
  it('reads the line kinds an invoice issued after #904 records', () => {
    const delivery = line(2, { lineKind: 'delivery' });
    const surcharge = line(3, { lineKind: 'payment_surcharge', grossValue: '2.50' });
    expect(chargeLinesOf([line(1, { orderItemId: 'a', lineKind: 'goods', taxRate: '0.2300' }), delivery, surcharge])).toEqual({
      delivery: [delivery],
      payment_surcharge: [surcharge],
    });
  });

  it('answers a charge spread over two VAT rates with both its lines (#904)', () => {
    const at23 = line(3, { lineKind: 'delivery', taxRate: '0.2300', grossValue: '10.66' });
    const at5 = line(2, { lineKind: 'delivery', taxRate: '0.0500', grossValue: '5.33' });
    expect(chargeLinesOf([line(1, { orderItemId: 'a', lineKind: 'goods', taxRate: '0.2300' }), at5, at23])).toEqual({
      delivery: [at5, at23],
      payment_surcharge: [],
    });
  });

  it('on a legacy invoice, the first positive 0 % line naming no order item is the delivery, the second the surcharge', () => {
    const goods = line(1, { orderItemId: 'a', taxRate: '0.2300', grossValue: '123.00' });
    const delivery = line(2);
    const surcharge = line(3, { grossValue: '2.50' });
    const discount = line(4, { grossValue: '-5.00' });
    expect(chargeLinesOf([surcharge, discount, goods, delivery])).toEqual({ delivery: [delivery], payment_surcharge: [surcharge] });
  });

  it('on a legacy invoice, a single such line answers for whichever charge the order had', () => {
    const only = line(2);
    expect(chargeLinesOf([line(1, { orderItemId: 'a', taxRate: '0.2300' }), only])).toEqual({ delivery: [only], payment_surcharge: [only] });
  });

  it('on a legacy invoice, a positive line at a rate other than 0 % is never taken for a charge', () => {
    expect(chargeLinesOf([line(1, { orderItemId: 'a', taxRate: '0.2300' }), line(2, { taxRate: '0.2300' })])).toEqual({ delivery: [], payment_surcharge: [] });
    const delivery = line(3);
    expect(chargeLinesOf([line(2, { taxRate: '0.0800' }), delivery])).toEqual({ delivery: [delivery], payment_surcharge: [delivery] });
  });

  // Issue #854 — an amount withheld on a return is a positive line naming no
  // order item; at a 0 % goods rate it has the legacy charge shape. Its kind is
  // stated, so it is never read as a charge, and a delivery credit asked of
  // such an invoice is refused `no_corrected_line`.
  it('never takes a 0 % `retained` line for a charge', () => {
    const goods = line(1, { orderItemId: 'a', lineKind: 'goods', grossValue: '30.00' });
    const retained = line(2, { lineKind: 'retained', grossValue: '5.00' });
    expect(chargeLinesOf([goods, retained])).toEqual({ delivery: [], payment_surcharge: [] });
  });
});
