import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderItemRecord, OrderRecord } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { INVOICES_PROSE_EN, type InvoicesProseKey } from '../invoices-prose.js';
import { InvoicePlacementApplyService } from './invoice-placement-apply-port.js';

/**
 * Issues #904, #926 and #2556 — the proforma opened with an order lists what the
 * order charges, in the two languages of its documents, and adds up to it.
 */
const translate = async (key: string, language: string): Promise<string> =>
  `${language}:${INVOICES_PROSE_EN[key.replace(/^invoices\./, '') as InvoicesProseKey]}`;

const order = {
  id: '11111111-1111-4111-8111-111111111111',
  language: 'en-US',
  discountTotal: '6.15',
  chargeLines: [
    { kind: 'delivery', rate: '0.23', gross: '6.15', net: '5.00' },
    { kind: 'delivery', rate: '0.08', gross: '2.16', net: '2.00' },
  ],
} as unknown as OrderRecord;

const item = (over: Partial<OrderItemRecord>): OrderItemRecord =>
  ({ productSnapshot: { sku: 'S', name: 'As ordered' }, quantity: 1, unitPrice: '10.00', discountNet: '0.00', ...over }) as OrderItemRecord;

const items = [
  item({ id: 'a', quantity: 3, taxRate: '0.2300', discountNet: '5.00', productNames: { 'pl-PL': 'Wiertarka' } }),
  item({ id: 'b', taxRate: '0.0800', productNames: { 'pl-PL': 'Książka' } }),
];

async function open(secondary: string | null) {
  const rows: Array<Record<string, unknown>> = [];
  const em = {
    create: (_: unknown, data: Record<string, unknown>) => {
      const row = { id: 'inv', ...data };
      rows.push(row);
      return row;
    },
    persist: () => em,
    flush: async () => undefined,
  };
  const service = new InvoicePlacementApplyService({ translate }, { forOrder: async () => ({ primary: 'pl-PL', secondary }) });
  await service.createProformaForOrder(em as unknown as EntityManager, {
    orderId: order.id,
    currency: 'PLN',
    total: '49.86',
    contents: { order, items },
  });
  const [invoice, ...lines] = rows;
  return { invoice: invoice!, lines };
}

describe('the proforma opened with an order', () => {
  it('lists the goods after their discount and each charge per rate, in both languages', async () => {
    const { invoice, lines } = await open('en-US');
    expect(invoice).toMatchObject({ netTotal: '42.00', taxTotal: '7.86', total: '49.86', primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US' });
    expect(invoice['issuedLabels']).toMatchObject({
      primary: { 'pdf.column.discountNet': expect.stringMatching(/^pl:/) as string },
      secondary: { 'pdf.column.discountNet': expect.stringMatching(/^en:/) as string },
    });
    expect(lines.map((l) => [l['name'], l['secondaryName'], l['netValue'], l['discountNet'], l['lineKind']])).toEqual([
      ['Wiertarka', 'As ordered', '25.00', '5.00', 'goods'],
      ['Książka', 'As ordered', '10.00', '0.00', 'goods'],
      ['pl:Delivery', 'en:Delivery', '5.00', '0.00', 'delivery'],
      ['pl:Delivery', 'en:Delivery', '2.00', '0.00', 'delivery'],
    ]);
  });

  it('has no second language where the order’s is the first', async () => {
    const { invoice, lines } = await open(null);
    expect(invoice).toMatchObject({ secondaryLanguage: null, issuedLabels: { secondary: null } });
    expect(lines.every((l) => l['secondaryName'] === null && l['secondaryUnit'] === null)).toBe(true);
  });
});
