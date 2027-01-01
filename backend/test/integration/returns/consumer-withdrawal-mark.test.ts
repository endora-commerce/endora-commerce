import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AdminReturnRow, ReturnCaseDetail } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { AdminNotification } from '../../helpers/package-entities.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIE, resetReturnGraph } from './helpers.js';
import { captureReturnsNotificationJobs, type CapturedReturnsJob } from './notification-jobs.js';
import {
  errorOf,
  fileCase,
  makeMember,
  makeOrganization,
  orderPlacedBy,
  releaseMembers,
  submitCase,
  type ReturnsFixtureMember,
} from './organization-fixtures.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const DAY = 24 * 60 * 60 * 1000;
const ZONE = 'Europe/Warsaw';
const REASON = 'Sole trader, a private purchase; e-mail of Jan Kowalski';
const dayOf = (at: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(at);

/**
 * Issue #3722 — the withdrawal function is not offered on a company's order, so
 * a statement made for one comes by e-mail or letter. An operator marks the
 * return, and from then on it is a consumer's withdrawal everywhere.
 */
describe('returns — a return marked as a consumer withdrawal (#3722)', () => {
  let h: BackendServerHandle;
  let business: ReturnsFixtureMember;
  let reader: Awaited<ReturnType<typeof seedCrmAdmin>>;
  const jobs: CapturedReturnsJob[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    business = await makeMember(h.em(), await makeOrganization(h.em(), '3722 Company'), 'administrator', { label: 'Mark3722' });
    reader = await seedCrmAdmin(h.em(), 'returns_reader_3722', ['returns:read']);
  });
  beforeEach(() => {
    jobs.length = 0;
  });
  afterAll(async () => {
    reader.undo();
    await resetReturnGraph(h.em());
    releaseMembers();
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const at = (id: string, path = '') => `/api/v1/admin/returns/${id}${path}`;
  const sql = (query: string, params: unknown[]) => h.em().getConnection().execute(query, params);
  /** A company's return, of an order placed and completed `daysAgo`. */
  const file = async (daysAgo = 10, member = business): Promise<string> => {
    const order = await orderPlacedBy(h.em(), member);
    const id = await fileCase(h, member, order);
    const then = new Date(Date.now() - daysAgo * DAY);
    await sql('update "orders" set "placed_at" = ?, "completed_at" = ? where "id" = ?', [then, then, order.orderId]);
    return id;
  };
  const detail = async (id: string) => ((await admin('GET', at(id))).json() as { data: ReturnCaseDetail }).data;
  const mark = (id: string, daysAgo: number, reason = REASON) =>
    admin('PUT', at(id, '/consumer-withdrawal-mark'), { receivedOn: dayOf(new Date(Date.now() - daysAgo * DAY)), reason });
  const marked = async (id: string, daysAgo: number, reason?: string) => {
    const res = await mark(id, daysAgo, reason);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: ReturnCaseDetail }).data;
  };
  const undo = (id: string) => admin('DELETE', at(id, '/consumer-withdrawal-mark'));
  const refusal = (res: Awaited<ReturnType<typeof mark>>) => [res.statusCode, (errorOf(res)?.details as { code?: string } | undefined)?.code];
  const received = async (id: string) => {
    expect((await admin('POST', at(id, '/authorize'))).statusCode).toBe(200);
    expect((await admin('POST', at(id, '/transition'), { to: 'received' })).statusCode).toBe(200);
  };
  const settle = async (id: string, resolutionType = 'refund') => {
    const rc = await detail(id);
    return admin('POST', at(id, '/settlement'), {
      resolutionType,
      ...(resolutionType === 'refund' ? { refundPaymentMethodId: SEED_PAYMENT_METHOD_ID } : {}),
      createCorrectiveInvoice: false,
      lines: rc.items.map((i) => ({ returnCaseItemId: i.id, approvedRefundAmount: i.defaultRefundAmount })),
    });
  };
  const listed = async (state: string, id: string) =>
    ((await admin('GET', `/api/v1/admin/returns?pageSize=200&reimbursement=${state}`)).json() as { data: { rows: AdminReturnRow[] } }).data.rows.some(
      (r) => r.id === id,
    );
  const audited = (id: string, action: 'mark' | 'unmark') =>
    withSystemScope('test: read the audit log', async () =>
      (
        await h.em().fork().find(AuditLogEntry, { objectId: id, action: `return_case.consumer_withdrawal.${action}` }, { orderBy: { actedAt: 'asc' } })
      ).map((e) => [e.stateBefore, e.stateAfter]),
    );
  const tick = (now = new Date()) =>
    runWithoutTenantContext(() => runReturnsHousekeepingJob(h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps, now));
  const rung = async (id: string) =>
    (
      await h.em().fork().find(AdminNotification, { subjectId: id, kind: 'returns.reimbursement_due' }, { filters: false, orderBy: { createdAt: 'asc' } })
    )
      .filter((e) => e.targetAdminUserId === reader.adminUserId)
      .map((e) => e.titleMessage!.key.split('.').pop());

  it('counts the deadline from the day stated, lists the case and rings the bell', async () => {
    const id = await file(30);
    await received(id);
    expect((await detail(id)).reimbursement).toBeUndefined();
    jobs.length = 0;

    const rc = await marked(id, 20);
    const receivedOn = dayOf(new Date(Date.now() - 20 * DAY));
    expect(rc).toMatchObject({
      consumerWithdrawal: true,
      withdrawalMark: { receivedOn, reason: REASON, markedAt: expect.any(String) as string, by: expect.any(String) as string },
      reimbursement: { state: 'overdue', pastDue: true, goodsNotExpected: false },
    });
    expect(dayOf(new Date(rc.reimbursement!.receivedAt!))).toBe(receivedOn);
    // To the end of the 14th day after it, and over a weekend.
    const days = (Date.parse(rc.reimbursement!.dueAt) - Date.parse(rc.reimbursement!.receivedAt!)) / DAY;
    expect(days).toBeGreaterThan(14.9);
    expect(days).toBeLessThan(17.1);
    expect(await listed('overdue', id)).toBe(true);
    await tick();
    expect(await rung(id)).toEqual(['overdue']);
    // The customer is told nothing, and sees neither the mark nor the deadline.
    expect(jobs).toEqual([]);
    const buyer = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: { b2b_session: business.cookie } });
    expect(buyer.body).not.toMatch(/withdrawalMark|reimbursement|Kowalski/);

    // Another day is another deadline, told anew.
    const again = (await marked(id, 13)).reimbursement!;
    expect(again).toMatchObject({ pastDue: false });
    // A weekend can put it off by two days, so the bell is asked the day before it, not today.
    await tick(new Date(Date.parse(again.dueAt) - DAY));
    expect(await rung(id)).toEqual(['overdue', 'due_soon']);
  });

  it('takes a statement received after the return was filed, but not in the future or before the order', async () => {
    const id = await file(10);
    expect(refusal(await mark(id, -1))).toEqual([422, 'received_in_future']);
    expect(refusal(await mark(id, 11))).toEqual([422, 'received_before_order']);
    expect((await mark(id, 1, '  ')).statusCode).toBe(400);
    expect((await detail(id)).consumerWithdrawal).toBe(false);
    await marked(id, 10);
    await sql(`update "return_cases" set "submitted_at" = now() - interval '5 days' where "id" = ?`, [id]);
    await marked(id, 0);
  });

  it('judges once, at the moment of marking, whether goods come back', async () => {
    const id = await file(10);
    const order = (set: string) => sql(`update "orders" set ${set} where "id" = (select "order_id" from "return_cases" where "id" = ?)`, [id]);
    // Completed after the statement came: the goods may be on their way, so the case waits for them.
    await order(`"completed_at" = now()`);
    expect((await marked(id, 5)).reimbursement).toMatchObject({ state: 'awaiting_goods', goodsNotExpected: false });
    expect((await admin('DELETE', at(id, '/consumer-withdrawal-mark'))).statusCode).toBe(200);

    await order(`"status" = 'new', "completed_at" = null`);
    expect((await marked(id, 5)).reimbursement).toMatchObject({ state: 'on_track', goodsNotExpected: true });
    // Another day is another deadline, not another answer.
    await order(`"status" = 'processing'`);
    expect((await marked(id, 4)).reimbursement).toMatchObject({ goodsNotExpected: true });
  });

  it('needs the consent to another resolution, which may be as old as the statement', async () => {
    const id = await file(10);
    await received(id);
    await marked(id, 5);
    const refused = await settle(id, 'replacement');
    expect(refused.statusCode).toBe(422);
    expect(errorOf(refused)?.code).toBe('RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED');
    const consent = (daysAgo: number) =>
      admin('POST', at(id, '/alternative-consent'), {
        resolution: 'replacement',
        consentGivenAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
        note: 'The same e-mail',
      });
    expect(refusal(await consent(7))).toEqual([422, 'consent_before_submission']);
    expect((await consent(4)).statusCode).toBe(200);
    expect((await settle(id, 'replacement')).statusCode).toBe(200);
    // It was settled as a withdrawal, so that can no longer change.
    expect(refusal(await undo(id))).toEqual([409, 'mark_frozen']);
    expect(refusal(await mark(id, 1))).toEqual([409, 'mark_frozen']);
  });

  it('is undone with everything it made possible', async () => {
    const id = await file(10);
    await marked(id, 5);
    expect((await admin('PUT', at(id, '/reimbursement-exclusion'), { reason: 'Kowalski bought for the company' })).statusCode).toBe(200);
    const consent = { givenAt: new Date(Date.now() - 4 * DAY).toISOString(), note: 'E-mail' };
    const account = await admin('PUT', at(id, '/refund-account'), { accountNumber: 'PL61109010140000071219812874', consent });
    expect(account.statusCode, account.body).toBe(200);

    expect((await undo(id)).statusCode).toBe(200);
    const rc = await detail(id);
    expect(rc).toMatchObject({ consumerWithdrawal: false, refundAccount: null, alternativeResolutionConsent: null });
    expect(rc.withdrawalMark).toBeUndefined();
    expect(rc.reimbursement).toBeUndefined();
    const [row] = (await sql(
      `select "withdrawal_received_at", "withdrawal_mark_reason", "reimbursement_due_at", "reimbursement_excluded_reason", "refund_account_number", "refund_method_consent_note" from "return_cases" where "id" = ?`,
      [id],
    )) as Array<Record<string, unknown>>;
    expect(Object.values(row!).every((v) => v === null)).toBe(true);
    // Undone once; the second time there is nothing to undo.
    expect((await undo(id)).statusCode).toBe(200);
    expect(await audited(id, 'unmark')).toEqual([
      [
        { consumerWithdrawal: true, hasReason: true },
        {
          consumerWithdrawal: false,
          hasReason: false,
          fields: ['withdrawalMarkReason', 'withdrawalReceivedAt', 'reimbursementExcludedAt', 'refundAccountNumber', 'refundMethodConsentAt'],
        },
      ],
    ]);
    // It can be marked again.
    await marked(id, 5);
  });

  it('records that there is a reason and whether the day changed, never either of them', async () => {
    const id = await file(10);
    await marked(id, 5);
    await marked(id, 5);
    await marked(id, 5, 'Another reason');
    await marked(id, 4, 'Another reason');
    const after = { consumerWithdrawal: true, hasReason: true };
    expect(await audited(id, 'mark')).toEqual([
      [{ consumerWithdrawal: false, hasReason: false }, { ...after, receivedOnChanged: true }],
      [after, { ...after, receivedOnChanged: false }],
      [after, { ...after, receivedOnChanged: true }],
    ]);
  });

  it('is not undone while a settlement is unfinished, nor once money has moved', async () => {
    const unfinished = await file(10);
    await marked(unfinished, 5);
    await sql(`update "return_cases" set "settlement_decision" = '{}', "settlement_decided_at" = now() where "id" = ?`, [unfinished]);
    expect((await undo(unfinished)).statusCode).toBe(409);

    // An older version left its refund and no resolution.
    const refunded = await file(10);
    await received(refunded);
    await marked(refunded, 5);
    expect((await settle(refunded)).statusCode).toBe(200);
    await sql('update "return_cases" set "resolution_type" = null, "status_code" = ? where "id" = ?', ['received', refunded]);
    expect(refusal(await undo(refunded))).toEqual([409, 'mark_frozen']);
  });

  it('is refused on a complaint, a closed case and a withdrawal the platform found itself', async () => {
    const order = await orderPlacedBy(h.em(), business);
    const complaint = await submitCase(h, business, order, { kind: 'complaint' });
    expect(complaint.statusCode, complaint.body).toBe(201);
    expect(refusal(await mark((complaint.json() as { data: { id: string } }).data.id, 0))).toEqual([422, 'mark_not_a_return']);

    const closed = await file(10);
    expect((await admin('POST', at(closed, '/reject'), { reason: 'no' })).statusCode).toBe(200);
    expect(refusal(await mark(closed, 5))).toEqual([409, 'case_closed']);

    const own = await file(10);
    await sql('update "return_cases" set "consumer_withdrawal" = true, "withdrawal_received_at" = now(), "reimbursement_due_at" = now() where "id" = ?', [own]);
    expect(refusal(await mark(own, 5))).toEqual([422, 'already_consumer_withdrawal']);
    // Nor undone: nobody marked it.
    expect((await undo(own)).statusCode).toBe(200);
    expect((await detail(own)).consumerWithdrawal).toBe(true);

    expect((await mark(randomUUID(), 1)).statusCode).toBe(404);
    expect((await mark('nope', 1)).statusCode).toBe(404);
  });

  it('changes the day only with the mark', async () => {
    const id = await file(10);
    await marked(id, 5);
    const res = await admin('PUT', at(id, '/withdrawal-received-at'), { receivedAt: new Date(Date.now() - 6 * DAY).toISOString(), note: 'x' });
    expect(refusal(res)).toEqual([422, 'withdrawal_marked']);
  });

  it('loses the reason with the customer data, and keeps the day and the deadline (#3778)', async () => {
    const member = await makeMember(h.em(), business.organizationId, 'administrator', { label: 'Erased3722' });
    const id = await file(10, member);
    const { reimbursement, withdrawalMark } = await marked(id, 5);
    await h.container.resolve<ReturnErasureService>('returnsErasureService').eraseForAccount(member.id);
    const rc = await detail(id);
    expect(rc.withdrawalMark).toMatchObject({ receivedOn: withdrawalMark!.receivedOn, reason: null, markedAt: expect.any(String) as string });
    expect(rc.reimbursement).toMatchObject({ receivedAt: reimbursement!.receivedAt, dueAt: reimbursement!.dueAt, state: 'awaiting_goods' });
    expect(refusal(await mark(id, 5))).toEqual([409, 'personal_data_erased']);
    // The rules still count from it, not from the day of filing: this consent came between the two.
    const consent = { resolution: 'replacement', consentGivenAt: new Date(Date.now() - 4 * DAY).toISOString(), note: 'Agreed by phone' };
    expect((await admin('POST', at(id, '/alternative-consent'), consent)).statusCode).toBe(200);
    expect((await undo(id)).statusCode).toBe(200);
  });

  it('is written only with returns:write', async () => {
    const id = await file(10);
    const res = await h.app.inject({
      method: 'PUT',
      url: at(id, '/consumer-withdrawal-mark'),
      cookies: reader.cookies,
      payload: { receivedOn: dayOf(new Date()), reason: REASON },
    });
    expect(res.statusCode).toBe(403);
    expect((await h.app.inject({ method: 'DELETE', url: at(id, '/consumer-withdrawal-mark'), cookies: reader.cookies })).statusCode).toBe(403);
  });
});
