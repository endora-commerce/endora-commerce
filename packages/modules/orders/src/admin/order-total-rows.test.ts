import { describe, expect, it } from 'vitest';
import { orderTotalRows, type OrderAmounts } from './order-total-rows.js';

/** Issue #904 — the admin panel's totals are net rows and the VAT per rate, which make the gross total. */
const texts: Record<string, string> = {
  'orderDetail.totals.subtotal': 'Subtotal net',
  'orderDetail.totals.delivery': 'Delivery net',
  'orderDetail.totals.paymentSurcharge': 'Payment surcharge net',
  'orderDetail.totals.tax': 'VAT',
  'orderDetail.totals.vatAtRate': 'VAT {rate}',
  'orderDetail.totals.discount': 'Discount',
  'orderDetail.totals.total': 'Total gross',
};
const t = (key: string, params: Record<string, string> = {}): string =>
  texts[key]!.replace(/\{(\w+)\}/g, (_match, name: string) => params[name]!);

const order: OrderAmounts = {
  subtotal: 29.5,
  taxTotal: 10.24,
  discountTotal: 5,
  deliveryTotal: 15.99,
  deliveryNet: 13,
  paymentSurcharge: 2.5,
  paymentSurchargeNet: 2.04,
  vatRows: [{ taxRate: 0.23, netTotal: 44.54, vatAmount: 10.24, grossTotal: 54.78 }],
  total: 49.78,
};

describe('orderTotalRows', () => {
  it('names each row net, the VAT at its rate and the total gross, and they add up', () => {
    const rows = orderTotalRows(order, t, { discountSuffix: ' (1)' });
    expect(rows.map((row) => [row.label, row.amount])).toEqual([
      ['Subtotal net', 29.5],
      ['Delivery net', 13],
      ['Payment surcharge net', 2.04],
      ['VAT 23%', 10.24],
      ['Discount (1)', -5],
      ['Total gross', 49.78],
    ]);
    expect(rows.slice(0, -1).reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(49.78, 2);
  });

  it('shows the VAT total alone where the order has no VAT per rate, and no row for a surcharge of nothing', () => {
    const rows = orderTotalRows({ ...order, vatRows: null, paymentSurcharge: 0, discountTotal: 0 }, t);
    expect(rows.map((row) => row.label)).toEqual(['Subtotal net', 'Delivery net', 'VAT', 'Total gross']);
  });
});
