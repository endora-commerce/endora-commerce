import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
} from '../../helpers/seed-commerce.js';
import { DeliveryMethod } from '../../helpers/package-entities.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * Issue #3976, PR 2 (review) — a method module switched off, a status its
 * method names deleted meanwhile, the module switched on again.
 *
 * While a method module is off its methods hold no status (Constitution XVII),
 * so the delete goes through. Switched on again, the method still names the
 * deleted code. That is PR 1's case, and it has to hold here too:
 *
 * - an order placed with the payment method starts in `new`, not in the
 *   deleted status;
 * - the admin list marks the method. The marking is the admin's
 *   (`isDeletedOrderStatus`): the row's stored code missing from the module's
 *   order-status list. So the test asserts the two responses it is made from.
 *
 * Delivery methods name no status an order starts in — only the statuses a
 * shipment moves the order to — so only the list marking applies to them.
 */
describe('a method module switched on again after a status its method names was deleted (#3976)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const customer = { b2b_session: 'stub-customer-session' };
  const created = { statuses: [] as string[], deliveryMethods: [] as string[] };
  const unique = () => randomUUID().replace(/-/g, '').slice(0, 10);
  const db = () => h.orm.em.fork().getConnection();

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    if (h) {
      await db().execute(`update "payment_methods" set "status_on_pending" = 'new' where "id" = ?`, [
        SEED_PAYMENT_METHOD_ID,
      ]);
      if (created.deliveryMethods.length > 0) {
        await db().execute(`delete from "delivery_methods" where "id" = any(?::uuid[])`, [
          `{${created.deliveryMethods.join(',')}}`,
        ]);
      }
      if (created.statuses.length > 0) {
        const codes = `{${created.statuses.join(',')}}`;
        await db().execute(
          `delete from "order_status_transitions" where "from_status_code" = any(?::text[]) or "to_status_code" = any(?::text[])`,
          [codes, codes],
        );
        await db().execute(`delete from "order_statuses" where "code" = any(?::text[])`, [codes]);
      }
    }
    await teardownBackendServer(h);
  });

  const get = (url: string) => h.app.inject({ method: 'GET', url, cookies: admin });
  const deleteStatus = (code: string) =>
    h.app.inject({ method: 'DELETE', url: `/api/v1/admin/orders/statuses/${code}`, cookies: admin });

  async function createStatus(): Promise<string> {
    const code = `i3976r_${unique()}`;
    const response = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders/statuses',
      cookies: admin,
      payload: { code, name: { en: 'Issue 3976 reactivated' }, defaultName: 'Issue 3976 reactivated' },
    });
    expect(response.statusCode, response.body).toBe(201);
    created.statuses.push(code);
    return code;
  }

  async function listedStatusCodes(url: string): Promise<string[]> {
    const response = await get(url);
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { data: Array<{ code: string }> }).data.map((s) => s.code);
  }

  async function listedMethod<T extends { id: string }>(url: string, id: string): Promise<T> {
    const response = await get(url);
    expect(response.statusCode, response.body).toBe(200);
    const row = (response.json() as { data: T[] }).data.find((m) => m.id === id);
    expect(row, `method ${id} in ${url}`).toBeDefined();
    return row!;
  }

  function expectInUse(response: { statusCode: number; body: string }): void {
    expect(response.statusCode, response.body).toBe(409);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe('ORDER_STATUS_IN_USE');
  }

  it('payment_methods: the order starts in new and the list marks the method', async () => {
    const code = await createStatus();
    await db().execute(`update "payment_methods" set "status_on_pending" = ? where "id" = ?`, [
      code,
      SEED_PAYMENT_METHOD_ID,
    ]);
    // Positive control: switched on, the method holds the status, and the list has it.
    expectInUse(await deleteStatus(code));
    expect(await listedStatusCodes('/api/v1/admin/order-statuses')).toContain(code);

    const removed = await withModuleOff('payment_methods', 'deactivated', () => deleteStatus(code));
    expect(removed.statusCode, removed.body).toBeLessThan(300);

    // Switched on again.
    const method = await listedMethod<{ id: string; statusOnPending: string }>(
      '/api/v1/admin/payment-methods',
      SEED_PAYMENT_METHOD_ID,
    );
    expect(method.statusOnPending).toBe(code);
    expect(await listedStatusCodes('/api/v1/admin/order-statuses')).not.toContain(code);

    await seedCartForStubCustomer(h.em());
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: customer,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    });
    expect(placed.statusCode, placed.body).toBe(201);
    expect((placed.json() as { data: { status: string } }).data.status).toBe('new');
  });

  it('delivery_methods: the list marks the method', async () => {
    const code = await createStatus();
    const em = h.em().fork();
    const delivery = em.create(DeliveryMethod, {
      code: `dm3976r_${unique()}`,
      name: { en: 'Issue 3976 courier' },
      currency: 'PLN',
      status: 'inactive',
      statusOnSuccess: 'shipment_sent',
      statusOnFailure: code,
    });
    await em.persist(delivery).flush();
    created.deliveryMethods.push(delivery.id);
    expectInUse(await deleteStatus(code));
    expect(await listedStatusCodes('/api/v1/admin/delivery-methods/order-statuses')).toContain(code);

    const removed = await withModuleOff('delivery_methods', 'deactivated', () => deleteStatus(code));
    expect(removed.statusCode, removed.body).toBeLessThan(300);

    const method = await listedMethod<{ id: string; statusOnFailure: string }>(
      '/api/v1/admin/delivery-methods',
      delivery.id,
    );
    expect(method.statusOnFailure).toBe(code);
    expect(await listedStatusCodes('/api/v1/admin/delivery-methods/order-statuses')).not.toContain(code);
  });
});
