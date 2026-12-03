import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';

/**
 * Issue #1887 (`specs/186-aggregate-ports/` T099) — every placement is one
 * Command, and each path records exactly one entry of its own, written in the
 * placement's transaction by the bus with the actor of the ambient context:
 *
 *  - the buyer's own order (`POST /api/v1/orders`) — `order.place`, new;
 *  - an administrator's (`POST /api/v1/admin/orders`) — `order.place_on_behalf`,
 *    once (it was a second write after the placement until then);
 *  - an integration's (`POST /api/v1/external/orders`) — `order.place_via_api_key`,
 *    once (a best-effort write on its own connection after the commit until then).
 *
 * No path records another path's action as well: each entry is the one
 * Command's, and the hookable action they share (`order.place`) is not an
 * audit action of the other two.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const PLACE_ACTIONS = ['order.place', 'order.place_on_behalf', 'order.place_via_api_key'];

describe('order.place — one audit entry per placement, by origin (#1887) [contract]', () => {
  let h: BackendServerHandle;
  let token: string;

  /** The columns a reader compares; the ORM hydrates an SQL null as `undefined`. */
  const columns = (entry: AuditLogEntry) => ({
    actorAdminUserId: entry.actorAdminUserId ?? null,
    impersonatedCustomerAccountId: entry.impersonatedCustomerAccountId ?? null,
    actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
    stateBefore: entry.stateBefore ?? null,
    stateAfter: entry.stateAfter ?? null,
  });

  const placementEntries = (orderId: string) =>
    h
      .em()
      .fork()
      .find(AuditLogEntry, { objectType: 'order', objectId: orderId, action: { $in: PLACE_ACTIONS } });

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await topUpStock(em, [SEED_PRODUCT_101_ID]);

    const channel = em.create(SalesChannel, {
      code: 'place-cmd-key',
      name: { 'en-US': 'Placement command channel' },
      languages: ['en-US'],
      defaultLanguage: 'en-US',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
      active: true,
    });
    await em.persist(channel).flush();
    await h.salesChannels.cache.invalidate('place-cmd-key');
    await addOrganizationChannels(h, TEST_ORGANIZATION_ID, ['place-cmd-key']);
    await em
      .getConnection()
      .execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?,?)`, [
        channel.id,
        SEED_PRODUCT_101_ID,
      ]);
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: 'Placement command key',
        scopes: ['orders:read', 'orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channel.id, customerAccountId: TEST_CUSTOMER_ID },
      },
    });
    expect(key.statusCode, key.body).toBe(201);
    token = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it("records one order.place entry for a buyer's own order, with the buyer as the actor", async () => {
    await seedCartForStubCustomer(h.em());
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const orderId = (res.json() as { data: { id: string } }).data.id;

    const entries = await placementEntries(orderId);
    expect(entries.map((entry) => entry.action)).toEqual(['order.place']);
    expect(columns(entries[0]!)).toEqual({
      actorAdminUserId: null,
      impersonatedCustomerAccountId: null,
      actorCustomerAccountId: TEST_CUSTOMER_ID,
      stateBefore: null,
      stateAfter: { status: 'new' },
    });
    // Names and structure only: no tenant anchor, no amount (#470).
    const recorded = JSON.stringify(entries[0]!.stateAfter);
    for (const sentinel of [TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, '"total"', '"currency"']) {
      expect(recorded, sentinel).not.toContain(sentinel);
    }
  });

  it('records exactly one order.place_on_behalf entry for an admin create, with the administrator as the actor', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: ADMIN,
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: await systemDefaultSalesChannelId(h.em()),
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const orderId = (res.json() as { data: { id: string } }).data.id;

    const entries = await placementEntries(orderId);
    expect(entries.map((entry) => entry.action)).toEqual(['order.place_on_behalf']);
    expect(columns(entries[0]!)).toMatchObject({ actorAdminUserId: TEST_ADMIN_ID, stateAfter: { status: 'new' } });
  });

  it('records one order.place_via_api_key entry for an API-key placement, naming the key', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/external/orders',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': `place-cmd-${randomUUID()}` },
      payload: {
        lines: [{ sku: 'EXAMPLE-SIMPLE-001', quantity: 1 }],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const order = (res.json() as { data: { id: string; businessId: string } }).data;

    const entries = await placementEntries(order.id);
    expect(entries.map((entry) => entry.action)).toEqual(['order.place_via_api_key']);
    expect(columns(entries[0]!)).toEqual({
      actorAdminUserId: null,
      impersonatedCustomerAccountId: null,
      actorCustomerAccountId: null,
      stateBefore: null,
      stateAfter: { apiKeyId: expect.any(String), businessId: order.businessId },
    });
  });
});
