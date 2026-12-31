import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { effectiveState } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { runCustomerErasureJob as listsJob } from '../../../../packages/modules/shopping_lists/dist/backend/workers/customer-erasure-worker.js';
import { runCustomerErasureJob as comparisonsJob } from '../../../../packages/modules/comparisons/dist/backend/workers/customer-erasure-worker.js';
import { runCustomerErasureJob as analyticsJob } from '../../../../packages/modules/analytics/dist/backend/workers/customer-erasure-worker.js';

const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const LONG_AGO = new Date(Date.now() - 3 * 365 * 24 * 60 * 60_000);

/**
 * Issue #3942 — when the `customers` sweep anonymises an account, `shopping_lists` and `comparisons`
 * delete its lists and comparisons and `analytics` takes it off its events; their daily pass does the
 * same for accounts anonymised earlier or while the module was off. Nobody else's rows change.
 */
describe('the lists, comparisons and events of an anonymised customer (#3942)', () => {
  let h: BackendServerHandle;
  let organizationId: string;
  let channelId: string;
  const accounts: string[] = [];
  const started = new Date();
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

  const jobDeps = (module: string, service: string) => ({
    isPresent: () => effectiveState.isPresent(module),
    erasure: h.container.resolve(service) as never,
    log: { warn: (_: unknown, message: string) => { throw new Error(message); } },
  });

  const list = (owner: string) =>
    sql(
      `with l as (insert into shopping_lists (id, organization_id, customer_account_id, name, is_default, created_at, updated_at)
                  values (gen_random_uuid(), ?, ?, 'For Anna', true, now(), now()) returning id)
       insert into shopping_list_items (id, shopping_list_id, product_id, quantity, note, created_at, updated_at)
       select gen_random_uuid(), l.id, gen_random_uuid(), 1, 'Call Anna first', now(), now() from l`,
      [organizationId, owner],
    );
  const orphanItems = () =>
    count('shopping_list_items i where not exists (select 1 from shopping_lists l where l.id = i.shopping_list_id)', []);
  const comparison = (owner: string | null, visitor: string | null) =>
    sql(
      `insert into comparisons (id, share_token, customer_account_id, organization_id, anonymous_token, sales_channel_id)
       values (gen_random_uuid(), ?, ?, ?, ?, ?)`,
      [randomUUID().slice(0, 22), owner, owner === null ? null : organizationId, visitor, channelId],
    );
  const event = (owner: string | null, sessionId: string, copies = 1) =>
    sql(
      `insert into analytics_events (id, type, occurred_at, recorded_at, customer_account_id, organization_id, session_id, properties)
       select gen_random_uuid(), 'search.performed', now(), now(), ?, ?, ?, '{"query":"Anna"}' from generate_series(1, ?)`,
      [owner, owner === null ? null : organizationId, sessionId, copies],
    );

  const SUBJECTS: readonly Subject[] = [
    {
      module: 'shopping_lists',
      action: 'shopping_list.erase_for_account',
      after: { deletedLists: 1 },
      seed: async (owner) => void (await list(owner)),
      left: (owner) => count('shopping_lists where customer_account_id = ?', [owner]),
      async bystander() {
        const other = await account(`lists-${randomUUID().slice(0, 8)}`);
        await list(other);
        return async () => (await count('shopping_lists where customer_account_id = ?', [other])) - (await orphanItems());
      },
      tick: () => listsJob(jobDeps('shopping_lists', 'shoppingListsCustomerErasure')),
    },
    {
      module: 'comparisons',
      action: 'comparison.erase_for_account',
      after: { deletedComparisons: 1 },
      seed: async (owner) => void (await comparison(owner, null)),
      left: (owner) => count('comparisons where customer_account_id = ?', [owner]),
      async bystander() {
        const visitor = randomUUID().slice(0, 22);
        await comparison(null, visitor);
        return () => count('comparisons where anonymous_token = ?', [visitor]);
      },
      tick: () => comparisonsJob(jobDeps('comparisons', 'comparisonsCustomerErasure')),
    },
    {
      module: 'analytics',
      action: 'analytics_event.erase_for_account',
      after: { clearedEvents: 2 },
      seed: async (owner) => void (await event(owner, `s-${owner}`, 2)),
      left: (owner) =>
        count('analytics_events where customer_account_id = ? or session_id = ?', [owner, `s-${owner}`]),
      async bystander() {
        const session = randomUUID();
        await event(null, session);
        return () => count('analytics_events where session_id = ? and properties is not null', [session]);
      },
      tick: () => analyticsJob(jobDeps('analytics', 'analyticsCustomerErasure')),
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
      await sql(`delete from shopping_lists where customer_account_id = any(?::uuid[])`, [ids]);
      await sql(`delete from comparisons where customer_account_id = any(?::uuid[]) or created_at >= ?`, [ids, started]);
      await sql(`delete from analytics_events where recorded_at >= ?`, [started]);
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

  it('keeps every event for the counts, and clears a customer with more events than one batch holds', async () => {
    const busy = await account('busy', LONG_AGO);
    const session = `s-${busy}`;
    await event(busy, session, 1001);
    await sql('update customer_accounts set anonymized_at = now() where id = ?', [busy]);
    const before = await count('analytics_events', []);
    await runWithoutTenantContext(() => analyticsJob(jobDeps('analytics', 'analyticsCustomerErasure')));
    expect(await count('analytics_events', [])).toBe(before);
    expect(await count('analytics_events where customer_account_id = ? or session_id = ?', [busy, session])).toBe(0);
    const audit = await sql<{ state_after: { clearedEvents: number } }>(
      'select state_after from audit_log_entries where action = ? and object_id = ?',
      ['analytics_event.erase_for_account', busy],
    );
    expect(audit.map((entry) => entry.state_after.clearedEvents).sort()).toEqual([1, 1000]);
  });
});
