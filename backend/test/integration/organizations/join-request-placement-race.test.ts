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
 * `specs/191-membership-join-requests/` T056c, FR-104 — an approval into branch
 * C and a concurrent change of C (its block, its delete, its re-parent out of
 * the target's tree) have exactly one outcome per pair, never a member placed
 * in a branch whose change committed first:
 *
 * - **the change first** — C's change holds its row lock in an open
 *   transaction; the approval waits on its `for share` re-read (Postgres shows
 *   it waiting on a lock), then sees the committed change and answers
 *   `409 …_NOT_APPROVABLE placement_not_active` (block) or `404` (delete,
 *   re-parent), with the request still `pending` at its version;
 * - **the approval first** — the approval is held in a `beforeCommit` hook,
 *   after its locks; C's change waits on the approval's `for share` lock and
 *   commits after it, so the member is placed in C before C changed.
 *
 * The change is the row update the block, delete and re-parent Commands make.
 */
describe('approval into a branch against a concurrent change of the branch (T056c, FR-104)', () => {
  let h: BackendServerHandle;
  let port: OrganizationJoinRequestPort;
  let accounts: CustomerAccountCommandPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: join-request placement race', fn);
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;

  const changes = {
    block: { sql: `update "organizations" set "status" = 'blocked' where "id" = ?`, refusal: { statusCode: 409, code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE } },
    delete: { sql: `update "organizations" set "deleted_at" = now() where "id" = ?`, refusal: { statusCode: 404 } },
    reparent: {
      sql: `update "organizations" c set "parent_id" = o."id", "path" = o."path" || c."id" || '/' from "organizations" o where c."id" = ? and o."id" = ?`,
      refusal: { statusCode: 404 },
    },
  } as const;
  type Change = keyof typeof changes;

  async function fixture() {
    const em = h.em().fork();
    const company = await seedAdHocOrganization(em, `Race company ${stamp} ${seq++}`);
    const branch = await seedAdHocOrganization(em, `Race branch ${stamp} ${seq++}`, { parent: company });
    const other = await seedAdHocOrganization(em, `Race other ${stamp} ${seq++}`);
    const account = await asSystem(() =>
      accounts.createStandalone({
        email: `join-race-${stamp}-${seq++}@example.test`,
        password: 'a-very-strong-password-191',
        firstName: 'Reg',
        lastName: 'Istrant',
      }),
    );
    await asSystem(() => accounts.markEmailVerified(account.id, { verifiedAt: new Date() }));
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
    return { company, branch, other, account, request };
  }

  const params = (change: Change, branchId: string, otherId: string) => (change === 'reparent' ? [branchId, otherId] : [branchId]);

  /** Resolves once some session of this database waits on a lock. */
  async function someoneWaitsOnALock(): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      const [row] = await sql<Array<{ n: number }>>(
        `select count(*)::int as "n" from pg_stat_activity where "datname" = current_database() and "wait_event_type" = 'Lock'`,
      );
      if (row!.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('no session waited on a lock');
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<OrganizationJoinRequestPort>('organizationJoinRequestPort');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it.each(['block', 'delete', 'reparent'] as const)('the %s of C committed first: the approval waits, then refuses', async (change) => {
    const { branch, other, account, request } = await fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const changing = h
      .em()
      .fork()
      .transactional(async (em) => {
        await em.getConnection().execute(changes[change].sql, params(change, branch.id, other.id), 'run', em.getTransactionContext());
        held();
        await gate;
      });
    await holding;

    const approving = asSystem(() => port.approve({ requestId: request.id, placementOrganizationId: branch.id, expectedVersion: 1 }));
    void approving.catch(() => undefined);
    await someoneWaitsOnALock();
    release();
    await changing;

    await expect(approving).rejects.toMatchObject(changes[change].refusal);
    if (change === 'block') {
      await expect(approving).rejects.toMatchObject({ details: [expect.objectContaining({ issue: 'placement_not_active' })] });
    }
    expect(await asSystem(() => port.findOpenForAccount(account.id))).toMatchObject({ state: 'pending', version: 1 });
    const [moved] = await sql<Array<{ organization_id: string }>>(`select "organization_id" from "customer_accounts" where "id" = ?`, [account.id]);
    expect(moved!.organization_id).not.toBe(branch.id);
  });

  it.each(['block', 'delete', 'reparent'] as const)('the approval committed first: the %s of C waits for it', async (change) => {
    const { branch, other, account, request } = await fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const hooks = sealedCommandHookRegistry({
      hookableActions: (organizationsManifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'organizations', ...declaration })),
      moduleDependencies: { race_fixture: ['organizations'] },
      hooks: [
        {
          moduleId: 'race_fixture',
          entries: [
            {
              id: 'hold',
              on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestApprove,
              phase: 'beforeCommit',
              handler: async () => {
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
    let changing: Promise<unknown>;
    try {
      const approving = asSystem(() => port.approve({ requestId: request.id, placementOrganizationId: branch.id, expectedVersion: 1 }));
      await holding;
      changing = sql(changes[change].sql, params(change, branch.id, other.id));
      void changing.catch(() => undefined);
      await someoneWaitsOnALock();
      release();
      await expect(approving).resolves.toMatchObject({ state: 'approved', placementOrganizationId: branch.id });
    } finally {
      release();
      container.register({ commandBus: original });
    }
    await changing;
    const [moved] = await sql<Array<{ organization_id: string }>>(`select "organization_id" from "customer_accounts" where "id" = ?`, [account.id]);
    expect(moved!.organization_id).toBe(branch.id);
  });
});
