import { describe, expect, it, vi } from 'vitest';
import type { OrderItemRecord } from '@endora-commerce/contracts';
import { readQuoteVat, vatOfOrderedQuote, type QuoteVatSource } from './quote-vat.js';

/** Issue #3166 — a quote that became an order shows the VAT its order was placed with. */

const line = (productId: string, taxRate: string, orderId = 'order-1'): OrderItemRecord =>
  ({ orderId, productId, taxRate }) as OrderItemRecord;

describe('vatOfOrderedQuote', () => {
  it('takes the one rate of the order, for a product the order does not hold too', () => {
    const vat = vatOfOrderedQuote(['a', 'left-out'], [line('a', '0.2300'), line('b', '0.2300')]);
    expect(vat).toMatchObject({ status: 'single', taxRate: 0.23 });
    expect(vat.rateOf('left-out')).toBe(0.23);
  });

  it('keeps an order placed without VAT at 0, a known rate', () => {
    expect(vatOfOrderedQuote(['a'], [line('a', '0.0000')])).toMatchObject({ status: 'single', taxRate: 0 });
  });

  it('takes each product at its own rate where the order charged several', () => {
    const vat = vatOfOrderedQuote(['a', 'b'], [line('a', '0.2300'), line('b', '0.0800')]);
    expect(vat).toMatchObject({ status: 'mixed', taxRate: 0 });
    expect([vat.rateOf('a'), vat.rateOf('b')]).toEqual([0.23, 0.08]);
  });

  it('is one rate when the quote’s own lines share it, whatever else was ordered', () => {
    expect(vatOfOrderedQuote(['a'], [line('a', '0.2300'), line('b', '0.0800')])).toMatchObject({ status: 'single', taxRate: 0.23 });
  });

  it('does not guess: no order line, a product not in a mixed order, one product at two rates', () => {
    const mixed = [line('a', '0.2300'), line('b', '0.0800')];
    for (const vat of [
      vatOfOrderedQuote(['a'], []),
      vatOfOrderedQuote(['a', 'c'], mixed),
      vatOfOrderedQuote(['a'], [line('a', '0.2300'), line('a', '0.0800')]),
    ]) {
      expect(vat).toMatchObject({ status: 'unknown', taxRate: 0 });
      expect(vat.rateOf('a')).toBe(0);
    }
  });
});

describe('readQuoteVat', () => {
  const quote = (id: string, organizationId: string, convertedOrderId: string | null = null): QuoteVatSource => ({
    id,
    organizationId,
    convertedOrderId,
  });

  it('reads all the orders once, and the present rate once per organization that needs it', async () => {
    const listItemsForOrders = vi.fn(async () => [line('p', '0.0000', 'order-1'), line('p', '0.2300', 'order-2')]);
    const currentRate = vi.fn(async (organizationId: string) => (organizationId === 'org-a' ? 0.23 : 0));
    const vat = await readQuoteVat(
      { orders: { listItemsForOrders }, currentRate },
      [
        quote('open-1', 'org-a'),
        quote('open-2', 'org-a'),
        quote('open-3', 'org-b'),
        quote('ordered-1', 'org-a', 'order-1'),
        quote('ordered-2', 'org-c', 'order-2'),
        quote('ordered-3', 'org-c', 'order-gone'),
      ],
      () => ['p'],
    );
    expect(listItemsForOrders).toHaveBeenCalledTimes(1);
    expect(listItemsForOrders).toHaveBeenCalledWith(['order-1', 'order-2', 'order-gone']);
    expect(currentRate.mock.calls.map(([id]) => id)).toEqual(['org-a', 'org-b']);
    expect([...vat].map(([id, { status, taxRate }]) => [id, status, taxRate])).toEqual([
      ['open-1', 'single', 0.23],
      ['open-2', 'single', 0.23],
      ['open-3', 'single', 0],
      ['ordered-1', 'single', 0],
      ['ordered-2', 'single', 0.23],
      ['ordered-3', 'unknown', 0],
    ]);
  });

  it('does not ask orders where no quote became one', async () => {
    const listItemsForOrders = vi.fn(async () => []);
    await readQuoteVat({ orders: { listItemsForOrders }, currentRate: async () => 0.23 }, [quote('q', 'org-a')], () => []);
    expect(listItemsForOrders).not.toHaveBeenCalled();
  });
});
