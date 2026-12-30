import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CartWritePort,
  type CatalogProductReadPort,
  type OrderCommandPort,
  type QuickOrderOneClickEligibility,
} from '@endora-commerce/contracts';
import {
  buyerChannelIds,
  createMinimumPackagingUnit,
  createMinimumProduct,
  minimumFixtureRun,
  setProductMinimum,
  type MinimumProductFixture,
} from '../../helpers/order-minimum-fixture.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  TEST_SUSPENDED_CUSTOMER_ID,
  TEST_SUSPENDED_ORGANIZATION_ID,
  seedSuspendedOrganization,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { Address, Product } from '../../helpers/package-entities.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Order, OrderItem } from '../../helpers/package-entities.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { DECLARED_ERROR_TRANSLATION_TARGETS } from '../../helpers/error-code-targets.js';

/**
 * Issue #64 — one-click buy places an order, and refuses a suspended
 * Organization.
 *
 * The existing `one-click.test.ts` covers eligibility only, so no test in the
 * tree had ever *placed* an order this way. That is the gap issue #99 fell
 * through: `OneClickService` carried `salesChannelId: string = 'default'`, a
 * constructor argument no root passed, so every deployment read the setting
 * against a channel code, tripped the settings seam guard and reported
 * `setting_disabled` — one-click buy was off everywhere, and the eligibility
 * cases passed throughout because both expected "not enabled".
 *
 * So the enabled path is asserted here explicitly rather than assumed: the
 * setting is written **for the channel the request resolves to**, by code,
 * through the admin write seam, and eligibility is checked before the
 * placement. A test that only asserted "422" or only asserted "201" would sit
 * on the same blind spot from the other side.
 *
 * The second half is the guard feature 072 T141 recorded as uncovered.
 * `POST /api/v1/orders` refuses a suspended Organization at its route gate with
 * `FORBIDDEN` + `organization_cannot_transact`; one-click buy has **no route
 * gate**, so the only thing between a blocked Organization and an order placed
 * here is `OrderService.placeOrder`'s own service-seam check — which answers
 * with the other code, `ORGANIZATION_SUSPENDED`. Both are production behaviour;
 * which one a caller sees is decided by whether it passed a route gate.
 */

const ONE_CLICK_ENABLED = 'quick_order.one_click_buy_enabled';
const COOKIE = { b2b_session: 'stub-customer-session' };
const SUSPENDED_COOKIE = { b2b_session: 'stub-customer-session-suspended' };
const SUSPENDED_DELIVERY_ADDRESS_ID = '00000000-0000-4000-8000-0000000000db';
const SUSPENDED_BILLING_ADDRESS_ID = '00000000-0000-4000-8000-0000000000dc';

describe('POST /api/v1/quick-order/one-click — placement', () => {
  let h: BackendServerHandle;
  let defaultChannelCode: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await seedSuspendedOrganization(em);

    // The blocked Organization needs addresses of its own, or the resolver
    // drops them as ineligible and the request never reaches the guard.
    em.create(Address, {
      id: SUSPENDED_DELIVERY_ADDRESS_ID,
      organizationId: TEST_SUSPENDED_ORGANIZATION_ID,
      kind: 'delivery',
      recipientName: 'Suspended Customer',
      street: 'ul. Wstrzymanych 1',
      city: 'Warszawa',
      postalCode: '00-700',
      country: 'PL',
      isDefault: true,
    });
    em.create(Address, {
      id: SUSPENDED_BILLING_ADDRESS_ID,
      organizationId: TEST_SUSPENDED_ORGANIZATION_ID,
      kind: 'billing',
      recipientName: 'Suspended Customer',
      street: 'ul. Wstrzymanych 1',
      city: 'Warszawa',
      postalCode: '00-700',
      country: 'PL',
      isDefault: true,
    });
    await em.flush();

    // The one channel a header-less storefront request resolves to (D-47).
    defaultChannelCode = (await em.findOneOrFail(SalesChannel, { systemDefault: true })).code;
    await setOneClickEnabledForDefaultChannel(true);

    await putPreferences(COOKIE, TEST_CUSTOMER_ID, {
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      shippingAddressId: SEED_ADDRESS_DELIVERY_ID,
    });
    await putPreferences(SUSPENDED_COOKIE, TEST_SUSPENDED_CUSTOMER_ID, {
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      billingAddressId: SUSPENDED_BILLING_ADDRESS_ID,
      shippingAddressId: SUSPENDED_DELIVERY_ADDRESS_ID,
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * The operator's own write path — a per-channel override on the channel the
   * request resolves to, not a hand-poked `global_value`. It is the read this
   * placement makes that has to be exercised, and reading a value the harness
   * wrote through a different door proves nothing about it.
   */
  async function setOneClickEnabledForDefaultChannel(value: boolean): Promise<void> {
    await h.settings.adminService.setValueForSubset(
      ONE_CLICK_ENABLED,
      [defaultChannelCode],
      value,
      null,
      { actorAdminUserId: null },
    );
    await h.settings.cache.invalidate(ONE_CLICK_ENABLED);
  }

  async function putPreferences(
    cookies: Record<string, string>,
    customerAccountId: string,
    defaults: {
      paymentMethodId: string;
      deliveryMethodId: string;
      billingAddressId: string;
      shippingAddressId: string;
    },
  ): Promise<void> {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/quick-order/preferences',
      cookies,
      payload: {
        scope: 'customer',
        scopeId: customerAccountId,
        defaultPaymentMethodId: defaults.paymentMethodId,
        defaultDeliveryMethodId: defaults.deliveryMethodId,
        defaultBillingAddressId: defaults.billingAddressId,
        defaultShippingAddressId: defaults.shippingAddressId,
      },
    });
    expect(res.statusCode).toBe(200);
  }

  it('reports the buyer eligible once the channel value and the four defaults are set', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/quick-order/one-click/eligibility',
      cookies: COOKIE,
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: { enabled: boolean; reason: string | null } }).data;
    // Stated as the pair, because `setting_disabled` is what issue #99 shipped
    // to every deployment and it is indistinguishable from an operator switch.
    expect(data).toEqual({ enabled: true, reason: null });
  });

  it('checks a saved surcharge against the channel without purchase context and preserves the preference', async () => {
    const sql = (statement: string, params: unknown[] = []) => h.em().getConnection().execute(statement, params);
    const [original] = await sql('select additional_price, currency from payment_methods where id = ?', [SEED_PAYMENT_METHOD_ID]);
    if (original === undefined) throw new Error('Seed payment method was not found');
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    expect(channel.defaultCurrency).toBe('PLN');
    const eligibility = async (product = true) => {
      const res = await h.app.inject({ method: 'GET', cookies: COOKIE,
        url: `/api/v1/quick-order/one-click/eligibility${product ? `?productId=${SEED_PRODUCT_101_ID}` : ''}` });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().data;
    };
    const configure = (amount: string, currency: string | null) => sql(
      'update payment_methods set additional_price = ?, currency = ? where id = ?', [amount, currency, SEED_PAYMENT_METHOD_ID]);
    const storedPreference = () => sql("select * from quick_order_default_preferences where scope = 'customer' and scope_id = ?", [TEST_CUSTOMER_ID]);
    try {
      const before = await storedPreference();
      expect(before).toMatchObject([{ default_payment_method_id: SEED_PAYMENT_METHOD_ID }]);
      await configure('10.00', 'PLN');
      expect.soft(await eligibility()).toEqual({ enabled: true, reason: null });
      expect.soft(await eligibility(false)).toEqual({ enabled: true, reason: null });
      expect(await storedPreference()).toEqual(before);

      await configure('10.00', 'EUR');
      expect(await eligibility()).toEqual({ enabled: false, reason: 'missing_defaults' });
      expect(await eligibility(false)).toEqual({ enabled: false, reason: 'missing_defaults' });

      await configure('0.00', null);
      expect(await eligibility()).toEqual({ enabled: true, reason: null });
      expect(await storedPreference()).toEqual(before);
    } finally {
      await configure(original.additional_price, original.currency);
    }
  });

  it('places a real order from the buyer defaults', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/one-click',
      cookies: COOKIE,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 2 },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      data: { order: { id: string; businessId: string; total: number; currency: string } };
    };
    expect(body.data.order.total).toBeGreaterThan(0);

    // The order exists, belongs to the buyer, and carries the line the request
    // named — a 201 alone would not distinguish a placement from an echo.
    const em = h.em();
    const order = await em.findOneOrFail(Order, { id: body.data.order.id });
    expect(order.placedByCustomerAccountId).toBe(TEST_CUSTOMER_ID);
    expect(order.salesChannelId).toBe(
      (await em.findOneOrFail(SalesChannel, { systemDefault: true })).id,
    );
    const items = await em.find(OrderItem, { orderId: order.id });
    expect(items.map((i) => [i.productId, i.quantity])).toEqual([[SEED_PRODUCT_101_ID, 2]]);
  });

  /** Issue #3892 — the total beside the button is the one the order is placed at. */
  describe('the total shown before the order', () => {
    const rows = async (table: string) =>
      Number((await h.em().getConnection().execute(`select count(*)::int as n from ${table}`))[0]!.n);
    const written = async () => ({
      carts: await rows('carts'),
      items: await rows('cart_items'),
      orders: await rows('orders'),
      audit: await rows('audit_log_entries'),
    });
    const ask = async (query: string) => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/quick-order/one-click/eligibility?productId=${SEED_PRODUCT_101_ID}${query}`,
        cookies: COOKIE,
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: QuickOrderOneClickEligibility }).data;
    };
    const place = (payload: Record<string, unknown>) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/one-click',
        cookies: COOKIE,
        payload: { productId: SEED_PRODUCT_101_ID, ...payload },
      });

    beforeAll(async () => {
      const sql = h.em().getConnection();
      await sql.execute("update delivery_methods set cost = '15.50' where id = ?", [SEED_DELIVERY_METHOD_ID]);
      await sql.execute("update payment_methods set additional_price = '2.25', currency = 'PLN' where id = ?", [SEED_PAYMENT_METHOD_ID]);
    });
    afterAll(async () => {
      const sql = h.em().getConnection();
      await sql.execute("update delivery_methods set cost = '0.00' where id = ?", [SEED_DELIVERY_METHOD_ID]);
      await sql.execute("update payment_methods set additional_price = '0.00', currency = null where id = ?", [SEED_PAYMENT_METHOD_ID]);
    });

    it.each([1, 3])('is what an order of %i pieces is placed at, and writes nothing', async (quantity) => {
      const before = await written();
      const { total, ...offered } = await ask(`&quantity=${quantity}`);
      expect(offered).toEqual({ enabled: true, reason: null });
      expect(await written()).toEqual(before);

      const res = await place({
        quantity,
        expectedTotal: { amount: total!.total.toFixed(2), currency: total!.currency },
      });
      expect(res.statusCode, res.body).toBe(201);
      const { order } = (res.json() as { data: { order: { id: string; currency: string } } }).data;
      const stored = await h.em().findOneOrFail(Order, { id: order.id });
      expect(total!.total.toFixed(2)).toBe(Number(stored.total).toFixed(2));
      expect((total!.goods - total!.discount + total!.delivery + total!.paymentSurcharge).toFixed(2)).toBe(
        total!.total.toFixed(2),
      );
      expect(total).toMatchObject({ delivery: 15.5, paymentSurcharge: 2.25, currency: order.currency });
    });

    it('refuses an order that costs more than was shown, naming the new total, and leaves nothing behind', async () => {
      const { total } = await ask('&quantity=2');
      const before = await written();
      const res = await place({
        quantity: 2,
        expectedTotal: { amount: (total!.total - 0.01).toFixed(2), currency: total!.currency },
      });
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: unknown }).error).toMatchObject({
        code: ERROR_CODES.ORDER_TOTAL_INCREASED,
        details: { total: total!.total.toFixed(2), currency: total!.currency },
      });
      const after = await written();
      expect([after.carts, after.items, after.orders]).toEqual([before.carts, before.items, before.orders]);
    });

    it('says why there is no total, and still offers the button', async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: '/api/v1/quick-order/one-click/eligibility?productId=00000000-0000-4000-8000-00000000dead&quantity=1',
        cookies: COOKIE,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).toEqual({
        enabled: true,
        reason: null,
        total: null,
        totalRefusal: ERROR_CODES.PRODUCT_NOT_FOUND,
      });
    });
  });

  /**
   * One-click buy already handed `placeOrder` the request's resolved channel
   * (issue #99's repair), which is the rule `POST /api/v1/orders` adopted
   * later. Held here on a **second** channel, because the case above cannot
   * tell "the resolved channel" from "the system default" — they are the same
   * row there.
   */
  it('records the channel the request resolved, not the system default', async () => {
    const admin = { b2b_session: 'stub-admin-session' };
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/sales-channels',
      cookies: admin,
      payload: {
        code: 'one-click-channel-b',
        name: { 'en-US': 'One-click channel B' },
        languages: ['en-US'],
        defaultLanguage: 'en-US',
        currencies: ['PLN'],
        defaultCurrency: 'PLN',
        active: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const channelBId = (created.json() as { id: string }).id;
    // Feature 154 — the buyer shops on channel B as well.
    await addOrganizationChannels(h, TEST_ORGANIZATION_ID, ['one-click-channel-b']);

    // The basket's assortment gate narrows to the request's channel, so the
    // product has to be published there before it can be bought there.
    const published = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/sales-channels/one-click-channel-b/product/${SEED_PRODUCT_101_ID}`,
      cookies: admin,
      payload: {},
    });
    expect([200, 201]).toContain(published.statusCode);

    await h.settings.adminService.setValueForSubset(
      ONE_CLICK_ENABLED,
      [defaultChannelCode, 'one-click-channel-b'],
      true,
      null,
      { actorAdminUserId: null },
    );
    await h.settings.cache.invalidate(ONE_CLICK_ENABLED);

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/one-click',
      cookies: COOKIE,
      headers: { 'x-sales-channel': 'one-click-channel-b' },
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    });
    expect(res.statusCode).toBe(201);
    const orderId = (res.json() as { data: { order: { id: string } } }).data.order.id;
    const order = await h.em().findOneOrFail(Order, { id: orderId });
    expect(order.salesChannelId).toBe(channelBId);
  });

  it('refuses a blocked Organization at the service-seam guard', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/one-click',
      cookies: SUSPENDED_COOKIE,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    });
    expect(res.statusCode).toBe(423);
    expect((res.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.ORGANIZATION_SUSPENDED,
    );

    // Nothing was placed for the blocked Organization.
    const orders = await h.em().find(Order, { organizationId: TEST_SUSPENDED_ORGANIZATION_ID });
    expect(orders).toEqual([]);
  });

  /**
   * Issue #641 (#86) — the refusal has a code of its own, `ONE_CLICK_UNAVAILABLE`,
   * instead of `422 VALIDATION_FAILED` with the English "One-click buy is not
   * available." in every language. Its `details.code` is the eligibility
   * `reason`, so each reason reads as its own sentence, and `reason` stays
   * beside it for a client that branched on it. The sentences are written out
   * here rather than read from the bundle — a test that loads the file it
   * checks asserts only that JSON parses. A buyer is answered in the language
   * of `Accept-Language`.
   */
  const ONE_CLICK_UNAVAILABLE = {
    setting_disabled: {
      en: 'One-click buy is switched off in this store. Add the product to the cart and place the order from there.',
      pl: 'Zakup jednym kliknięciem jest wyłączony w tym sklepie. Dodaj produkt do koszyka i złóż zamówienie z koszyka.',
    },
    missing_defaults: {
      en: 'One-click buy needs a default delivery address, billing address, delivery method and payment method that this store offers. Set them in your account, or add the product to the cart and place the order from there.',
      pl: 'Zakup jednym kliknięciem wymaga domyślnego adresu dostawy, adresu rozliczeniowego, metody dostawy i metody płatności, które oferuje ten sklep. Ustaw je na swoim koncie albo dodaj produkt do koszyka i złóż zamówienie z koszyka.',
    },
  } as const;

  function oneClick(language: string) {
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/one-click',
      cookies: COOKIE,
      headers: { 'accept-language': language },
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    });
  }

  function expectUnavailable(
    res: { statusCode: number; body: string; json: () => unknown },
    reason: keyof typeof ONE_CLICK_UNAVAILABLE,
    language: 'en' | 'pl',
  ): void {
    expect(res.statusCode, res.body).toBe(422);
    const { error } = res.json() as {
      error: { code: string; message: string; details?: Record<string, unknown> };
    };
    expect(error.code).toBe(ERROR_CODES.ONE_CLICK_UNAVAILABLE);
    expect(error.details).toEqual({ code: reason, reason });
    expect(error.message).toBe(ONE_CLICK_UNAVAILABLE[reason][language]);
    if (language === 'pl') expect(error.message).not.toBe(ONE_CLICK_UNAVAILABLE[reason].en);
  }

  it.each(['en', 'pl'] as const)(
    'stops placing once the operator switches the channel value back off (%s)',
    async (language) => {
      await setOneClickEnabledForDefaultChannel(false);
      try {
        expectUnavailable(await oneClick(language), 'setting_disabled', language);
      } finally {
        await setOneClickEnabledForDefaultChannel(true);
      }
    },
  );

  it.each(['en', 'pl'] as const)(
    'refuses a buyer whose defaults are incomplete (%s)',
    async (language) => {
      const res = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/quick-order/preferences',
        cookies: COOKIE,
        payload: { scope: 'customer', scopeId: TEST_CUSTOMER_ID, defaultPaymentMethodId: null },
      });
      expect(res.statusCode, res.body).toBe(200);
      try {
        expectUnavailable(await oneClick(language), 'missing_defaults', language);
      } finally {
        await putPreferences(COOKIE, TEST_CUSTOMER_ID, {
          paymentMethodId: SEED_PAYMENT_METHOD_ID,
          deliveryMethodId: SEED_DELIVERY_METHOD_ID,
          billingAddressId: SEED_ADDRESS_BILLING_ID,
          shippingAddressId: SEED_ADDRESS_DELIVERY_ID,
        });
      }
    },
  );

  it('routes the code to quick_order, the module that raises it', () => {
    expect(DECLARED_ERROR_TRANSLATION_TARGETS.ONE_CLICK_UNAVAILABLE?.moduleId).toBe('quick_order');
  });

  /**
   * Feature 155, Phase 9 (T067) — US4 #2: one-click without a quantity orders
   * the product's minimum; an explicit quantity below it is refused by the add
   * path; and with the add path replaced by a double that admits the line
   * unchecked, placement still refuses it [F3].
   *
   * The seeded product 101 carries the minimum only inside the case that needs
   * a real placement (it has stock), and gets its previous value back.
   */
  describe('155 — order minimums', () => {
    const RUN = minimumFixtureRun();
    let A: MinimumProductFixture;
    /** Kept in the basket across a refused one-click. */
    let K: MinimumProductFixture;
    /** Visible and sold, but with no price: refused at the write step (`CART_PRODUCT_UNPRICED`). */
    let U: MinimumProductFixture;
    const CTX = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
    /** The system default's: the route resolves it for a request naming no channel. */
    let channelId: string;
    /** The buyer's basket of that channel (`specs/154-sales-channel-access/`). */
    const basketCtx = () => ({ ...CTX, salesChannelId: channelId });

    const cradle = () =>
      h.container.cradle as unknown as {
        orderCommandPort: OrderCommandPort;
        cartWritePort: CartWritePort;
        catalogProductReadPort: CatalogProductReadPort;
        quickOrderOneClickService: object;
      };

    const orderCount = async () => {
      const em = h.em();
      em.clear();
      return em.count(Order, { placedByCustomerAccountId: TEST_CUSTOMER_ID }, { filters: false });
    };

    beforeAll(async () => {
      const em = h.em();
      channelId = await systemDefaultSalesChannelId(em);
      A = await createMinimumProduct(em, {
        sku: `QOC-A-${RUN}`,
        nameEn: `Anchor ${RUN}`,
        namePl: `Kotwa ${RUN}`,
        minOrderQuantity: 10,
        channelIds: await buyerChannelIds(em),
      });
      K = await createMinimumProduct(em, {
        sku: `QOC-K-${RUN}`,
        nameEn: `Keep ${RUN}`,
        namePl: `Zachowaj ${RUN}`,
        channelIds: await buyerChannelIds(em),
      });
      U = await createMinimumProduct(em, {
        sku: `QOC-U-${RUN}`,
        nameEn: `Unpriced ${RUN}`,
        namePl: `Bez ceny ${RUN}`,
        channelIds: await buyerChannelIds(em),
      });
      await em.nativeUpdate(Product, { id: { $in: [K.id, U.id] } }, { manageStock: false });
      await em.nativeUpdate(Product, { id: U.id }, { attributeValues: {} });
      // Feature 160 — unpriced means no base-book row (the fixture writes one).
      await em.getConnection().execute(`delete from "price_list_matrix_entries" where "product_id" = ?`, [U.id]);
      await setOneClickEnabledForDefaultChannel(true);
    }, 60_000);

    /** The customer's basket: every line of every cart of theirs that is still active. */
    const basket = async () => {
      const rows = await h
        .em()
        .getConnection()
        .execute<Array<{ product_id: string; quantity: number }>>(
          `select ci.product_id, ci.quantity from cart_items ci join carts c on c.id = ci.cart_id
            where c.customer_account_id = ? and c.status = 'active'`,
          [TEST_CUSTOMER_ID],
        );
      return rows.map((r) => `${r.product_id}:${r.quantity}`).sort();
    };

    const seedBasket = async () => {
      await cradle().cartWritePort.replaceItemsForCustomer(basketCtx(), [
        { productId: K.id, quantity: 3, unitPrice: '10.00', currency: 'PLN' },
      ]);
      const before = await basket();
      expect(before).toEqual([`${K.id}:3`]);
      return before;
    };

    /**
     * Round C (item 1) — one-click used to clear the basket and then add the
     * line, so a line the add path refused left the buyer an empty basket. The
     * line now goes through `addItems` with `workingBasket` (issue #169), which
     * never touches the basket at all.
     */
    it('one-click below the minimum is refused 422 and the basket is still K × 3', async () => {
      const before = await seedBasket();
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/one-click',
        cookies: COOKIE,
        payload: { productId: A.id, quantity: 5 },
      });
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.PRODUCT_BELOW_MINIMUM_QUANTITY,
      );
      expect(await basket()).toEqual(before);
    });

    it('one-click on an unpriced product is refused and the basket is still K × 3', async () => {
      const before = await seedBasket();
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/one-click',
        cookies: COOKIE,
        payload: { productId: U.id, quantity: 1 },
      });
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.CART_PRODUCT_UNPRICED);
      expect(await basket()).toEqual(before);
    });

    it('US4 #2 — one-click without a quantity orders the minimum (10), not 1', async () => {
      const em = h.em();
      const previous = (await em.findOneOrFail(Product, { id: SEED_PRODUCT_101_ID }, { filters: false })).minOrderQuantity ?? null;
      await setProductMinimum(em, SEED_PRODUCT_101_ID, 10);
      try {
        const res = await h.app.inject({
          method: 'POST',
          url: '/api/v1/quick-order/one-click',
          cookies: COOKIE,
          payload: { productId: SEED_PRODUCT_101_ID },
        });
        expect(res.statusCode, res.body).toBe(201);
        const orderId = (res.json() as { data: { order: { id: string } } }).data.order.id;
        const lookup = h.em();
        lookup.clear();
        const items = await lookup.find(OrderItem, { orderId });
        expect(items.map((i) => [i.productId, i.quantity])).toEqual([[SEED_PRODUCT_101_ID, 10]]);
      } finally {
        await setProductMinimum(h.em(), SEED_PRODUCT_101_ID, previous);
      }
    });

    it('orders packaging units, and refuses fewer than the unit allows (issue #3810)', async () => {
      const unit = await createMinimumPackagingUnit(h.em(), { productId: K.id, name: 'Carton', baseQuantity: 4, minOrderUnits: 2 });
      const post = (quantity: number) =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/quick-order/one-click',
          cookies: COOKIE,
          payload: { productId: K.id, packagingUnitId: unit, quantity },
        });
      const before = await orderCount();
      const refused = await post(1);
      expect(refused.statusCode, refused.body).toBe(422);
      expect((refused.json() as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY,
      );
      expect(await orderCount()).toBe(before);

      const res = await post(3);
      expect(res.statusCode, res.body).toBe(201);
      const orderId = (res.json() as { data: { order: { id: string } } }).data.order.id;
      const items = await h.em().find(OrderItem, { orderId });
      expect(items.map((i) => [i.productId, i.quantity])).toEqual([[K.id, 12]]);
    });

    it('US4 #2 — one-click with an explicit 5 is refused by the add path', async () => {
      const before = await orderCount();
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/one-click',
        cookies: COOKIE,
        payload: { productId: A.id, quantity: 5 },
      });
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.PRODUCT_BELOW_MINIMUM_QUANTITY,
      );
      expect(await orderCount()).toBe(before);
    });

    it('the placement backstop — with addItems replaced by a double that admits A × 5, placement still refuses [F3]', async () => {
      const OneClickService = cradle().quickOrderOneClickService.constructor as new (
        ...args: unknown[]
      ) => { place(ctx: unknown, input: unknown, salesChannelId: string): Promise<unknown> };
      const realCart = cradle().cartWritePort;
      const uncheckedCart = {
        addItems: async (_actor: unknown, lines: Array<{ productId: string; quantity: number }>) => {
          const seeded = await realCart.replaceItemsForCustomer(
            basketCtx(),
            lines.map((line) => ({ productId: line.productId, quantity: line.quantity, unitPrice: '10.00', currency: 'PLN' })),
          );
          // Issue #169 — one-click places from the working basket `addItems`
          // hands back: the double hands back an unchecked one.
          await h.em().getConnection().execute(`update carts set status = 'working' where id = ?`, [seeded.cart.id]);
          return { ...seeded, cart: { ...seeded.cart, status: 'working' }, outcomes: [] };
        },
      };
      const preferences = {
        resolveForCustomer: async () => ({
          shippingAddressId: SEED_ADDRESS_DELIVERY_ID,
          billingAddressId: SEED_ADDRESS_BILLING_ID,
          deliveryMethodId: SEED_DELIVERY_METHOD_ID,
          paymentMethodId: SEED_PAYMENT_METHOD_ID,
        }),
      };
      const oneClick = new OneClickService(
        preferences,
        uncheckedCart,
        cradle().orderCommandPort,
        async () => true,
        cradle().catalogProductReadPort,
        // `specs/170-organization-roles/` (FR-050) — the buyer's role is judged too.
        (h.container.cradle as unknown as { organizationPermissionPort: unknown }).organizationPermissionPort,
      );
      const before = await orderCount();
      await expect(oneClick.place(CTX, { productId: A.id, quantity: 5 }, channelId)).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.PRODUCT_BELOW_MINIMUM_QUANTITY,
      });
      expect(await orderCount()).toBe(before);
    });
  });
});
