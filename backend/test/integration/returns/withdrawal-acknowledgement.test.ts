import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  ReturnCaseDetail,
  SubmitWithdrawalResult,
  WithdrawalAcknowledgementSendResult,
  WithdrawalAcknowledgementText,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import type { MailerSendInput, MailerSendOutcome } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { AdminNotification, Organization, ReturnWithdrawalStatement } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
// The package's `dist`, not its `src`: the service loads `ReturnCase`, a tenant-chain parent the composed
// platform already holds from `dist`; a second class of that name fails the ORM's init (check:singleton-identity).
import {
  WithdrawalAcknowledgementService,
  type AcknowledgementOutcome,
} from '../../../../packages/modules/returns/dist/backend/services/withdrawal-acknowledgement-service.js';
import { formatReceivedAt } from '../../../../packages/modules/returns/src/backend/services/notifications/messages.js';
import { UNSENT_ACKNOWLEDGEMENT_BELL_KIND } from '../../../../packages/modules/returns/src/backend/services/notifications/admin-bell.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';
import { captureReturnsNotificationJobs, type CapturedReturnsJob } from './notification-jobs.js';

/**
 * Issue #905 (owner ruling of 2026-12-29) — the acknowledgement of a withdrawal does not give up:
 * hourly for the first day after the statement, then once a day, until it is sent or the address is
 * erased. The administrators are told once, after the fifth failure.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A mail server that can be down. */
class SwitchableMailer extends InMemoryMailer {
  down = false;
  /** Runs while the mail server is being asked: what the database looks like then. */
  during: (() => Promise<void>) | null = null;
  override async send(input: MailerSendInput): Promise<MailerSendOutcome> {
    if (this.during) await this.during();
    if (this.down) throw new Error('mail server down');
    return super.send(input);
  }
}

describe('905 — the acknowledgement of a withdrawal goes out in the end', () => {
  let h: BackendServerHandle;
  let mailer: SwitchableMailer;
  let consumer: ReturnsFixtureMember;
  let reader: Awaited<ReturnType<typeof seedCrmAdmin>>;
  const jobs: CapturedReturnsJob[] = [];

  beforeAll(async () => {
    mailer = new SwitchableMailer();
    h = await setupBackendServer({ organizationsMailer: mailer, moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    const org = await makeOrganization(h.em().fork(), '905 Ack');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const row = await em.findOneOrFail(Organization, { id: org });
      row.isPersonal = true;
      row.taxId = null;
      await em.flush();
    });
    consumer = await makeMember(h.em().fork(), org, 'member', { label: 'AckConsumer' });
    reader = await seedCrmAdmin(h.em(), 'returns_reader_905_ack', ['returns:read']);
  }, 90_000);

  afterAll(async () => {
    reader.undo();
    releaseMembers();
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    mailer.down = false;
    mailer.during = null;
  });

  /** A withdrawal whose `case_submitted` job never ran: the acknowledgement is the hourly pass's. */
  async function filed(): Promise<{ id: string; orderId: string }> {
    const { orderId } = await seedReturnableOrder(h.em().fork(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      status: 'new',
    });
    const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: consumer.email,
      scope: 'whole_order',
      confirm: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    return { orderId, id: (res.json() as { data: SubmitWithdrawalResult }).data.returnCase.id };
  }

  const statementOf = (id: string) => h.em().fork().findOneOrFail(ReturnWithdrawalStatement, { returnCaseId: id }, { filters: false });
  const setStatement = (id: string, values: Record<string, unknown>) =>
    h.em().fork().nativeUpdate(ReturnWithdrawalStatement, { returnCaseId: id }, values, { filters: false });
  const mails = (id: string) =>
    mailer.sent.filter((m) => m.meta?.['kind'] === 'return_withdrawal_acknowledgement' && m.meta?.['returnCaseId'] === id);
  const bells = (id: string) => h.em().fork().count(AdminNotification, { kind: UNSENT_ACKNOWLEDGEMENT_BELL_KIND, subjectId: id }, { filters: false });
  const pass = (at: Date) => runReturnsHousekeepingJob(h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps, at);

  it('sends again one that gave up under the five-pass rule, without a data migration', async () => {
    const { id } = await filed();
    // What 0.117 left behind: five failures, no time of the last one, not sent.
    await setStatement(id, { acknowledgementAttempts: 5 });
    await pass(new Date(Date.now() + 10 * MIN));
    expect(mails(id)).toHaveLength(1);
    const row = await statementOf(id);
    expect(row.acknowledgementSentAt).toBeInstanceOf(Date);
    expect(await bells(id), 'the administrators were told under the old rule already').toBe(0);
  });

  it('keeps trying while the mail server is down, tells the administrators once, and sends when it is back', async () => {
    const { id } = await filed();
    mailer.down = true;
    const start = Date.now() + 10 * MIN;
    for (let hour = 0; hour < 7; hour += 1) await pass(new Date(start + hour * HOUR));
    let row = await statementOf(id);
    expect(row.acknowledgementAttempts).toBe(7);
    expect(row.acknowledgementLastFailure).toBe('failed');
    expect(row.acknowledgementLastAttemptAt?.getTime()).toBe(start + 6 * HOUR);
    const told = await bells(id);
    expect(told, 'the administrators who may read returns are told').toBeGreaterThan(0);

    // Then once a day: a day after the last attempt, and not in the hour after it.
    const last = row.acknowledgementLastAttemptAt!.getTime();
    await pass(new Date(last + DAY));
    await pass(new Date(last + DAY + HOUR));
    row = await statementOf(id);
    expect(row.acknowledgementAttempts).toBe(8);

    mailer.down = false;
    await pass(new Date(last + 2 * DAY));
    expect(mails(id)).toHaveLength(1);
    expect((await statementOf(id)).acknowledgementSentAt).toBeInstanceOf(Date);
    expect(await bells(id), 'told once').toBe(told);
  });

  it('stops when the address is erased', async () => {
    const { id } = await filed();
    await setStatement(id, { confirmationEmail: null });
    await pass(new Date(Date.now() + 10 * MIN));
    expect((await statementOf(id)).acknowledgementAttempts).toBe(0);
  });

  it('takes the oldest statements first, by the time they were received, and no more than the batch', async () => {
    const [a, b, c] = [await filed(), await filed(), await filed()];
    // Older than anything else in the database, so the batch is these.
    await setStatement(c.id, { submittedAt: new Date('2000-01-01T08:00:00Z') });
    await setStatement(a.id, { submittedAt: new Date('2000-01-02T08:00:00Z') });
    await setStatement(b.id, { submittedAt: new Date('2000-01-03T08:00:00Z') });
    const asked: string[] = [];
    const service = new WithdrawalAcknowledgementService({
      emFactory: () => h.em().fork(),
      acknowledge: async (returnCaseId): Promise<AcknowledgementOutcome> => {
        asked.push(returnCaseId);
        return { sent: false, reason: 'failed' };
      },
      bell: { announceUnsentAcknowledgement: async () => ({ status: 'not_present' }) },
      log: { warn: () => undefined },
      batchSize: 2,
    });
    await withSystemScope('test: one pass of the acknowledgements', () => service.resend(new Date(Date.now() + 10 * MIN)));
    expect(asked).toEqual([c.id, a.id]);
  });

  it('sent three days after the statement states when it was received, not when it is sent', async () => {
    const { id } = await filed();
    const received = (await statementOf(id)).submittedAt;
    await pass(new Date(received.getTime() + 3 * DAY));
    const [mail] = mails(id);
    expect(mail, 'sent by the pass').toBeDefined();
    expect(mail!.text).toContain(`We received your statement of withdrawal on ${formatReceivedAt(received, 'en-US', 'Europe/Warsaw')}.`);
    expect(mail!.text).not.toMatch(/\b(today|just now)\b/i);
  });
  describe('the operator', () => {
    const admin = (method: 'GET' | 'POST', url: string, cookies: Record<string, string> = ADMIN_COOKIE) =>
      h.app.inject({ method, url, cookies });
    const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;
    const detailOf = async (id: string) => dataOf<ReturnCaseDetail>(await admin('GET', `/api/v1/admin/returns/${id}`));

    it('sees on the case whether it went out, how often it was tried and why it failed', async () => {
      const { id } = await filed();
      mailer.down = true;
      await pass(new Date(Date.now() + 10 * MIN));
      const delivery = (await detailOf(id)).withdrawalStatement!.acknowledgementDelivery!;
      expect(delivery).toMatchObject({ attempts: 1, lastFailure: 'failed', hasAddress: true, addressErased: false });
      expect(delivery.lastAttemptAt).not.toBeNull();
      const buyer = await asMember(h, consumer, 'GET', `/api/v1/returns/${id}`);
      expect((buyer.json() as { data: ReturnCaseDetail }).data.withdrawalStatement).not.toHaveProperty('acknowledgementDelivery');
    });

    it('sends it again through the same send, audited without the address, with returns:write only', async () => {
      const { id } = await filed();
      const url = `/api/v1/admin/returns/${id}/withdrawal-acknowledgement/send`;
      expect((await admin('POST', url, reader.cookies)).statusCode).toBe(403);

      mailer.down = true;
      const failed = await admin('POST', url);
      expect(failed.statusCode, failed.body).toBe(200);
      expect(dataOf<WithdrawalAcknowledgementSendResult>(failed)).toEqual({ sent: false, reason: 'failed' });
      expect((await detailOf(id)).withdrawalStatement!.acknowledgementDelivery).toMatchObject({ lastFailure: 'failed' });

      mailer.down = false;
      expect(dataOf<WithdrawalAcknowledgementSendResult>(await admin('POST', url))).toEqual({ sent: true, reason: null });
      expect(mails(id)).toHaveLength(1);
      expect(mails(id)[0]!.messageId).toBe(`return_withdrawal_acknowledgement:${id}`);
      expect((await detailOf(id)).withdrawalStatement!.acknowledgementSentAt).not.toBeNull();
      expect(dataOf<WithdrawalAcknowledgementSendResult>(await admin('POST', url)), 'sent already').toEqual({ sent: true, reason: null });
      expect(mails(id)).toHaveLength(1);

      const entries = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return_case.withdrawal_acknowledgement.send' });
      expect(entries).toHaveLength(2);
      expectNoAuditValues(entries, [consumer.email, 'Ewa Nowak', consumer.organizationId, consumer.id]);
    });

    it('holds no transaction open while the mail server answers', async () => {
      const { id } = await filed();
      const open: string[] = [];
      mailer.during = async () => {
        const rows = await h
          .em()
          .fork()
          .getConnection()
          .execute<Array<{ state: string }>>(
            `select state from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`,
          );
        open.push(...rows.map((r) => r.state));
      };
      const res = await admin('POST', `/api/v1/admin/returns/${id}/withdrawal-acknowledgement/send`);
      expect(dataOf<WithdrawalAcknowledgementSendResult>(res)).toEqual({ sent: true, reason: null });
      expect(mails(id)).toHaveLength(1);
      expect(open, 'a transaction waited on the mail server').toEqual([]);
    });

    it('two operators pressing at once send one message, and record at most two entries', async () => {
      const { id } = await filed();
      mailer.during = () => new Promise((resolve) => setTimeout(resolve, 400));
      const url = `/api/v1/admin/returns/${id}/withdrawal-acknowledgement/send`;
      const [a, b] = await Promise.all([admin('POST', url), admin('POST', url)]);
      expect([a.statusCode, b.statusCode], `${a.body} ${b.body}`).toEqual([200, 200]);
      expect([dataOf<WithdrawalAcknowledgementSendResult>(a), dataOf<WithdrawalAcknowledgementSendResult>(b)]).toEqual([
        { sent: true, reason: null },
        { sent: true, reason: null },
      ]);
      // One message to the mail server. The injected mailer writes no `email_deliveries` row (see
      // `setupBackendServer`'s `organizationsMailer`), so the database side is the statement and the log.
      expect(mails(id)).toHaveLength(1);
      const row = await statementOf(id);
      expect(row.acknowledgementClaimedUntil ?? null, 'the claim is let go').toBeNull();
      const entries = await h.em().fork().count(AuditLogEntry, { objectId: id, action: 'return_case.withdrawal_acknowledgement.send' });
      expect(entries).toBeGreaterThanOrEqual(1);
      expect(entries).toBeLessThanOrEqual(2);
      expect(row.acknowledgementSentAt).toBeInstanceOf(Date);
    });

    it('gets the text to send itself when it cannot go out, in the statement’s language', async () => {
      const { id } = await filed();
      const received = (await statementOf(id)).submittedAt;
      await setStatement(id, { confirmationEmail: null });
      const res = await admin('GET', `/api/v1/admin/returns/${id}/withdrawal-acknowledgement/text`, reader.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const text = dataOf<WithdrawalAcknowledgementText>(res);
      expect(text.language).toBe('en-US');
      expect(text.subject).toMatch(/We received your withdrawal from the contract \(order .+\)/);
      expect(text.text).toContain(`We received your statement of withdrawal on ${formatReceivedAt(received, 'en-US', 'Europe/Warsaw')}.`);
      expect(text.text).toContain('Name: Ewa Nowak');
      expect(dataOf<WithdrawalAcknowledgementSendResult>(await admin('POST', `/api/v1/admin/returns/${id}/withdrawal-acknowledgement/send`))).toEqual({
        sent: false,
        reason: 'no_recipient',
      });
      expect((await detailOf(id)).withdrawalStatement!.acknowledgementDelivery).toMatchObject({ hasAddress: false, addressErased: false });
    });

    it('finds nothing for a case without a statement, or an unknown one', async () => {
      const unknown = randomUUID();
      expect((await admin('POST', `/api/v1/admin/returns/${unknown}/withdrawal-acknowledgement/send`)).statusCode).toBe(404);
      expect((await admin('GET', `/api/v1/admin/returns/${unknown}/withdrawal-acknowledgement/text`)).statusCode).toBe(404);
    });
  });
});
