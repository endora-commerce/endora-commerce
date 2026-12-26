import { describe, expect, it } from 'vitest';
import { chargesByRate, moneySum, vatByRate } from '@endora-commerce/contracts';
import { chargeRefundByPart, chargesLeft } from './charges-left.js';

/** Issue #904 — what a document charges of the delivery and the payment surcharge. */
const goods = [
  { net: '100.00', rate: 0.23 },
  { net: '50.00', rate: 0.05 },
];
const chargeLines = chargesByRate({ goods, charges: [{ kind: 'delivery', gross: '15.99' }], unit: 'fraction' });
const none = { delivery: '0', surcharge: '0' };

describe('chargesLeft', () => {
  it('charges the parts exactly as the order stored them, one per rate', () => {
    expect(chargesLeft({ deliveryTotal: '15.99', paymentSurcharge: 0, chargeLines, refunded: none, goods })).toEqual([
      { kind: 'delivery', rate: '0.05', gross: '5.33', net: '5.08' },
      { kind: 'delivery', rate: '0.23', gross: '10.66', net: '8.67' },
    ]);
  });

  it('does not split them again when goods came back', () => {
    const left = chargesLeft({ deliveryTotal: '15.99', paymentSurcharge: 0, chargeLines, refunded: none, goods: [goods[0]!] });
    expect(left).toEqual(chargeLines);
  });

  it('leaves out a charge refunded whole', () => {
    expect(
      chargesLeft({ deliveryTotal: '15.99', paymentSurcharge: 0, chargeLines, refunded: { ...none, delivery: '15.99' }, goods: [] }),
    ).toEqual([]);
  });

  it('charges what is left of a delivery refunded in part, to the cent', () => {
    const left = chargesLeft({ deliveryTotal: '15.99', paymentSurcharge: 0, chargeLines, refunded: { ...none, delivery: '9.99' }, goods: [] });
    expect(left.map((p) => [p.rate, p.gross])).toEqual([
      ['0.05', '2.00'],
      ['0.23', '4.00'],
    ]);
    expect(vatByRate(left, 'fraction').gross).toBe('6.00');
  });

  it('keeps the charges of an order placed before at 0 %', () => {
    expect(
      chargesLeft({ deliveryTotal: '15.99', paymentSurcharge: 2.5, chargeLines: null, refunded: { delivery: '5.99', surcharge: '0' }, goods }),
    ).toEqual([
      { kind: 'delivery', rate: '0', gross: '10.00', net: '10.00' },
      { kind: 'payment_surcharge', rate: '0', gross: '2.50', net: '2.50' },
    ]);
  });
});

describe('chargeRefundByPart', () => {
  it('takes a refund off each part in proportion, adding up to it and never above a part', () => {
    for (let cents = 0; cents <= 1599; cents += 7) {
      const amount = (cents / 100).toFixed(2);
      const taken = chargeRefundByPart(amount, ['5.33', '10.66']);
      expect(moneySum(taken)).toBe(amount);
      expect(Number(taken[0])).toBeLessThanOrEqual(5.33);
      expect(Number(taken[1])).toBeLessThanOrEqual(10.66);
    }
    expect(chargeRefundByPart('15.99', ['5.33', '10.66'])).toEqual(['5.33', '10.66']);
  });
});
