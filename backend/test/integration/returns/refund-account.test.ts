import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RefundAccountView, ReturnCaseDetail, SubmitWithdrawalResult, WithdrawalAvailability } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import {
  AdminNotification,
  AdminRole,
  AdminUser,
  Order,
  Organization,
  Refund,
  ReturnCase,
  ReturnWithdrawalStatement,
} from '../../helpers/package-entities.js';
// The package's `dist`, not its `src`: the service loads `ReturnCase`, a tenant-chain parent the composed
// platform already holds from `dist`; a second class of that name fails the ORM's init (check:singleton-identity).
import { ReturnRefundAccountService } from '../../../../packages/modules/returns/dist/backend/services/return-refund-account-service.js';
import type { AdminBell } from '../../../../packages/modules/returns/src/backend/services/notifications/admin-bell.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';
import { captureReturnsNotificationJobs, processReturnsNotification, type CapturedReturnsJob } from './notification-jobs.js';

/**
 * Issue #905 — the account a consumer's refund goes to when their payment cannot be returned the
 * way it came, and their consent to a transfer (Directive 2011/83 art. 13(1)). Neither ever holds a
 * withdrawal back, and the number is read in full only by those who settle.
 */
const DAY_MS = 86_400_000;
const TYPED = '61 1090 1014 0000 0712 1981 2874';
const IBAN = 'PL61109010140000071219812874';
const MASKED = 'PL •••• 2874';
const OTHER_IBAN = 'DE89370400440532013000';
const GATEWAY = 'gw-905-refunds';

describe('905 — the account of a consumer’s refund', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  let consumer: ReturnsFixtureMember;
  let colleague: ReturnsFixtureMember;
  let organizationId: string;
  const jobs: CapturedReturnsJob[] = [];
  const READER_COOKIE = `stub-905-account-reader-${randomUUID()}`;
  const READER = { b2b_admin_session: READER_COOKIE };

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer, moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    organizationId = await makeOrganization(h.em().fork(), '905 Account');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const org = await em.findOneOrFail(Organization, { id: organizationId });
      org.isPersonal = true;
      org.taxId = null;
      await em.flush();
    });
    consumer = await makeMember(h.em().fork(), organizationId, 'administrator', { label: 'Payer' });
    colleague = await makeMember(h.em().fork(), organizationId, 'administrator', { label: 'Colleague' });

    const em = h.em().fork();
    const role = em.create(AdminRole, {
      id: randomUUID(),
      code: `returns_reader_acc_${randomUUID().slice(0, 8)}`,
      name: 'Returns reader (#905 account)',
      permissions: ['returns:read'],
    } as never) as { id: string };
    await em.flush();
    const reader = em.create(AdminUser, {
      id: randomUUID(),
      email: `returns-reader-acc-${randomUUID().slice(0, 8)}@example.com`,
      passwordHash: 'x',
      firstName: 'Returns',
      lastName: 'Reader',
      adminRoleId: role.id,
      status: 'active',
    } as never) as { id: string };
    await em.flush();
    ADMIN_COOKIES[READER_COOKIE] = { adminUserId: reader.id };
    gatewayRefundRegistryOf(h.container).register(
      { adapterKey: GATEWAY, refund: async () => ({ state: 'issued' }) },
      'payments',
    );
  }, 90_000);

  afterAll(async () => {
    gatewayRefundRegistryOf(h.container).unregister(GATEWAY);
    delete ADMIN_COOKIES[READER_COOKIE];
    releaseMembers();
    await teardownBackendServer(h);
  });

  async function order(snapshot: Record<string, unknown> = { code: 'cod', name: 'COD', kind: 'pickup' }, placer = consumer) {
    const { orderId } = await seedReturnableOrder(h.em().fork(), {
      organizationId: placer.organizationId,
      placedByCustomerAccountId: placer.id,
    });
    await h.em().fork().nativeUpdate(Order, { id: orderId }, { paymentMethodSnapshot: snapshot } as never, { filters: false });
    return orderId;
  }

  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;

  async function withdraw(refund?: Record<string, unknown>, placer = consumer): Promise<ReturnCaseDetail> {
    const res = await asMember(h, placer, 'POST', `/api/v1/orders/${await order(undefined, placer)}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: placer.email,
      scope: 'whole_order',
      confirm: true,
      ...(refund ? { refund } : {}),
    });
    expect(res.statusCode, res.body).toBe(201);
    return dataOf<SubmitWithdrawalResult>(res).returnCase;
  }

  const account = (id: string, method: 'GET' | 'PUT' | 'DELETE', payload?: object, cookies = ADMIN_COOKIE) =>
    h.app.inject({ method, url: `/api/v1/admin/returns/${id}/refund-account`, cookies, ...(payload ? { payload } : {}) });
  const wholeNumber = async (id: string) => dataOf<{ accountNumber: string | null }>(await account(id, 'GET')).accountNumber;
  const adminDetail = async (id: string, cookies = ADMIN_COOKIE) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return dataOf<ReturnCaseDetail>(res);
  };
  const entries = (id: string) => h.em().fork().find(AuditLogEntry, { objectId: id }, { orderBy: { id: 'asc' } });
  const stored = (id: string) => h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
  /**
   * What an entry says, without the ids and times generated for it: a random request id or uuid
   * may hold any run of digits ("…f23000e…"), so a search for a number's digits reads the rest.
   */
  const recordedText = (rows: AuditLogEntry[]): string =>
    JSON.stringify(
      rows.map(({ id: _id, objectId: _objectId, actorAdminUserId: _actor, requestId: _requestId, actedAt: _actedAt, ...rest }) => rest),
    );
  const consentNow = (note = 'E-mail of today, ticket 123') => ({ givenAt: new Date().toISOString(), note });

  it.each([
    ['cash on delivery', { kind: 'pickup' }, 'account_and_consent'],
    ['a bank transfer', { kind: 'bank_transfer' }, 'account'],
    ['a credit limit', { kind: 'credit_limit' }, 'none'],
    ['a gateway that refunds', { kind: 'gateway', adapter: GATEWAY }, 'none'],
    ['a gateway that cannot', { kind: 'gateway', adapter: 'gw-905-no-refunds' }, 'account_and_consent'],
  ])('asks, for an order paid by %s, what its refund needs', async (_how, method, asked) => {
    const orderId = await order({ code: 'pm', name: 'PM', ...method });
    const res = await asMember(h, consumer, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
    expect(dataOf<WithdrawalAvailability>(res)).toMatchObject({ available: true, refundDetails: asked });
  });

  it('keeps the number and the consent given with the withdrawal, and shows the number masked', async () => {
    const rc = await withdraw({ accountNumber: TYPED, transferConsent: true });
    const consent = { at: rc.submittedAt, source: 'consumer_storefront' };
    expect(rc.refundAccount).toEqual({ accountNumberMasked: MASKED, accountNumberRejected: false, consent });
    expect((await adminDetail(rc.id, READER)).refundAccount).toMatchObject({ accountNumberMasked: MASKED });
    expect((await stored(rc.id)).refundAccountNumber).toBe(IBAN);
    const res = await asMember(h, colleague, 'GET', `/api/v1/returns/${rc.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(dataOf<ReturnCaseDetail>(res).refundAccount).toBeNull();
    expect(JSON.stringify(await entries(rc.id))).not.toContain('2874');
  });

  it.each([
    ['nothing', undefined, null],
    ['empty fields', { accountNumber: '  ', transferConsent: false }, null],
    ['only the consent', { transferConsent: true }, { accountNumberMasked: null, accountNumberRejected: false }],
  ])('accepts a withdrawal with %s', async (_what, refund, expected) => {
    const { refundAccount } = await withdraw(refund);
    if (expected === null) expect(refundAccount).toBeNull();
    else expect(refundAccount).toMatchObject(expected);
  });

  it('accepts a withdrawal with a wrong number, does not keep it, and says so on the case and in the e-mail', async () => {
    const rc = await withdraw({ accountNumber: '61 1090 1014 0000 0712 1981 2875', transferConsent: true });
    expect(rc.refundAccount).toMatchObject({ accountNumberMasked: null, accountNumberRejected: true });
    await processReturnsNotification(h, jobs.find((j) => 'returnCaseId' in j && j.returnCaseId === rc.id)!);
    const [mail] = mailer.sent.filter((m) => m.meta?.['returnCaseId'] === rc.id);
    expect(mail!.text).toContain('was not valid, so we did not keep it');

    expect((await account(rc.id, 'PUT', { accountNumber: OTHER_IBAN })).statusCode).toBe(200);
    expect((await adminDetail(rc.id)).refundAccount).toMatchObject({ accountNumberMasked: 'DE •••• 3000', accountNumberRejected: false });
  });

  it('another number or consent is another statement, and nothing of a number is kept once it is cleared', async () => {
    const orderId = await order();
    const submissionId = randomUUID();
    const send = (refund?: Record<string, unknown>) =>
      asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
        submissionId,
        consumerName: 'Ewa Nowak',
        confirmationEmail: consumer.email,
        scope: 'whole_order',
        confirm: true,
        ...(refund ? { refund } : {}),
      });
    const first = await send({ accountNumber: TYPED });
    expect(first.statusCode, first.body).toBe(201);
    const { id } = dataOf<SubmitWithdrawalResult>(first).returnCase;
    expect((await send({ accountNumber: IBAN })).statusCode, 'written another way').toBe(200);
    for (const refund of [undefined, { accountNumber: OTHER_IBAN }, { accountNumber: TYPED, transferConsent: true }]) {
      const res = await send(refund);
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { code: string } }).error.code).toBe('RETURN_WITHDRAWAL_SUBMISSION_ID_USED');
    }
    const digest = async () =>
      (await h.em().fork().findOneOrFail(ReturnWithdrawalStatement, { returnCaseId: id }, { filters: false })).submissionDigest ?? null;
    expect(await digest()).not.toBeNull();
    expect((await account(id, 'DELETE')).statusCode).toBe(200);
    expect(await digest()).toBeNull();
  });

  it('reads the whole number under returns:write only, and records who read it', async () => {
    const { id } = await withdraw({ accountNumber: TYPED });
    expect((await account(id, 'GET', undefined, READER)).statusCode).toBe(403);
    const res = await account(id, 'GET');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(dataOf(res)).toEqual({ accountNumber: IBAN });
    const reads = (await entries(id)).filter((e) => e.action === 'return_case.refund_account.read');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.actorAdminUserId).toBeTruthy();
    expect(recordedText(reads)).not.toContain('2874');
    expect((await account(randomUUID(), 'GET')).statusCode).toBe(404);
    expect((await account('not-an-id', 'GET')).statusCode).toBe(404);
  });

  it('records what the consumer gave by telephone; another number needs another consent; clearing takes both', async () => {
    const { id } = await withdraw();
    const put = await account(id, 'PUT', { accountNumber: TYPED, consent: consentNow() });
    expect(put.statusCode, put.body).toBe(200);
    expect(dataOf<ReturnCaseDetail>(put).refundAccount).toMatchObject({
      accountNumberMasked: MASKED,
      consent: { source: 'operator_recorded', note: 'E-mail of today, ticket 123' },
    });
    const seen = dataOf<ReturnCaseDetail>(await asMember(h, consumer, 'GET', `/api/v1/returns/${id}`)).refundAccount;
    expect(Object.keys((seen as RefundAccountView).consent!).sort()).toEqual(['at', 'source']);

    await account(id, 'PUT', { accountNumber: IBAN });
    expect((await adminDetail(id)).refundAccount!.consent, 'the same number keeps its consent').not.toBeNull();
    await account(id, 'PUT', { accountNumber: OTHER_IBAN });
    expect((await adminDetail(id)).refundAccount).toMatchObject({ accountNumberMasked: 'DE •••• 3000', consent: null });
    await account(id, 'PUT', { accountNumber: OTHER_IBAN, consent: consentNow() });
    expect((await account(id, 'DELETE')).statusCode).toBe(200);
    expect((await account(id, 'DELETE')).statusCode).toBe(200);
    expect((await adminDetail(id)).refundAccount).toBeNull();

    const own = (await entries(id)).filter((e) => e.action.startsWith('return_case.refund_account.'));
    expect(own.map((e) => e.action.split('.').pop()).sort()).toEqual(['clear', 'record', 'record', 'record', 'record']);
    expect(recordedText(own)).not.toMatch(/2874|3000|ticket/);
  });

  it.each([
    ['a wrong number', { accountNumber: '4111 1111 1111 1111' }, 'invalid_account_number'],
    ['a consent in the future', { accountNumber: IBAN, consent: { givenAt: new Date(Date.now() + DAY_MS).toISOString(), note: 'x' } }, 'consent_in_future'],
  ])('refuses an operator’s %s', async (_what, payload, code) => {
    const { id } = await withdraw();
    const res = await account(id, 'PUT', payload);
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { details: { code: string } } }).error.details.code).toBe(code);
    expect((await adminDetail(id)).refundAccount).toBeNull();
  });

  it('takes a number on a settled refund, and none on a case that ended without one', async () => {
    const cancelled = await withdraw();
    await h.em().fork().nativeUpdate(ReturnCase, { id: cancelled.id }, { statusCode: 'cancelled', closedAt: new Date() }, { filters: false });
    const refused = await account(cancelled.id, 'PUT', { accountNumber: IBAN });
    expect(refused.statusCode, refused.body).toBe(409);
    const settled = await withdraw();
    await settleRefund(settled.id, { payoutDue: true });
    const taken = await account(settled.id, 'PUT', { accountNumber: IBAN });
    expect(taken.statusCode, taken.body).toBe(200);
  });

  /** The case settled with one refund; `payoutDue`: a person sends it. */
  async function settleRefund(id: string, refund: { payoutDue: boolean; paidOutAt?: Date | null }): Promise<void> {
    const em = h.em().fork();
    await em.nativeUpdate(ReturnCase, { id }, { statusCode: 'resolved', closedAt: new Date(), resolutionType: 'refund' }, { filters: false });
    em.create(Refund, {
      returnCaseId: id,
      resolutionType: 'refund',
      amount: '10.00',
      currency: 'PLN',
      settlementState: 'issued',
      payoutDue: refund.payoutDue,
      paidOutAt: refund.paidOutAt ?? null,
    } as never);
    await em.flush();
  }

  /**
   * Issue #905 — a number is taken only while a refund is owed or can still be owed, by the rule that
   * clears it: not on a refund nobody sends by hand, nor on one already paid out, nor on an open case
   * marked as owing nothing.
   */
  it('takes a number only while a refund is owed or can still be, and the case says whether it does', async () => {
    const byGateway = await withdraw();
    await settleRefund(byGateway.id, { payoutDue: false });
    const paidOut = await withdraw();
    await settleRefund(paidOut.id, { payoutDue: true, paidOutAt: new Date() });
    const nothingOwed = await withdraw();
    await h.em().fork().nativeUpdate(ReturnCase, { id: nothingOwed.id }, { nothingOwed: true }, { filters: false });
    for (const id of [byGateway.id, paidOut.id, nothingOwed.id]) {
      const refused = await account(id, 'PUT', { accountNumber: IBAN });
      expect(refused.statusCode, refused.body).toBe(409);
      expect((refused.json() as { error: { details: { code: string } } }).error.details.code).toBe('no_refund_owed');
      expect(await wholeNumber(id)).toBeNull();
      expect((await adminDetail(id)).refundAccountWritable).toBe(false);
    }
    const waiting = await withdraw();
    await settleRefund(waiting.id, { payoutDue: true });
    const open = await withdraw();
    for (const id of [waiting.id, open.id]) {
      expect((await adminDetail(id)).refundAccountWritable).toBe(true);
      expect((await account(id, 'PUT', { accountNumber: IBAN })).statusCode).toBe(200);
    }
    // Clearing still works where nothing is taken any more.
    await h.em().fork().nativeUpdate(Refund, { returnCaseId: waiting.id }, { paidOutAt: new Date() });
    expect((await adminDetail(waiting.id)).refundAccountWritable).toBe(false);
    expect((await account(waiting.id, 'DELETE')).statusCode).toBeLessThan(300);
    expect(await wholeNumber(waiting.id)).toBeNull();
  });

  it('the hourly pass clears a number 30 days after the case is closed and the refund issued', async () => {
    const closed = async (daysAgo: number, refunds: Array<{ state: string; daysAgo: number }>) => {
      const { id } = await withdraw({ accountNumber: TYPED, transferConsent: true });
      const em = h.em().fork();
      await em.nativeUpdate(ReturnCase, { id }, { statusCode: 'resolved', closedAt: new Date(Date.now() - daysAgo * DAY_MS) }, { filters: false });
      for (const [i, refund] of refunds.entries()) {
        em.create(Refund, {
          returnCaseId: id,
          resolutionType: 'refund',
          amount: '10.00',
          currency: 'PLN',
          settlementState: refund.state,
          attemptNo: i + 1,
          updatedAt: new Date(Date.now() - refund.daysAgo * DAY_MS),
        } as never);
      }
      await em.flush();
      return id;
    };
    const due = [
      await closed(31, []),
      await closed(31, [{ state: 'issued', daysAgo: 31 }]),
      await closed(60, [{ state: 'failed', daysAgo: 50 }, { state: 'issued', daysAgo: 40 }]),
    ];
    const kept = [
      await closed(29, [{ state: 'issued', daysAgo: 40 }]),
      await closed(60, [{ state: 'issued', daysAgo: 5 }]),
      await closed(60, [{ state: 'pending_manual', daysAgo: 60 }]),
      (await withdraw({ accountNumber: TYPED })).id,
    ];
    await runReturnsHousekeepingJob(h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps, new Date());
    for (const id of due) {
      const rc = await stored(id);
      expect([rc.refundAccountNumber ?? null, rc.refundMethodConsentAt instanceof Date]).toEqual([null, true]);
      const cleared = (await entries(id)).filter((e) => e.action === 'return_case.refund_account.clear');
      expect(cleared.map((e) => e.stateAfter!['trigger'])).toEqual(['retention']);
    }
    for (const id of kept) expect(await wholeNumber(id)).toBe(IBAN);
  });

  it('tells the administrators once when a number cannot be cleared, and not at every pass', async () => {
    const { id } = await withdraw({ accountNumber: TYPED, transferConsent: true });
    await h.em().fork().nativeUpdate(ReturnCase, { id }, { statusCode: 'resolved', closedAt: new Date(Date.now() - 31 * DAY_MS) }, { filters: false });
    const failing = {
      run: async (command: { objectId: string }) => {
        if (command.objectId === id) throw new Error('could not serialize access');
        return undefined;
      },
    } as unknown as Pick<CommandBus, 'run'>;
    const service = new ReturnRefundAccountService({
      emFactory: () => h.em().fork(),
      commandBus: failing,
      graphService: { loadGraph: async () => ({}) as never },
      bell: h.container.resolve('returnsAdminBell') as AdminBell,
    });
    const warn = vi.fn();
    const bells = () => h.em().fork().count(AdminNotification, { kind: 'returns.refund_account_not_cleared', subjectId: id }, { filters: false });
    for (let pass = 0; pass < 3; pass += 1) {
      await withSystemScope('test: the clearing pass', () => service.clearExpired(new Date(Date.now() + pass * 3_600_000), { warn }));
    }
    const told = await bells();
    expect(told, 'every administrator who may read returns, once').toBeGreaterThan(0);
    expect(told).toBe(await bells());
    expect((await stored(id)).refundAccountClearFailureNotifiedAt).toBeInstanceOf(Date);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(await wholeNumber(id), 'still there, for the next pass').toBe(IBAN);
  });

  it('waits for the payout a person makes, and counts its 30 days from the confirmation', async () => {
    const deps = h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps;
    const pass = () => runReturnsHousekeepingJob(deps, new Date());
    const settled = async (paidDaysAgo: number | null, state = 'issued') => {
      const { id } = await withdraw({ accountNumber: TYPED });
      const at = (days: number) => new Date(Date.now() - days * DAY_MS);
      const em = h.em().fork();
      await em.nativeUpdate(ReturnCase, { id }, { statusCode: 'resolved', closedAt: at(40) }, { filters: false });
      em.create(Refund, {
        returnCaseId: id,
        resolutionType: 'refund',
        amount: '10.00',
        currency: 'PLN',
        settlementState: state,
        payoutDue: true,
        paidOutAt: paidDaysAgo === null ? null : at(paidDaysAgo),
        updatedAt: at(40),
      } as never);
      await em.flush();
      return id;
    };
    const waiting = await settled(null);
    const recent = await settled(29);
    const paid = await settled(31);
    const paidByHand = await settled(31, 'pending_manual');
    const takenBack = await settled(31);
    await h.em().fork().nativeUpdate(Refund, { returnCaseId: takenBack }, { paidOutAt: null });
    await pass();
    for (const id of [waiting, recent, takenBack]) expect(await wholeNumber(id)).toBe(IBAN);
    for (const id of [paid, paidByHand]) expect(await wholeNumber(id)).toBeNull();

    // A case that cannot be cleared, the oldest of them, holds back no other.
    const [broken, next] = [await settled(60), await settled(31)];
    await h.em().fork().nativeUpdate(ReturnCase, { id: broken }, { closedAt: new Date(0) }, { filters: false });
    const bus = h.container.resolve('commandBus') as CommandBus;
    const run = bus.run.bind(bus);
    const refused = vi.spyOn(bus, 'run').mockImplementation(((command, ...rest) => {
      if (command.objectId === broken) return Promise.reject(new Error('broken row'));
      return run(command, ...rest);
    }) as CommandBus['run']);
    const warn = vi.spyOn(deps.log, 'warn');
    await pass().finally(() => refused.mockRestore());
    expect(await wholeNumber(next)).toBeNull();
    expect(await wholeNumber(broken)).toBe(IBAN);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ returnCaseId: broken }), expect.stringContaining('next pass retries'));
    warn.mockRestore();
  });

  it('takes no number of an erased customer, even while money is still owed to them', async () => {
    // Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
    // until 30 days after payout) — the number that is kept stays as it was given.
    const erased = async (payout: 'open case' | 'waiting' | 'paid' | 'nothing') => {
      const placer = await makeMember(h.em().fork(), organizationId, 'member', { label: `Owed-${payout.replace(" ", "-")}` });
      const { id } = await withdraw(undefined, placer);
      const em = h.em().fork();
      if (payout !== 'open case') {
        await em.nativeUpdate(ReturnCase, { id }, { statusCode: 'resolved', closedAt: new Date(), resolutionType: 'refund' }, { filters: false });
      }
      if (payout === 'waiting' || payout === 'paid') {
        em.create(Refund, {
          returnCaseId: id,
          resolutionType: 'refund',
          amount: '10.00',
          currency: 'PLN',
          settlementState: 'issued',
          payoutDue: true,
          paidOutAt: payout === 'paid' ? new Date() : null,
        } as never);
        await em.flush();
      }
      await (h.container.resolve('returnsErasureService') as ReturnErasureService).eraseForAccount(placer.id);
      return id;
    };
    for (const payout of ['open case', 'waiting', 'paid', 'nothing'] as const) {
      const id = await erased(payout);
      const refused = await account(id, 'PUT', { accountNumber: IBAN });
      expect(refused.statusCode, `${payout}: ${refused.body}`).toBe(409);
      expect((refused.json() as { error: { details: { code: string } } }).error.details.code).toBe('customer_erased');
      expect(await wholeNumber(id)).toBeNull();
    }
  });

  it('goes with the customer’s data where no transfer can follow; that and when the consent was given stays', async () => {
    const placer = await makeMember(h.em().fork(), organizationId, 'member', { label: 'Erased' });
    const { id } = await withdraw(undefined, placer);
    await account(id, 'PUT', { accountNumber: IBAN, consent: consentNow('Ewa Nowak called') });
    await h.em().fork().nativeUpdate(ReturnCase, { id }, { statusCode: 'cancelled', closedAt: new Date() }, { filters: false });
    await (h.container.resolve('returnsErasureService') as ReturnErasureService).eraseForAccount(placer.id);
    const rc = await stored(id);
    expect([rc.refundAccountNumber ?? null, rc.refundMethodConsentNote ?? null]).toEqual([null, null]);
    expect(rc.refundMethodConsentAt).toBeInstanceOf(Date);
  });

  it('stays a consumer’s order after the account has become a company one, and the operator sees the tax ID given', async () => {
    const orderId = await order();
    await h.em().fork().nativeUpdate(
      Order,
      { id: orderId },
      {
        placedByPersonalAccount: true,
        placedWithTaxId: true,
        billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL', taxId: '5260001246' },
      } as never,
      { filters: false },
    );
    const setPersonal = (isPersonal: boolean) =>
      h.em().fork().nativeUpdate(Organization, { id: organizationId }, { isPersonal, taxId: isPersonal ? null : '5260001246' } as never, { filters: false });
    await setPersonal(false);
    try {
      const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
        submissionId: randomUUID(),
        consumerName: 'Ewa Nowak',
        confirmationEmail: consumer.email,
        scope: 'whole_order',
        confirm: true,
      });
      expect(res.statusCode, res.body).toBe(201);
      const filed = dataOf<SubmitWithdrawalResult>(res).returnCase;
      expect(filed).not.toHaveProperty('buyerTaxId');
      const admin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${filed.id}`, cookies: ADMIN_COOKIE });
      expect(dataOf<ReturnCaseDetail>(admin)).toMatchObject({ consumerWithdrawal: true, buyerTaxId: '5260001246' });
    } finally {
      await setPersonal(true);
    }
  });

  it('is not one when the order recorded a company account, whatever the account is now', async () => {
    const orderId = await order();
    await h.em().fork().nativeUpdate(Order, { id: orderId }, { placedByPersonalAccount: false, placedWithTaxId: true } as never, { filters: false });
    const res = await asMember(h, consumer, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
    expect(dataOf<WithdrawalAvailability>(res)).toMatchObject({ available: false });
  });
});
