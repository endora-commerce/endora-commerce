import { asValue, type AwilixContainer } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ORGANIZATION_HOOKABLE_ACTIONS,
  type CustomerAccountCommandPort,
  type OrganizationJoinRequestPort,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { manifest as organizationsManifest } from '../../../../packages/modules/organizations/src/manifest.js';

/**
 * `specs/191-membership-join-requests/` T064, FR-081, research R-15 — two
 * requests to one target at its last free place of the day never both pass:
 * `create` counts under a `for update` lock on the target's Organization row.
 * The first is held in a `beforeCommit` hook after its count and its insert;
 * the second waits on the target's row (Postgres shows it waiting on a lock),
 * and once the first commits it counts it and answers
 * `429 ORGANIZATION_JOIN_REQUEST_LIMIT` with nothing written.
 */
describe('the join-request daily limit under two concurrent requests (T064)', () => {
  let h: BackendServerHandle;
  let port: OrganizationJoinRequestPort;
  let accounts: CustomerAccountCommandPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: join-request limit race', fn);
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;

  async function registrant() {
    const created = await asSystem(() =>
      accounts.createStandalone({
        email: `join-limit-${stamp}-${seq++}@example.test`,
        password: 'a-very-strong-password-191',
        firstName: 'Reg',
        lastName: 'Istrant',
      }),
    );
    await asSystem(() => accounts.markEmailVerified(created.id, { verifiedAt: new Date() }));
    return created;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<OrganizationJoinRequestPort>('organizationJoinRequestPort');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('admits the first and refuses the second with 429, never 21 in a day', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Limit company ${stamp} ${seq++}`);
    // Nineteen attempts already today (an attempt is an attempt, whatever became of it).
    await sql(
      `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id", "language", "expires_at", "created_at", "updated_at", "decided_at", "decided_by_kind")
       select gen_random_uuid(), ?, ?, 'rejected', 'port', 'organization_administrators', 'PL0000000000', 'en', now(), now(), now(), now(), 'system'
       from generate_series(1, 19)`,
      [company.id, (await registrant()).id],
    );
    const [first, second] = [await registrant(), await registrant()];

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const hooks = sealedCommandHookRegistry({
      hookableActions: (organizationsManifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'organizations', ...declaration })),
      moduleDependencies: { limit_race_fixture: ['organizations'] },
      hooks: [
        {
          moduleId: 'limit_race_fixture',
          entries: [
            {
              id: 'hold-the-first',
              on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestCreate,
              phase: 'beforeCommit',
              handler: async (ctx) => {
                if ((ctx.data as { customerAccountId?: string }).customerAccountId !== first.id) return;
                held();
                await gate;
              },
            },
          ],
        },
      ],
    });
    const container = h.container as unknown as AwilixContainer<{ commandBus: CommandBus; auditLogService: AuditPort }>;
    const original = container.registrations['commandBus']!;
    container.register({ commandBus: asValue(new CommandBus(h.orm, container.cradle.auditLogService, h.eventBus, { hooks })) });
    try {
      const admitted = asSystem(() => port.requestToJoin({ customerAccountId: first.id, organizationId: company.id }));
      await holding;
      const refused = asSystem(() => port.requestToJoin({ customerAccountId: second.id, organizationId: company.id }));
      void refused.catch(() => undefined);
      for (let i = 0; ; i += 1) {
        const [row] = await sql<Array<{ n: number }>>(
          `select count(*)::int as "n" from pg_stat_activity where "datname" = current_database() and "wait_event_type" = 'Lock'`,
        );
        if (row!.n > 0) break;
        if (i >= 100) throw new Error('the second request never waited on the target’s row');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      release();

      await expect(admitted).resolves.toMatchObject({ state: 'pending' });
      await expect(refused).rejects.toMatchObject({ statusCode: 429, code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT });
    } finally {
      release();
      container.register({ commandBus: original });
    }
    expect(await asSystem(() => port.findOpenForAccount(second.id))).toBeNull();
    const [count] = await sql<Array<{ n: number }>>(`select count(*)::int as "n" from "organization_join_requests" where "organization_id" = ?`, [company.id]);
    expect(count!.n).toBe(20);
  });
});
