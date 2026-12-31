import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { effectiveState } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { runCustomerErasureJob as inventoryJob } from '../../../../packages/modules/inventory/dist/backend/workers/customer-erasure-worker.js';
import { runCustomerErasureJob as mfaJob } from '../../../../packages/modules/mfa/dist/backend/workers/customer-erasure-worker.js';
import { runCustomerErasureJob as pwaJob } from '../../../../packages/modules/pwa/dist/backend/workers/customer-erasure-worker.js';

const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const LONG_AGO = new Date(Date.now() - 3 * 365 * 24 * 60 * 60_000);

/**
 * Issue #3935 — `inventory`, `mfa` and `pwa` delete a customer's rows when the `customers` sweep
 * anonymises the account, and their daily pass deletes those of accounts anonymised earlier or while
 * the module was off. Nobody else's rows go.
 */
describe('the rows of an anonymised customer in inventory, mfa and pwa (#3935)', () => {
  let h: BackendServerHandle;
  let organizationId: string;
  let channelId: string;
  const accounts: string[] = [];
  const RUN = randomUUID().slice(0, 8);

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(query, params)) as T[];
  const count = async (query: string, params: unknown[]): Promise<number> =>
    (await sql<{ n: number }>(`select count(*)::int as "n" from ${query}`, params))[0]!.n;

  async function account(label: string, deletedAt: Date | null = null): Promise<string> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${label}-${RUN}@rows-erasure.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Rows',
      lastName: label,
      emailVerifiedAt: new Date(),
      deletedAt,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return row.id;
  }

  const sweep = (): Promise<number> =>
    withSystemScope('rows erasure test: run the customers retention sweep', () =>
      (h.container.resolve('customers') as { handle(): { anonymizationSweepWorker: { sweep(): Promise<number> } } })
        .handle()
        .anonymizationSweepWorker.sweep(),
    );

  interface Subject {
    readonly module: string;
    readonly action: string;
    readonly after: Record<string, number>;
    /** Seeds what the module keeps of `owner`. */
    seed(owner: string): Promise<void>;
    left(owner: string): Promise<number>;
    /** Seeds what nobody's anonymisation concerns, and answers how much of it is there. */
    bystander(): Promise<() => Promise<number>>;
    tick(): Promise<void>;
  }

  const jobDeps = (module: string) => ({
    isPresent: () => effectiveState.isPresent(module),
    erasure: h.container.resolve(`${module}CustomerErasure`) as never,
    log: { warn: (_: unknown, message: string) => { throw new Error(message); } },
  });

  const request = (owner: string | null, email: string) =>
    sql(
      `insert into availability_notifications (id, customer_account_id, organization_id, product_id, email, status, requested_at)
       values (gen_random_uuid(), ?, ?, gen_random_uuid(), ?, 'queued', now())`,
      [owner, owner === null ? null : organizationId, email],
    );
  const identity = (subjectType: string, owner: string) =>
    sql(
      `insert into mfa_social_identities (id, subject_type, subject_id, provider, provider_subject, email, linked_at)
       values (gen_random_uuid(), ?, ?, 'google', ?, ?, now())`,
      [subjectType, owner, randomUUID(), `${owner}@provider.test`],
    );
  const device = (owner: string | null) =>
    sql<{ id: string }>(
      `insert into push_subscriptions (id, sales_channel_id, customer_account_id, organization_id, endpoint, p256dh, auth, provider, status, created_at, last_seen_at)
       values (gen_random_uuid(), ?, ?, ?, ?, 'k', 'a', 'web_push', 'active', now(), now()) returning id`,
      [channelId, owner, owner === null ? null : organizationId, `https://push.test/${randomUUID()}`],
    );

  const SUBJECTS: readonly Subject[] = [
    {
      module: 'inventory',
      action: 'availability_notification.erase_for_account',
      after: { deletedRequests: 1 },
      seed: async (owner) => void (await request(owner, `${owner}@rows.test`)),
      left: (owner) => count('availability_notifications where customer_account_id = ?', [owner]),
      async bystander() {
        const email = `guest-${randomUUID()}@rows.test`;
        await request(null, email);
        return () => count('availability_notifications where email = ?', [email]);
      },
      tick: () => inventoryJob(jobDeps('inventory')),
    },
    {
      module: 'mfa',
      action: 'mfa.erase_for_account',
      after: { deletedSocialIdentities: 1, deletedEnrolments: 1 },
      async seed(owner) {
        await identity('customer', owner);
        const [enrolment] = await sql<{ id: string }>(
          `insert into mfa_enrolments (id, subject_type, subject_id, status, secret_ciphertext, secret_iv, secret_auth_tag, created_at, updated_at)
           values (gen_random_uuid(), 'customer', ?, 'active', '\\x01', '\\x01', '\\x01', now(), now()) returning id`,
          [owner],
        );
        await sql(
          `insert into mfa_recovery_codes (id, enrolment_id, code_hash, created_at) values (gen_random_uuid(), ?, 'h', now())`,
          [enrolment!.id],
        );
      },
      left: (owner) =>
        count(
          `(select subject_id from mfa_social_identities where subject_type = 'customer'
            union all select subject_id from mfa_enrolments where subject_type = 'customer') as r where subject_id = ?`,
          [owner],
        ),
      async bystander() {
        const admin = randomUUID();
        await identity('admin', admin);
        return () => count('mfa_social_identities where subject_id = ?', [admin]);
      },
      tick: () => mfaJob(jobDeps('mfa')),
    },
    {
      module: 'pwa',
      action: 'pwa.erase_for_account',
      after: { deletedSubscriptions: 1, deletedPreferences: 1 },
      async seed(owner) {
        await device(owner);
        await sql(
          `insert into push_notification_preferences (id, customer_account_id, organization_id, order_status_enabled, quote_status_enabled, created_at, updated_at)
           values (gen_random_uuid(), ?, ?, false, true, now(), now())`,
          [owner, organizationId],
        );
      },
      left: (owner) =>
        count(
          `(select customer_account_id from push_subscriptions union all select customer_account_id from push_notification_preferences) as r
            where customer_account_id = ?`,
          [owner],
        ),
      async bystander() {
        const [row] = await device(null);
        return () => count('push_subscriptions where id = ?', [row!.id]);
      },
      tick: () => pwaJob(jobDeps('pwa')),
    },
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    organizationId = await seedCrmOrganization(h.em(), `rows-erasure-${RUN}`);
    channelId = (await sql<{ id: string }>('select id from sales_channels limit 1'))[0]!.id;
  }, 90_000);

  afterAll(async () => {
    if (h) {
      const ids = `{${accounts.join(',')}}`;
      await sql(`delete from availability_notifications where customer_account_id = any(?::uuid[]) or email like '%@rows.test'`, [ids]);
      await sql(`delete from mfa_social_identities where subject_id = any(?::uuid[]) or email like '%@provider.test'`, [ids]);
      await sql(`delete from mfa_enrolments where subject_id = any(?::uuid[])`, [ids]);
      await sql(`delete from push_subscriptions where endpoint like 'https://push.test/%'`);
      await sql(`delete from push_notification_preferences where customer_account_id = any(?::uuid[])`, [ids]);
      await sql(`delete from customer_accounts where id = any(?::uuid[])`, [ids]);
    }
    await teardownBackendServer(h);
  });

  describe.each(SUBJECTS)('$module', (subject) => {
    it('deletes them with the anonymisation, records counts only, and leaves everybody else', async () => {
      const doomed = await account(`doomed-${subject.module}`, LONG_AGO);
      const live = await account(`live-${subject.module}`);
      const restorable = await account(`restorable-${subject.module}`, new Date());
      for (const owner of [doomed, live, restorable]) await subject.seed(owner);
      const before = await subject.left(live);
      const bystander = await subject.bystander();

      expect(await sweep()).toBeGreaterThanOrEqual(1);
      expect(await subject.left(doomed)).toBe(0);

      await runWithoutTenantContext(() => subject.tick());
      expect(await subject.left(live)).toBe(before);
      expect(await subject.left(restorable)).toBe(before);
      expect(await bystander()).toBe(1);

      const audit = await sql<{ object_type: string; state_before: unknown; state_after: unknown }>(
        'select object_type, state_before, state_after from audit_log_entries where action = ? and object_id = ?',
        [subject.action, doomed],
      );
      expect(audit).toEqual([{ object_type: 'customer_account', state_before: null, state_after: subject.after }]);
    });

    it('deletes those of an account anonymised earlier at the next daily pass', async () => {
      const earlier = await account(`earlier-${subject.module}`, LONG_AGO);
      await sql('update customer_accounts set anonymized_at = now() where id = ?', [earlier]);
      await subject.seed(earlier);
      await runWithoutTenantContext(() => subject.tick());
      expect(await subject.left(earlier)).toBe(0);
    });

    it.each(AXES)('while it is off (%s) they stay, and the first pass after its return deletes them', async (axis) => {
      const missed = await account(`missed-${subject.module}-${axis}`, LONG_AGO);
      await subject.seed(missed);
      const seeded = await subject.left(missed);
      await withModuleOff(subject.module, axis, async () => {
        expect(await sweep()).toBeGreaterThanOrEqual(1);
        await runWithoutTenantContext(() => subject.tick());
        expect(await subject.left(missed)).toBe(seeded);
      });
      await runWithoutTenantContext(() => subject.tick());
      expect(await subject.left(missed)).toBe(0);
    });
  });
});
