import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SubmitWithdrawalResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import type { MailerSendInput, MailerSendOutcome } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { AdminNotification, Organization, ReturnWithdrawalStatement } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import {
  WithdrawalAcknowledgementService,
  type AcknowledgementOutcome,
} from '../../../../packages/modules/returns/src/backend/services/withdrawal-acknowledgement-service.js';
import { formatReceivedAt } from '../../../../packages/modules/returns/src/backend/services/notifications/messages.js';
import { UNSENT_ACKNOWLEDGEMENT_BELL_KIND } from '../../../../packages/modules/returns/src/backend/services/notifications/admin-bell.js';
import { resetReturnGraph, seedReturnableOrder } from './helpers.js';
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
  override async send(input: MailerSendInput): Promise<MailerSendOutcome> {
    if (this.down) throw new Error('mail server down');
    return super.send(input);
  }
}

describe('905 — the acknowledgement of a withdrawal goes out in the end', () => {
  let h: BackendServerHandle;
  let mailer: SwitchableMailer;
  let consumer: ReturnsFixtureMember;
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
  }, 90_000);

  afterAll(async () => {
    releaseMembers();
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    mailer.down = false;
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
});
