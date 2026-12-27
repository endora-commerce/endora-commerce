import { describe, expect, it } from 'vitest';
import { chargesByRate, compareDecimals, moneySum, vatByRate } from '@endora-commerce/contracts';
import { chargeRefundByPart, chargesLeft } from './charges-left.js';
import { buildInvoiceLines } from './invoice-line-builder.js';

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

  // The nets stored beside the goods, 1.74 and 0.78, come to 2.65 on their own (issue #3406).
  it('finds the nets again once the charges stand alone at a rate, so they come to their gross', () => {
    const stored = [
      { kind: 'delivery' as const, rate: '0.05', gross: '1.82', net: '1.74' },
      { kind: 'payment_surcharge' as const, rate: '0.05', gross: '0.82', net: '0.78' },
    ];
    const at = (kept: Array<{ net: string; rate: number }>) =>
      chargesLeft({ deliveryTotal: '1.82', paymentSurcharge: '0.82', chargeLines: stored, refunded: none, goods: kept });
    expect(vatByRate(at([{ net: '100.00', rate: 0.23 }]), 'fraction').gross).toBe('2.64');
    expect(at([{ net: '0.00', rate: 0.05 }]).map((p) => [p.gross, p.net])).toEqual([['1.82', '1.73'], ['0.82', '0.78']]);
    expect(at([{ net: '22.33', rate: 0.05 }])).toEqual(stored);
  });

  // Issue #3406 — the VAT is taken out of the sum of the two grosses: gross × rate ÷ (1 + rate), half-up.
  it('counts the VAT of a delivery and a surcharge alone at a rate from their sum, and the lines add up to the row', () => {
    for (const percent of [23, 20, 8, 5]) {
      const rate = (percent / 100).toFixed(2);
      for (let cents = 1; cents <= 1500; cents += 1) {
        const surcharge = Math.min(cents, 250);
        const amounts = { delivery: ((cents - surcharge) / 100).toFixed(2), payment_surcharge: (surcharge / 100).toFixed(2) };
        const stored = (['delivery', 'payment_surcharge'] as const).map((kind) => ({ kind, rate, gross: amounts[kind], net: '0.00' }));
        const parts = chargesLeft({
          deliveryTotal: amounts.delivery,
          paymentSurcharge: amounts.payment_surcharge,
          chargeLines: stored.filter((c) => c.gross !== '0.00'),
          refunded: none,
          goods: [{ net: '0.00', rate }],
        });
        const built = buildInvoiceLines(
          parts.map((p) => ({ name: p.kind, unit: '-', quantity: 1, unitNetPrice: p.net, netValue: p.net, taxRate: p.rate, chargedGross: p.gross, lineKind: p.kind })),
        );
        const vat = Math.floor((2 * cents * percent + 100 + percent) / (2 * (100 + percent)));
        const note = `${cents} at ${percent} %`;
        expect(built.storedVatSummary, note).toEqual([
          { taxRate: rate.replace(/0$/, ''), netTotal: ((cents - vat) / 100).toFixed(2), vatAmount: (vat / 100).toFixed(2), grossTotal: (cents / 100).toFixed(2) },
        ]);
        expect(moneySum(built.lines.map((l) => l.stored.netValue)), note).toBe(built.netTotal);
        expect(moneySum(built.lines.map((l) => l.stored.grossValue)), note).toBe(built.grossTotal);
        for (const l of built.lines) expect(compareDecimals(l.stored.netValue, l.stored.grossValue), note).toBeLessThanOrEqual(0);
      }
    }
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
