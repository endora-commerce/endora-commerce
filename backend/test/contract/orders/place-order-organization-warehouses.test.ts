import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WAREHOUSE_ID, ERROR_CODES, type InventoryStockReadPort } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  Cart,
  OrderItem,
  Organization,
  Product,
  StockAllocation,
  StockLevel,
  Warehouse,
  WarehouseChannelAssignment,
} from '../../helpers/package-entities.js';

/**
 * Issue #3840 — the warehouses assigned to an Organization bind its orders, and not only the stock
 * figure of the product page: an order takes its stock from the channel's warehouses narrowed to
 * the assigned ones, whoever places it.
 *
 * The channel sells from the default warehouse and from *assigned*; *elsewhere* belongs to no
 * channel. The basket of the storefront cases holds two pieces.
 */
const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const SKU = 'EXAMPLE-SIMPLE-001';
const NEGATIVE_STOCK = 'inventory.allow_negative_stock';
const ONE_CLICK = 'quick_order.one_click_buy_enabled';

describe('an order takes its stock from the warehouses assigned to its Organization (#3840)', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  let assigned: string;
  let elsewhere: string;
  let apiKey: string;

  const setting = async (key: string, value: boolean): Promise<void> => {
    await h.settings.adminService.setValueForSubset(key, [channel.code], value, null, { actorAdminUserId: null });
    await h.settings.cache.invalidate(key);
  };

  const assign = async (warehouseIds: string[]): Promise<void> => {
    const em = h.em().fork();
    const organization = await em.findOneOrFail(Organization, { id: TEST_ORGANIZATION_ID });
    await h.organizations.restrictionService.replaceAllowLists(TEST_ORGANIZATION_ID, {
      expectedVersion: organization.version,
      paymentMethodIds: [],
      deliveryMethodIds: [],
      warehouseIds,
    });
  };

  /** The pieces of the product in each warehouse; nothing reserved. */
  const stock = async (onHand: Record<string, number>): Promise<void> => {
    const em = h.em().fork();
    await em.nativeDelete(StockLevel, { productId: SEED_PRODUCT_101_ID });
    for (const [warehouseId, pieces] of Object.entries(onHand)) {
      em.create(StockLevel, { productId: SEED_PRODUCT_101_ID, warehouseId, onHand: pieces, reserved: 0 });
    }
    await em.flush();
  };

  const product = async (change: Record<string, unknown>): Promise<void> => {
    await h.em().fork().nativeUpdate(Product, { id: SEED_PRODUCT_101_ID }, change);
  };

  const body = {
    deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
    billingAddressId: SEED_ADDRESS_BILLING_ID,
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
  };
  const checkout = () => h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: BUYER, payload: body });
  const ways = {
    'the checkout': checkout,
    'an administrator': () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/orders',
        cookies: ADMIN,
        payload: {
          ...body,
          customerAccountId: TEST_CUSTOMER_ID,
          salesChannelId: channel.id,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }],
        },
      }),
    'the external API': () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/external/orders',
        headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': randomUUID() },
        payload: { ...body, lines: [{ sku: SKU, quantity: 2 }] },
      }),
    'one-click': () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/quick-order/one-click',
        cookies: BUYER,
        payload: { productId: SEED_PRODUCT_101_ID, quantity: 2 },
      }),
  };

  type Answer = Awaited<ReturnType<typeof checkout>>;

  /** Where the pieces of the one order placed were reserved, by warehouse. */
  const reservedBy = async (res: Answer): Promise<Record<string, number>> => {
    expect(res.statusCode, res.body).toBe(201);
    const em = h.em().fork();
    const [item] = await em.find(OrderItem, {}, { orderBy: { createdAt: 'desc' }, limit: 1, filters: false });
    const rows = await em.find(StockAllocation, { orderItemId: item!.id });
    return Object.fromEntries(rows.map((row) => [row.warehouseId, row.quantity]));
  };

  const refusal = (res: Answer) => {
    expect(res.statusCode, res.body).toBe(409);
    return (res.json() as { error: { code: string; message: string; details: Record<string, unknown> } }).error;
  };

  const shownOnPage = async (): Promise<number | null> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/inventory/stock/${SEED_PRODUCT_101_ID}`,
      cookies: BUYER,
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { exactOnHand: number | null } }).data.exactOnHand;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channel = await em.findOneOrFail(SalesChannel, { systemDefault: true });
    const near = em.create(Warehouse, { name: 'Assigned', code: 'assigned', active: true });
    const far = em.create(Warehouse, { name: 'Elsewhere', code: 'elsewhere', active: true });
    await em.persist([near, far]).flush();
    [assigned, elsewhere] = [near.id, far.id];
    em.create(WarehouseChannelAssignment, {
      warehouseId: assigned,
      salesChannelId: channel.id,
      isDefault: false,
      sortOrder: 50,
    });
    await em.flush();

    await setting(ONE_CLICK, true);
    await h.settings.adminService.setValueForSubset('inventory.display_mode', [channel.code], 'exact', null, {
      actorAdminUserId: null,
    });
    await h.settings.cache.invalidate('inventory.display_mode');
    const preferences = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/quick-order/preferences',
      cookies: BUYER,
      payload: {
        scope: 'customer',
        scopeId: TEST_CUSTOMER_ID,
        defaultPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        defaultDeliveryMethodId: SEED_DELIVERY_METHOD_ID,
        defaultBillingAddressId: SEED_ADDRESS_BILLING_ID,
        defaultShippingAddressId: SEED_ADDRESS_DELIVERY_ID,
      },
    });
    expect(preferences.statusCode, preferences.body).toBe(200);
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: 'Assigned warehouses',
        scopes: ['orders:read', 'orders:write'],
        binding: {
          organizationId: TEST_ORGANIZATION_ID,
          salesChannelId: channel.id,
          customerAccountId: TEST_CUSTOMER_ID,
        },
      },
    });
    expect(key.statusCode, key.body).toBe(201);
    apiKey = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
  });

  beforeEach(async () => {
    const em = h.em().fork();
    await em.nativeDelete(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' });
    await seedCartForStubCustomer(em);
    await product({ backorderEnabled: false, manageStock: true, fulfilmentStrategy: null, fulfilmentStrategyWarehouseOrder: null });
    await setting(NEGATIVE_STOCK, false);
    await assign([assigned]);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it.each(Object.entries(ways))('refuses %s what only another warehouse of the channel has', async (_name, place) => {
    await stock({ [DEFAULT_WAREHOUSE_ID]: 100, [assigned]: 1 });
    const error = refusal(await place());
    expect(error.code).toBe(ERROR_CODES.STOCK_UNAVAILABLE);
    // The product is named; how many pieces are left is not.
    expect(error.details).toMatchObject({ productId: SEED_PRODUCT_101_ID, sku: SKU, requestedQuantity: 2 });
    expect(await shownOnPage()).toBe(1);
  });

  it.each(Object.entries(ways))('reserves for %s in the assigned warehouse, not in the default one', async (_name, place) => {
    await stock({ [DEFAULT_WAREHOUSE_ID]: 100, [assigned]: 5 });
    expect(await reservedBy(await place())).toEqual({ [assigned]: 2 });
  });

  it('leaves an Organization with no warehouse assigned the warehouses of the channel', async () => {
    await assign([]);
    await stock({ [DEFAULT_WAREHOUSE_ID]: 100, [assigned]: 5 });
    expect(await shownOnPage()).toBe(105);
    expect(await reservedBy(await checkout())).toEqual({ [DEFAULT_WAREHOUSE_ID]: 2 });
  });

  it('a list that names none of the channel\'s warehouses leaves nothing to order, a backorder included', async () => {
    await assign([elsewhere]);
    await stock({ [DEFAULT_WAREHOUSE_ID]: 100, [assigned]: 5, [elsewhere]: 50 });
    await product({ backorderEnabled: true });
    await setting(NEGATIVE_STOCK, true);
    expect(await shownOnPage()).toBe(0);
    const toBuyer = refusal(await checkout());
    expect(toBuyer.code).toBe(ERROR_CODES.STOCK_UNAVAILABLE);
    expect(toBuyer.details).toMatchObject({ sku: SKU });
    expect(toBuyer.details).not.toHaveProperty('code');
    // The administrator learns the reason, and the product all the same.
    const toAdmin = refusal(await ways['an administrator']());
    expect(toAdmin.details).toMatchObject({ sku: SKU, code: 'no_warehouse_for_organization' });
    expect(toAdmin.message).toContain('assigned to the organization');
  });

  it('a channel with no warehouse sells from the default one, unless the list leaves it out', async () => {
    const em = h.em().fork();
    const bare = em.create(SalesChannel, {
      code: 'without-warehouses',
      name: { en: 'Without warehouses' },
      languages: ['en'],
      defaultLanguage: 'en',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
    });
    await em.persist(bare).flush();
    const { inventoryStockReadPort: port } = h.container.cradle as unknown as {
      inventoryStockReadPort: InventoryStockReadPort;
    };
    const ids = async (organizationId: string | null) =>
      (await port.listOrderWarehouses(bare.id, organizationId)).map(({ warehouseId }) => warehouseId);
    expect(await ids(TEST_ORGANIZATION_ID)).toEqual([]);
    expect(await ids(null)).toEqual([DEFAULT_WAREHOUSE_ID]);
    await assign([DEFAULT_WAREHOUSE_ID]);
    expect(await ids(TEST_ORGANIZATION_ID)).toEqual([DEFAULT_WAREHOUSE_ID]);
  });

  it('a product whose stock is not managed is sold as before', async () => {
    await assign([elsewhere]);
    await stock({});
    await product({ manageStock: false });
    expect(await reservedBy(await checkout())).toEqual({});
  });

  it('a backorder is recorded against the first choice within the list', async () => {
    await stock({ [DEFAULT_WAREHOUSE_ID]: 100, [assigned]: 1 });
    await product({ backorderEnabled: true });
    await setting(NEGATIVE_STOCK, true);
    expect(await reservedBy(await checkout())).toEqual({ [assigned]: 2 });
  });

  it('the strategy "Defined order" walks only the warehouses within the list', async () => {
    await stock({ [DEFAULT_WAREHOUSE_ID]: 100, [assigned]: 5 });
    await product({
      fulfilmentStrategy: 'defined_order',
      fulfilmentStrategyWarehouseOrder: [DEFAULT_WAREHOUSE_ID, assigned],
    });
    expect(await reservedBy(await checkout())).toEqual({ [assigned]: 2 });
  });
});
