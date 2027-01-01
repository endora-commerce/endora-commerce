import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRICING_SETTING_CODES, type DisplayMode } from '@endora-commerce/contracts';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';

import { Organization, Product, Tax } from '../../helpers/package-entities.js';
import { seedBasePriceSql } from '../../helpers/price-book-sql.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { OTHER_TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3160 — the product page's structured data states the main price the page shows: gross in
 * `gross_only` and `both`, net in `net_only`, with `valueAddedTaxIncluded` saying which. It used to
 * carry the net in every mode, without saying so, where the page showed the gross.
 *
 * The anonymous answer is the one a shared cache may hold, so it is the guest's price at the guest's
 * rate; a VAT-exempt buyer's page carries their own price, and that answer is private.
 */

const EXEMPT = { b2b_session: 'stub-customer-session-other-org' };

interface Offer {
  price: number;
  priceCurrency: string;
  priceSpecification: { '@type': string; price: number; priceCurrency: string; valueAddedTaxIncluded: boolean };
}

describe('#3160 — the price in a product’s structured data is the price its page shows', () => {
  let h: BackendServerHandle;
  let slug: string;
  let channelId: string;
  const taxCode = `jsonld3160-${randomUUID().slice(0, 8)}`;

  async function setMode(code: string, mode: DisplayMode | null): Promise<void> {
    const em = h.em();
    const setting = await em.findOneOrFail(Setting, { code });
    const existing = await em.findOne(SettingValue, { setting: setting.id, salesChannel: channelId });
    if (mode === null) {
      if (existing) await em.remove(existing).flush();
    } else if (existing) {
      existing.value = mode;
      existing.updatedAt = new Date();
    } else {
      em.create(SettingValue, { setting, salesChannel: em.getReference(SalesChannel, channelId), value: mode });
    }
    await em.flush();
    await (h.container as unknown as { resolve<T>(name: string): T })
      .resolve<{ handle: { pricingGeneration: { bump(): Promise<void> } } }>('priceLists')
      .handle.pricingGeneration.bump();
  }

  async function page(cookies?: Record<string, string>) {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${slug}`, ...(cookies ? { cookies } : {}) });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as {
      data: { vatRate?: number | null; resolvedPrice?: { displayMode: string } | null; structuredDataJsonLd: { offers?: Offer } };
    }).data;
    return { res, data, offers: data.structuredDataJsonLd.offers };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channelId = (await em.findOneOrFail(SalesChannel, { code: 'default' })).id;
    em.create(Tax, { code: taxCode, name: taxCode, rate: '0.2300', productType: 'simple', priority: 1000 });
    await em.flush();
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      payload: {
        sku: `JSONLD3160-${randomUUID().slice(0, 8)}`,
        type: 'simple',
        name: 'Structured data price',
        description: '',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
        status: 'active',
      },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const product = (created.json() as { data: { id: string; slug: string } }).data;
    slug = product.slug;
    await em.nativeUpdate(Product, { id: product.id }, { manageStock: false });
    await seedBasePriceSql(em, product.id, '14.49');
    await seedOtherTestCustomer(em);
    await em.nativeUpdate(Organization, { id: OTHER_TEST_ORGANIZATION_ID }, { vatStatus: 'vat_exempt' });
  }, 60_000);

  afterAll(async () => {
    await setMode(PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE, null);
    await setMode(PRICING_SETTING_CODES.DEFAULT_DISPLAY_MODE, null);
    await h.em().nativeUpdate(Organization, { id: OTHER_TEST_ORGANIZATION_ID }, { vatStatus: 'vat_payer' });
    await h.em().nativeDelete(Tax, { code: taxCode });
    await teardownBackendServer(h);
  });

  it.each([
    ['gross_only', 17.82, true],
    ['both', 17.82, true],
    ['net_only', 14.49, false],
  ] as const)('%s: an anonymous visitor’s page states %s, VAT included %s', async (mode, price, included) => {
    await setMode(PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE, mode);
    const { data, offers, res } = await page();
    expect(data.resolvedPrice?.displayMode).toBe(mode);
    expect(data.vatRate).toBe(0.23);
    expect(offers).toMatchObject({
      price,
      priceCurrency: 'PLN',
      priceSpecification: { '@type': 'UnitPriceSpecification', price, priceCurrency: 'PLN', valueAddedTaxIncluded: included },
    });
    // Issue #3572 — the catalogue does not know the stock, so it states none.
    expect(offers).not.toHaveProperty('availability');
    // The shareable answer.
    expect(res.headers['cache-control']).toBeUndefined();
  });

  it('none: no offer at all', async () => {
    await setMode(PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE, 'none');
    const { offers } = await page();
    expect(offers).toBeUndefined();
  });

  it('a VAT-exempt buyer’s page states their own price, in a private answer', async () => {
    await setMode(PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE, 'gross_only');
    await setMode(PRICING_SETTING_CODES.DEFAULT_DISPLAY_MODE, 'gross_only');
    const { data, offers, res } = await page(EXEMPT);
    expect(data.vatRate).toBe(0);
    expect(offers?.priceSpecification).toMatchObject({ price: 14.49, valueAddedTaxIncluded: true });
    expect(res.headers['cache-control']).toBe('private, no-store');
    // …and the anonymous answer is still the guest's.
    expect((await page()).offers?.price).toBe(17.82);
  });
});
