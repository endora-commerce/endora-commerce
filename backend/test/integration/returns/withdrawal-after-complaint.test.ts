import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ReturnCaseDetail, ReturnCaseSummary, SettlementPrefill, SubmitWithdrawalResult, WithdrawalAvailability } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Order, Organization } from '../../helpers/package-entities.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, type SeededOrder } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';

/**
 * Issue #905 — a consumer withdraws from units a complaint was about. The order is three units at
 * 100.00 and one at 50.00, with 15.00 of delivery and 2.50 of surcharge: 367.50 paid. Whatever
 * became of the complaints, the customer who gives everything back has 367.50 in the end.
 */
describe('905 — withdrawing after a complaint', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  let company: ReturnsFixtureMember;
  let reasonId: string;
  let own: SeededOrder;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    const org = await makeOrganization(h.em().fork(), '905 Complaint');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      Object.assign(await em.findOneOrFail(Organization, { id: org }), { isPersonal: true, taxId: null });
      await em.flush();
    });
    consumer = await makeMember(h.em().fork(), org, 'member', { label: 'Consumer' });
    company = await makeMember(h.em().fork(), await makeOrganization(h.em().fork(), '905 Firm'), 'administrator', { label: 'Firm' });
    reasonId = await anyReasonId(h.em().fork());
  }, 90_000);

  afterAll(async () => {
    releaseMembers();
    await teardownBackendServer(h);
  });

  const orderOf = async (member: ReturnsFixtureMember): Promise<SeededOrder> => {
    const seeded = await seedReturnableOrder(h.em().fork(), { organizationId: member.organizationId, placedByCustomerAccountId: member.id });
    const em = h.em().fork();
    const order = await em.findOneOrFail(Order, { id: seeded.orderId }, { filters: false });
    Object.assign(order, {
      subtotal: '350.00',
      deliveryTotal: '15.00',
      paymentMethodSnapshot: { ...order.paymentMethodSnapshot, additionalPrice: 2.5 },
      total: '367.50',
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      completedAt: new Date(Date.now() - 86_400_000),
    });
    await em.flush();
    return seeded;
  };
  beforeEach(async () => {
    own = await orderOf(consumer);
  });

  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;
  const admin = (method: 'GET' | 'POST', id: string, path = '', payload?: object) =>
    h.app.inject({ method, url: `/api/v1/admin/returns/${id}${path}`, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  let standard: Array<{ fromStatusCode: string; toStatusCode: string }> | null = null;
  const workflow = async (transitions: NonNullable<typeof standard>) => {
    const res = await h.app.inject({ method: 'PUT', url: '/api/v1/admin/returns/transitions', cookies: ADMIN_COOKIE, payload: { transitions } });
    expect(res.statusCode, res.body).toBe(200);
  };
  afterEach(async () => {
    if (standard) await workflow(standard);
    standard = null;
  });
  const file = async (kind: 'return' | 'complaint', line: number, quantity: number, member = consumer): Promise<string> => {
    const res = await asMember(h, member, 'POST', '/api/v1/returns', {
      kind,
      orderId: own.orderId,
      lines: [{ orderItemId: own.itemIds[line]!, quantity, reasonId, ...(kind === 'complaint' ? { description: 'Broken' } : {}) }],
    });
    expect(res.statusCode, res.body).toBe(201);
    return dataOf<ReturnCaseDetail>(res).id;
  };
  const receive = async (id: string): Promise<void> => {
    expect((await admin('POST', id, '/authorize')).statusCode).toBe(200);
    expect((await admin('POST', id, '/transition', { to: 'received' })).statusCode).toBe(200);
  };
  const prefillOf = async (id: string) => dataOf<SettlementPrefill>(await admin('GET', id, '/settlement'));
  /** Settles; `amount` for its one line, else what the form proposes. */
  const settle = async (id: string, resolutionType: string, amount?: number) => {
    const { items } = await prefillOf(id);
    return admin('POST', id, '/settlement', {
      resolutionType,
      lines: items.map((it) => ({ returnCaseItemId: it.returnCaseItemId, approvedRefundAmount: amount ?? it.approvedRefundAmount })),
      ...(resolutionType === 'refund' ? { refundPaymentMethodId: SEED_PAYMENT_METHOD_ID } : {}),
    });
  };
  const complain = async (line: number, quantity: number, resolution: string, amount?: number): Promise<void> => {
    const id = await file('complaint', line, quantity);
    await receive(id);
    const res = await settle(id, resolution, amount);
    expect(res.statusCode, res.body).toBe(200);
  };
  const availability = async () => dataOf<WithdrawalAvailability>(await asMember(h, consumer, 'GET', `/api/v1/orders/${own.orderId}/withdrawal`));
  /** The first or the second line of the order, whatever order they are read in. */
  const lineOf = async (index: number) => (await availability()).lines.find((l) => l.orderItemId === own.itemIds[index]);
  const left = async () => [(await lineOf(0))?.remainingReturnableQty, (await lineOf(1))?.remainingReturnableQty];
  const withdraw = (over: object = {}) =>
    asMember(h, consumer, 'POST', `/api/v1/orders/${own.orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: consumer.email,
      scope: 'whole_order',
      confirm: true,
      ...over,
    });
  const withdrawn = async (over: object = {}): Promise<string> => {
    const res = await withdraw(over);
    expect(res.statusCode, res.body).toBe(201);
    return dataOf<SubmitWithdrawalResult>(res).returnCase.id;
  };
  const refunded = async (id: string): Promise<number> => {
    await receive(id);
    const res = await settle(id, 'refund');
    expect(res.statusCode, res.body).toBe(200);
    return dataOf<ReturnCaseDetail>(await admin('GET', id)).totalRefundAmount;
  };

  /** Issue #905 — what the customer's page says of each line an earlier complaint lowered. */
  const explained = async (id: string) =>
    dataOf<ReturnCaseDetail>(await asMember(h, consumer, 'GET', `/api/v1/returns/${id}`)).items.map((it) => it.earlierComplaints);

  it('gives back everything less the reduction, delivery and surcharge included', async () => {
    await complain(0, 1, 'replacement');
    await complain(1, 1, 'refund', 10);
    expect(await left()).toEqual([3, 1]);
    const id = await withdrawn();
    const { items } = await prefillOf(id);
    expect(items.map((it) => [it.defaultRefundAmount, it.approvedRefundAmount]).sort()).toEqual([[300, 300], [40, 40]].sort());
    expect(await refunded(id)).toBe(357.5);
  });

  it('shares a reduction over its units, and lets the operator approve more within the ceiling', async () => {
    await complain(0, 3, 'refund', 30);
    const id = await withdrawn({ scope: 'lines', lines: [{ orderItemId: own.itemIds[0]!, quantity: 1 }] });
    expect((await prefillOf(id)).items[0]).toMatchObject({ defaultRefundAmount: 90, approvedRefundAmount: 90, maxRefundAmount: 100 });
    // Issue #3800 — what both lists call the expected refund is the proposed amount, less the reduction.
    const mine = dataOf<ReturnCaseSummary[]>(await asMember(h, consumer, 'GET', '/api/v1/returns'));
    const listed = await h.app.inject({ method: 'GET', url: '/api/v1/admin/returns?pageSize=200', cookies: ADMIN_COOKIE });
    const all = dataOf<{ rows: ReturnCaseSummary[] }>(listed).rows;
    for (const rows of [mine, all]) expect(rows.find((r) => r.id === id)?.expectedRefundAmount).toBe(90);
    const reason = [{ amount: 10, references: [expect.stringMatching(/\d/)] }];
    expect(await explained(id)).toEqual(reason);
    expect(await refunded(id)).toBe(90);
    expect(await explained(id)).toEqual(reason);
    const rest = await withdrawn();
    expect((await explained(rest)).filter(Boolean)).toEqual([{ ...reason[0], amount: 20 }]);
    expect(await refunded(rest)).toBe(247.5);
  });

  it('proposes again when a reduction was settled between the statement and the settlement', async () => {
    const id = await withdrawn({ scope: 'lines', lines: [{ orderItemId: own.itemIds[0]!, quantity: 1 }] });
    await complain(0, 2, 'refund', 20);
    // The two units of the complaint are the ones the customer kept.
    expect(await refunded(id)).toBe(100);
    expect(await explained(id)).toEqual([undefined]);
    expect(await refunded(await withdrawn())).toBe(247.5);
  });

  it('counts a unit refunded in full as back, and gives nothing for it again', async () => {
    await complain(0, 1, 'refund', 100);
    expect(await lineOf(0)).toMatchObject({ remainingReturnableQty: 2, refundedQty: 1 });
    expect(await refunded(await withdrawn())).toBe(267.5);
  });

  it('names a unit in an open complaint, and gives delivery back only with the last unit', async () => {
    const complaint = await file('complaint', 1, 1);
    expect(await lineOf(1)).toMatchObject({ remainingReturnableQty: 0, underComplaintQty: 1 });
    const refused = await withdraw({ scope: 'lines', lines: [{ orderItemId: own.itemIds[1]!, quantity: 1 }] });
    expect(refused.statusCode, refused.body).toBe(422);
    const first = await withdrawn();
    expect(dataOf<ReturnCaseDetail>(await admin('GET', first)).withdrawalStatement).toMatchObject({ scope: 'lines' });
    expect((await prefillOf(complaint)).chargesNotReturned).toBeUndefined();
    expect(await refunded(first)).toBe(300);
    await receive(complaint);
    // A refund of the complaint would give the whole order back, but neither delivery nor surcharge.
    expect((await prefillOf(complaint)).chargesNotReturned).toEqual({ delivery: 15, surcharge: 2.5 });
    expect((await settle(complaint, 'repair')).statusCode).toBe(200);
    expect(await refunded(await withdrawn())).toBe(67.5);
  });

  it.each([false, true])('gives delivery and surcharge back when the last complaint is cancelled and its unit is withdrawn from (received: %s)', async (isReceived) => {
    const complaint = await file('complaint', 1, 1);
    expect(await refunded(await withdrawn())).toBe(300);
    const cancel = () => admin('POST', complaint, '/transition', { to: 'cancelled' });
    if (isReceived) {
      await receive(complaint);
      // The standard workflow has no such step, so the guide says to add it.
      expect((await cancel()).statusCode).toBe(409);
      const { transitions } = ((await admin('GET', 'statuses')).json() as { data: { transitions: Array<{ fromStatusCode: string; toStatusCode: string }> } }).data;
      standard = transitions.map(({ fromStatusCode, toStatusCode }) => ({ fromStatusCode, toStatusCode }));
      await workflow([...standard, { fromStatusCode: 'received', toStatusCode: 'cancelled' }]);
    }
    const res = await cancel();
    expect(res.statusCode, res.body).toBe(200);
    expect(await refunded(await withdrawn())).toBe(67.5);
  });

  it('files one of two withdrawals from the whole order sent at once beside a complaint being settled', async () => {
    const complaint = await file('complaint', 1, 1);
    await receive(complaint);
    const [settled, ...sent] = await Promise.all([settle(complaint, 'refund', 10), withdraw(), withdraw()]);
    expect(settled.statusCode, settled.body).toBe(200);
    const filed = sent.filter((r) => r.statusCode === 201).map((r) => dataOf<SubmitWithdrawalResult>(r).returnCase.id);
    // The second finds nothing, or only the unit the complaint gave back in between.
    expect(filed.length).toBeGreaterThanOrEqual(1);
    if ((await left()).some((n) => n! > 0)) filed.push(await withdrawn());
    let total = 0;
    for (const id of filed) total += await refunded(id);
    expect(total).toBe(357.5);
    expect(await left()).toEqual([0, 0]);
  });

  it('leaves any other return as it was: a company’s unit under a complaint stays taken', async () => {
    own = await orderOf(company);
    const id = await file('complaint', 0, 1, company);
    await receive(id);
    expect((await settle(id, 'replacement')).statusCode).toBe(200);
    const res = await asMember(h, company, 'POST', '/api/v1/returns', {
      kind: 'return',
      orderId: own.orderId,
      lines: [{ orderItemId: own.itemIds[0]!, quantity: 3, reasonId }],
    });
    expect(res.statusCode).toBe(422);
    expect((res.json() as { error: { details: object } }).error.details).toMatchObject({ requested: 3, remaining: 2 });
  });
});
