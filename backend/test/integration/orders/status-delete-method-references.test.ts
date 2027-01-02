import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminUser, DeliveryMethod, PaymentMethod } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * Issue #3976, PR 2 — an order status a payment or delivery method moves
 * orders to cannot be deleted: `409 ORDER_STATUS_IN_USE` with the token
 * `methods`, the referring methods in `details.references`, and a sentence in
 * the operator's language.
 *
 * `orders` imports neither method module. Both contribute a source to
 * `orderStatusReferenceRegistry`, which `orders` owns and walks before a
 * delete; a module that is off contributes nothing (Constitution XVII), and
 * what a method naming a deleted status then does is PR 1's (the save check
 * and the automatic-status note).
 *
 * The sentences are written out here rather than read from the bundle: a test
 * that loads the file it checks asserts only that JSON parses.
 */

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

type Language = 'en' | 'pl';

const IN_USE_METHODS: Record<Language, (code: string, methods: string) => string> = {
  en: (code, methods) =>
    `The status ${code} is set on payment or delivery methods (${methods}). Choose another status on them before you delete it.`,
  pl: (code, methods) =>
    `Status ${code} jest ustawiony w metodach płatności lub dostawy (${methods}). Wybierz w nich inny status, zanim go usuniesz.`,
};

describe('deleting an order status a payment or delivery method names (issue #3976)', () => {
  let h: BackendServerHandle;
  let languageBefore: string | null = null;
  const admin = { b2b_session: 'stub-admin-session' };
  /** Only the rows this file creates are removed — never a table-wide wipe. */
  const created = { statuses: [] as string[], paymentMethods: [] as string[], deliveryMethods: [] as string[] };
  const unique = () => randomUUID().replace(/-/g, '').slice(0, 10);

  beforeAll(async () => {
    h = await setupBackendServer();
    languageBefore =
      (await h.em().findOneOrFail(AdminUser, { id: TEST_ADMIN_ID })).preferredLanguage ?? null;
  }, 60_000);

  afterAll(async () => {
    if (h) {
      await setAdminLanguage(languageBefore);
      const connection = h.em().getConnection();
      if (created.paymentMethods.length > 0) {
        await connection.execute(`delete from "payment_methods" where "id" = any(?::uuid[])`, [
          `{${created.paymentMethods.join(',')}}`,
        ]);
      }
      if (created.deliveryMethods.length > 0) {
        await connection.execute(`delete from "delivery_methods" where "id" = any(?::uuid[])`, [
          `{${created.deliveryMethods.join(',')}}`,
        ]);
      }
      if (created.statuses.length > 0) {
        const codes = `{${created.statuses.join(',')}}`;
        await connection.execute(
          `delete from "order_status_transitions" where "from_status_code" = any(?::text[]) or "to_status_code" = any(?::text[])`,
          [codes, codes],
        );
        await connection.execute(`delete from "order_statuses" where "code" = any(?::text[])`, [codes]);
      }
    }
    await teardownBackendServer(h);
  });

  async function setAdminLanguage(value: string | null): Promise<void> {
    const em = h.em().fork();
    const user = await em.findOneOrFail(AdminUser, { id: TEST_ADMIN_ID });
    user.preferredLanguage = value;
    await em.flush();
  }

  const adminCall = (method: 'POST' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url, cookies: admin, ...(payload ? { payload } : {}) });

  async function createStatus(): Promise<string> {
    const code = `i3976_${unique()}`;
    const response = await adminCall('POST', '/api/v1/admin/orders/statuses', {
      code,
      name: { en: 'Issue 3976' },
      defaultName: 'Issue 3976',
    });
    expect(response.statusCode, response.body).toBe(201);
    created.statuses.push(code);
    return code;
  }

  async function createPaymentMethod(status: string, overrides: Record<string, unknown> = {}) {
    const em = h.em().fork();
    const method = em.create(PaymentMethod, {
      code: `pm3976_${unique()}`,
      name: { en: 'Issue 3976 transfer', pl: 'Przelew 3976' },
      kind: 'bank_transfer',
      adapter: 'bank_transfer',
      status: 'inactive',
      statusOnPending: 'new',
      statusOnSuccess: status,
      statusOnFailure: 'on_hold',
      ...overrides,
    });
    await em.persist(method).flush();
    created.paymentMethods.push(method.id);
    return method;
  }

  async function createDeliveryMethod(status: string) {
    const em = h.em().fork();
    const method = em.create(DeliveryMethod, {
      code: `dm3976_${unique()}`,
      name: { en: 'Issue 3976 courier' },
      currency: 'PLN',
      status: 'inactive',
      statusOnSuccess: 'shipment_sent',
      statusOnFailure: status,
    });
    await em.persist(method).flush();
    created.deliveryMethods.push(method.id);
    return method;
  }

  function refusal(response: { statusCode: number; body: string }): ErrorBody['error'] {
    expect(response.statusCode, response.body).toBe(409);
    const error = (JSON.parse(response.body) as ErrorBody).error;
    expect(error.code).toBe('ORDER_STATUS_IN_USE');
    return error;
  }

  async function statusExists(code: string): Promise<boolean> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select 1 from "order_statuses" where "code" = ?`, [code])) as unknown[];
    return rows.length > 0;
  }

  describe.each(['en', 'pl'] as const)('for an operator working in %s', (language) => {
    beforeAll(async () => {
      await setAdminLanguage(language);
    });

    it('refuses a status a payment method and a delivery method name, naming both', async () => {
      const code = await createStatus();
      const payment = await createPaymentMethod(code, { statusOnPending: code });
      const delivery = await createDeliveryMethod(code);

      const error = refusal(await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`));

      expect(error.details).toEqual({
        code: 'methods',
        statusCode: code,
        methodCount: 2,
        methodCodes: `${delivery.code}, ${payment.code}`,
        references: [
          {
            moduleId: 'delivery_methods',
            recordType: 'delivery_method',
            id: delivery.id,
            code: delivery.code,
            name: { en: 'Issue 3976 courier' },
            field: 'statusOnFailure',
          },
          {
            moduleId: 'payment_methods',
            recordType: 'payment_method',
            id: payment.id,
            code: payment.code,
            name: { en: 'Issue 3976 transfer', pl: 'Przelew 3976' },
            field: 'statusOnPending',
          },
          {
            moduleId: 'payment_methods',
            recordType: 'payment_method',
            id: payment.id,
            code: payment.code,
            name: { en: 'Issue 3976 transfer', pl: 'Przelew 3976' },
            field: 'statusOnSuccess',
          },
        ],
      });
      expect(error.message).toBe(IN_USE_METHODS[language](code, `${delivery.code}, ${payment.code}`));
      expect(await statusExists(code)).toBe(true);
    });
  });

  it('deletes a status once no method names it', async () => {
    const code = await createStatus();
    const payment = await createPaymentMethod(code);
    refusal(await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`));

    const em = h.em().fork();
    const row = await em.findOneOrFail(PaymentMethod, { id: payment.id });
    row.statusOnSuccess = 'paid';
    await em.flush();

    const response = await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`);
    expect(response.statusCode, response.body).toBe(200);
    expect(await statusExists(code)).toBe(false);
  });

  // Constitution XVII — a module that is off behaves as if never installed, so
  // its methods hold no status. The positive control is the refusal above.
  it('does not count the methods of payment_methods while it is switched off', async () => {
    const code = await createStatus();
    await createPaymentMethod(code);
    refusal(await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`));

    await withModuleOff('payment_methods', 'deactivated', async () => {
      const response = await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`);
      expect(response.statusCode, response.body).toBe(200);
    });
    expect(await statusExists(code)).toBe(false);
  });

  it('does not count the methods of delivery_methods while it is switched off', async () => {
    const code = await createStatus();
    await createDeliveryMethod(code);
    refusal(await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`));

    await withModuleOff('delivery_methods', 'deactivated', async () => {
      const response = await adminCall('DELETE', `/api/v1/admin/orders/statuses/${code}`);
      expect(response.statusCode, response.body).toBe(200);
    });
    expect(await statusExists(code)).toBe(false);
  });
});
