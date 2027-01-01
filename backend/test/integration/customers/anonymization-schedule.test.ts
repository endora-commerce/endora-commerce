import { randomUUID } from 'node:crypto';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANONYMIZED_EMAIL_RECIPIENT,
  AUDIT_ERASED_MARKER,
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { Cart, CustomerAccount, EmailDelivery, Organization } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { defineModuleWorker } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import {
  CUSTOMER_ACCOUNTS_SETTING_CODES,
  manifest as customerAccountsManifest,
} from '../../../../packages/modules/customer_accounts/src/manifest.js';
import {
  ANONYMIZATION_SWEEP_QUEUE,
  ANONYMIZATION_SWEEP_SCHEDULER_ID,
  FORMER_ANONYMIZATION_SWEEP_QUEUE,
  ensureAnonymizationSweepSchedule,
  startAnonymizationSweep,
  type AnonymizationSweepWorker,
} from '../../../../packages/modules/customer_accounts/src/backend/workers/anonymization-sweep-worker.js';

const DAY_MS = 86_400_000;
const RETENTION_DAYS = 30;

/**
 * Issue #677 — a soft-deleted account past `customers.deletion_retention_days`
 * is anonymised by the **scheduled job**.
 *
 * Every other test of the sweep calls `sweep()` by hand, which is how the sweep
 * went without a caller while its tests stayed green. Here nothing calls it:
 * the module's own `startAnonymizationSweep` builds the consumer and installs
 * the Job Scheduler on a real Redis, over the sweep worker the composed module
 * built, and attaches the consumer through the platform's worker seam
 * (`defineModuleWorker`, which is what `ctx.worker` applies). What anonymises
 * the account is the job BullMQ produces from that schedule.
 *
 * The retention window is set to 30 days, so an account deleted 31 days ago is
 * due only if the tick reads the setting — at the default of 365 it would not
 * be — and one deleted 29 days ago is inside the window and stays as it is.
 *
 * It is `customer_accounts`' since issue #3955: switching `customers` off, on either axis, delays nothing.
 *
 * The shared test server composes no consumer (`processRunsWorkers` is false
 * there), so this file is where the two halves meet; that the module's
 * composition makes this same call is held by
 * `packages/modules/customer_accounts/src/backend/anonymization-sweep-is-scheduled.test.ts`.
 * The queue lives under a key prefix of this run's own, because the Redis is
 * shared with every other run on the machine.
 */
describe('customer_accounts — the anonymization sweep runs on its schedule (#677)', () => {
  let h: BackendServerHandle;
  let redis: Redis;
  let queue: Queue;
  let worker: Worker | undefined;
  let organizationId: string;
  let stopListening: () => void = () => undefined;
  const closers: Array<() => Promise<void>> = [];
  const prefix = `customers-anonymization-test-${randomUUID().slice(0, 8)}`;
  const RUN = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  const deliveries: string[] = [];
  const completed: string[] = [];
  const announced: string[] = [];

  /** A customer account soft-deleted `daysAgo` days ago. */
  async function deletedAccount(label: string, daysAgo: number): Promise<string> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${label}-${RUN}@anonymization-schedule.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Sweep',
      lastName: label,
      emailVerifiedAt: new Date(),
      deletedAt: new Date(Date.now() - daysAgo * DAY_MS),
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return row.id;
  }

  const ORG_BLOCK_REASON = 'Sweep subject abused the returns policy';

  /**
   * Issue #923 — a subject an earlier release anonymised: the account is
   * finished, its personal organisation got the name, the blank address and
   * `deletedAt`, and still holds a legal name and a block reason.
   */
  async function earlierScrubbedSubject(label: string): Promise<{ accountId: string; organizationId: string }> {
    const em = h.em().fork();
    const scrubbedAt = new Date(Date.now() - (RETENTION_DAYS + 5) * DAY_MS);
    const accountId = randomUUID();
    const org = em.create(Organization, {
      name: 'Deleted customer',
      legalName: `Sweep ${label} Handel`,
      taxId: null, // a personal organization has no tax ID (specs/177-tax-id-scope/)
      personalAccountId: accountId,
      status: 'blocked',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      blockedAt: scrubbedAt,
      blockedReason: ORG_BLOCK_REASON,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
      deletedAt: scrubbedAt,
    } as never);
    await em.persist(org).flush();
    const row = em.create(CustomerAccount, {
      id: accountId,
      organizationId: org.id,
      email: `deleted+${accountId}@anonymized.invalid`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Deleted customer',
      lastName: 'Deleted customer',
      deletedAt: scrubbedAt,
      anonymizedAt: scrubbedAt,
    } as never);
    await em.persist(row).flush();
    accounts.push(accountId);
    return { accountId, organizationId: org.id };
  }

  async function organizationResidue(id: string): Promise<{ legalName: string | null; blockedReason: string | null }> {
    const row = await h.em().fork().findOneOrFail(Organization, { id }, { filters: false });
    return { legalName: row.legalName ?? null, blockedReason: row.blockedReason ?? null };
  }

  const organizationAuditRows = (id: string) =>
    h.em().fork().find(AuditLogEntry, { action: 'organization.anonymized', objectId: id });

  /** Issue #844 — the subject's own profile rows, as e-mail and IP. */
  const historyOf = async (id: string) =>
    (
      await h.em().fork().find(AuditLogEntry, { action: 'customer_account.profile_updated', objectId: id })
    ).map((row) => ({ email: (row.stateAfter as { email?: unknown } | null)?.email, ip: row.ipAddress }));

  const redactionMarkers = (id: string) =>
    h.em().fork().find(AuditLogEntry, { action: 'audit.redacted', objectId: id });

  const isFinished = async (id: string): Promise<boolean> => {
    const residue = await organizationResidue(id);
    return residue.legalName === null && residue.blockedReason === null;
  };

  async function stateOf(id: string): Promise<{ email: string; anonymizedAt: Date | null }> {
    const row = await h.em().fork().findOneOrFail(CustomerAccount, { id }, { filters: false });
    return { email: row.email, anonymizedAt: row.anonymizedAt ?? null };
  }

  /**
   * The sweep commits the scrub first and announces it afterwards
   * (`customer_accounts` emits in its own bus scope once the write has
   * committed). A poll of the database can therefore see the account
   * anonymised a moment before the announcement arrives, and
   * backend-suite run 45156849521 caught exactly that gap. Wait for the
   * announcement itself rather than asserting it the instant the row reads
   * as anonymised.
   */
  const announcedFor = (accountId: string) => async (): Promise<boolean> =>
    announced.includes(accountId);

  const until = async (condition: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await condition()) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return condition();
  };

  const isAnonymized = async (id: string): Promise<boolean> => (await stateOf(id)).anonymizedAt !== null;

  /** Issue #920 — a cart of `customerAccountId` an operator rejected with a reason. */
  async function rejectedCart(customerAccountId: string, reason: string): Promise<string> {
    const em = h.em().fork();
    const cart = em.create(Cart, {
      customerAccountId,
      organizationId,
      status: 'rejected',
      rejectedAt: new Date(),
      rejectedByActor: `admin:${randomUUID()}`,
      rejectedReason: reason,
    });
    await em.persist(cart).flush();
    return cart.id;
  }

  /** Issue #928 — the record of one e-mail sent to `recipient`, as the recording mailer writes it. */
  async function deliveryTo(recipient: string, subject: string): Promise<string> {
    const em = h.em().fork();
    const row = em.create(EmailDelivery, {
      messageId: `anonymization-schedule.${randomUUID()}`,
      recipient,
      kind: 'organization_rejected',
      status: 'sent',
      subject,
      context: { reason: subject },
    });
    await em.persist(row).flush();
    deliveries.push(row.id);
    return row.id;
  }

  async function deliveryOf(id: string): Promise<{ recipient: string; subject: string | null; context: unknown }> {
    const row = await h.em().fork().findOneOrFail(EmailDelivery, { id });
    return { recipient: row.recipient, subject: row.subject ?? null, context: row.context ?? null };
  }

  async function cartReasonOf(id: string): Promise<{ status: string; rejectedReason: string | null }> {
    const row = await h.em().fork().findOneOrFail(Cart, { id }, { filters: false });
    return { status: row.status, rejectedReason: row.rejectedReason ?? null };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([customerAccountsManifest.settings!]);
    await h.settings.adminService.setValueForAllChannels(
      CUSTOMER_ACCOUNTS_SETTING_CODES.DELETION_RETENTION_DAYS,
      RETENTION_DAYS,
      null,
      { actorAdminUserId: null },
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    organizationId = await seedCrmOrganization(h.em().fork(), `anonymization-schedule-${RUN}`);
    stopListening = h.eventBus.on(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT as never, (event: unknown) => {
      announced.push((event as { customerAccountId: string }).customerAccountId);
    });
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    queue = new Queue(ANONYMIZATION_SWEEP_QUEUE, { connection: redis, prefix });
  }, 120_000);

  afterAll(async () => {
    stopListening();
    for (const close of closers) await close();
    await worker?.close();
    await queue?.obliterate({ force: true }).catch(() => undefined);
    await queue?.close();
    redis?.disconnect();
    if (h) {
      if (deliveries.length > 0) {
        await h
          .em()
          .getConnection()
          .execute(`delete from "email_deliveries" where "id" = any(?::uuid[])`, [`{${deliveries.join(',')}}`]);
      }
      if (accounts.length > 0) {
        await h
          .em()
          .getConnection()
          .execute(`delete from "carts" where "customer_account_id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
        await h
          .em()
          .getConnection()
          .execute(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
      await h.settings.adminService.setValueForAllChannels(
        CUSTOMER_ACCOUNTS_SETTING_CODES.DELETION_RETENTION_DAYS,
        365,
        null,
        { actorAdminUserId: null },
      );
    }
    await teardownBackendServer(h);
  });

  it('one tick anonymises an account past the retention window, announces it, and leaves one inside the window untouched — nothing calls sweep()', async () => {
    const due = await deletedAccount('due', RETENTION_DAYS + 1);
    const inside = await deletedAccount('inside', RETENTION_DAYS - 1);
    const insideBefore = await stateOf(inside);

    // What a release before #3955 left in Redis: `customers`' queue with its daily schedule and a waiting job.
    const former = new Queue(FORMER_ANONYMIZATION_SWEEP_QUEUE, { connection: redis, prefix });
    closers.push(() => former.close());
    await former.upsertJobScheduler(FORMER_ANONYMIZATION_SWEEP_QUEUE, { every: DAY_MS }, { name: 'sweep', data: {} });
    await former.add('sweep', {});

    const started = await startAnonymizationSweep({
      processRunsWorkers: true,
      moduleQueueRedis: redis,
      queuePrefix: prefix,
      // The sweep worker the composed module built, as its composition hands it over.
      sweeper: h.container.resolve<AnonymizationSweepWorker>('anonymizationSweepWorker'),
      log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never,
      attach: (built) => {
        worker = defineModuleWorker('customer_accounts', built);
        built.on('completed', (job) => {
          completed.push(job.id ?? '');
        });
      },
      onClose: (close) => closers.push(close),
    });
    expect(started).toBe(true);

    // The schedule is installed on the queue, under its own stable id.
    expect((await queue.getJobSchedulers()).map((scheduler) => scheduler.key)).toEqual([
      ANONYMIZATION_SWEEP_SCHEDULER_ID,
    ]);
    // It is the only one: the former queue is gone, its schedule and its jobs with it.
    expect(await former.getJobSchedulers()).toEqual([]);
    expect(await former.getJobCountByTypes('waiting', 'delayed', 'active')).toBe(0);
    // And its first job anonymises the account past the window.
    expect(await until(() => isAnonymized(due), 60_000)).toBe(true);
    expect((await stateOf(due)).email).toBe(`deleted+${due}@anonymized.invalid`);
    expect(await until(announcedFor(due), 10_000)).toBe(true);

    // The account still inside the window is untouched.
    expect(await stateOf(inside)).toEqual(insideBefore);
    expect(announced).not.toContain(inside);
  }, 120_000);

  it('installing the schedule again (a restart, or a second replica) keeps one scheduler under the same id', async () => {
    await ensureAnonymizationSweepSchedule(queue);
    await ensureAnonymizationSweepSchedule(queue);
    expect((await queue.getJobSchedulers()).map((scheduler) => scheduler.key)).toEqual([
      ANONYMIZATION_SWEEP_SCHEDULER_ID,
    ]);
  }, 60_000);

  it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
    'with customers %s the tick runs all the same: the account is anonymised, one inside the window is not, and an earlier scrub is finished',
    async (axis) => {
      const due = await deletedAccount(`off-${axis}`, RETENTION_DAYS + 1);
      // Issue #920 — `carts`' step of the cascade waits with the rest of it.
      const cart = await rejectedCart(due, `Operator note about ${due}`);
      const residual = await earlierScrubbedSubject(`off-${axis}`);
      // Issue #844 — a row of the subject's history that holds its e-mail.
      const dueEmail = `off-${axis}-${RUN}@anonymization-schedule.test`;
      // Issue #928 — and `email`'s: the record of a message sent to the subject.
      const mail = await deliveryTo(dueEmail, `Rejected: note about ${due}`);
      await h.auditLogService.record({
        actorCustomerAccountId: due,
        action: 'customer_account.profile_updated',
        objectType: 'customer_account',
        objectId: due,
        stateAfter: { email: dueEmail },
        ipAddress: '203.0.113.9',
      });
      const inside = await deletedAccount(`off-inside-${axis}`, RETENTION_DAYS - 1);
      const insideBefore = await stateOf(inside);
      await withModuleOff('customers', axis, async () => {
        // The window stays the operator's while `customers` is off: 30 days, read and changed as with it on.
        const written = await h.app.inject({
          method: 'PUT',
          url: `/api/v1/admin/settings/${encodeURIComponent(CUSTOMER_ACCOUNTS_SETTING_CODES.DELETION_RETENTION_DAYS)}/value`,
          cookies: { b2b_session: 'stub-admin-session' },
          payload: { scope: 'all', value: RETENTION_DAYS },
        });
        expect(written.statusCode, written.body).toBeLessThan(300);
        const job = await queue.add('sweep', {});
        expect(await until(async () => completed.includes(job.id ?? ''), 60_000)).toBe(true);
        expect(await until(() => isAnonymized(due), 60_000)).toBe(true);
        expect(await until(announcedFor(due), 10_000)).toBe(true);
        // The composed `customer_accounts` reached `carts` through its port: the reason is gone, the status kept.
        expect(await cartReasonOf(cart)).toEqual({ status: 'rejected', rejectedReason: null });
        // And `email` through its own: the record keeps no trace of the address, the subject or the envelope.
        expect(await deliveryOf(mail)).toEqual({ recipient: ANONYMIZED_EMAIL_RECIPIENT, subject: null, context: null });
        // And the earlier scrub is finished in the same tick, with one audit row
        // and no second announcement.
        expect(await until(() => isFinished(residual.organizationId), 60_000)).toBe(true);
        expect(await organizationAuditRows(residual.organizationId)).toHaveLength(1);
        expect(announced).not.toContain(residual.accountId);
        // Issue #844 — and the history of both subjects is erased, with one marker
        // each. Waited for: the organisation is finished at step 1 of the cascade,
        // and the marker is written at step 3.
        const marked = async (id: string) => (await redactionMarkers(id)).length > 0;
        expect(await until(() => marked(due), 60_000)).toBe(true);
        expect(await until(() => marked(residual.accountId), 60_000)).toBe(true);
        expect(await historyOf(due)).toEqual([{ email: AUDIT_ERASED_MARKER, ip: AUDIT_ERASED_MARKER }]);
        expect(await redactionMarkers(due)).toHaveLength(1);
        expect(await redactionMarkers(residual.accountId)).toHaveLength(1);
        expect(announced.filter((id) => id === due)).toHaveLength(1);
        expect(await stateOf(inside)).toEqual(insideBefore);
      });
    },
    120_000,
  );
});
