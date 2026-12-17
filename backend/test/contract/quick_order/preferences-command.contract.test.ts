import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { PaymentMethod } from '../../helpers/package-entities.js';

/**
 * Issue #2474 — a default ordering preference write is the
 * `quick_order.default_preference.update` Command. Each write leaves exactly one
 * audit entry, recorded by the Command Bus against the preference row, and the
 * entry names who acted: the operator on the admin surface, the buyer themselves
 * on the storefront — as the acting customer, not as an impersonated one.
 */
const ACTION = 'quick_order.default_preference.update';

describe('default ordering preference writes run as one Command (#2474)', () => {
  let h: BackendServerHandle;
  let paymentId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    paymentId = (await h.em().fork().findOneOrFail(PaymentMethod, { status: 'active' })).id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** The scope's preference row id, or `null` before its first write. */
  async function rowIdOf(scope: 'customer' | 'organization', scopeId: string): Promise<string | null> {
    const rows = (await h
      .em()
      .getConnection()
      .execute('select id from quick_order_default_preferences where scope = ? and scope_id = ?', [
        scope,
        scopeId,
      ])) as Array<{ id: string }>;
    return rows[0]?.id ?? null;
  }

  /** The entries a write added: those carrying the row's id that were not there before it. */
  async function entriesAddedBy(
    scope: 'customer' | 'organization',
    scopeId: string,
    write: () => Promise<void>,
  ): Promise<{ id: string; added: AuditLogEntry[] }> {
    const since = new Date(Date.now() - 1000);
    const previous = await rowIdOf(scope, scopeId);
    const before = previous ? await entriesSince(previous, since) : [];
    await write();
    const id = await rowIdOf(scope, scopeId);
    expect(id).not.toBeNull();
    const added = (await entriesSince(id!, since)).filter((entry) => !before.some((b) => b.id === entry.id));
    return { id: id!, added };
  }

  /** An entry's actor columns, a NULL column as `null` (the ORM leaves it `undefined`). */
  function actorOf(entry: AuditLogEntry | undefined) {
    return {
      objectType: entry?.objectType,
      objectId: entry?.objectId,
      actorAdminUserId: entry?.actorAdminUserId ?? null,
      impersonatedCustomerAccountId: entry?.impersonatedCustomerAccountId ?? null,
      actorCustomerAccountId: entry?.actorCustomerAccountId ?? null,
    };
  }

  async function entriesSince(objectId: string, since: Date): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { action: ACTION, objectId, actedAt: { $gte: since } });
  }

  it("a buyer's own write leaves exactly one entry, naming the buyer as the acting customer", async () => {
    for (const value of [paymentId, null]) {
      const { id, added } = await entriesAddedBy('customer', TEST_CUSTOMER_ID, async () => {
        const put = await h.app.inject({
          method: 'PUT',
          url: '/api/v1/quick-order/preferences',
          cookies: { b2b_session: 'stub-customer-session' },
          payload: { scope: 'customer', scopeId: TEST_CUSTOMER_ID, defaultPaymentMethodId: value },
        });
        expect(put.statusCode, put.body).toBe(200);
      });
      expect(added).toHaveLength(1);
      expect(actorOf(added[0])).toEqual({
        objectType: 'QuickOrderDefaultPreference',
        objectId: id,
        actorAdminUserId: null,
        impersonatedCustomerAccountId: null,
        actorCustomerAccountId: TEST_CUSTOMER_ID,
      });
    }
  });

  it("an operator's write leaves exactly one entry, naming the operator", async () => {
    const { id, added } = await entriesAddedBy('organization', TEST_ORGANIZATION_ID, async () => {
      const put = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/quick-order/preferences',
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { scope: 'organization', scopeId: TEST_ORGANIZATION_ID, defaultPaymentMethodId: paymentId },
      });
      expect(put.statusCode, put.body).toBe(200);
    });
    expect(added).toHaveLength(1);
    expect(actorOf(added[0])).toEqual({
      objectType: 'QuickOrderDefaultPreference',
      objectId: id,
      actorAdminUserId: TEST_ADMIN_ID,
      impersonatedCustomerAccountId: null,
      actorCustomerAccountId: null,
    });
  });
});
