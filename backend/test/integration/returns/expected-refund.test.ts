import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReturnCaseDetail, ReturnCaseSummary } from '@endora-commerce/contracts';
import { Refund, ReturnReason } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';

/**
 * Issue #3800 — until a case is settled both lists carry the amount it is expected to refund
 * and never a 0 to show; the buyer's case names the reason they chose.
 */
describe('returns — the expected refund and the chosen reason', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const call = async <T>(method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: object): Promise<T> => {
    const res = await h.app.inject({
      method,
      url,
      cookies,
      headers: { 'accept-language': 'pl' },
      ...(payload ? { payload } : {}),
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return (res.json() as { data: T }).data;
  };
  const rowsOf = async (id: string): Promise<Array<ReturnCaseSummary | undefined>> => [
    (await call<ReturnCaseSummary[]>('GET', '/api/v1/returns', CUSTOMER_COOKIE)).find((r) => r.id === id),
    (await call<{ rows: ReturnCaseSummary[] }>('GET', '/api/v1/admin/returns?pageSize=200', ADMIN_COOKIE)).rows.find((r) => r.id === id),
  ];
  const fileCase = async (
    order: { paymentStatus?: 'awaiting_payment' | 'failed'; paymentMethodKind?: 'credit_limit' } = {},
    kind: 'return' | 'complaint' = 'return',
  ): Promise<{ id: string; orderId: string; itemIds: string[]; reasonId: string }> => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), { lines: [{ quantity: 2 }, { quantity: 1 }], ...order });
    const reasonId = await anyReasonId(h.em());
    const { id } = await call<{ id: string }>('POST', '/api/v1/returns', CUSTOMER_COOKIE, {
      orderId,
      kind,
      lines: itemIds.map((orderItemId) => ({ orderItemId, quantity: 1, reasonId })),
    });
    return { id, orderId, itemIds, reasonId };
  };

  it('sums the lines of an open case on both lists, and drops it once the case is closed', async () => {
    const { id } = await fileCase();
    const detail = await call<ReturnCaseDetail>('GET', `/api/v1/returns/${id}`, CUSTOMER_COOKIE);
    const expected = detail.items.reduce((sum, it) => sum + it.approvedRefundAmount, 0);
    expect(expected).toBeGreaterThan(0);
    for (const row of await rowsOf(id)) {
      expect(row).toMatchObject({ resolutionType: null, totalRefundAmount: 0, expectedRefundAmount: expected });
    }
    await call('POST', `/api/v1/admin/returns/${id}/transition`, ADMIN_COOKIE, { to: 'cancelled' });
    for (const row of await rowsOf(id)) {
      expect(row).toMatchObject({ resolutionType: null });
      expect(row).not.toHaveProperty('expectedRefundAmount');
    }
  });

  it('names no expected amount while no payment is recorded for the order, of a return and of a complaint', async () => {
    const cases = [
      await fileCase({ paymentStatus: 'awaiting_payment' }),
      await fileCase({ paymentStatus: 'failed' }, 'complaint'),
    ];
    const shown = async (id: string) => [...(await rowsOf(id)), await call<ReturnCaseDetail>('GET', `/api/v1/returns/${id}`, CUSTOMER_COOKIE)];
    for (const { id } of cases) {
      for (const row of await shown(id)) {
        expect(row).toMatchObject({ nothingOwed: true });
        expect(row).not.toHaveProperty('expectedRefundAmount');
      }
    }
    // The money arrives after all.
    const { id, orderId } = cases[0]!;
    await h.em().getConnection().execute(`update "orders" set "payment_status" = 'paid' where "id" = ?`, [orderId]);
    for (const row of await shown(id)) {
      expect(row!.expectedRefundAmount).toBeGreaterThan(0);
      expect(row).not.toHaveProperty('nothingOwed');
    }
  });

  it('names the amount when a credit limit stands for the payment', async () => {
    const { id } = await fileCase({ paymentStatus: 'awaiting_payment', paymentMethodKind: 'credit_limit' });
    for (const row of await rowsOf(id)) expect(row!.expectedRefundAmount).toBeGreaterThan(0);
  });

  it('names the amount when a refund of another case of the order was paid out', async () => {
    const { id, orderId, itemIds } = await fileCase({ paymentStatus: 'awaiting_payment' });
    const other = await call<{ id: string }>('POST', '/api/v1/returns', CUSTOMER_COOKIE, {
      orderId,
      kind: 'return',
      lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }],
    });
    const em = h.em().fork();
    em.persist(em.create(Refund, { returnCaseId: other.id, amount: '5.00', currency: 'PLN', resolutionType: 'refund', settlementState: 'issued' } as never));
    await em.flush();
    for (const row of await rowsOf(id)) expect(row!.expectedRefundAmount).toBeGreaterThan(0);
  });

  it('gives a settled case its resolution and no expected amount', async () => {
    const { id } = await fileCase();
    await call('POST', `/api/v1/admin/returns/${id}/authorize`, ADMIN_COOKIE);
    await call('POST', `/api/v1/admin/returns/${id}/transition`, ADMIN_COOKIE, { to: 'received' });
    await call('POST', `/api/v1/admin/returns/${id}/settlement`, ADMIN_COOKIE, { resolutionType: 'replacement' });
    for (const row of await rowsOf(id)) {
      expect(row).toMatchObject({ resolutionType: 'replacement' });
      expect(row).not.toHaveProperty('expectedRefundAmount');
    }
  });

  it('names the reason in the buyer’s language, also when it was switched off since', async () => {
    const { id, reasonId } = await fileCase();
    const em = h.em().fork();
    const reason = await em.findOneOrFail(ReturnReason, { id: reasonId });
    await em.nativeUpdate(ReturnReason, { id: reasonId }, { isActive: false });
    try {
      const detail = await call<ReturnCaseDetail>('GET', `/api/v1/returns/${id}`, CUSTOMER_COOKIE);
      expect(detail.items[0]!.reasonLabel).toBe(reason.label['pl']);
    } finally {
      await em.nativeUpdate(ReturnReason, { id: reasonId }, { isActive: true });
    }
  });
});
