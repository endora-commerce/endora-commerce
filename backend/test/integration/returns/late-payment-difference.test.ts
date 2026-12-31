import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TransactionContext } from '@mikro-orm/core';
import type {
  AdminReturnRow,
  OrderAmountDue,
  OrderAmountDueReadPort,
  OrderReturnContextPort,
  PaymentReadPort,
  ReturnCaseDetail,
  SubmitWithdrawalResult,
} from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { AdminNotification, Order, Organization, Payment, ReturnCase } from '../../helpers/package-entities.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, fileCase, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Issue #3887 — a consumer's withdrawal from an unpaid order settled with nothing paid out ends its
 * deadline (#3757). A payment opened before can still take the full total, and the order then owes the
 * customer a difference (#3765). The withdrawal is listed again for that difference, with 14 days from
 * the day the payment was received, until its return is recorded on the order.
 */
describe('returns — the deadline for a difference a late payment left owed (#3887)', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  let business: ReturnsFixtureMember;
  let reader: Awaited<ReturnType<typeof seedCrmAdmin>>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    const em = h.em();
    const id = randomUUID();
    const personal = em.create(Organization, {
      id,
      name: `3887 Late payment ${id.slice(0, 8)}`,
      taxId: null,
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: true,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    } as never);
    await em.persist(personal).flush();
    await bindOrganizationsToFixtureChannelsSql(em, [id]);
    (personal as { path: string }).path = `/${id}/`;
    await em.flush();
    consumer = await makeMember(em, id, 'administrator', { label: 'Late3887' });
    business = await makeMember(em, await makeOrganization(em, '3887 Late payment company'), 'administrator', { label: 'Business3887' });
    reader = await seedCrmAdmin(h.em(), 'returns_reader_3887', ['returns:read']);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    reader.undo();
    await resetReturnGraph(h.em());
    releaseMembers();
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const at = (id: string, path = '') => `/api/v1/admin/returns/${id}${path}`;
  const detail = async (id: string) => ((await admin('GET', at(id))).json() as { data: ReturnCaseDetail }).data;
  const deadline = async (id: string) => (await detail(id)).reimbursement;
  const amountDue = async (orderId: string) =>
    ((await admin('GET', `/api/v1/admin/orders/${orderId}`)).json() as { data: { amountDue?: OrderAmountDue } }).data.amountDue;
  const tick = async (): Promise<void> => {
    const deps = h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps;
    await runWithoutTenantContext(() => runReturnsHousekeepingJob(deps));
  };
  const hasWork = async () => {
    const { passes } = h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps;
    return (await runWithoutTenantContext(() => Promise.all(passes.map((pass) => pass.hasWork(new Date()))))).some(Boolean);
  };
  const rung = async (id: string) =>
    (await h.em().fork().find(AdminNotification, { subjectId: id, kind: 'returns.reimbursement_due' }, { filters: false, orderBy: { createdAt: 'asc' } }))
      .filter((e) => e.targetAdminUserId === reader.adminUserId)
      .map((e) => e.titleMessage!.key.split('.').pop());
  /** The rows of the list under `states`, of the cases named. */
  const listed = async (ids: readonly string[], states = 'awaiting_goods,on_track,due_soon,overdue,payout_pending,settlement_unfinished') => {
    const res = await admin('GET', `/api/v1/admin/returns?pageSize=200&reimbursement=${states}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { rows: AdminReturnRow[] } }).data.rows.filter((r) => ids.includes(r.id));
  };

  /** A withdrawal from one unit of an unpaid order of 300.00, filed by `member`, received and settled with nothing paid out. */
  const settledUnpaid = async (opts: { member?: ReturnsFixtureMember; status?: string; refund?: { accountNumber: string; transferConsent: true } } = {}) => {
    const member = opts.member ?? consumer;
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      organizationId: member.organizationId,
      placedByCustomerAccountId: member.id,
      status: opts.status ?? 'completed',
      paymentStatus: 'awaiting_payment',
    });
    // Paid on delivery: a transfer is how such money goes back, so the form takes an account number.
    if (opts.refund) {
      await h.em().fork().nativeUpdate(Order, { id: orderId }, { paymentMethodSnapshot: { code: 'cod', name: 'COD', kind: 'pickup' } } as never, {
        filters: false,
      });
    }
    const res = await asMember(h, member, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: member.email,
      scope: 'lines',
      lines: [{ orderItemId: itemIds[0]!, quantity: 1 }],
      confirm: true,
      ...(opts.refund ? { refund: opts.refund } : {}),
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: SubmitWithdrawalResult }).data.returnCase.id;
    expect((await admin('POST', at(id, '/authorize'))).statusCode).toBe(200);
    expect((await admin('POST', at(id, '/transition'), { to: 'received' })).statusCode).toBe(200);
    const settled = await admin('POST', at(id, '/settlement'), { resolutionType: 'refund', lines: [], paymentNotRecorded: 'amount_due_lowered' });
    expect(settled.statusCode, settled.body).toBe(200);
    expect((await detail(id)).amountDueLowered).toBe(100);
    return { id, orderId };
  };
  /**
   * A payment opened before the settlement takes the full total `daysAgo` days ago, pays the order, and
   * is announced as `payments` announces it once committed; the judgement it starts is waited for.
   */
  const latePayment = async (orderId: string, daysAgo: number, amount = '300.00', announced = true) => {
    const paidAt = new Date(Date.now() - daysAgo * DAY);
    const paymentId = await withSystemScope('test: a late payment', async () => {
      const em = h.em().fork();
      const payment = em.create(Payment, { orderId, paymentMethodId: randomUUID(), status: 'paid', amount, currency: 'PLN', paidAt } as never);
      await em.flush();
      return (payment as { id: string }).id;
    });
    await h.em().getConnection().execute('update "orders" set "payment_status" = \'paid\' where "id" = ?', [orderId]);
    // Lost: the process restarted, or `returns` was off when it was announced.
    if (!announced) return paidAt;
    const bus = h.container.resolve<EventBus>('eventBus');
    // Handlers run one after the other: one subscribed now runs once those before it have settled.
    const judged = new Promise<void>((resolve) => {
      const off = bus.on('payment.received.v1', () => {
        off();
        resolve();
      });
    });
    bus.emit('payment.received.v1', { eventId: randomUUID(), occurredAt: new Date().toISOString(), orderId, paymentId, adapter: 'test', externalReference: null, attemptNo: 1 } as never);
    await judged;
    return paidAt;
  };
  const giveBack = async (orderId: string, amount: number) => {
    const res = await admin('POST', `/api/v1/admin/orders/${orderId}/overpayment-returns`, { amount, returnedOn: new Date().toISOString().slice(0, 10) });
    expect(res.statusCode, res.body).toBe(200);
  };
  /** The return records of the order, oldest first. */
  const recordsOf = async (orderId: string) => (await amountDue(orderId))?.overpaymentReturns ?? [];
  const withdrawRecord = async (orderId: string, recordId: string) => {
    const res = await admin('DELETE' as never, `/api/v1/admin/orders/${orderId}/overpayment-returns/${recordId}`);
    expect(res.statusCode, res.body).toBe(200);
  };
  /** Moves the settlement of a case, and the deadline of its difference, `days` days into the past. */
  const settledDaysAgo = (id: string, days: number) =>
    h.em().getConnection().execute(
      `update "return_cases" set "resolved_at" = ?, "difference_due_at" = case when "difference_due_at" is null then null else ?::timestamptz end where "id" = ?`,
      [new Date(Date.now() - days * DAY), new Date(Date.now() - days * DAY), id],
    );
  /** What a pass may write on a case: the row as stored, and its audit entries. */
  const footprint = async (id: string) => {
    const [row] = await h.em().getConnection().execute<Array<Record<string, unknown>>>(
      `select "updated_at", "reimbursement_notified_state", "difference_owed", "difference_due_at", "nothing_owed" from "return_cases" where "id" = ?`,
      [id],
    );
    const audit = await withSystemScope('test: read the audit log', () => h.em().fork().count(AuditLogEntry, { objectId: id }));
    return { row, audit };
  };
  /** Days from `from` to the deadline: 14 to the end of the day, plus a weekend at most. */
  const daysTo = (dueAt: string, from: Date) => (Date.parse(dueAt) - from.getTime()) / DAY;

  it('lists the withdrawal again for the difference, 14 days from the day the payment was received, and rings the bell', async () => {
    const { id, orderId } = await settledUnpaid();
    const ended = (await deadline(id))!;
    expect(ended).toMatchObject({ state: 'reimbursed' });
    expect(ended).not.toHaveProperty('differenceOwed');
    await tick();
    expect(await listed([id])).toEqual([]);

    const paidAt = await latePayment(orderId, 20);
    expect((await amountDue(orderId))?.overpaid).toEqual({ paid: 300, owed: 100 });
    // The case says so at once; the list and the bell within the hour.
    const shown = (await deadline(id))!;
    expect(shown).toMatchObject({ state: 'overdue', pastDue: true, differenceOwed: 100, differencePaidAt: paidAt.toISOString() });
    expect(daysTo(shown.dueAt, paidAt)).toBeGreaterThanOrEqual(14);
    expect(daysTo(shown.dueAt, paidAt)).toBeLessThan(17.1);
    expect(shown.dueAt).not.toBe(ended.dueAt);
    expect(await hasWork()).toBe(true);

    await tick();
    const [row] = await listed([id], 'overdue,due_soon,payout_pending,settlement_unfinished');
    expect(row?.reimbursement).toEqual({ state: 'overdue', dueAt: shown.dueAt, pastDue: true, differenceOwed: 100 });
    // The list's own amount stays what the settlement did.
    expect(row?.refundLowered).toMatchObject({ amount: 100, what: 'amount_due', givenBack: 0 });
    expect(await rung(id)).toEqual(['overdue']);
    await tick();
    expect(await rung(id)).toEqual(['overdue']);
    expect((await listed([id], 'overdue'))[0]?.id).toBe(id);
    // Sorted by the deadline that runs.
    const sorted = await admin('GET', '/api/v1/admin/returns?pageSize=200&reimbursement=overdue&sort=reimbursementDueAt:asc');
    expect(sorted.statusCode, sorted.body).toBe(200);
  });

  it('keeps a partly returned difference listed for the rest, and lets a fully returned one leave by itself', async () => {
    const { id, orderId } = await settledUnpaid();
    await latePayment(orderId, 20);
    await tick();
    expect(await rung(id)).toEqual(['overdue']);

    await giveBack(orderId, 40);
    expect((await deadline(id))?.differenceOwed).toBe(60);
    await tick();
    expect((await listed([id]))[0]?.reimbursement).toMatchObject({ state: 'overdue', differenceOwed: 60 });

    await giveBack(orderId, 60);
    expect(await deadline(id)).toMatchObject({ state: 'reimbursed' });
    expect(await deadline(id)).not.toHaveProperty('differenceOwed');
    await tick();
    expect(await listed([id])).toEqual([]);
    // The bell says nothing more, and the pass has nothing left to look at for it.
    await tick();
    expect(await rung(id)).toEqual(['overdue']);
    const stored = await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
    expect([stored.differenceOwed ?? null, stored.nothingOwed]).toEqual([null, false]);
  });

  it('waits for the goods on top, when they still have to come back', async () => {
    // Nothing of the order had left the shop, so nothing was awaited when it was settled.
    const { id, orderId } = await settledUnpaid({ status: 'new' });
    const paidAt = await latePayment(orderId, 1);
    await tick();
    const [row] = await listed([id], 'on_track');
    expect(row?.reimbursement).toMatchObject({ state: 'on_track', differenceOwed: 100 });
    expect(daysTo(row!.reimbursement!.dueAt, paidAt)).toBeGreaterThanOrEqual(14);

    // The goods had been sent after all: the refund may wait for them.
    expect((await admin('PUT', at(id, '/goods-not-expected'), { reason: null })).statusCode).toBe(200);
    expect(await deadline(id)).toMatchObject({ state: 'awaiting_goods', differenceOwed: 100 });
    expect((await listed([id], 'awaiting_goods'))[0]?.reimbursement).toMatchObject({ state: 'awaiting_goods', differenceOwed: 100 });
    expect(await listed([id], 'on_track,due_soon,overdue')).toEqual([]);
  });

  it('leaves a company’s order and a case settled with a payout as they were', async () => {
    // A company has no withdrawal: its return is settled the same way, and has no deadline.
    const order = await seedReturnableOrder(h.em(), {
      organizationId: business.organizationId,
      placedByCustomerAccountId: business.id,
      paymentStatus: 'awaiting_payment',
    });
    const companyCase = await fileCase(h, business, order);
    expect((await admin('POST', at(companyCase, '/authorize'))).statusCode).toBe(200);
    expect((await admin('POST', at(companyCase, '/transition'), { to: 'received' })).statusCode).toBe(200);
    const lowered = await admin('POST', at(companyCase, '/settlement'), { resolutionType: 'refund', lines: [], paymentNotRecorded: 'amount_due_lowered' });
    expect(lowered.statusCode, lowered.body).toBe(200);
    const company = { id: companyCase, orderId: order.orderId };
    await latePayment(company.orderId, 20);
    expect((await amountDue(company.orderId))?.overpaid?.owed).toBeGreaterThan(0);
    expect((await detail(company.id)).reimbursement).toBeUndefined();

    // The operator stated that the money did arrive and it was paid out: another payment owes no deadline here.
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      paymentStatus: 'awaiting_payment',
    });
    const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: consumer.email,
      scope: 'lines',
      lines: [{ orderItemId: itemIds[0]!, quantity: 1 }],
      confirm: true,
    });
    const paidOut = (res.json() as { data: SubmitWithdrawalResult }).data.returnCase.id;
    expect((await admin('POST', at(paidOut, '/authorize'))).statusCode).toBe(200);
    expect((await admin('POST', at(paidOut, '/transition'), { to: 'received' })).statusCode).toBe(200);
    const settled = await admin('POST', at(paidOut, '/settlement'), {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      paymentNotRecorded: 'payment_received',
      lines: [],
    });
    expect(settled.statusCode, settled.body).toBe(200);
    await tick();
    const before = [await deadline(paidOut), (await listed([paidOut]))[0]?.reimbursement];
    await latePayment(orderId, 20);

    await tick();
    expect(await listed([company.id])).toEqual([]);
    // Its payout is still to be confirmed, as before the payment: no difference is counted beside it.
    expect([await deadline(paidOut), (await listed([paidOut]))[0]?.reimbursement]).toEqual(before);
    expect(await deadline(paidOut)).not.toHaveProperty('differenceOwed');
    expect(await rung(company.id)).toEqual([]);
  });

  it('does not bring back the refund account number of an erased customer (#3876)', async () => {
    const TYPED = '61 1090 1014 0000 0712 1981 2874';
    const placer = await makeMember(h.em().fork(), consumer.organizationId, 'member', { label: 'Erased3887' });
    const { id, orderId } = await settledUnpaid({ member: placer, refund: { accountNumber: TYPED, transferConsent: true } });
    const numberOf = async () => (await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false })).refundAccountNumber ?? null;
    expect(await numberOf()).not.toBeNull();
    // Settled with nothing paid out, so no transfer follows: the number goes with the rest.
    await (h.container.resolve('returnsErasureService') as ReturnErasureService).eraseForAccount(placer.id);
    expect(await numberOf()).toBeNull();

    await latePayment(orderId, 20);
    await tick();
    // The difference is owed and listed, and the number does not come back.
    expect((await listed([id]))[0]?.reimbursement).toMatchObject({ state: 'overdue', differenceOwed: 100 });
    expect(await numberOf()).toBeNull();
    expect((await detail(id)).refundAccountWritable).toBe(false);
  });
  describe('the hourly pass, whatever became of the announcement (#3887)', () => {
    it('lists a payment that was never announced at the next pass', async () => {
      const { id, orderId } = await settledUnpaid();
      await latePayment(orderId, 20, '300.00', false);
      expect(await listed([id])).toEqual([]);
      expect(await hasWork()).toBe(true);
      await tick();
      expect((await listed([id]))[0]?.reimbursement).toMatchObject({ state: 'overdue', differenceOwed: 100 });
      expect(await rung(id)).toEqual(['overdue']);
    });

    it('lists the difference again when the record of its return is withdrawn', async () => {
      const { id, orderId } = await settledUnpaid();
      await latePayment(orderId, 20);
      await giveBack(orderId, 100);
      await tick();
      expect(await listed([id])).toEqual([]);
      await withdrawRecord(orderId, (await recordsOf(orderId))[0]!.id);
      await tick();
      expect((await listed([id]))[0]?.reimbursement).toMatchObject({ state: 'overdue', differenceOwed: 100 });
    });

    it('does not read a case settled more than 60 days ago, nor a difference due more than 60 days ago', async () => {
      // Settled long ago, and paid without an announcement since.
      const old = await settledUnpaid();
      await settledDaysAgo(old.id, 61);
      await latePayment(old.orderId, 1, '300.00', false);
      // Its difference was due long ago and returned; the record is withdrawn without anything else.
      const returned = await settledUnpaid();
      await latePayment(returned.orderId, 90);
      await giveBack(returned.orderId, 100);
      await tick();
      await settledDaysAgo(returned.id, 91);
      await h.em().getConnection().execute(`update "return_cases" set "difference_due_at" = ? where "id" = ?`, [new Date(Date.now() - 61 * DAY), returned.id]);
      await withdrawRecord(returned.orderId, (await recordsOf(returned.orderId))[0]!.id);
      // A case inside the window is read, so the pass did run.
      const recent = await settledUnpaid();
      await latePayment(recent.orderId, 1, '300.00', false);

      const read = vi.spyOn(h.container.resolve<OrderAmountDueReadPort>('orderAmountDueReadPort'), 'findByOrderId');
      await tick();
      const orders = read.mock.calls.map(([orderId]) => orderId);
      expect(orders).toContain(recent.orderId);
      expect(orders).not.toContain(old.orderId);
      expect(orders).not.toContain(returned.orderId);
      expect(await listed([old.id, returned.id])).toEqual([]);
    });

    it('writes nothing when a pass finds nothing new', async () => {
      const owed = await settledUnpaid();
      await latePayment(owed.orderId, 20);
      const unpaid = await settledUnpaid();
      await tick();
      const before = [await footprint(owed.id), await footprint(unpaid.id)];
      expect(before[0]!.row).toMatchObject({ reimbursement_notified_state: 'overdue', difference_owed: '100.00' });
      await tick();
      expect([await footprint(owed.id), await footprint(unpaid.id)]).toEqual(before);
    });

    it('reads the order, its payments and the settings before it takes the row lock', async () => {
      const { id, orderId } = await settledUnpaid();
      await latePayment(orderId, 20, '300.00', false);
      const inTransaction: Array<[string, boolean]> = [];
      const record = <T extends object>(name: string, port: T, method: keyof T & string) => {
        const original = (port[method] as (...args: unknown[]) => unknown).bind(port);
        vi.spyOn(port, method as never).mockImplementation(((...args: unknown[]) => {
          if (args[0] === orderId) inTransaction.push([name, TransactionContext.getEntityManager()?.isInTransaction() ?? false]);
          return original(...args);
        }) as never);
      };
      record('amountDue', h.container.resolve<OrderAmountDueReadPort>('orderAmountDueReadPort'), 'findByOrderId');
      record('payments', h.container.resolve<PaymentReadPort>('paymentReadPort'), 'listByOrderId');
      record('order', h.container.resolve<OrderReturnContextPort>('orderReturnContextPort'), 'getReturnContext');
      await tick();
      expect((await listed([id]))[0]?.reimbursement).toMatchObject({ differenceOwed: 100 });
      expect(new Set(inTransaction.map(([name]) => name))).toEqual(new Set(['amountDue', 'payments', 'order']));
      expect(inTransaction.filter(([, inside]) => inside)).toEqual([]);
    });
  });
});
