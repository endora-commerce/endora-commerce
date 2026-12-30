import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Invoice, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from '../returns/helpers.js';
import { setSellerSettings } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const TRIGGER = 'delivered';

interface Reactor {
  onOrderStatusChanged(payload: unknown): Promise<void>;
  resumeAll(): Promise<void>;
}

/**
 * Issue #2903 (ruling b) — the first VAT invoice of an order waits while a
 * return of it has a settlement started and not finished. An operator is told
 * which return to finish; automatic issuing records the wait, shows it on the
 * order page, and issues by itself once the return is finished.
 */
describe('invoices — the first VAT invoice waits for a return being settled (#2903)', () => {
  let h: BackendServerHandle;
  const refundPaymentMethodId = SEED_PAYMENT_METHOD_ID;

  beforeAll(async () => {
    h = await setupBackendServer();
    await setSellerSettings(h);
    await resetReturnGraph(h.em());
  }, 180_000);
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const reactor = () => h.container.resolve<{ handle: { autoIssueReactor: Reactor } }>('invoices').handle.autoIssueReactor;

  async function receivedCase(): Promise<{ caseId: string; itemId: string; orderId: string; reference: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, items } = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    const authorized = await admin('POST', `/api/v1/admin/returns/${id}/authorize`);
    expect(authorized.statusCode, authorized.body).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return { caseId: id, itemId: items[0]!.id, orderId, reference: (authorized.json() as { data: { rmaNumber: string } }).data.rmaNumber };
  }

  const settle = (caseId: string, itemId: string) =>
    admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId,
      lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 50, deductionKind: 'fee', deductionReason: 'Scratched housing' }],
    });

  /** A settlement whose last commit fails, so its decision stays open. */
  async function unfinishedCase() {
    const seeded = await receivedCase();
    const bus = h.container.resolve<CommandBus>('commandBus');
    const run = bus.run.bind(bus);
    vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (command.action === 'return.settled') throw new Error('test: the settlement commit failed');
      return run(command);
    });
    expect((await settle(seeded.caseId, seeded.itemId)).statusCode).toBe(500);
    vi.restoreAllMocks();
    return seeded;
  }

  /** The order reaches the status it is invoiced at. */
  async function due(orderId: string): Promise<void> {
    const settings = h.container.resolve<{ get: (code: string, ...rest: unknown[]) => Promise<unknown> }>('settingsReadPort');
    const get = settings.get.bind(settings);
    vi.spyOn(settings, 'get').mockImplementation(async (code, ...rest) =>
      code === 'invoices.auto_issue.trigger_status' ? TRIGGER : get(code, ...rest),
    );
    await withSystemScope('test: the order status changed', () =>
      reactor().onOrderStatusChanged({ orderId, salesChannelId: randomUUID(), to: TRIGGER }),
    );
    vi.restoreAllMocks();
  }

  const documentsOf = (orderId: string) =>
    withSystemScope('test: read the documents', async () =>
      (await h.em().fork().find(Invoice, { orderId }, { orderBy: { createdAt: 'asc' } })).map((i) => [i.kind, i.total]),
    );
  const waitingOf = async (orderId: string) => {
    const res = await admin('GET', `/api/v1/admin/orders/${orderId}/deferred-invoice`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: unknown }).data;
  };

  it('refuses an operator, naming the return, and issues a proforma', async () => {
    const { orderId, reference, caseId } = await unfinishedCase();
    const refused = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(refused.statusCode, refused.body).toBe(409);
    const { error } = refused.json() as { error: { code: string; message: string; details: unknown } };
    expect(error.code).toBe('INVOICE_RETURN_UNFINISHED');
    expect(error.message).toContain(`Finish return ${reference} first`);
    expect(error.details).toEqual({ reference, returnCaseId: caseId });
    expect(await documentsOf(orderId)).toEqual([]);
    expect(await waitingOf(orderId)).toBeNull();

    expect((await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'proforma' })).statusCode).toBe(201);
  });

  it('defers the automatic invoice, shows the wait, and issues it by itself once the return is finished', async () => {
    const { orderId, reference, caseId, itemId } = await unfinishedCase();
    await due(orderId);
    await due(orderId);
    expect(await documentsOf(orderId)).toEqual([]);
    expect(await waitingOf(orderId)).toEqual({ returnCaseId: caseId, returnReference: reference, refusalCode: null, since: expect.any(String) });
    // Still open: a pass issues nothing and keeps the wait.
    await withSystemScope('test: the sweep', () => reactor().resumeAll());
    expect(await documentsOf(orderId)).toEqual([]);
    expect(await waitingOf(orderId)).not.toBeNull();

    const finished = await settle(caseId, itemId);
    expect(finished.statusCode, finished.body).toBe(200);
    await vi.waitFor(async () => expect((await documentsOf(orderId)).map(([kind]) => kind)).toEqual(['invoice', 'correction']), {
      timeout: 10_000,
      interval: 100,
    });
    expect(await waitingOf(orderId)).toBeNull();
    const refunds = await withSystemScope('test: read the refunds', () => h.em().fork().find(Refund, { returnCaseId: caseId }));
    expect(refunds.map((r) => r.amount)).toEqual(['50.00']);
  });

  it('issues it on the next pass when the settlement was dropped, which emits nothing', async () => {
    const { orderId, caseId } = await unfinishedCase();
    await due(orderId);
    await withSystemScope('test: the decision is dropped', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { settlementDecision: null, settlementDecidedAt: null }),
    );
    await withSystemScope('test: the sweep', () => reactor().resumeAll());
    expect((await documentsOf(orderId)).map(([kind]) => kind)).toEqual(['invoice']);
    expect(await waitingOf(orderId)).toBeNull();
    // A second pass issues nothing more.
    await withSystemScope('test: the sweep', () => reactor().resumeAll());
    expect(await documentsOf(orderId)).toHaveLength(1);
  });

  const dropDecision = (caseId: string) =>
    withSystemScope('test: the decision is dropped', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { settlementDecision: null, settlementDecidedAt: null }),
    );
  const dueAt = (orderId: string, at: string) =>
    h.em().getConnection().execute('update invoice_deferred_issues set created_at = ? where order_id = ?', [at, orderId]);
  const saleDateOf = async (orderId: string) =>
    (await withSystemScope('test: read the invoice', () => h.em().fork().findOneOrFail(Invoice, { orderId, kind: 'invoice' }))).saleDate;

  it('states the day it was due as the day of the sale, in the shop\'s time zone, past the end of a month', async () => {
    const swept = await unfinishedCase();
    await due(swept.orderId);
    // 1 December in Warsaw, still 30 November in UTC.
    await dueAt(swept.orderId, '2026-11-30T23:30:00Z');
    await dropDecision(swept.caseId);
    await withSystemScope('test: the sweep', () => reactor().resumeAll());
    expect(await saleDateOf(swept.orderId)).toBe('2026-12-01');

    // The same when an operator issues it by hand.
    const byHand = await unfinishedCase();
    await due(byHand.orderId);
    await dueAt(byHand.orderId, '2026-11-30T12:00:00Z');
    await dropDecision(byHand.caseId);
    expect((await admin('POST', `/api/v1/admin/orders/${byHand.orderId}/invoices`, { kind: 'invoice' })).statusCode).toBe(201);
    expect(await saleDateOf(byHand.orderId)).toBe('2026-11-30');
  });

  it('reads that day in the zone of the sales channel, not in the one returns are counted in (#3424)', async () => {
    const setReturnsZone = (zone: string) =>
      h.settings.adminService.setValueForAllChannels('returns.time_zone', zone, null, { actorAdminUserId: '00000000-0000-0000-0000-000000000000' });
    const { orderId, caseId } = await unfinishedCase();
    await due(orderId);
    // 1 December in Warsaw, the channel's zone; still 30 November in New York.
    await dueAt(orderId, '2026-12-01T03:30:00Z');
    await dropDecision(caseId);
    await setReturnsZone('America/New_York');
    try {
      await withSystemScope('test: the sweep', () => reactor().resumeAll());
      expect(await saleDateOf(orderId)).toBe('2026-12-01');
    } finally {
      await setReturnsZone('');
    }
  });

  it('shows why it is still not issued once no return is in the way, and holds back no other order', async () => {
    const [first, second] = [await unfinishedCase(), await unfinishedCase()];
    for (const { orderId, caseId } of [first, second]) {
      await due(orderId);
      await dropDecision(caseId);
    }
    // The longest waiting comes first, whatever its id.
    await dueAt(second.orderId, '2026-11-01T12:00:00Z');
    const service = h.container.resolve<{ handle: { invoiceService: { issue: (...args: unknown[]) => Promise<unknown> } } }>('invoices').handle
      .invoiceService;
    const issue = service.issue.bind(service);
    const asked: unknown[] = [];
    vi.spyOn(service, 'issue').mockImplementation(async (orderId, ...rest) => {
      asked.push(orderId);
      if (orderId === second.orderId) throw new HttpError(422, 'INVOICE_SELLER_DATA_MISSING', 'Seller data missing.');
      return issue(orderId, ...rest);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sweep = () => withSystemScope('test: the sweep', () => reactor().resumeAll());
    await sweep();
    await sweep();
    expect(asked).toEqual([second.orderId, first.orderId, second.orderId]);
    expect(warn.mock.calls.filter(([message]) => String(message).includes('not auto-invoiced'))).toHaveLength(1);
    expect(await documentsOf(first.orderId)).toHaveLength(1);
    expect(await waitingOf(second.orderId)).toMatchObject({ returnCaseId: null, refusalCode: 'INVOICE_SELLER_DATA_MISSING' });

    vi.restoreAllMocks();
    await sweep();
    expect(await documentsOf(second.orderId)).toHaveLength(1);
    expect(await waitingOf(second.orderId)).toBeNull();
  });

  it('issues at once when the return was finished while the wait was being written', async () => {
    const { orderId, caseId } = await unfinishedCase();
    const bus = h.container.resolve<CommandBus>('commandBus');
    const run = bus.run.bind(bus);
    vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (command.action === 'invoice.auto_issue_deferred') await dropDecision(caseId);
      return run(command);
    });
    await due(orderId);
    expect((await documentsOf(orderId)).map(([kind]) => kind)).toEqual(['invoice']);
    expect(await waitingOf(orderId)).toBeNull();
  });

  it('ends the wait when an operator issues the invoice first, and answers 404 for an unknown order', async () => {
    const { orderId, caseId } = await unfinishedCase();
    await due(orderId);
    await withSystemScope('test: the decision is dropped', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { settlementDecision: null, settlementDecidedAt: null }),
    );
    expect((await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' })).statusCode).toBe(201);
    expect(await waitingOf(orderId)).toBeNull();
    expect((await admin('GET', `/api/v1/admin/orders/${randomUUID()}/deferred-invoice`)).statusCode).toBe(404);
  });
});
