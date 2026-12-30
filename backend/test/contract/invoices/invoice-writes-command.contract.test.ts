import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, seedReturnableOrder } from '../../integration/returns/helpers.js';
import { setSellerSettings } from '../../integration/invoices/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #2474 — issuing an invoice and issuing a correction are the
 * `invoice.issued` and `invoice.corrected` Commands (Constitution XIII). Over
 * HTTP: an operator's issuance, and the correction a return settlement issues,
 * each leave exactly one audit-log entry about the document, naming the
 * operator; a refused issuance leaves none.
 *
 * Nothing shared is wiped: every assertion reads entries by the id of a
 * document this file issued, or by the order this file seeded.
 */
let CH: string;

describe('invoice writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-2474');
    await setSellerSettings(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function entries(action: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { action, objectType: 'invoice', objectId });
  }

  async function issuedEntriesFor(orderId: string): Promise<number> {
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ count: string }>>(
        `select count(*) as "count" from "audit_log_entries" where "action" = 'invoice.issued' and "state_after"->>'orderId' = ?`,
        [orderId],
      );
    // `count(*)` always answers one row; a missing one is a broken query, not zero.
    expect(rows).toHaveLength(1);
    return Number(rows[0]!.count);
  }

  function issue(orderId: string) {
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
  }

  it('an operator issuing an invoice records one `invoice.issued` entry naming the operator', async () => {
    const { orderId } = await seedReturnableOrder(h.em(), { salesChannelId: CH });

    const res = await issue(orderId);
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;

    const rows = await entries('invoice.issued', id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorAdminUserId: TEST_ADMIN_ID });
    expect(rows[0]?.stateAfter).toMatchObject({ kind: 'invoice', orderId, salesChannelId: CH });
  });

  it('a refused second issuance for the same order records nothing', async () => {
    const { orderId } = await seedReturnableOrder(h.em(), { salesChannelId: CH });
    expect((await issue(orderId)).statusCode).toBe(201);

    const refused = await issue(orderId);
    expect(refused.statusCode).toBe(409);

    expect(await issuedEntriesFor(orderId)).toBe(1);
  });

  it('an operator settling a return with a correction records one `invoice.corrected` entry naming the operator', async () => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), { salesChannelId: CH });
    expect((await issue(orderId)).statusCode).toBe(201);

    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    const authorized = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/authorize`,
      cookies: ADMIN_COOKIE,
    });
    expect(authorized.statusCode, authorized.body).toBe(200);
    const received = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'received' },
    });
    expect(received.statusCode, received.body).toBe(200);

    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: detail.items[0]!.id, approvedRefundAmount: 100 }],
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        createCorrectiveInvoice: true,
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const correction = (settled.json() as { data: { correctiveInvoice?: { issued: boolean; invoiceId?: string } } }).data
      .correctiveInvoice;
    expect(correction?.issued).toBe(true);

    const rows = await entries('invoice.corrected', correction!.invoiceId!);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorAdminUserId: TEST_ADMIN_ID });
    expect(rows[0]?.stateAfter).toMatchObject({ orderId, priceReductionLines: 0 });
  });
});
