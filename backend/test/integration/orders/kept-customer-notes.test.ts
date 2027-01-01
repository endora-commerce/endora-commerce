import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEPT_DATA_RETENTION_YEARS_SETTING as YEARS, type OrderReadPort } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { runKeptCustomerNoteTick } from '../../../../packages/modules/orders/src/backend/workers/kept-customer-note-worker.js';
import type { KeptCustomerNoteService } from '../../../../packages/modules/orders/src/backend/services/kept-customer-note-service.js';
import { AdminRole, AdminUser, Order } from '../../helpers/package-entities.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { ADMIN_COOKIES, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3938 — the note a customer typed at checkout, once their account is anonymized: off a completed
 * order, kept apart, and read only with a permission, a reason and a record.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
/** May read orders, and not the notes put away. */
const ORDERS_READER = { cookies: { b2b_session: 'stub-3938-orders-reader' } };
const NOTE = 'Call 600 700 800, ask for Jan';
const YEAR = new Date().getUTCFullYear();

describe('3938 — the notes of anonymized customers [integration]', () => {
  let h: BackendServerHandle;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channelId = await systemDefaultSalesChannelId(em);
    const stamp = randomUUID().slice(0, 8);
    const role = em.create(AdminRole, { code: `t3938_${stamp}`, name: 'Orders reader', permissions: ['orders:read', 'orders:write'] });
    await em.persist(role).flush();
    const user = em.create(AdminUser, {
      email: `t3938-${stamp}@example.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Orders',
      lastName: 'Reader',
      adminRoleId: role.id,
    });
    await em.persist(user).flush();
    ADMIN_COOKIES[ORDERS_READER.cookies.b2b_session] = { adminUserId: user.id };
  });
  afterAll(async () => {
    delete ADMIN_COOKIES[ORDERS_READER.cookies.b2b_session];
    await teardownBackendServer(h);
  });

  const notes = (): KeptCustomerNoteService =>
    (h.container.cradle as unknown as { keptCustomerNoteService: KeptCustomerNoteService }).keptCustomerNoteService;
  const warnings: unknown[] = [];
  const log = { info() {}, debug() {}, error() {}, warn: (...args: unknown[]) => void warnings.push(args) };
  const tick = (now?: Date) => runKeptCustomerNoteTick({ notes, log: log as never }, now);

  async function account(state: 'live' | 'deleted' | 'anonymized'): Promise<string> {
    const id = randomUUID();
    await h.em().execute(
      `insert into "customer_accounts" ("id", "organization_id", "email", "password_hash", "first_name", "last_name", "organization_role_id", "deleted_at", "anonymized_at", "created_at", "updated_at")
       select ?, ?, ?, 'x', 'A', 'B', (select "organization_role_id" from "customer_accounts" limit 1), ?, ?, now(), now()`,
      [id, TEST_ORGANIZATION_ID, `${id}@example.test`, state === 'live' ? null : new Date(), state === 'anonymized' ? new Date() : null],
    );
    return id;
  }

  async function order(
    customerId: string,
    fields: { status?: string; completedAt?: Date | null; customerNoteSource?: 'customer' | 'partner' } = {},
  ): Promise<string> {
    const em = h.em();
    const address = { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' };
    const row = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: customerId,
      salesChannelId: channelId,
      status: fields.status ?? 'completed',
      completedAt: fields.completedAt === undefined ? new Date() : fields.completedAt,
      customerNote: NOTE,
      ...(fields.customerNoteSource ? { customerNoteSource: fields.customerNoteSource } : {}),
      deliveryAddress: address,
      billingAddress: address,
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
      subtotal: '10.00',
      taxTotal: '0.00',
      deliveryTotal: '0.00',
      total: '10.00',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(row).flush();
    return row.id;
  }

  const noteOf = async (orderId: string) => {
    const [row] = await h.em().execute<Array<{ customer_note: string | null }>>(`select "customer_note" from "orders" where "id" = ?`, [orderId]);
    return row!.customer_note;
  };
  const kept = (orderId: string) =>
    h.em().execute<Array<Record<string, unknown>>>(
      `select "note", "order_status", "retention_years", "order_ended_at", "put_away_at" from "order_kept_customer_notes" where "order_id" = ?`,
      [orderId],
    );
  const entries = (orderId: string, action: string) =>
    h.em().execute<Array<{ state_before: unknown; state_after: unknown }>>(
      `select "state_before", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = ?`,
      [orderId, action],
    );
  const detail = (orderId: string) => h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}`, ...ADMIN });
  const read = (orderId: string, payload: unknown, actor = ADMIN) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/kept-customer-note/read`, payload: payload as object, ...actor });
  const years = (value: unknown) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${YEARS}/value`, payload: { scope: 'all', value }, ...ADMIN });

  it('moves the note of a completed order, and no reader of the order finds it', async () => {
    const id = await order(await account('anonymized'));
    await tick();

    expect(await noteOf(id)).toBeNull();
    const [row] = await kept(id);
    expect(row).toMatchObject({ note: NOTE, order_status: 'completed', retention_years: 6 });
    const answer = await detail(id);
    expect(answer.body).not.toContain('600 700 800');
    expect(answer.json().data).toMatchObject({ customerNote: null, keptCustomerNote: { putAwayAt: expect.any(String) } });
    const port = (h.container.cradle as unknown as { orderReadPort: OrderReadPort }).orderReadPort;
    const [record] = await enterSystemScope('test: read the order back', () => port.findByIds([id]));
    expect(record!.customerNote).toBeNull();
    const audit = await entries(id, 'order.customer_note.put_away');
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('600 700 800');

    await tick();
    expect(await entries(id, 'order.customer_note.put_away')).toHaveLength(1);
  });

  it('leaves every note it is not about', async () => {
    const gone = await account('anonymized');
    const left = [
      await order(await account('live')),
      await order(await account('deleted')),
      await order(gone, { status: 'in_progress', completedAt: null }),
      await order(gone, { customerNoteSource: 'partner' }),
    ];
    await tick();
    for (const id of left) {
      expect(await noteOf(id)).toBe(NOTE);
      expect(await kept(id)).toEqual([]);
    }
    expect((await detail(left[0]!)).json().data).not.toHaveProperty('keptCustomerNote');
  });

  it('deletes at once the note of an order whose period is over, to the year', async () => {
    const customer = await account('anonymized');
    const over = await order(customer, { completedAt: new Date(Date.UTC(YEAR - 7, 5, 1)) });
    const notYet = await order(customer, { completedAt: new Date(Date.UTC(YEAR - 6, 5, 1)) });
    await tick(new Date(Date.UTC(YEAR, 5, 1)));
    expect([await noteOf(over), await kept(over)]).toEqual([null, []]);
    expect(await noteOf(notYet)).toBeNull();
    expect(await kept(notYet)).toHaveLength(1);
  });

  it('asks for the account when its anonymization is announced', async () => {
    const [live, gone] = [await account('live'), await account('anonymized')];
    const [ofLive, ofGone] = [await order(live), await order(gone)];
    await enterSystemScope('test: the announcement', async () => {
      expect(await notes().putAwayForAccount(live)).toBe(0);
      expect(await notes().putAwayForAccount(gone)).toBe(1);
    });
    expect([await noteOf(ofLive), await noteOf(ofGone)]).toEqual([NOTE, null]);
  });

  it('is read with a reason and the permission, and each reading is recorded without the text', async () => {
    const id = await order(await account('anonymized'));
    await tick();

    expect((await read(id, { reason: 'complaint' }, ORDERS_READER)).statusCode).toBe(403);
    expect((await read(id, {})).statusCode).toBe(400);
    expect((await read(id, { reason: 'curious' })).statusCode).toBe(400);
    expect((await read(await order(await account('live')), { reason: 'complaint' })).statusCode).toBe(404);
    expect(await entries(id, 'order.customer_note.read')).toEqual([]);

    const answer = await read(id, { reason: 'complaint' });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json()).toEqual({ data: { customerNote: NOTE } });
    expect(answer.headers['cache-control']).toContain('no-store');
    const audit = await entries(id, 'order.customer_note.read');
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).toContain('complaint');
    expect(JSON.stringify(audit)).not.toContain('600 700 800');
  });

  it('follows the shop setting, which takes whole years from 1 to 10', async () => {
    for (const wrong of [0, 11, 1.5]) expect((await years(wrong)).statusCode).toBe(422);
    expect((await years(1)).statusCode).toBe(200);
    try {
      const id = await order(await account('anonymized'), { completedAt: new Date(Date.UTC(YEAR - 2, 5, 1)) });
      await tick(new Date(Date.UTC(YEAR, 5, 1)));
      expect([await noteOf(id), await kept(id)]).toEqual([null, []]);
    } finally {
      await years(6);
    }
  });

  it('moves and deletes nothing while the setting cannot be read', async () => {
    const id = await order(await account('anonymized'), { completedAt: new Date(Date.UTC(YEAR - 9, 5, 1)) });
    await h.em().execute(`update "settings" set "global_value" = '0' where "code" = ?`, [YEARS]);
    await h.redis?.flushdb?.();
    try {
      await expect(tick()).rejects.toThrow();
      expect(await noteOf(id)).toBe(NOTE);
      expect(warnings).not.toEqual([]);
    } finally {
      await h.em().execute(`update "settings" set "global_value" = '6' where "code" = ?`, [YEARS]);
    }
  });
});
