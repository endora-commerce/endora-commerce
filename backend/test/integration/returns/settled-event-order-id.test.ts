import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RETURN_REFUND_SETTLED_EVENT, ReturnRefundSettledEventV1Schema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { allowOffPlatform, complaintReasonId, file, noOrderBody } from './off-platform-fixtures.js';

/**
 * `specs/215-product-reviews/` T035a (contracts/ports-and-events.md §1b) — the committed settlement
 * is announced as `return.refund.settled.v1` with the case's `orderId`, so a module holding
 * something about the order can find it without reading `returns`' tables; a case without a
 * platform order (`specs/180-off-platform-complaints/`) announces `orderId: null`. The payload is
 * exactly the published `ReturnRefundSettledEventV1`.
 */
describe('returns — the settlement event names the order (215 T035a)', () => {
  let h: BackendServerHandle;
  let undo: () => Promise<void>;
  const seen: Array<Record<string, unknown>> = [];
  let stopListening: (() => void) | undefined;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    undo = await allowOffPlatform(h);
    stopListening = h.eventBus.on(RETURN_REFUND_SETTLED_EVENT, (event: unknown) => {
      seen.push(event as Record<string, unknown>);
    });
  });
  afterAll(async () => {
    stopListening?.();
    await undo();
    await teardownBackendServer(h);
  });

  const admin = (method: 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const announcedFor = (returnCaseId: string) => seen.filter((event) => event['returnCaseId'] === returnCaseId);

  async function receive(id: string): Promise<void> {
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
  }

  it('carries the order id of a case against an order', async () => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    await receive(detail.id);

    const res = await admin('POST', `/api/v1/admin/returns/${detail.id}/settlement`, {
      resolutionType: 'replacement',
      lines: [{ returnCaseItemId: detail.items[0]!.id, approvedRefundAmount: 0 }],
    });
    expect(res.statusCode, res.body).toBe(200);

    // A listener is called once the ones before it have finished.
    const events = await vi.waitFor(() => {
      const seenNow = announcedFor(detail.id);
      expect(seenNow).toHaveLength(1);
      return seenNow;
    });
    expect(ReturnRefundSettledEventV1Schema.parse(events[0])).toEqual(events[0]);
    expect(events[0]).toMatchObject({ returnCaseId: detail.id, orderId, refundId: null });
  });

  it('carries null for a case without a platform order', async () => {
    const filed = await file(h, noOrderBody(await complaintReasonId(h.em())), { headers: { 'x-sales-channel': 'default' } });
    expect(filed.statusCode, filed.body).toBe(201);
    const id = (filed.json() as { data: { id: string } }).data.id;
    await receive(id);

    const res = await admin('POST', `/api/v1/admin/returns/${id}/settlement`, { resolutionType: 'repair', lines: [] });
    expect(res.statusCode, res.body).toBe(200);

    // A listener is called once the ones before it have finished.
    const events = await vi.waitFor(() => {
      const seenNow = announcedFor(id);
      expect(seenNow).toHaveLength(1);
      return seenNow;
    });
    expect(ReturnRefundSettledEventV1Schema.parse(events[0])).toEqual(events[0]);
    expect(events[0]).toMatchObject({ orderId: null, resolutionType: 'repair', amount: 0 });
  });
});
