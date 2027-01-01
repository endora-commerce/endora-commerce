import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ComponentProps, ReactElement } from 'react';
import type { PaidOrderDetail } from '@endora-commerce/contracts';
import { PaidOrderDetailView } from '../../components/account/PaidOrders';
import { OrderItemsTable } from '../../components/orders/OrderItemsTable';
import type { OrderItem } from '../../lib/api/orders';

/**
 * Issue #3222 — the order's table says which of its amounts are net and which
 * gross. It read 12.50 beside 46.13 for three pieces at 23 % and named neither.
 * The buyer's order and an order paid for another Organization share the table.
 */
type Order = ComponentProps<typeof OrderItemsTable>['order'];

function item(quantity: number, unitPrice: number, taxRate: number, lineTotal: number): OrderItem {
  return {
    id: `i-${unitPrice}`,
    productId: 'p',
    productSlug: null,
    variantId: null,
    quantity,
    unitPrice,
    taxRate,
    lineTotal,
    productSnapshot: { sku: 'S', name: 'Bolt', primaryAssetUrl: null },
    variantSnapshot: null,
    groupId: null,
    position: 0,
  };
}

const WITH_VAT: Order = {
  items: [item(3, 12.5, 0.23, 46.13), item(1, 10, 0.23, 12.3)],
  itemGroups: [],
  currency: 'PLN',
  subtotal: 47.5,
  taxTotal: 10.93,
  discountTotal: 5,
  deliveryTotal: 15,
  total: 68.43,
};
const WITHOUT_VAT: Order = {
  ...WITH_VAT,
  items: [item(3, 12.5, 0, 37.5), item(1, 10, 0, 10)],
  taxTotal: 0,
  discountTotal: 0,
  total: 62.5,
};

/** Each row's cells as text, headings included, without the spaces a currency brings. */
const rows = (element: ReactElement): string[][] =>
  [...renderToString(element).matchAll(/<tr>(.*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((cell) =>
      cell[1]!.replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' '),
    ),
  );
const table = (order: Order, locale: string): string[][] => rows(<OrderItemsTable order={order} locale={locale} />);
const figure = (text: string): number => Number(text.replace('−', '-').replace(/[^0-9.-]/g, ''));

describe('the order table names net and gross (issue #3222)', () => {
  it('in English', () => {
    const all = table(WITH_VAT, 'en-US');
    expect(all[0]).toEqual(['Product', 'Qty', 'Unit price net', 'Line total gross']);
    expect(all.slice(3)).toEqual([
      ['Products net', 'PLN 47.50'],
      ['Discount', '−PLN 5.00'],
      ['Delivery', 'PLN 15.00'],
      ['VAT', 'PLN 10.93'],
      ['Total gross', 'PLN 68.43'],
    ]);
  });

  it('in Polish, with the amounts written the Polish way', () => {
    const all = table(WITH_VAT, 'pl-PL');
    expect(all[0]).toEqual(['Produkt', 'Ilość', 'Cena jednostkowa netto', 'Wartość brutto']);
    expect(all[1]!.slice(1)).toEqual(['3', '12,50 zł', '46,13 zł']);
    expect(all[3]).toEqual(['Produkty netto', '47,50 zł']);
    expect(all.at(-1)).toEqual(['Razem brutto', '68,43 zł']);
  });

  it.each([
    ['with VAT', WITH_VAT, 0.23],
    ['without VAT', WITHOUT_VAT, 0],
  ])('adds up as labelled, %s', (_name, order, rate) => {
    const all = table(order, 'en-US');
    const lines = all.slice(1, 3).map((row) => ({ quantity: Number(row[1]), net: figure(row[2]!), gross: figure(row[3]!) }));
    const totals = all.slice(3).map((row) => figure(row[1]!));
    const nets = lines.reduce((sum, line) => sum + line.quantity * line.net, 0);
    expect(totals[0]).toBeCloseTo(nets, 2);
    for (const line of lines) expect(Math.abs(line.gross - line.quantity * line.net * (1 + rate))).toBeLessThan(0.0051);
    expect(totals.slice(0, -1).reduce((sum, amount) => sum + amount, 0)).toBeCloseTo(totals.at(-1)!, 2);
  });

  it.each([
    ['en-US', 'Payment surcharge'],
    ['pl-PL', 'Dopłata za płatność'],
  ])('gives the payment surcharge a row, so the rows add up (issue #3253), %s', (locale, label) => {
    const all = table({ ...WITH_VAT, paymentSurcharge: 4.5, total: 72.93 }, locale);
    expect(all.map((row) => row[0])).toContain(label);
    if (locale === 'en-US') {
      const totals = all.slice(3).map((row) => figure(row[1]!));
      expect(totals.slice(0, -1).reduce((sum, amount) => sum + amount, 0)).toBeCloseTo(totals.at(-1)!, 2);
    }
    for (const order of [WITH_VAT, { ...WITH_VAT, paymentSurcharge: 0 }]) {
      expect(table(order, locale).flat()).not.toContain(label);
    }
  });

  // Issue #904 — an order whose delivery and surcharge carry the goods' VAT.
  const TAXED: Order = {
    ...WITH_VAT,
    items: [item(1, 29.5, 0.23, 36.29)],
    subtotal: 29.5,
    subtotalGross: 36.29,
    deliveryTotal: 15.99,
    deliveryNet: 13,
    paymentSurcharge: 2.5,
    paymentSurchargeNet: 2.04,
    taxTotal: 9.31,
    vatRows: [{ taxRate: 0.23, netTotal: 40.47, vatAmount: 9.31, grossTotal: 49.78 }],
    discountTotal: 5,
    discountNet: 4.07,
    total: 49.78,
  };

  it('shows a buyer who sees net prices net rows and the VAT per rate, which make the total', () => {
    const totals = table(TAXED, 'en-US').slice(2);
    expect(totals).toEqual([
      ['Products net', 'PLN 29.50'],
      ['Discount net', '−PLN 4.07'],
      ['Delivery net', 'PLN 13.00'],
      ['Payment surcharge net', 'PLN 2.04'],
      ['VAT 23%', 'PLN 9.31'],
      ['Total gross', 'PLN 49.78'],
    ]);
    expect(totals.slice(0, -1).reduce((sum, row) => sum + figure(row[1]!), 0)).toBeCloseTo(49.78, 2);
  });

  it('shows a buyer who sees gross prices gross rows, and under the total the VAT it includes', () => {
    const totals = rows(<OrderItemsTable order={TAXED} locale="pl-PL" side="gross" />).slice(2);
    expect(totals).toEqual([
      ['Produkty brutto', '36,29 zł'],
      ['Rabat brutto', '−5,00 zł'],
      ['Dostawa brutto', '15,99 zł'],
      ['Dopłata za płatność brutto', '2,50 zł'],
      ['Razem brutto', '49,78 zł'],
      ['w tym VAT 23%', '9,31 zł'],
    ]);
  });

  it('on an order the Organization pays for, the same table', () => {
    const order = { ...WITH_VAT, paymentSurcharge: 4.5, total: 72.93 };
    const paid = {
      ...order,
      billingAddress: { recipientName: 'P', street: 'S 1', city: 'K', postalCode: '30-001', country: 'PL' },
      invoices: [],
      placedAt: '2026-11-18T10:00:00.000Z',
    } as unknown as PaidOrderDetail;
    expect(rows(<PaidOrderDetailView timeZone="Europe/Warsaw" order={paid} locale="pl-PL" />).slice(-9)).toEqual(table(order, 'pl-PL'));
  });

  it('in a narrow table folds the quantity and the unit price into a line under the product (issue #3286)', () => {
    const html = renderToString(<OrderItemsTable order={WITH_VAT} locale="pl-PL" />);
    const line = />3 × 12,50\u00a0zł netto<\/small>/.exec(html.replace(/<!-- -->/g, ''));
    expect(line).not.toBeNull();
    // Shown on a phone alone, and to the eye alone: the cells stay for a screen reader.
    expect(html).toContain('aria-hidden="true" class="mt-1 block text-fg-soft @min-[600px]:hidden"');
    // The two headings and two cells per line; the last column keeps its room.
    expect(html.match(/<t[hd] class="@max-\[600px\]:w-0 [^"]*@max-\[600px\]:text-\[0px\]"/g)).toHaveLength(2 + 2 * 2);
  });
});
