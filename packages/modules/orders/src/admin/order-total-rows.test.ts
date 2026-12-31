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
  'orderDetail.totals.discountNet': 'Discount net',
  'orderDetail.totals.total': 'Total gross',
};
const t = (key: string, params: Record<string, string> = {}): string =>
  texts[key]!.replace(/\{(\w+)\}/g, (_match, name: string) => params[name]!);

const order: OrderAmounts = {
  subtotal: 29.5,
  taxTotal: 9.31,
  discountTotal: 5,
  discountNet: 4.07,
  deliveryTotal: 15.99,
  deliveryNet: 13,
  paymentSurcharge: 2.5,
  paymentSurchargeNet: 2.04,
  vatRows: [{ taxRate: 0.23, netTotal: 40.47, vatAmount: 9.31, grossTotal: 49.78 }],
  total: 49.78,
};

describe('orderTotalRows', () => {
  it('names each row net, the VAT at its rate and the total gross, and they add up', () => {
    const rows = orderTotalRows(order, t, 'pl', { discountSuffix: ' (1)' });
    expect(rows.map((row) => [row.label, row.amount])).toEqual([
      ['Subtotal net', 29.5],
      ['Discount net (1)', -4.07],
      ['Delivery net', 13],
      ['Payment surcharge net', 2.04],
      ['VAT 23%', 9.31],
      ['Total gross', 49.78],
    ]);
    expect(rows.slice(0, -1).reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(49.78, 2);
  });

  it('shows the VAT total alone where the order has no VAT per rate, and no row for a surcharge of nothing', () => {
    const rows = orderTotalRows({ ...order, vatRows: null, paymentSurcharge: 0, discountTotal: 0 }, t, 'pl');
    expect(rows.map((row) => row.label)).toEqual(['Subtotal net', 'Delivery net', 'VAT', 'Total gross']);
  });
});
