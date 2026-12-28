import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductReadPort, OrderItemRecord, ProductTaxRateResolver, ProductType } from '@endora-commerce/contracts';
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
    sharedWithCustomer: true,
  });

  const products = (types: Record<string, ProductType> = {}) => ({
    findByIds: vi.fn(async (ids: readonly string[]) =>
      ids.flatMap((id) => (types[id] ? [{ id, type: types[id] }] : [])),
    ) as unknown as CatalogProductReadPort['findByIds'],
  });
  /** One rate per product class for every Organization, 0 where the Organization is named exempt. */
  const ratesOf = (rates: Partial<Record<ProductType, number>>, exempt: string[] = []) =>
    vi.fn(async (input: Parameters<ProductTaxRateResolver>[0]) =>
      new Map(input.productTypes.map((type) => [type, exempt.includes(input.organizationId ?? '') ? 0 : (rates[type] ?? 0)])),
    );
  const noOtherPayer = async () => new Map<string, string | null>();
  const noOrders = { listItemsForOrders: vi.fn(async () => []) };

  // Issue #3290.
  it('shows each line of an open quote at the rate of its product', async () => {
    const vat = await readQuoteVat(
      { payerCountries: noOtherPayer, orders: noOrders, products: products({ goods: 'simple', course: 'virtual' }), productTaxRates: ratesOf({ simple: 0.23, virtual: 0.08 }) },
      [quote('both', 'org-a'), quote('course-only', 'org-a')],
      (id) => (id === 'both' ? ['goods', 'course'] : ['course']),
    );
    expect(vat.get('both')).toMatchObject({ status: 'mixed', taxRate: 0 });
    expect(['goods', 'course'].map((id) => vat.get('both')!.rateOf(id))).toEqual([0.23, 0.08]);
    expect(vat.get('course-only')).toMatchObject({ status: 'single', taxRate: 0.08 });
  });

  it('is one rate of 0 for an exempt buyer, whatever the products', async () => {
    const vat = await readQuoteVat(
      { payerCountries: noOtherPayer, orders: noOrders, products: products({ goods: 'simple', course: 'virtual' }), productTaxRates: ratesOf({ simple: 0.23, virtual: 0.08 }, ['org-a']) },
      [quote('q', 'org-a')],
      () => ['goods', 'course'],
    );
    expect(vat.get('q')).toMatchObject({ status: 'single', taxRate: 0 });
  });

  it('takes the `simple` class for a product the catalogue no longer has and for a quote without lines', async () => {
    const vat = await readQuoteVat(
      { payerCountries: noOtherPayer, orders: noOrders, products: products({ course: 'virtual' }), productTaxRates: ratesOf({ simple: 0.23, virtual: 0.08 }) },
      [quote('gone', 'org-a'), quote('empty', 'org-b')],
      (id) => (id === 'gone' ? ['deleted', 'course'] : []),
    );
    expect(['deleted', 'course'].map((id) => vat.get('gone')!.rateOf(id))).toEqual([0.23, 0.08]);
    expect(vat.get('empty')).toMatchObject({ status: 'single', taxRate: 0.23 });
  });

  it('reads all the orders once, and the products once, and the present rates once per organization that needs it', async () => {
    const listItemsForOrders = vi.fn(async () => [line('p', '0.0000', 'order-1'), line('p', '0.2300', 'order-2')]);
    const productTaxRates = ratesOf({ simple: 0.23 }, ['org-b']);
    const catalog = products({ p: 'simple' });
    const vat = await readQuoteVat(
      { payerCountries: noOtherPayer, orders: { listItemsForOrders }, products: catalog, productTaxRates },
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
    expect(catalog.findByIds).toHaveBeenCalledTimes(1);
    expect(productTaxRates.mock.calls.map(([input]) => input.organizationId)).toEqual(['org-a', 'org-b']);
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
    await readQuoteVat(
      { payerCountries: noOtherPayer, orders: { listItemsForOrders }, products: products(), productTaxRates: ratesOf({ simple: 0.23 }) },
      [quote('q', 'org-a')],
      () => [],
    );
    expect(listItemsForOrders).not.toHaveBeenCalled();
  });

  describe('the payer (issue #3309)', () => {
    const paidBy = (id: string, over: Partial<QuoteVatSource> = {}): QuoteVatSource => ({
      ...quote(id, 'buyer'),
      payerOrganizationId: 'payer',
      payerFixedAt: new Date(),
      sharedWithCustomer: true,
      ...over,
    });
    /** The rate of the one that is asked for: the buyer 23%, the payer by its country, 0 when exempt. */
    const rates = (payerIsExempt = false) =>
      vi.fn(async (input: Parameters<ProductTaxRateResolver>[0]) => {
        const rate = input.organizationId !== 'payer' ? 0.23 : payerIsExempt ? 0 : input.country === 'DE' ? 0.19 : 0.23;
        return new Map(input.productTypes.map((type) => [type, rate]));
      });
    const read = async (source: QuoteVatSource, country: string | null, productTaxRates = rates()) => {
      const payerCountries = vi.fn(async (quotes: ReadonlyArray<{ id: string }>) => new Map(quotes.map(({ id }) => [id, country])));
      const vat = await readQuoteVat(
        { orders: noOrders, products: products({ goods: 'simple' }), productTaxRates, payerCountries },
        [source],
        () => ['goods'],
      );
      return { rate: vat.get(source.id)!.taxRate, payerCountries, productTaxRates };
    };

    it('charges the payer’s VAT status at the country of the address the quote prints for it', async () => {
      expect((await read(paidBy('q'), 'DE')).rate).toBe(0.19);
      expect((await read(paidBy('q'), 'DE', rates(true))).rate).toBe(0);
    });

    it('asks for the payer’s registered country when the quote prints no address', async () => {
      const { productTaxRates } = await read(paidBy('q'), null);
      expect(productTaxRates).toHaveBeenCalledWith({ organizationId: 'payer', productTypes: ['simple'] });
    });

    it('shows the buyer’s VAT while the payer is not shown: a request nobody has answered', async () => {
      const { rate, payerCountries } = await read(paidBy('q', { payerFixedAt: null }), 'DE', rates(true));
      expect(rate).toBe(0.23);
      expect(payerCountries).not.toHaveBeenCalled();
    });

    it('shows the payer’s on an operator’s draft, which prints it', async () => {
      expect((await read(paidBy('q', { payerFixedAt: null, sharedWithCustomer: false }), 'DE')).rate).toBe(0.19);
    });

    it('asks nothing for a quote without a payer or paid by the buyer, and keeps the buyer’s rate', async () => {
      for (const payerOrganizationId of [null, 'buyer']) {
        const { rate, payerCountries } = await read(paidBy('q', { payerOrganizationId }), 'DE');
        expect(rate).toBe(0.23);
        expect(payerCountries).not.toHaveBeenCalled();
      }
    });

    it('shows the buyer’s when the payer no longer exists', async () => {
      const vat = await readQuoteVat(
        { orders: noOrders, products: products({ goods: 'simple' }), productTaxRates: rates(true), payerCountries: async () => new Map() },
        [paidBy('q')],
        () => ['goods'],
      );
      expect(vat.get('q')!.taxRate).toBe(0.23);
    });

    it('asks each payer and country once, whatever the number of quotes', async () => {
      const productTaxRates = rates();
      const vat = await readQuoteVat(
        {
          orders: noOrders,
          products: products({ goods: 'simple' }),
          productTaxRates,
          payerCountries: async () => new Map([['a', 'DE'], ['b', 'DE'], ['c', 'PL']]),
        },
        [paidBy('a'), paidBy('b'), paidBy('c'), quote('d', 'buyer')],
        () => ['goods'],
      );
      expect(['a', 'b', 'c', 'd'].map((id) => vat.get(id)!.taxRate)).toEqual([0.19, 0.19, 0.23, 0.23]);
      expect(productTaxRates).toHaveBeenCalledTimes(3);
    });
  });
});
