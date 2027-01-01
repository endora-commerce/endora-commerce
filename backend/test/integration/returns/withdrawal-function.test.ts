import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type ReturnCaseDetail, type SubmitWithdrawalResult, type WithdrawalAvailability } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import {
  CustomerAccount,
  EmailDelivery,
  Order,
  Organization,
  ReturnCase,
  ReturnCaseComment,
  ReturnWithdrawalStatement,
} from '../../helpers/package-entities.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { CUSTOMER_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { ADMIN_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, type SeededOrder, eraseCustomer } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';
import { captureReturnsNotificationJobs, processReturnsNotification, type CapturedReturnsJob } from './notification-jobs.js';

/**
 * Issue #905 — the consumer's withdrawal function (Directive 2011/83 art. 11a): one confirmed
 * statement, one case and one acknowledgement, for the account that placed the order only.
 */
const DAY_MS = 86_400_000;

describe('905 — the withdrawal function', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  let consumer: ReturnsFixtureMember;
  let colleague: ReturnsFixtureMember;
  let business: ReturnsFixtureMember;
  const jobs: CapturedReturnsJob[] = [];

  async function personalOrganization(label: string): Promise<string> {
    const id = await makeOrganization(h.em().fork(), label);
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const org = await em.findOneOrFail(Organization, { id });
      org.isPersonal = true;
      org.taxId = null;
      await em.flush();
    });
    return id;
  }

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer, moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    const org = await personalOrganization('905 Consumer');
    consumer = await makeMember(h.em().fork(), org, 'member', { label: 'Consumer' });
    colleague = await makeMember(h.em().fork(), org, 'administrator', { label: 'Colleague' });
    const company = await makeOrganization(h.em().fork(), '905 Company');
    business = await makeMember(h.em().fork(), company, 'administrator', { label: 'Business' });
  }, 90_000);

  afterAll(async () => {
    releaseMembers();
    await teardownBackendServer(h);
  });

  /** An order of `placer`'s, completed `completedDaysAgo` days ago, or not completed when `null`. */
  async function order(
    opts: {
      placer?: ReturnsFixtureMember;
      completedDaysAgo?: number | null;
      status?: string;
      lines?: ReadonlyArray<{ quantity: number; name: string; returnableAtPurchase: boolean }>;
      salesChannelId?: string;
    } = {},
  ): Promise<SeededOrder> {
    const placer = opts.placer ?? consumer;
    const open = opts.completedDaysAgo === null || opts.status !== undefined;
    const seeded = await seedReturnableOrder(h.em().fork(), {
      organizationId: placer.organizationId,
      placedByCustomerAccountId: placer.id,
      ...(open ? { status: opts.status ?? 'new' } : {}),
      ...(opts.lines ? { lines: opts.lines } : {}),
      ...(opts.salesChannelId ? { salesChannelId: opts.salesChannelId } : {}),
    });
    if (!open) {
      const at = new Date(Date.now() - (opts.completedDaysAgo ?? 1) * DAY_MS);
      await h.em().getConnection().execute(`update "orders" set "completed_at" = ? where "id" = ?`, [at, seeded.orderId]);
    }
    return seeded;
  }

  const body = (over: Record<string, unknown> = {}) => ({
    submissionId: randomUUID(),
    consumerName: 'Ewa Nowak',
    confirmationEmail: consumer.email,
    scope: 'whole_order',
    confirm: true,
    ...over,
  });
  const read = (orderId: string, member = consumer) => asMember(h, member, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
  const withdraw = (orderId: string, payload: object = body(), member = consumer) =>
    asMember(h, member, 'POST', `/api/v1/orders/${orderId}/withdrawal`, payload);
  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;
  const errorOf = (res: { json: () => unknown }) =>
    (res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;
  const casesOf = (orderId: string) => h.em().fork().count(ReturnCase, { orderId }, { filters: false });
  const statementsOf = (orderId: string) => h.em().fork().find(ReturnWithdrawalStatement, { orderId }, { filters: false });
  const jobsOf = (id: string) => jobs.filter((j) => 'returnCaseId' in j && j.returnCaseId === id);
  const mails = (kind: string, id: string) =>
    mailer.sent.filter((m) => m.meta?.['kind'] === kind && m.meta?.['returnCaseId'] === id);

  describe('who may withdraw, and from what', () => {
    it('is available to the placer, before and after the order is completed, with the form’s values', async () => {
      const open = await order({ completedDaysAgo: null });
      const before = await read(open.orderId);
      expect(before.statusCode, before.body).toBe(200);
      expect(dataOf<WithdrawalAvailability>(before)).toMatchObject({
        available: true,
        periodStartsAt: null,
        periodEndsAt: null,
        // The zone the period and the acknowledgement count in, for the store's pages.
        timeZone: 'Europe/Warsaw',
        prefill: { consumerName: 'WP14 Consumer', confirmationEmail: consumer.email },
      });

      const done = dataOf<WithdrawalAvailability>(await read((await order()).orderId));
      expect(done.available).toBe(true);
      expect(done.periodEndsAt).not.toBeNull();
      expect(done.shopPeriodEndsAt).toBeNull();
      expect(done.lines.map((l) => l.remainingReturnableQty)).toEqual(expect.arrayContaining([3, 1]));
    });

    it('answers anybody else exactly as an unknown order, on both routes', async () => {
      const { orderId } = await order();
      const unknown = randomUUID();
      const answers = await Promise.all([
        read(orderId, colleague),
        read(orderId, business),
        read(unknown),
        read('not-an-id'),
        withdraw(orderId, body(), colleague),
        withdraw(orderId, body(), business),
        withdraw(unknown),
        withdraw('not-an-id'),
      ]);
      for (const res of answers) expect(res.statusCode, res.body).toBe(404);
      expect(new Set(answers.map((res) => JSON.stringify([errorOf(res).code, errorOf(res).message, errorOf(res).details]))).size).toBe(1);
      expect(await casesOf(orderId)).toBe(0);
    });

    it('stays the placer’s after the account became a company, for an order placed before', async () => {
      const org = await personalOrganization('905 Converted');
      const placer = await makeMember(h.em().fork(), org, 'member', { label: 'Converted' });
      const { orderId } = await order({ placer });
      await withSystemScope('test: convert to a company', async () => {
        const em = h.em().fork();
        const row = await em.findOneOrFail(Organization, { id: org });
        row.isPersonal = false;
        row.taxId = `PL905${org.replace(/\D/g, '').slice(0, 7).padEnd(7, '0')}`;
        row.convertedToCompanyAt = new Date(Date.now() + 1000);
        await em.flush();
      });
      const res = await withdraw(orderId, body({ confirmationEmail: placer.email }), placer);
      expect(res.statusCode, res.body).toBe(201);
    });

    it.each([
      ['not_consumer', async () => ({ placer: business })],
      ['period_ended', async () => ({ completedDaysAgo: 60 })],
      ['order_cancelled', async () => ({ status: 'cancelled' })],
    ] as const)('says why it is not available: %s', async (reason, options) => {
      const opts = (await options()) as { placer?: ReturnsFixtureMember; completedDaysAgo?: number; status?: string };
      const { orderId } = await order(opts);
      const member = opts.placer ?? consumer;
      expect(dataOf<WithdrawalAvailability>(await read(orderId, member))).toMatchObject({ available: false, reason });
      const res = await withdraw(orderId, body(), member);
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res)).toMatchObject({ code: ERROR_CODES.RETURN_WITHDRAWAL_UNAVAILABLE, details: { reason } });
      expect(await casesOf(orderId)).toBe(0);
    });
  });

  describe('the account moved to another Organization after the order', () => {
    async function moved(from: string, completedDaysAgo?: null) {
      const placer = await makeMember(h.em().fork(), from, 'member', { label: 'Moved' });
      const { orderId } = await order({ placer, ...(completedDaysAgo === null ? { completedDaysAgo } : {}) });
      const company = await makeOrganization(h.em().fork(), '905 New employer');
      const organizationRoleId = await predefinedRoleIdOf(h.em().fork(), company, 'member');
      await h.em().fork().nativeUpdate(CustomerAccount, { id: placer.id }, { organizationId: company, organizationRoleId }, { filters: false });
      CUSTOMER_COOKIES[placer.cookie] = { customerAccountId: placer.id, organizationId: company };
      return { placer, orderId };
    }

    it('a consumer keeps the right: the form, the statement and its repetition', async () => {
      const from = await personalOrganization('905 Before the move');
      const { placer, orderId } = await moved(from);
      const available = await read(orderId, placer);
      expect(available.statusCode, available.body).toBe(200);
      expect(dataOf<WithdrawalAvailability>(available)).toMatchObject({ available: true });
      const payload = body({ confirmationEmail: placer.email });
      const res = await withdraw(orderId, payload, placer);
      expect(res.statusCode, res.body).toBe(201);
      expect((await withdraw(orderId, payload, placer)).statusCode).toBe(200);
      const { id } = dataOf<SubmitWithdrawalResult>(res).returnCase;
      const rc = await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
      expect([rc.organizationId, rc.customerAccountId]).toEqual([from, placer.id]);
      const [entry] = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return_case.create' });
      expect(entry!.stateAfter).toMatchObject({ by: 'customer' });
      await processReturnsNotification(h, jobsOf(id)[0]!);
      expect(mails('return_withdrawal_acknowledgement', id)).toHaveLength(1);

      // The e-mail leads to the case: the consumer opens it, answers in it and takes it back.
      const opened = await asMember(h, placer, 'GET', `/api/v1/returns/${id}`);
      expect(opened.statusCode, opened.body).toBe(200);
      expect(dataOf<{ withdrawalStatement: { confirmationEmail: string } }>(opened).withdrawalStatement.confirmationEmail).toBe(placer.email);
      expect((await asMember(h, placer, 'POST', `/api/v1/returns/${id}/comments`, { body: 'When do you collect it?' })).statusCode).toBe(201);
      const employer = CUSTOMER_COOKIES[placer.cookie]!.organizationId;
      const newColleague = await makeMember(h.em().fork(), employer, 'administrator', { label: 'NewColleague' });
      expect((await asMember(h, newColleague, 'GET', `/api/v1/returns/${id}`)).statusCode).toBe(404);
      const cancelled = await asMember(h, placer, 'POST', `/api/v1/returns/${id}/cancel`, {});
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const [change] = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return.status_changed' });
      expect(change!.stateAfter).toMatchObject({ statusCode: 'cancelled', by: 'customer' });
    });

    it('counts the 14 days to refund from the withdrawal, also before the order was completed', async () => {
      const { placer, orderId } = await moved(await personalOrganization('905 Before the move, open order'), null);
      const res = await withdraw(orderId, body({ confirmationEmail: placer.email }), placer);
      expect(res.statusCode, res.body).toBe(201);
      const { id } = dataOf<SubmitWithdrawalResult>(res).returnCase;
      const admin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies: ADMIN_COOKIE });
      const { submittedAt, reimbursement } = dataOf<ReturnCaseDetail>(admin);
      expect(reimbursement).toMatchObject({ state: 'on_track', goodsNotExpected: true, receivedAt: submittedAt });
      const days = (Date.parse(reimbursement!.dueAt) - Date.parse(submittedAt)) / DAY_MS;
      expect(days).toBeGreaterThanOrEqual(14);
      expect(days).toBeLessThan(17.1);
      // The customer opens the case from the e-mail, and is not told the shop's deadline.
      const opened = await asMember(h, placer, 'GET', `/api/v1/returns/${id}`);
      expect(opened.statusCode, opened.body).toBe(200);
      expect(opened.body).not.toContain('reimbursement');
      // Issue #905 — nothing was sent, so the acknowledgement does not say the refund may wait for the goods.
      await processReturnsNotification(h, jobsOf(id)[0]!);
      const [ack] = mails('return_withdrawal_acknowledgement', id);
      expect(ack!.text).toMatch(/14 (days|dni)/);
      expect(ack!.text).not.toMatch(/We may wait with the refund|Możemy wstrzymać się ze zwrotem/);
    });

    it('does not reach the orders placed for a company left behind', async () => {
      const { placer, orderId } = await moved(await makeOrganization(h.em().fork(), '905 Former employer'));
      expect((await read(orderId, placer)).statusCode).toBe(404);
      expect((await withdraw(orderId, body(), placer)).statusCode).toBe(404);
    });
  });

  it('names on the order what its placer sent, the newest first, and nothing an operator marked', async () => {
    const { orderId } = await order();
    expect(dataOf<WithdrawalAvailability>(await read(orderId)).sent).toEqual([]);
    const first = dataOf<SubmitWithdrawalResult>(await withdraw(orderId)).returnCase;
    const cancelled = await asMember(h, consumer, 'POST', `/api/v1/returns/${first.id}/cancel`, {});
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    const second = dataOf<SubmitWithdrawalResult>(await withdraw(orderId)).returnCase;
    const { sent } = dataOf<WithdrawalAvailability>(await read(orderId));
    expect(sent!.map((s) => s.returnCaseId)).toEqual([second.id, first.id]);
    expect(sent![0]).toMatchObject({ reference: second.reference, statusLabel: second.statusLabel, submittedAt: second.submittedAt });
    expect(sent![1]!.statusLabel).toBe(dataOf<ReturnCaseDetail>(cancelled).statusLabel);

    // A case without a statement of theirs, as an operator's mark leaves it.
    await h.em().fork().nativeDelete(ReturnWithdrawalStatement, { returnCaseId: second.id }, { filters: false });
    expect(dataOf<WithdrawalAvailability>(await read(orderId)).sent!.map((s) => s.returnCaseId)).toEqual([first.id]);
  });

  it('withdraws from an order of another channel than the one the request comes from', async () => {
    const [other] = (await h.em().getConnection().execute(
      `select "id" from "sales_channels" where "code" <> 'default' limit 1`,
    )) as Array<{ id: string }>;
    const { orderId } = await order({ salesChannelId: other!.id });
    const headers = { 'x-sales-channel': 'default', 'content-type': 'application/json' };
    const url = `/api/v1/orders/${orderId}/withdrawal`;
    const cookies = { b2b_session: consumer.cookie };
    expect((await h.app.inject({ method: 'GET', url, cookies, headers: { 'x-sales-channel': 'default' } })).statusCode).toBe(200);
    const res = await h.app.inject({ method: 'POST', url, cookies, headers, payload: body() });
    expect(res.statusCode, res.body).toBe(201);
    expect(dataOf<SubmitWithdrawalResult>(res).returnCase.salesChannelId).toBe(other!.id);
  });

  describe('in a support session', () => {
    async function asSupport(member: ReturnsFixtureMember): Promise<ReturnsFixtureMember> {
      const session = await h.sessionService.createSession({
        kind: 'impersonation',
        customerAccountId: member.id,
        impersonatorAdminUserId: TEST_ADMIN_ID,
      });
      return { ...member, cookie: session.cookieValue };
    }

    it('reads the page, and can neither make the statement nor take it back', async () => {
      const { orderId } = await order();
      const support = await asSupport(consumer);
      expect((await read(orderId, support)).statusCode).toBe(200);
      const refused = await withdraw(orderId, body(), support);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(errorOf(refused)).toMatchObject({
        code: ERROR_CODES.RETURN_WITHDRAWAL_CUSTOMER_ONLY,
        message: expect.stringContaining('admin panel'),
      });
      expect(await casesOf(orderId)).toBe(0);

      const { id } = dataOf<SubmitWithdrawalResult>(await withdraw(orderId)).returnCase;
      const cancel = await asMember(h, support, 'POST', `/api/v1/returns/${id}/cancel`, {});
      expect(cancel.statusCode, cancel.body).toBe(403);
      expect(errorOf(cancel).code).toBe(ERROR_CODES.RETURN_WITHDRAWAL_CUSTOMER_ONLY);
      expect((await asMember(h, consumer, 'POST', `/api/v1/returns/${id}/cancel`, {})).statusCode).toBe(200);
    });

    it('a return through the form is an ordinary one: no statement, and it can be cancelled there', async () => {
      const org = await personalOrganization('905 Support');
      const placer = await makeMember(h.em().fork(), org, 'administrator', { label: 'Support' });
      const { orderId, itemIds } = await order({ placer });
      const support = await asSupport(placer);
      const line = { orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) };
      const res = await asMember(h, support, 'POST', '/api/v1/returns', { orderId, kind: 'return', lines: [line] });
      expect(res.statusCode, res.body).toBe(201);
      const { id } = dataOf<{ id: string }>(res);
      expect(await statementsOf(orderId)).toHaveLength(0);
      expect((await asMember(h, support, 'POST', `/api/v1/returns/${id}/cancel`, {})).statusCode).toBe(200);
    });
  });

  describe('the statement', () => {
    it('withdraws from the whole of an order that is not completed: one case, one statement, one job', async () => {
      const { orderId, itemIds } = await order({ completedDaysAgo: null });
      const res = await withdraw(orderId);
      expect(res.statusCode, res.body).toBe(201);
      const { statement, returnCase } = dataOf<SubmitWithdrawalResult>(res);
      expect(statement).toMatchObject({
        orderId,
        returnCaseId: returnCase.id,
        channel: 'withdrawal_function',
        scope: 'whole_order',
        consumerName: 'Ewa Nowak',
        confirmationEmail: consumer.email,
        withinStatutoryPeriod: true,
        periodEndsAt: null,
        acknowledgementSentAt: null,
      });
      expect(statement.lines.map((l) => [l.orderItemId, l.quantity]).sort()).toEqual(
        [[itemIds[0], 3], [itemIds[1], 1]].sort(),
      );
      expect(returnCase).toMatchObject({ kind: 'return', consumerWithdrawal: true });
      expect(jobsOf(returnCase.id)).toEqual([{ kind: 'case_submitted', returnCaseId: returnCase.id }]);
      expect(dataOf<WithdrawalAvailability>(await read(orderId))).toMatchObject({ available: false, reason: 'nothing_to_withdraw' });

      const [entry] = await h.em().fork().find(AuditLogEntry, { objectId: returnCase.id, action: 'return_case.create' });
      expect(entry!.stateAfter).toMatchObject({ withdrawalStatementId: statement.id, withdrawalScope: 'whole_order' });
      expect(JSON.stringify(entry)).not.toMatch(/Nowak|@example/);
    });

    it('withdraws from part of an order, then from what is left of it', async () => {
      const { orderId, itemIds } = await order();
      const part = await withdraw(orderId, body({ scope: 'lines', lines: [{ orderItemId: itemIds[0], quantity: 1 }] }));
      expect(part.statusCode, part.body).toBe(201);
      expect(dataOf<SubmitWithdrawalResult>(part).statement.scope).toBe('lines');
      const rest = await withdraw(orderId);
      expect(rest.statusCode, rest.body).toBe(201);
      expect(dataOf<SubmitWithdrawalResult>(rest).statement.lines.map((l) => l.quantity).sort()).toEqual([1, 2]);
    });

    it('answers a repeated submission with the first statement, its time unchanged', async () => {
      const { orderId } = await order();
      const payload = body();
      const first = await withdraw(orderId, payload);
      const again = await withdraw(orderId, payload);
      expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
      const [a, b] = [first, again].map((r) => dataOf<SubmitWithdrawalResult>(r).statement);
      expect([b!.id, b!.submittedAt]).toEqual([a!.id, a!.submittedAt]);
      expect(await casesOf(orderId)).toBe(1);
      expect(jobsOf(a!.returnCaseId)).toHaveLength(1);
    });

    it('files one of five simultaneous posts of one submission', async () => {
      const { orderId } = await order();
      const payload = body();
      const answers = await Promise.all(Array.from({ length: 5 }, () => withdraw(orderId, payload)));
      expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
      expect(await statementsOf(orderId)).toHaveLength(1);
      expect(await casesOf(orderId)).toBe(1);
    });

    it.each([
      ['another address', { confirmationEmail: 'other@example.com' }],
      ['another name', { consumerName: 'Anna Nowak' }],
      ['another scope', 'lines'],
      ['a comment', { comment: 'Please hurry' }],
    ])('refuses the same id with %s, the first statement unchanged', async (_what, over) => {
      const { orderId, itemIds } = await order();
      const payload = body();
      const first = dataOf<SubmitWithdrawalResult>(await withdraw(orderId, payload)).statement;
      const change = over === 'lines' ? { scope: 'lines', lines: [{ orderItemId: itemIds[0], quantity: 1 }] } : (over as object);
      const res = await withdraw(orderId, { ...payload, ...change });
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res).code).toBe(ERROR_CODES.RETURN_WITHDRAWAL_SUBMISSION_ID_USED);
      expect((await statementsOf(orderId)).map((s) => s.id)).toEqual([first.id]);
      expect((await withdraw(orderId, payload)).statusCode).toBe(200);
    });

    it('from the whole order of which something cannot be returned is the lines, and says what is left out', async () => {
      const { orderId, itemIds } = await order({
        lines: [
          { quantity: 2, name: 'Chair', returnableAtPurchase: true },
          { quantity: 1, name: 'Gift card', returnableAtPurchase: false },
        ],
      });
      const payload = body();
      const res = await withdraw(orderId, payload);
      expect(res.statusCode, res.body).toBe(201);
      expect(dataOf<SubmitWithdrawalResult>(res).statement).toMatchObject({
        scope: 'lines',
        lines: [{ orderItemId: itemIds[0], productName: 'Chair', quantity: 2 }],
        notIncludedLines: [{ orderItemId: itemIds[1], productName: 'Gift card', quantity: 1 }],
      });
      expect((await withdraw(orderId, payload)).statusCode).toBe(200);
      const id = dataOf<SubmitWithdrawalResult>(res).returnCase.id;
      await processReturnsNotification(h, jobsOf(id)[0]!);
      expect(mails('return_withdrawal_acknowledgement', id)[0]!.text).toMatch(/part of the order: 2 × Chair[\s\S]*cannot be returned: 1 × Gift card/);
      // Issue #905 — a completed order: the goods are expected back, and the refund may wait for them.
      expect(mails('return_withdrawal_acknowledgement', id)[0]!.text).toContain('We may wait with the refund until the goods');
    });

    it('refuses a submission id another order’s case has', async () => {
      const payload = body();
      expect((await withdraw((await order()).orderId, payload)).statusCode).toBe(201);
      const res = await withdraw((await order()).orderId, payload);
      expect(res.statusCode).toBe(422);
      expect(errorOf(res).code).toBe(ERROR_CODES.RETURN_WITHDRAWAL_SUBMISSION_ID_USED);
    });

    it.each([
      ['no confirmation', { confirm: false }],
      ['no name', { consumerName: ' ' }],
      ['a malformed address', { confirmationEmail: 'ewa' }],
      ['lines beside the whole order', { lines: [{ orderItemId: randomUUID(), quantity: 1 }] }],
      ['part of the order without lines', { scope: 'lines' }],
    ])('refuses %s, nothing filed', async (_what, over) => {
      const { orderId } = await order();
      const res = await withdraw(orderId, body(over));
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
      expect(res.statusCode).toBeLessThan(500);
      expect(await casesOf(orderId)).toBe(0);
    });
  });

  describe('through the returns form', () => {
    const file = (member: ReturnsFixtureMember, orderId: string, line: object, kind = 'return') =>
      asMember(h, member, 'POST', '/api/v1/returns', { orderId, kind, lines: [line] });

    it('the placer’s return is the statement too, and needs no reason', async () => {
      const { orderId, itemIds } = await order();
      // The returns form asks for `returns.create`; a consumer's own Organization makes them its Administrator.
      const org = await personalOrganization('905 Form');
      const placer = await makeMember(h.em().fork(), org, 'administrator', { label: 'Form' });
      await h.em().fork().nativeUpdate(
        Order,
        { id: orderId },
        { organizationId: org, placedByCustomerAccountId: placer.id },
        { filters: false },
      );
      const res = await file(placer, orderId, { orderItemId: itemIds[0], quantity: 1 });
      expect(res.statusCode, res.body).toBe(201);
      const [statement] = await statementsOf(orderId);
      expect(statement).toMatchObject({ channel: 'returns_form', scope: 'lines', confirmationEmail: placer.email });

      const complaint = await file(placer, orderId, { orderItemId: itemIds[0], quantity: 1 }, 'complaint');
      expect(complaint.statusCode).toBe(422);
      expect(errorOf(complaint).details).toMatchObject({ code: 'reason_required' });
    });

    it('a colleague’s return keeps the classification and makes no statement', async () => {
      const { orderId, itemIds } = await order();
      const res = await file(colleague, orderId, { orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) });
      expect(res.statusCode, res.body).toBe(201);
      expect(dataOf<{ consumerWithdrawal: boolean }>(res).consumerWithdrawal).toBe(true);
      expect(await statementsOf(orderId)).toHaveLength(0);
    });
  });

  describe('the e-mails', () => {
    async function filed(over: Record<string, unknown> = {}) {
      const { orderId } = await order();
      const payload = body(over);
      const res = await withdraw(orderId, payload);
      expect(res.statusCode, res.body).toBe(201);
      return { orderId, payload, id: dataOf<SubmitWithdrawalResult>(res).returnCase.id };
    }

    it('acknowledges to the stated address once, in place of the "return submitted" e-mail', async () => {
      const { id, orderId } = await filed();
      await processReturnsNotification(h, jobsOf(id)[0]!);
      const sent = mails('return_withdrawal_acknowledgement', id);
      expect(sent.map((m) => m.to)).toEqual([consumer.email]);
      expect(sent[0]!.text).toContain('Ewa Nowak');
      expect(`${sent[0]!.subject} ${sent[0]!.text}`).not.toContain('{{');
      expect(mails('return_submitted', id)).toHaveLength(0);
      expect((await statementsOf(orderId))[0]!.acknowledgementSentAt).toBeInstanceOf(Date);
    });

    it('sends the account’s own address a copy when another one was stated', async () => {
      const { id } = await filed({ confirmationEmail: 'mistyped@example.com' });
      await processReturnsNotification(h, jobsOf(id)[0]!);
      expect(mails('return_withdrawal_acknowledgement', id).map((m) => m.to).sort()).toEqual(
        [consumer.email, 'mistyped@example.com'].sort(),
      );
    });

    it('the hourly pass sends one that did not go out, and never a second', async () => {
      const { id, orderId } = await filed();
      const deps = h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps;
      await runReturnsHousekeepingJob(deps, new Date());
      expect(mails('return_withdrawal_acknowledgement', id), 'within the grace of the job itself').toHaveLength(0);
      const later = new Date(Date.now() + 10 * 60_000);
      await runReturnsHousekeepingJob(deps, later);
      await runReturnsHousekeepingJob(deps, later);
      expect(mails('return_withdrawal_acknowledgement', id)).toHaveLength(1);
      expect((await statementsOf(orderId))[0]!.acknowledgementSentAt).toBeInstanceOf(Date);
    });

    it.each([
      ['the customer', 'customer', /You cancelled/, /We cancelled/],
      ['the shop', 'shop', /We cancelled/, /You cancelled/],
    ] as const)('says that %s cancelled it, and the consumer can withdraw again with a new id', async (_who, by, says, never) => {
      const { id, orderId, payload } = await filed();
      const cancelled =
        by === 'customer'
          ? await asMember(h, consumer, 'POST', `/api/v1/returns/${id}/cancel`)
          : await h.app.inject({
              method: 'POST',
              url: `/api/v1/admin/returns/${id}/transition`,
              cookies: ADMIN_COOKIE,
              payload: { to: 'cancelled' },
            });
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const job = jobsOf(id).find((j) => j.kind === 'withdrawal_cancelled')!;
      expect(job).toEqual({ kind: 'withdrawal_cancelled', returnCaseId: id, by });
      await processReturnsNotification(h, job);
      const [mail, ...more] = mails('return_withdrawal_cancelled', id);
      expect(more).toHaveLength(0);
      const text = `${mail!.subject} ${mail!.text}`;
      expect(text).toMatch(says);
      expect(text).not.toMatch(never);
      expect(text).not.toContain('{{');

      const repeated = await withdraw(orderId, payload);
      expect(repeated.statusCode).toBe(409);
      expect(errorOf(repeated)).toMatchObject({ code: ERROR_CODES.RETURN_WITHDRAWAL_CANCELLED, details: { returnCaseId: id } });
      expect((await withdraw(orderId)).statusCode).toBe(201);
      expect(await statementsOf(orderId), 'the cancelled statement stays as evidence').toHaveLength(2);
    });
  });

  it('a withdrawal before completion proposes the delivery refund', async () => {
    const { orderId } = await order({ completedDaysAgo: null });
    await h.em().fork().nativeUpdate(
      Order,
      { id: orderId },
      { deliveryTotal: '15.99', total: '315.99', paymentStatus: 'paid' },
      { filters: false },
    );
    const id = dataOf<SubmitWithdrawalResult>(await withdraw(orderId)).returnCase.id;
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    expect(dataOf<{ charges: { delivery: { approved: number } } }>(res).charges.delivery.approved).toBe(15.99);
  });

  it('erasure clears the name and the address and leaves the rest of the statement', async () => {
    const org = await personalOrganization('905 Erased');
    const placer = await makeMember(h.em().fork(), org, 'member', { label: 'Erased' });
    const { orderId } = await order({ placer });
    expect((await withdraw(orderId, body(), placer)).statusCode).toBe(201);
    await eraseCustomer(h, placer.id);
    const [statement] = await statementsOf(orderId);
    expect([statement!.consumerName ?? null, statement!.confirmationEmail ?? null]).toEqual([null, null]);
    expect(statement!.scope).toBe('whole_order');
    expect(statement!.submittedAt).toBeInstanceOf(Date);
    expect(statement!.lines).toHaveLength(2);
    expect(statement!.submissionDigest ?? null).toBeNull();
  });

  it('erasure deletes the comment sent with the withdrawal, and leaves a later reply and an ordinary return’s comment', async () => {
    const org = await personalOrganization('905 Comment');
    const placer = await makeMember(h.em().fork(), org, 'member', { label: 'Comment' });
    const { orderId } = await order({ placer });
    const filed = await withdraw(orderId, body({ comment: 'S905-WITHDRAWAL-COMMENT' }), placer);
    expect(filed.statusCode, filed.body).toBe(201);
    const id = dataOf<SubmitWithdrawalResult>(filed).returnCase.id;
    const reply = await asMember(h, placer, 'POST', `/api/v1/returns/${id}/comments`, { body: 'S905-LATER-REPLY' });
    expect(reply.statusCode, reply.body).toBeLessThan(300);
    const other = await order({ placer });
    const plain = await asMember(h, placer, 'POST', '/api/v1/returns', {
      orderId: other.orderId,
      kind: 'complaint',
      lines: [{ orderItemId: other.itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()), description: 'Broken' }],
      comment: 'S905-COMPLAINT-COMMENT',
    });
    expect(plain.statusCode, plain.body).toBe(201);
    const bodies = async () =>
      (await h.em().fork().find(ReturnCaseComment, { authorCustomerAccountId: placer.id }, { filters: false })).map((c) => c.body).sort();
    expect(await bodies()).toEqual(['S905-COMPLAINT-COMMENT', 'S905-LATER-REPLY', 'S905-WITHDRAWAL-COMMENT']);

    await eraseCustomer(h, placer.id);
    expect(await bodies()).toEqual(['S905-COMPLAINT-COMMENT', 'S905-LATER-REPLY']);
    const entry = await h.em().fork().findOne(AuditLogEntry, { action: 'return_case.erase_personal_data', objectId: placer.id });
    expect((entry!.stateAfter as { fields: string[] }).fields).toContain('withdrawalComment');
    expect(JSON.stringify(entry!.stateAfter)).not.toContain('S905');
  });

  it('erasure forgets the stated address in the log of the case’s e-mails, unless it is another account’s', async () => {
    const org = await personalOrganization('905 Mail log');
    const placer = await makeMember(h.em().fork(), org, 'member', { label: 'Maillog' });
    const stated = `partner-${placer.id.slice(0, 8)}@example.com`;
    const first = await order({ placer });
    const second = await order({ placer });
    const caseWith = async (orderId: string, confirmationEmail: string) => {
      const res = await withdraw(orderId, body({ confirmationEmail }), placer);
      expect(res.statusCode, res.body).toBe(201);
      return { returnCaseId: (res.json() as { data: { returnCase: { id: string } } }).data.returnCase.id };
    };
    const log = [
      [stated, await caseWith(first.orderId, stated.toUpperCase())],
      [stated, { customerAccountId: placer.id }],
      // About something else: whoever has the address now.
      [stated, { formId: 'contact' }],
      [stated, null],
      [colleague.email, await caseWith(second.orderId, colleague.email)],
    ] as const;
    const em = h.em().fork();
    for (const [recipient, context] of log) {
      em.create(EmailDelivery, {
        messageId: `905:${randomUUID()}`,
        recipient,
        context,
        kind: 'return_withdrawal_acknowledgement',
        status: 'sent',
        subject: 'Order ORD-1',
      } as never);
    }
    await em.flush();
    const sentTo = (recipient: string) => h.em().fork().count(EmailDelivery, { recipient }, { filters: false });
    expect(await sentTo(stated)).toBe(4);
    await eraseCustomer(h, placer.id);
    expect(await sentTo(stated)).toBe(2);
    expect(await sentTo(colleague.email)).toBe(1);
  });
});
