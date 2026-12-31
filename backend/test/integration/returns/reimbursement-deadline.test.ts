import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import type { AdminReturnRow, OrderCommandPort, ReturnCaseDetail, ReturnCaseSummary, SettlementPrefill, SubmitWithdrawalResult, WithdrawalAvailability } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminNotification, Organization } from '../../helpers/package-entities.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import {
  asMember,
  errorOf,
  fileCase,
  makeMember,
  makeOrganization,
  orderPlacedBy,
  releaseMembers,
  type ReturnsFixtureMember,
} from './organization-fixtures.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/** Ends the transaction the migration is run in, once it was read. */
class RolledBack extends Error {}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Issue #905 — a consumer who withdrew is reimbursed within 14 days. The case
 * and the list say by when and what it waits for; the list's filter reads the
 * database, the state is computed, and the two have to agree.
 */
describe('returns — the deadline to reimburse a consumer withdrawal (#905)', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  let business: ReturnsFixtureMember;
  let reader: Awaited<ReturnType<typeof seedCrmAdmin>>;
  let outsider: Awaited<ReturnType<typeof seedCrmAdmin>>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    const em = h.em();
    const id = randomUUID();
    const personal = em.create(Organization, {
      id,
      name: `905 Deadline ${id.slice(0, 8)}`,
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
    consumer = await makeMember(em, id, 'administrator', { label: 'Deadline905' });
    business = await makeMember(em, await makeOrganization(em, '905 Deadline Company'), 'administrator', { label: 'Business905' });
    reader = await seedCrmAdmin(h.em(), 'returns_reader_905', ['returns:read']);
    outsider = await seedCrmAdmin(h.em(), 'orders_only_905', ['orders:read']);
  });
  afterAll(async () => {
    reader.undo();
    outsider.undo();
    await resetReturnGraph(h.em());
    releaseMembers();
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const at = (id: string, path = '') => `/api/v1/admin/returns/${id}${path}`;
  const file = async (member = consumer): Promise<string> => fileCase(h, member, await orderPlacedBy(h.em(), member));
  const detail = async (id: string) => ((await admin('GET', at(id))).json() as { data: ReturnCaseDetail }).data;
  const deadline = async (id: string) => (await detail(id)).reimbursement;
  const move = async (id: string, to: string) => {
    const res = await admin('POST', at(id, '/transition'), { to });
    expect(res.statusCode, res.body).toBe(200);
  };
  const received = async (id: string) => {
    expect((await admin('POST', at(id, '/authorize'))).statusCode).toBe(200);
    await move(id, 'received');
  };
  const settle = async (id: string) => {
    const rc = await detail(id);
    const res = await admin('POST', at(id, '/settlement'), {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      createCorrectiveInvoice: false,
      lines: rc.items.map((i) => ({ returnCaseItemId: i.id, approvedRefundAmount: i.defaultRefundAmount })),
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const dueIn = (id: string, ms: number) =>
    h.em().getConnection().execute('update "return_cases" set "reimbursement_due_at" = ? where "id" = ?', [new Date(Date.now() + ms), id]);
  const list = async (query: string) => {
    const res = await admin('GET', `/api/v1/admin/returns?pageSize=200&${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { rows: AdminReturnRow[] } }).data.rows;
  };
  const audited = (id: string, action: string) =>
    withSystemScope('test: read the audit log', async () =>
      (await h.em().fork().find(AuditLogEntry, { objectId: id, action }, { orderBy: { actedAt: 'asc' } })).map((e) => [e.stateBefore, e.stateAfter]),
    );

  it('counts 14 days from the filing, for a consumer only, and does not show it to the buyer', async () => {
    const id = await file();
    const shown = (await deadline(id))!;
    expect(shown).toMatchObject({ state: 'awaiting_goods', pastDue: false, receivedNote: null, excluded: null });
    const days = (Date.parse(shown.dueAt) - Date.parse(shown.receivedAt!)) / DAY;
    // To the end of the 14th day, and over a weekend.
    expect(days).toBeGreaterThanOrEqual(14);
    expect(days).toBeLessThan(17.1);
    expect(await deadline(await file(business))).toBeUndefined();
    const buyer = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: { b2b_session: consumer.cookie } });
    expect(buyer.body).not.toContain('reimbursement');
  });

  /** A case the withdrawal function files, on an order in `status`. */
  const withdraw = async (status = 'completed') =>
    withdrawFrom((await seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id, status })).orderId);
  const withdrawFrom = async (orderId: string, lines?: ReadonlyArray<{ orderItemId: string; quantity: number }>) => {
    const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: consumer.email,
      scope: lines ? 'lines' : 'whole_order',
      ...(lines ? { lines } : {}),
      confirm: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain('reimbursement');
    return (res.json() as { data: SubmitWithdrawalResult }).data.returnCase.id;
  };

  it('counts the deadline of a case the withdrawal function files', async () => {
    const shown = (await deadline(await withdraw()))!;
    expect(shown).toMatchObject({ state: 'awaiting_goods', pastDue: false, goodsNotExpected: false });
    expect(Date.parse(shown.dueAt) - Date.parse(shown.receivedAt!)).toBeGreaterThanOrEqual(14 * DAY);
  });

  it('does not wait for goods when nothing of the order had been started', async () => {
    const [early, waiting] = [await withdraw('new'), await withdraw()];
    const shownIn = async (filter: string) =>
      (await list(`reimbursement=${filter}`)).filter((r) => [early, waiting].includes(r.id)).map((r) => [r.id, r.reimbursement?.state]);
    expect(await deadline(early)).toMatchObject({ state: 'on_track', goodsNotExpected: true });
    expect(await shownIn('on_track')).toEqual([[early, 'on_track']]);
    expect(await shownIn('awaiting_goods')).toEqual([[waiting, 'awaiting_goods']]);

    // What *Refunds due to consumers* in the command palette opens.
    const attention = 'overdue,due_soon,payout_pending,settlement_unfinished';
    for (const [ms, state] of [[2 * DAY, 'due_soon'], [-DAY, 'overdue']] as const) {
      for (const id of [early, waiting]) await dueIn(id, ms);
      expect(await shownIn(attention)).toEqual([[early, state]]);
      await tick();
      expect((await rung(early)).at(-1)).toBe(state);
    }
    expect(await rung(early)).toEqual(['due_soon', 'overdue']);
    // Not that the refund is due: only whether the goods come back.
    expect(await rung(waiting)).toEqual(['goods_unknown']);
    expect(await hasWork()).toEqual([false, false, false, false]);

    // The goods had been sent after all, and came back.
    expect((await admin('POST', at(early, '/shipments'), { direction: 'inbound', externalReference: 'TRACK-EARLY' })).statusCode).toBeLessThan(300);
    expect(await deadline(early)).toMatchObject({ state: 'overdue', goodsNotExpected: false });
  });

  /** An order's status moved through the Command every change runs. */
  const moveOrder = async (orderId: string, to: string, caller?: string) => {
    const orders = h.container.resolve('orderCommandPort') as OrderCommandPort;
    const outcome = await withSystemScope('test: move the order', () => orders.applyStatus(orderId, { to }, caller ? { source: caller } : {}));
    expect(outcome, to).toMatchObject({ applied: true });
  };
  const openOrder = async () =>
    (await seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id, status: 'new' })).orderId;
  const shipment = (orderId: string, status: string) =>
    h.em().getConnection().execute(
      `insert into "shipments" ("id", "order_id", "delivery_method_id", "status", "attempt_no", "created_at", "updated_at") values (?, ?, ?, ?, 1, now(), now())`,
      [randomUUID(), orderId, randomUUID(), status],
    );

  it('expects no goods only of an order nobody has worked on and nothing was sent for', async () => {
    const paid = await openOrder();
    await moveOrder(paid, 'paid', 'payment');
    const failed = await openOrder();
    await shipment(failed, 'failure');
    for (const order of [paid, failed]) expect(await deadline(await withdrawFrom(order))).toMatchObject({ state: 'on_track', goodsNotExpected: true, goodsStatement: null });

    const started = await openOrder();
    await moveOrder(started, 'paid', 'payment');
    await moveOrder(started, 'processing');
    const [shipped, sentByHand] = [await openOrder(), await openOrder()];
    await shipment(shipped, 'success');
    await shipment(sentByHand, 'pending_manual');
    const noHistory = await openOrder();
    await h.em().getConnection().execute(`update "orders" set "status" = 'ready_to_ship' where "id" = ?`, [noHistory]);
    for (const order of [started, shipped, sentByHand, noHistory]) {
      expect(await deadline(await withdrawFrom(order))).toMatchObject({ state: 'awaiting_goods', goodsNotExpected: false });
    }

    // With `shipments` off, the order alone decides.
    const alone = await openOrder();
    await shipment(alone, 'success');
    await withModuleOff('shipments', 'deactivated', async () => {
      expect(await deadline(await withdrawFrom(alone))).toMatchObject({ goodsNotExpected: true });
    });
  });

  it('goes by what an operator says about the goods, also on the page of the consumer', async () => {
    const id = await withdraw();
    const say = (reason: string | null) => admin('PUT', at(id, '/goods-not-expected'), { reason });
    const buyer = async () =>
      ((await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: { b2b_session: consumer.cookie } })).json() as { data: ReturnCaseDetail }).data;
    expect((await buyer()).nothingToSendBack).toBeUndefined();
    await dueIn(id, -DAY);
    expect(await deadline(id)).toMatchObject({ state: 'awaiting_goods', pastDue: true });

    expect((await say(' ')).statusCode).toBe(400);
    expect((await say('Out of stock, never sent to Ewa')).statusCode).toBe(200);
    // The 14 days count at once.
    expect(await deadline(id)).toMatchObject({
      state: 'overdue',
      goodsNotExpected: true,
      goodsStatement: { notExpected: true, reason: 'Out of stock, never sent to Ewa', by: expect.any(String) as string, at: expect.any(String) as string },
    });
    const shown = await buyer();
    expect(shown.nothingToSendBack).toBe(true);
    expect(JSON.stringify(shown)).not.toContain('Out of stock');
    // The same answer again changes nothing.
    expect((await say('Out of stock, never sent to Ewa')).statusCode).toBe(200);

    expect((await say(null)).statusCode).toBe(200);
    expect(await deadline(id)).toMatchObject({ state: 'awaiting_goods', goodsNotExpected: false, goodsStatement: { notExpected: false, reason: '' } });
    expect((await buyer()).nothingToSendBack).toBeUndefined();
    expect(await audited(id, 'return_case.goods_not_expected.set')).toEqual([
      [{ goodsNotExpected: false, hasReason: false }, { goodsNotExpected: true, hasReason: true }],
      [{ goodsNotExpected: true, hasReason: true }, { goodsNotExpected: false, hasReason: false }],
    ]);

    // The opposite mistake: the shop thought nothing had left.
    const early = await withdraw('new');
    expect((await admin('PUT', at(early, '/goods-not-expected'), { reason: null })).statusCode).toBe(200);
    expect(await deadline(early)).toMatchObject({ state: 'awaiting_goods', goodsNotExpected: false });

    await received(id);
    const late = await say('Nothing was sent');
    expect(late.statusCode).toBe(422);
    expect(errorOf(late)).toMatchObject({ details: { code: 'goods_on_record' } });
    expect((await admin('PUT', at(await file(business), '/goods-not-expected'), { reason: 'x' })).statusCode).toBe(422);
  });

  it('asks once, two days before the deadline, whether goods come back', async () => {
    const [asked, said, far, came] = [await withdraw(), await withdraw(), await withdraw(), await withdraw()];
    expect((await admin('PUT', at(said, '/goods-not-expected'), { reason: 'Never sent' })).statusCode).toBe(200);
    expect((await admin('PUT', at(said, '/goods-not-expected'), { reason: null })).statusCode).toBe(200);
    await received(came);
    for (const id of [asked, said]) await dueIn(id, 2 * DAY - 60_000);
    await dueIn(far, 2 * DAY + 60 * 60_000);
    await dueIn(came, 5 * DAY);
    await tick();
    await tick();
    expect(await rung(asked)).toEqual(['goods_unknown']);
    for (const id of [said, far, came]) expect(await rung(id)).toEqual([]);
    expect(await hasWork()).toEqual([false, false, false, false]);

    await dueIn(asked, -DAY);
    await tick();
    expect(await rung(asked)).toEqual(['goods_unknown']);
    // They came: the refund is due, and the bell says so.
    await dueIn(asked, DAY);
    await received(asked);
    await tick();
    expect(await rung(asked)).toEqual(['goods_unknown', 'due_soon']);
  });

  it('pays nothing out for a transfer order withdrawn from before it was paid (#3757)', async () => {
    const { orderId } = await seedReturnableOrder(h.em(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      status: 'new',
      paymentStatus: 'awaiting_payment',
    });
    const id = await withdrawFrom(orderId);
    // Nothing was paid, so nothing is due, also after the date.
    const listed = async () => (await list('reimbursement=overdue,on_track,due_soon')).some((r) => r.id === id);
    const { dueAt } = (await deadline(id))!;
    expect(await deadline(id)).toMatchObject({ state: null, nothingOwed: true, pastDue: false });
    // Issue #3800 — both lists and the consumer's page say so, and name no sum as expected.
    const buyers = async (path: string) =>
      ((await h.app.inject({ method: 'GET', url: `/api/v1/returns${path}`, cookies: { b2b_session: consumer.cookie } })).json() as { data: never }).data;
    const shown = async (): Promise<Array<ReturnCaseSummary | undefined>> => [
      (await list('')).find((r) => r.id === id),
      (await buyers('') as ReturnCaseSummary[]).find((r) => r.id === id),
      await buyers(`/${id}`) as ReturnCaseSummary,
    ];
    for (const row of await shown()) {
      expect(row).toMatchObject({ nothingOwed: true });
      expect(row).not.toHaveProperty('expectedRefundAmount');
    }
    await dueIn(id, -DAY);
    await tick();
    expect(await rung(id)).toEqual([]);
    expect(await listed()).toBe(false);
    // The money arrives after all: the deadline is back, from the same day. Then it turns out it did not.
    const paid = (status: string) => h.em().getConnection().execute('update "orders" set "payment_status" = ? where "id" = ?', [status, orderId]);
    await h.em().getConnection().execute('update "return_cases" set "reimbursement_due_at" = ? where "id" = ?', [dueAt, id]);
    await paid('paid');
    expect(await deadline(id)).toMatchObject({ state: 'on_track', dueAt });
    expect((await deadline(id))!.nothingOwed).toBeUndefined();
    await tick();
    expect(await listed()).toBe(true);
    for (const row of await shown()) {
      expect(row!.expectedRefundAmount).toBeGreaterThan(0);
      expect(row).not.toHaveProperty('nothingOwed');
    }
    await paid('awaiting_payment');
    await dueIn(id, -DAY);
    await tick();
    expect(await rung(id)).toEqual([]);
    expect(await listed()).toBe(false);
    await received(id);
    const prefill = ((await admin('GET', at(id, '/settlement'))).json() as { data: SettlementPrefill }).data;
    expect(prefill.paymentNotRecorded).toBe(true);
    const refund = (extra: object) => admin('POST', at(id, '/settlement'), { resolutionType: 'refund', lines: [], ...extra });
    const refused = await refund({ refundPaymentMethodId: SEED_PAYMENT_METHOD_ID });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(errorOf(refused)?.code).toBe('RETURN_PAYMENT_NOT_RECORDED');
    const settled = await refund({ paymentNotRecorded: 'amount_due_lowered' });
    expect(settled.statusCode, settled.body).toBe(200);
    const after = await detail(id);
    expect(after.amountDueLowered).toBe(after.totalRefundAmount);
    expect(after.refundPayout).toBeUndefined();
    expect(after.reimbursement).toMatchObject({ state: 'reimbursed' });
    // The lists say what the settlement did: it lowered the amount to pay and gave nothing back.
    for (const row of await shown()) {
      expect(row).toMatchObject({ refundLowered: { amount: after.totalRefundAmount, what: 'amount_due', givenBack: 0 } });
    }
    // Issue #3887 — for 60 days the hourly pass looks for a payment that took the full total after all;
    // moved out of that window, so the passes below are judged on what they are about.
    await h.em().getConnection().execute('update "return_cases" set "resolved_at" = ? where "id" = ?', [new Date(Date.now() - 61 * DAY), id]);
  });

  it('says of a settled case that its order still holds the goods, until it is cancelled or they are known to have been out (#3864)', async () => {
    const place = () =>
      seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id, status: 'new' });
    const settledFrom = async (orderId: string, lines?: ReadonlyArray<{ orderItemId: string; quantity: number }>) => {
      const id = await withdrawFrom(orderId, lines);
      await received(id);
      expect((await detail(id)).orderToCancel).toBeUndefined();
      await settle(id);
      return id;
    };

    const { orderId } = await place();
    const id = await settledFrom(orderId);
    expect((await detail(id)).orderToCancel).toBe(true);
    const buyer = await asMember(h, consumer, 'GET', `/api/v1/returns/${id}`);
    expect(buyer.body).not.toContain('orderToCancel');
    await moveOrder(orderId, 'cancelled');
    expect((await detail(id)).orderToCancel).toBeUndefined();

    // Something is left to deliver.
    const partly = await place();
    expect((await detail(await settledFrom(partly.orderId, [{ orderItemId: partly.itemIds[1]!, quantity: 1 }]))).orderToCancel).toBeUndefined();

    // The goods went out: there is a shipment.
    const sent = await place();
    const sentCase = await settledFrom(sent.orderId);
    await shipment(sent.orderId, 'success');
    expect((await detail(sentCase)).orderToCancel).toBeUndefined();

    // A completed order has nothing reserved.
    const done = await seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id });
    expect((await detail(await settledFrom(done.orderId))).orderToCancel).toBeUndefined();
  });

  it('takes the money as received where another refund of the order was paid out (#905)', async () => {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      paymentStatus: 'awaiting_payment',
    });
    const first = await withdrawFrom(orderId, [{ orderItemId: itemIds[1]!, quantity: 1 }]);
    await received(first);
    const settled = await admin('POST', at(first, '/settlement'), {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      paymentNotRecorded: 'payment_received',
      lines: [],
    });
    expect(settled.statusCode, settled.body).toBe(200);
    expect((await deadline(await withdrawFrom(orderId)))!.nothingOwed).toBeUndefined();
  });

  it('tells the withdrawal form when nothing was paid for the order, by the same rule (#905)', async () => {
    const availability = async (orderId: string) => {
      const res = await asMember(h, consumer, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: WithdrawalAvailability }).data;
    };
    const unpaid = await seedReturnableOrder(h.em(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      paymentStatus: 'awaiting_payment',
    });
    expect((await availability(unpaid.orderId)).nothingPaid).toBe(true);
    // The money arrives: the form says that it comes back again.
    await h.em().getConnection().execute('update "orders" set "payment_status" = ? where "id" = ?', ['paid', unpaid.orderId]);
    expect(await availability(unpaid.orderId)).not.toHaveProperty('nothingPaid');
    const paid = await seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id });
    expect(await availability(paid.orderId)).not.toHaveProperty('nothingPaid');
    // A refund of another case of the order was paid out: the operator said that the money had arrived.
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      paymentStatus: 'awaiting_payment',
    });
    const first = await withdrawFrom(orderId, [{ orderItemId: itemIds[1]!, quantity: 1 }]);
    await received(first);
    const settled = await admin('POST', at(first, '/settlement'), {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      paymentNotRecorded: 'payment_received',
      lines: [],
    });
    expect(settled.statusCode, settled.body).toBe(200);
    expect(await availability(orderId)).not.toHaveProperty('nothingPaid');
  });

  it('receives nothing when nothing ever left the shop, and still takes goods that come after all (#905)', async () => {
    const buyers = async (id: string) =>
      ((await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: { b2b_session: consumer.cookie } })).json() as { data: ReturnCaseDetail }).data;
    const receivedAt = async (id: string) =>
      (await h.em().getConnection().execute<Array<{ at: Date | null }>>('select "goods_received_at" as at from "return_cases" where "id" = ?', [id]))[0]!.at;
    const id = await withdraw('new');
    await received(id);
    expect(await receivedAt(id)).toBeNull();
    // The way to the settlement only: the consumer does not read that their goods came.
    expect(await buyers(id)).toMatchObject({ nothingToSendBack: true, statusLabel: 'Authorized' });
    expect(await deadline(id)).toMatchObject({ state: 'on_track', goodsNotExpected: true });

    const back = await admin('PUT', at(id, '/goods-not-expected'), { reason: null });
    expect(back.statusCode, back.body).toBe(200);
    expect(await deadline(id)).toMatchObject({ state: 'awaiting_goods' });
    const parcel = await admin('POST', at(id, '/shipments'), { direction: 'inbound' });
    expect(parcel.statusCode, parcel.body).toBe(201);
    const { id: shipmentId } = (parcel.json() as { data: { id: string } }).data;
    expect((await admin('POST', at(id, `/shipments/${shipmentId}/receive`))).statusCode).toBe(200);
    expect(await receivedAt(id)).not.toBeNull();
    expect(await buyers(id)).toMatchObject({ statusLabel: 'Received' });
    expect(await deadline(id)).toMatchObject({ state: 'on_track', goodsNotExpected: false });
  });

  it('stops waiting for the goods once they are received, or once their sending is proven', async () => {
    const goods = await file();
    await received(goods);
    expect((await deadline(goods))!.state).toBe('on_track');

    const sent = await file();
    const noReference = await admin('POST', at(sent, '/shipments'), { direction: 'inbound' });
    expect(noReference.statusCode, noReference.body).toBeLessThan(300);
    expect((await deadline(sent))!.state).toBe('awaiting_goods');
    await admin('POST', at(sent, '/shipments'), { direction: 'inbound', externalReference: 'TRACK-905' });
    expect((await deadline(sent))!.state).toBe('on_track');
  });

  it('records one inbound shipment per request, with the tracking number given or none, as the admin dialog sends it', async () => {
    const tracked = await file();
    const withNumber = await admin('POST', at(tracked, '/shipments'), { direction: 'inbound', externalReference: 'TRACK-905-DIALOG' });
    expect(withNumber.statusCode, withNumber.body).toBe(201);
    const listed = async (id: string) =>
      ((await admin('GET', at(id, '/shipments'))).json() as { data: Array<{ direction: string; externalReference: string | null }> }).data;
    expect(await listed(tracked)).toEqual([expect.objectContaining({ direction: 'inbound', externalReference: 'TRACK-905-DIALOG' })]);
    expect((await deadline(tracked))!.state).toBe('on_track');

    const untracked = await file();
    expect((await admin('POST', at(untracked, '/shipments'), { direction: 'inbound' })).statusCode).toBe(201);
    expect(await listed(untracked)).toEqual([expect.objectContaining({ direction: 'inbound', externalReference: null })]);
    expect((await deadline(untracked))!.state).toBe('awaiting_goods');
  });

  it('filters the list by exactly the state each case shows, the earliest first', async () => {
    const cases: Record<string, string> = {};
    for (const state of ['awaiting_goods', 'on_track', 'due_soon', 'overdue', 'payout_pending', 'settlement_unfinished', 'reimbursed', 'rejected']) {
      cases[state] = await file();
      if (state !== 'awaiting_goods' && state !== 'rejected') await received(cases[state]!);
    }
    await dueIn(cases.due_soon!, 2 * DAY);
    await dueIn(cases.overdue!, -DAY);
    await dueIn(cases.payout_pending!, -2 * DAY);
    for (const id of [cases.payout_pending!, cases.reimbursed!]) await settle(id);
    expect((await admin('PUT', at(cases.reimbursed!, '/refund-payout'), { paidOut: true })).statusCode).toBe(200);
    await h.em().getConnection().execute(`update "return_cases" set "settlement_decision" = '{}', "settlement_decided_at" = now() where "id" = ?`, [
      cases.settlement_unfinished!,
    ]);
    expect((await admin('POST', at(cases.rejected!, '/reject'), { reason: 'no' })).statusCode).toBe(200);

    const own = new Map(Object.entries(cases).map(([state, id]) => [id, state]));
    const statesOf = async (filter: string) =>
      (await list(`reimbursement=${filter}`)).filter((r) => own.has(r.id)).map((r) => [own.get(r.id), r.reimbursement?.state]);
    for (const state of ['awaiting_goods', 'on_track', 'due_soon', 'overdue', 'payout_pending', 'settlement_unfinished']) {
      expect(await statesOf(state)).toEqual([[state, state]]);
    }
    expect(await statesOf('due_soon,overdue,payout_pending')).toEqual([
      ['payout_pending', 'payout_pending'],
      ['overdue', 'overdue'],
      ['due_soon', 'due_soon'],
    ]);
    expect((await deadline(cases.payout_pending!))!.pastDue).toBe(true);
    expect((await deadline(cases.reimbursed!))!).toMatchObject({ state: 'reimbursed', pastDue: false });
    expect((await deadline(cases.rejected!))!.state).toBeNull();
    // Unfiltered, a case with nothing left to do carries none.
    expect((await list('')).find((r) => r.id === cases.reimbursed)!.reimbursement).toBeUndefined();
    // Issue #905 — every row names the zone its submission time is shown in, not only one with a deadline.
    expect((await list('')).find((r) => r.id === cases.reimbursed)!.timeZone).toMatch(/^(UTC|[A-Za-z_]+\/[A-Za-z_\/-]+)$/);

    expect((await admin('GET', '/api/v1/admin/returns?reimbursement=late')).statusCode).toBe(400);
  });

  it('counts from an earlier date an operator set, never from a later one, and corrects it', async () => {
    const id = await file();
    const { submittedAt } = await detail(id);
    const set = (receivedAt: Date, note = "Customer's e-mail, ticket #905") =>
      admin('PUT', at(id, '/withdrawal-received-at'), { receivedAt: receivedAt.toISOString(), note });
    const filed = Date.parse(submittedAt);
    const before = (await deadline(id))!;

    const late = await set(new Date(filed + 1000));
    expect(late.statusCode).toBe(422);
    expect(errorOf(late)).toMatchObject({ details: { code: 'received_after_submission' } });
    expect((await set(new Date(filed - DAY), '  ')).statusCode).toBe(400);

    const earlier = new Date(filed - 20 * DAY);
    expect((await set(earlier)).statusCode).toBe(200);
    const after = (await deadline(id))!;
    expect(after).toMatchObject({ receivedAt: earlier.toISOString(), receivedNote: "Customer's e-mail, ticket #905", state: 'awaiting_goods', pastDue: true });
    expect(Date.parse(after.dueAt)).toBeLessThan(Date.parse(before.dueAt));
    expect((await set(new Date(filed - DAY))).statusCode).toBe(200);
    expect(await audited(id, 'return_case.withdrawal_received_at.set')).toEqual([
      [{ at: before.receivedAt }, { at: earlier.toISOString() }],
      [{ at: earlier.toISOString() }, { at: new Date(filed - DAY).toISOString() }],
    ]);

    const other = await admin('PUT', at(await file(business), '/withdrawal-received-at'), { receivedAt: earlier.toISOString(), note: 'x' });
    expect(other.statusCode).toBe(422);
    expect(errorOf(other)).toMatchObject({ details: { code: 'not_consumer_withdrawal' } });
  });

  it('takes a case out of the deadline with a reason that is kept, and puts it back', async () => {
    const id = await file();
    await received(id);
    await dueIn(id, -DAY);
    const exclude = (reason: string | null) => admin('PUT', at(id, '/reimbursement-exclusion'), { reason });
    const overdue = async () => (await list('reimbursement=overdue')).some((r) => r.id === id);
    expect(await overdue()).toBe(true);

    expect((await exclude(' ')).statusCode).toBe(400);
    expect((await exclude('Bought for the company')).statusCode).toBe(200);
    expect(await deadline(id)).toMatchObject({
      state: null,
      excluded: { reason: 'Bought for the company', by: expect.any(String) as string, at: expect.any(String) as string },
    });
    expect(await overdue()).toBe(false);
    // The same answer again changes nothing.
    expect((await exclude('Bought for the company')).statusCode).toBe(200);

    expect((await exclude(null)).statusCode).toBe(200);
    expect(await deadline(id)).toMatchObject({ state: 'overdue', excluded: null });
    expect(await overdue()).toBe(true);
    expect(await audited(id, 'return_case.reimbursement_exclusion.set')).toEqual([
      [{ excluded: false }, { excluded: true }],
      [{ excluded: true }, { excluded: false }],
    ]);
  });

  it('puts a case back whose reason was erased with the personal data', async () => {
    const id = await file();
    expect((await admin('PUT', at(id, '/reimbursement-exclusion'), { reason: 'Bought for the company' })).statusCode).toBe(200);
    await h.em().getConnection().execute('update "return_cases" set "reimbursement_excluded_reason" = null where "id" = ?', [id]);
    expect(await deadline(id)).toMatchObject({ state: null, excluded: { reason: '', by: expect.any(String) as string } });
    expect((await admin('PUT', at(id, '/reimbursement-exclusion'), { reason: null })).statusCode).toBe(200);
    expect(await deadline(id)).toMatchObject({ state: 'awaiting_goods', excluded: null });
  });

  it('reads the goods and the proof of the returns open at the upgrade from their shipments', async () => {
    const [shipped, came, atShop] = [await file(), await file(), await file()];
    await admin('POST', at(shipped, '/shipments'), { direction: 'inbound', externalReference: 'TRACK-1' });
    await admin('POST', at(came, '/shipments'), { direction: 'inbound' });
    await received(atShop);
    await withSystemScope('test: run the migration again', () =>
      h
        .em()
        .fork()
        .transactional(async (em) => {
          await em.execute(`update "return_shipments" set "status" = 'received' where "return_case_id" = ?`, [came]);
          await run(em, 'down');
          await em.execute('update "return_cases" set "goods_received_at" = null, "return_proof_at" = null where "id" in (?, ?, ?)', [shipped, came, atShop]);
          await run(em, 'up');
          const rows = await em.execute<Array<{ id: string; goods: boolean; proof: boolean }>>(
            `select "id", "goods_received_at" is not null as "goods", "return_proof_at" is not null as "proof" from "return_cases" where "id" in (?, ?, ?)`,
            [shipped, came, atShop],
          );
          const of = (id: string) => rows.find((r) => r.id === id);
          expect(of(shipped)).toMatchObject({ goods: false, proof: true });
          expect(of(came)).toMatchObject({ goods: true, proof: false });
          expect(of(atShop)).toMatchObject({ goods: true, proof: false });
          throw new RolledBack();
        })
        .catch((error: unknown) => {
          if (!(error instanceof RolledBack)) throw error;
        }),
    );
  });

  /** One hourly tick, as the queue runs it. */
  const tick = async (): Promise<void> => {
    const deps = h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps;
    await runWithoutTenantContext(() => runReturnsHousekeepingJob(deps));
  };
  const hasWork = () => {
    const { passes } = h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps;
    return runWithoutTenantContext(() => Promise.all(passes.map((pass) => pass.hasWork(new Date()))));
  };
  const rung = async (id: string, adminUserId = reader.adminUserId) =>
    (await h.em().fork().find(AdminNotification, { subjectId: id, kind: 'returns.reimbursement_due' }, { filters: false, orderBy: { createdAt: 'asc' } }))
      .filter((e) => e.targetAdminUserId === adminUserId)
      .map((e) => e.titleMessage!.key.split('.').pop());

  it('rings once when a refund is due soon and once when it is late, for those who may read returns', async () => {
    const [soon, late, onTrack, atHome, payout, paid, unfinished, excluded] = [
      await file(), await file(), await file(), await file(), await file(), await file(), await file(), await file(),
    ];
    for (const id of [soon, late, onTrack, payout, paid, unfinished, excluded]) await received(id);
    for (const id of [payout, paid]) await settle(id);
    expect((await admin('PUT', at(paid, '/refund-payout'), { paidOut: true })).statusCode).toBe(200);
    expect((await admin('PUT', at(excluded, '/reimbursement-exclusion'), { reason: 'A business' })).statusCode).toBe(200);
    await h.em().getConnection().execute(`update "return_cases" set "settlement_decision" = '{}', "settlement_decided_at" = now() where "id" = ?`, [unfinished]);
    await dueIn(soon, 2 * DAY);
    for (const id of [late, atHome, payout, paid, unfinished, excluded]) await dueIn(id, -DAY);

    // While the bell is off nothing is told, and nothing is taken as told.
    await withModuleOff('admin_notifications', 'deactivated', tick);
    expect(await rung(late)).toEqual([]);

    await tick();
    await tick();
    expect(await rung(soon)).toEqual(['due_soon']);
    for (const id of [late, payout, unfinished]) expect(await rung(id)).toEqual(['overdue']);
    expect(await rung(atHome)).toEqual(['goods_unknown']);
    for (const id of [onTrack, paid, excluded]) expect(await rung(id)).toEqual([]);
    expect(await rung(late, outsider.adminUserId)).toEqual([]);
    const entry = await h.em().fork().findOneOrFail(AdminNotification, { subjectId: late, kind: 'returns.reimbursement_due' }, { filters: false });
    expect(entry.sourceModuleId, 'hidden while the returns module is off').toBe('returns');
    // What the question asks for is what the pass told: nothing is asked about again.
    expect(await hasWork()).toEqual([false, false, false, false]);

    await dueIn(soon, -1000);
    await tick();
    expect(await rung(soon)).toEqual(['due_soon', 'overdue']);
  });

  it('counts the deadline of the returns an older version left without one, and does not ring for what is late already', async () => {
    const [unclassified, uncounted, company, closed] = [await file(), await file(), await file(business), await file()];
    for (const id of [unclassified, uncounted]) await received(id);
    expect((await admin('POST', at(closed, '/reject'), { reason: 'no' })).statusCode).toBe(200);
    const filed = new Date(Date.now() - 30 * DAY);
    const strip = (ids: string[], classified: boolean | null) =>
      h
        .em()
        .getConnection()
        .execute(
          `update "return_cases" set "consumer_withdrawal" = ?, "withdrawal_received_at" = null, "reimbursement_due_at" = null, "submitted_at" = ? where "id" in (${ids.map(() => '?').join(', ')})`,
          [classified, filed, ...ids],
        );
    await strip([unclassified, company, closed], null);
    await strip([uncounted], true);

    await tick();
    for (const id of [unclassified, uncounted]) {
      expect(await deadline(id)).toMatchObject({ state: 'overdue', receivedAt: filed.toISOString() });
      expect(await rung(id)).toEqual([]);
    }
    expect((await detail(company)).consumerWithdrawal).toBe(false);
    expect((await detail(closed)).consumerWithdrawal).toBeNull();
    expect(await audited(unclassified, 'return_case.consumer_withdrawal.classify')).toEqual([[{ consumerWithdrawal: null }, { consumerWithdrawal: true }]]);
    expect(await audited(uncounted, 'return_case.consumer_withdrawal.classify')).toEqual([[{ consumerWithdrawal: true }, { consumerWithdrawal: true }]]);
    expect(await audited(company, 'return_case.consumer_withdrawal.classify')).toEqual([[{ consumerWithdrawal: null }, { consumerWithdrawal: false }]]);
    expect(await hasWork()).toEqual([false, false, false, false]);
  });

  it('tells a consumer by what the order recorded, at filing and in the hourly job alike, and by the organization on an earlier order', async () => {
    /** [who files, what the order recorded: a personal account, a tax ID; whether that is a consumer]. */
    const orders = [
      // Recorded as a company's; the account is personal by now.
      [consumer, false, 'PL5260001246', false],
      // The other way round: a consumer's order of an account that is a company by now.
      [business, true, null, true],
      // A personal account that gave a tax ID stays a consumer; the operator sees the number.
      [consumer, true, 'PL5260001246', true],
      // Placed before anything was recorded.
      [consumer, null, null, true],
      [business, null, null, false],
    ] as const;
    const sql = (text: string, params: unknown[]) => h.em().getConnection().execute(text, params);
    const ids: string[] = [];
    for (const [member, personal, taxId, isConsumer] of orders) {
      const order = await orderPlacedBy(h.em(), member);
      await sql(
        `update "orders" set "placed_by_personal_account" = ?, "placed_with_tax_id" = ?,
           "billing_address" = "billing_address" || jsonb_build_object('taxId', ?::text) where "id" = ?`,
        [personal, personal === null ? null : taxId !== null, taxId, order.orderId],
      );
      const id = await fileCase(h, member, order);
      ids.push(id);
      expect((await detail(id)).consumerWithdrawal).toBe(isConsumer);
      expect((await deadline(id)) !== undefined).toBe(isConsumer);
    }
    await sql(
      `update "return_cases" set "consumer_withdrawal" = null, "withdrawal_received_at" = null, "reimbursement_due_at" = null where "id" in (${ids.map(() => '?').join(', ')})`,
      ids,
    );
    await tick();
    for (const [index, id] of ids.entries()) {
      expect((await detail(id)).consumerWithdrawal).toBe(orders[index]![3]);
      expect((await deadline(id)) !== undefined).toBe(orders[index]![3]);
    }
  });

  async function run(em: EntityManager, direction: 'up' | 'down'): Promise<void> {
    const url = new URL('../../../../packages/modules/returns/src/migrations/index.js', import.meta.url).href;
    const { migrations } = (await import(url)) as { migrations: Array<(new (driver: never, config: never) => Migration) & { name: string }> };
    const Found = migrations.find((m) => m.name.endsWith('ReturnsReimbursementDeadline'))!;
    const migration = new Found(undefined as never, undefined as never);
    await migration[direction]();
    for (const sql of migration.getQueries()) await em.execute(String(sql));
  }
});
