import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderCommentSchema, type OrderCommandPort } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Order, OrderComment } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';

/**
 * Issue #3976 — when a payment or a shipment asks for the status its method
 * names and the order cannot be moved there, `orders` leaves an **internal**
 * note in the order's history saying so. Before, the refusal was a `log.warn`
 * nobody read, and the order sat in its old status with no trace on it.
 *
 * The rules this holds:
 *   - only a refusal that leaves the order behind: not `already_there`, and not
 *     an order already further on (the configured lifecycle reaches its status
 *     from the target, or its status is terminal);
 *   - one note per order, source, target and current status, however many
 *     times a webhook is re-delivered;
 *   - only for the two automatic callers (`source: 'payment' | 'shipment'`) — an
 *     administrator's refused move is answered to the administrator;
 *   - never visible to the customer: not the buyer's comments route, not the
 *     buyer's order detail, not any message;
 *   - the outcome the caller reads is unchanged, and no audit entry is written.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const RUN = randomUUID().slice(0, 8);

describe('orders — the note an automatic status move that could not be made leaves (#3976)', () => {
  let h: BackendServerHandle;
  let port: OrderCommandPort;
  const mailer = new InMemoryMailer();

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: automatic status note', fn);
  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'test: automatic status note', fn);

  async function seedOrder(status = 'new'): Promise<Order> {
    const em = h.em().fork();
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: randomUUID(),
      status,
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'courier', name: 'Courier', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: {
        code: 'transfer',
        name: 'Bank transfer',
        names: { en: 'Bank transfer', pl: 'Przelew' },
        kind: 'bank_transfer',
        adapter: 'bank_transfer',
      },
      subtotal: '10.00',
      taxTotal: '0.00',
      deliveryTotal: '0.00',
      total: '10.00',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    return order;
  }

  const notesOf = (orderId: string) =>
    h.em().fork().find(OrderComment, { orderId, systemNote: { $ne: null } }, { orderBy: { createdAt: 'asc' } });
  const auditOf = (orderId: string) => h.em().fork().find(AuditLogEntry, { objectType: 'order', objectId: orderId });
  const statusOf = async (orderId: string) => (await h.em().fork().findOneOrFail(Order, { id: orderId })).status;

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    port = h.container.resolve<OrderCommandPort>('orderCommandPort');
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('notes a status that does not exist, once, however often the webhook comes back', async () => {
    const order = await seedOrder();
    const to = `gone_${RUN}`;

    for (let i = 0; i < 3; i += 1) {
      const outcome = await asWorker(() => port.applyStatus(order.id, { to }, { source: 'payment' }));
      expect(outcome).toMatchObject({ applied: false, reason: 'unknown_status', from: 'new' });
    }

    const notes = await notesOf(order.id);
    expect(notes).toHaveLength(1);
    // No author: the ORM reads an empty column back as `undefined` (`forceUndefined`).
    expect(notes[0]!.authorAdminUserId ?? null).toBeNull();
    expect(notes[0]!.authorCustomerAccountId ?? null).toBeNull();
    expect(notes[0]).toMatchObject({
      isCustomerVisible: false,
      notifyCustomer: false,
      systemNote: {
        kind: 'automatic_status_not_applied',
        source: 'payment',
        refusal: 'unknown_status',
        to,
        from: 'new',
        method: { code: 'transfer', name: 'Bank transfer' },
      },
    });
    expect(notes[0]!.body).toBe(
      `A payment was recorded, but the order status "${to}" set on payment method "Bank transfer" ` +
        'does not exist. The order stays in "New".',
    );
    expect(await statusOf(order.id)).toBe('new');
    expect(await auditOf(order.id)).toHaveLength(0);
  });

  it('notes a status the lifecycle cannot reach from where the order is', async () => {
    const order = await seedOrder();
    const outcome = await asWorker(() => port.applyStatus(order.id, { to: 'shipment_sent' }, { source: 'shipment' }));
    expect(outcome).toMatchObject({ applied: false, reason: 'not_permitted', from: 'new' });

    const [note] = await notesOf(order.id);
    expect(note?.systemNote).toMatchObject({
      kind: 'automatic_status_not_applied',
      source: 'shipment',
      refusal: 'not_permitted',
      to: 'shipment_sent',
      from: 'new',
      method: { code: 'courier', name: 'Courier' },
    });
    expect(note?.body).toBe(
      'A shipment was recorded, but the order status "Shipment Sent" set on delivery method "Courier" ' +
        'cannot be reached from "New". The order stays in "New".',
    );
  });

  it('notes again once the order stands somewhere else', async () => {
    const order = await seedOrder();
    const to = `gone_${RUN}_b`;
    await asWorker(() => port.applyStatus(order.id, { to }, { source: 'payment' }));
    expect((await asAdmin(() => port.applyStatus(order.id, { to: 'pending' }))).applied).toBe(true);
    await asWorker(() => port.applyStatus(order.id, { to }, { source: 'payment' }));

    expect((await notesOf(order.id)).map((n) => (n.systemNote as { from: string }).from)).toEqual(['new', 'pending']);
  });

  it('notes nothing for an order already further on', async () => {
    const sent = await seedOrder('shipment_sent');
    expect(await asWorker(() => port.applyStatus(sent.id, { to: 'paid' }, { source: 'payment' }))).toMatchObject({
      applied: false,
      reason: 'not_permitted',
    });
    const completed = await seedOrder('completed');
    expect(
      await asWorker(() => port.applyStatus(completed.id, { to: 'shipment_sent' }, { source: 'shipment' })),
    ).toMatchObject({ applied: false, reason: 'not_permitted' });

    expect(await notesOf(sent.id)).toHaveLength(0);
    expect(await notesOf(completed.id)).toHaveLength(0);
  });

  it('notes nothing when the order is already there, or when the move is made', async () => {
    const order = await seedOrder('on_hold');
    expect(await asWorker(() => port.applyStatus(order.id, { to: 'on_hold' }, { source: 'payment' }))).toEqual({
      applied: false,
      reason: 'already_there',
      from: 'on_hold',
    });
    expect((await asWorker(() => port.applyStatus(order.id, { to: 'paid' }, { source: 'payment' }))).applied).toBe(true);
    expect(await notesOf(order.id)).toHaveLength(0);
  });

  it('notes nothing for a caller that is not automatic — the administrator reads the refusal', async () => {
    const order = await seedOrder();
    await asAdmin(() => port.applyStatus(order.id, { to: `gone_${RUN}_c` }));
    await asAdmin(() => port.applyStatus(order.id, { to: 'completed' }));
    await asWorker(() => port.applyStatus(order.id, { to: `gone_${RUN}_c` }, { source: 'checkout' }));
    expect(await notesOf(order.id)).toHaveLength(0);
  });

  describe('visibility — the administrators’ alone', () => {
    let orderId = '';
    const to = `gone_${RUN}_v`;

    beforeAll(async () => {
      orderId = (await seedOrder()).id;
      await asWorker(() => port.applyStatus(orderId, { to }, { source: 'payment' }));
      expect(await notesOf(orderId)).toHaveLength(1);
    });

    it('is in the admin comments reply, as a system note the contract parses', async () => {
      const response = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}/comments`, cookies: ADMIN });
      expect(response.statusCode, response.body).toBe(200);
      const comments = (response.json() as { data: unknown[] }).data.map((c) => orderCommentSchema.parse(c));
      expect(comments.filter((c) => c.systemNote)).toEqual([
        expect.objectContaining({ isCustomerVisible: false, systemNote: expect.objectContaining({ kind: 'automatic_status_not_applied', to }) }),
      ]);
    });

    it('is not in the buyer’s comments route', async () => {
      const response = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}/comments`, cookies: CUSTOMER });
      expect(response.statusCode, response.body).toBe(200);
      expect((response.json() as { data: unknown[] }).data).toEqual([]);
      expect(response.body).not.toContain(to);
      expect(response.body).not.toContain('systemNote');
    });

    it('is not in the buyer’s order detail', async () => {
      const response = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}`, cookies: CUSTOMER });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).not.toContain(to);
      expect(response.body).not.toContain('was recorded, but the order status');
    });

    it('is in no message sent to anyone', () => {
      const mailed = mailer.sent.map((m) => `${m.subject ?? ''} ${m.html ?? ''} ${m.text ?? ''}`).join('\n');
      expect(mailed).not.toContain(to);
    });
  });
});
