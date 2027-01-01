import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailMailerSendInput, OrderEmailLanguagePort, OrderReadPort } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedScopedValues } from '../../helpers/scoped-values.js';
import { createMinimumProduct, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { Cart, Order, OrderItem, Product } from '../../helpers/package-entities.js';

/**
 * Issue #3346 — everything a buyer reads about an order is in the language it was placed in: the
 * storefront pages' at checkout, and for an order no storefront request places, the buyer's account
 * language when the channel offers it, else the channel's default. The subject, the body and the
 * product's and methods' names agree.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const WORDS = {
  'pl-PL': { subject: 'Potwierdzenie zamówienia', delivery: 'Odbiór osobisty', payment: 'Przelew bankowy' },
  'en-US': { subject: 'Order confirmation', delivery: 'In-person pickup', payment: 'Bank transfer' },
} as const;
type Language = keyof typeof WORDS;
const other = (language: Language): Language => (language === 'pl-PL' ? 'en-US' : 'pl-PL');

describe('the language of an order and of the messages about it (issue #3346)', () => {
  const mailer = new InMemoryMailer();
  let h: BackendServerHandle;
  const run = minimumFixtureRun();
  const sku = `LANG3346-${run}`;
  const names: Record<Language, string> = { 'pl-PL': `Wkrętarka ${run}`, 'en-US': `Screwdriver ${run}` };
  let productId = '';
  let token = '';
  const channelId = randomUUID();
  const channelCode = `lang3346-${run}`.toLowerCase();

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().getConnection().execute(query, params)) as T;
  const account = (language: string | null) =>
    sql('update "customer_accounts" set "preferred_language" = ? where "id" = ?', [language, TEST_CUSTOMER_ID]);

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                   active, created_at, updated_at)
       values (?, ?, '{"en-US":"Language"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, channelCode],
    );
    await sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`, [
      channelId,
      TEST_ORGANIZATION_ID,
    ]);
    const product = await createMinimumProduct(h.em(), {
      sku,
      nameEn: names['en-US'],
      namePl: names['pl-PL'],
      channelIds: [channelId],
    });
    productId = product.id;
    await seedScopedValues(h.em(), productId, [
      { field: 'name', scope: { level: 'channel_language', channelId, languageCode: 'pl-PL' }, value: names['pl-PL'] },
    ]);
    await h.em().nativeUpdate(Product, { id: productId }, { manageStock: false });
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: 'Language key',
        scopes: ['orders:read', 'orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId, customerAccountId: TEST_CUSTOMER_ID },
      },
    });
    expect(key.statusCode, key.body).toBe(201);
    token = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
  }, 120_000);
  afterAll(() => teardownBackendServer(h));
  beforeEach(async () => {
    mailer.sent.length = 0;
    await h.em().nativeDelete(Cart, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId });
  });
  afterEach(() => account(null));

  const methodsAndAddresses = {
    deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
    billingAddressId: SEED_ADDRESS_BILLING_ID,
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
  };
  const placed = (res: { statusCode: number; body: string; json: () => unknown }): string => {
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  async function checkout(acceptLanguage?: string, packagingUnitId?: string): Promise<string> {
    const headers = { 'x-sales-channel': channelCode, ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}) };
    const added = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      headers,
      cookies: CUSTOMER,
      payload: { productId, quantity: 1, ...(packagingUnitId ? { packagingUnitId } : {}) },
    });
    expect(added.statusCode, added.body).toBe(200);
    return placed(await h.app.inject({ method: 'POST', url: '/api/v1/orders', headers, cookies: CUSTOMER, payload: methodsAndAddresses }));
  }

  const byOperator = async (): Promise<string> =>
    placed(
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/orders',
        cookies: ADMIN,
        payload: {
          customerAccountId: TEST_CUSTOMER_ID,
          salesChannelId: channelId,
          items: [{ productId, quantity: 1 }],
          ...methodsAndAddresses,
        },
      }),
    );

  const byKey = async (acceptLanguage?: string): Promise<string> =>
    placed(
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/external/orders',
        headers: {
          authorization: `Bearer ${token}`,
          'idempotency-key': randomUUID(),
          ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}),
        },
        payload: { lines: [{ sku, quantity: 1 }], ...methodsAndAddresses },
      }),
    );

  /** The order's stored language and names, and every e-mail about it, are in `language` alone. */
  async function expectAllIn(language: Language, orderId: string): Promise<void> {
    const em = h.em().fork();
    const order = await em.findOneOrFail(Order, { id: orderId }, { filters: false });
    const line = await em.findOneOrFail(OrderItem, { orderId }, { filters: false });
    expect(order.language).toBe(language);
    expect(order.deliveryMethodSnapshot.name).toBe(WORDS[language].delivery);
    expect(order.paymentMethodSnapshot.name).toBe(WORDS[language].payment);
    expect(line.productSnapshot.name).toBe(names[language]);

    const confirmations = (): EmailMailerSendInput[] => mailer.sent.filter((m) => m.meta?.['kind'] === 'order_confirmation');
    await expect.poll(() => confirmations().length, { timeout: 5000 }).toBeGreaterThan(0);
    for (const mail of confirmations()) {
      expect(mail.subject).toContain(WORDS[language].subject);
      for (const word of [WORDS[language].delivery, WORDS[language].payment, names[language]]) {
        expect(mail.text).toContain(word);
      }
      const wrong = WORDS[other(language)];
      for (const word of [wrong.delivery, wrong.payment, names[other(language)]]) expect(mail.text).not.toContain(word);
    }
  }

  it('a line keeps the product’s name in every language of the channel, as it stood (issue #2556)', async () => {
    const unit = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${productId}/packaging-units`,
      cookies: ADMIN,
      payload: { name: 'Pack', baseQuantity: 2, isDefault: false },
    });
    expect(unit.statusCode, unit.body).toBe(201);
    const unitId = (unit.json() as { data: { id: string } }).data.id;
    await seedScopedValues(h.em(), productId, [
      { field: `packagingUnit:${unitId}:name`, scope: { level: 'channel_language', channelId, languageCode: 'pl-PL' }, value: 'Opakowanie' },
    ]);
    const orderId = await checkout('en-US', unitId);
    await h.em().nativeUpdate(Product, { id: productId }, { name: `Renamed ${run}` });
    const read = h.container.resolve<OrderReadPort>('orderReadPort');
    const [line] = await enterSystemScope('test: read the order line', () => read.listItems(orderId));
    expect(line).toMatchObject({
      productSnapshot: { name: `${names['en-US']} (Pack)` },
      productNames: names,
      packagingUnitSnapshot: { name: 'Pack', names: { 'pl-PL': 'Opakowanie', 'en-US': 'Pack' }, baseQuantity: 2 },
    });
    const order = await enterSystemScope('test: read the order', () => read.findById(orderId));
    expect(order!.paymentMethodSnapshot).toMatchObject({
      name: WORDS['en-US'].payment,
      names: { 'pl-PL': WORDS['pl-PL'].payment, 'en-US': WORDS['en-US'].payment },
    });
    await h.em().nativeUpdate(Product, { id: productId }, { name: names['en-US'] });

    await sql('update "order_items" set "product_names" = null where "order_id" = ?', [orderId]);
    const [older] = await enterSystemScope('test: read the order line', () => read.listItems(orderId));
    expect(older!.productNames).toBeNull();
  });

  it.each([
    ['an English account on Polish pages', 'en-US', 'pl-PL'],
    ['a Polish account on English pages', 'pl-PL', 'en-US'],
  ] as const)('%s: the language of the pages', async (_case, accountLanguage, pages) => {
    await account(accountLanguage);
    await expectAllIn(pages, await checkout(pages));
  });

  it.each([
    ['its buyer’s account language', 'en-US', 'en-US'],
    ['the channel’s default when the account records none', null, 'pl-PL'],
    ['the channel’s default when the channel does not offer the account’s', 'de-DE', 'pl-PL'],
  ] as const)('an operator’s order: %s', async (_case, accountLanguage, expected) => {
    await account(accountLanguage);
    await expectAllIn(expected, await byOperator());
  });

  it.each([
    ['the language the request names', 'pl-PL', 'en-US', 'en-US'],
    ['the account’s when it names none', 'en-US', undefined, 'en-US'],
    ['the account’s for a wildcard', 'en-US', '*', 'en-US'],
    ['the channel’s default when neither is offered', 'de-DE', 'fr-FR', 'pl-PL'],
  ] as const)('an API order: %s', async (_case, accountLanguage, acceptLanguage, expected) => {
    await account(accountLanguage);
    await expectAllIn(expected, await byKey(acceptLanguage));
  });

  it('an order that records no language is written about in the account’s, while the channel offers it', async () => {
    await account('en-US');
    const orderId = await checkout('pl-PL');
    const languageOf = async (): Promise<string> => {
      const order = await enterSystemScope('test: read the order', () =>
        h.container.resolve<OrderReadPort>('orderReadPort').findById(orderId),
      );
      return enterSystemScope('test: the language of its messages', () =>
        h.container.resolve<OrderEmailLanguagePort>('orderEmailLanguagePort').languageOf(order!),
      );
    };
    expect(await languageOf()).toBe('pl-PL');

    await sql('update "orders" set "language" = null where "id" = ?', [orderId]);
    expect(await languageOf()).toBe('en-US');
    await sql(`update "sales_channels" set "languages" = '["pl-PL"]'::jsonb where "id" = ?`, [channelId]);
    expect(await languageOf()).toBe('pl-PL');
    await sql(`update "sales_channels" set "languages" = '["pl-PL","en-US"]'::jsonb where "id" = ?`, [channelId]);
  });
});
