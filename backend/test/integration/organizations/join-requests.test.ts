import { asValue, type AwilixContainer } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  ERROR_CODES,
  ORGANIZATION_HOOKABLE_ACTIONS,
  defineModuleErrorCodes,
  ORGANIZATION_JOIN_REQUEST_DECIDED_EVENT,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type MembershipPort,
  type OrganizationJoinRequestDecidedEvent,
  type OrganizationJoinRequestPort,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal } from '@endora-commerce/platform/commands';
import { AuditLogEntry, enterSystemScope, hashPassword, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { manifest as customerAccountsManifest } from '../../../../packages/modules/customer_accounts/src/manifest.js';
import { manifest as organizationsManifest } from '../../../../packages/modules/organizations/src/manifest.js';

/** The hook module, as a deployment's overlay would register it. */
const VETO_MODULE = 'join_request_veto_fixture';
const VETO = defineModuleErrorCodes(['JOIN_REQUEST_VETO_FIXTURE_REFUSED']);

/**
 * `specs/191-membership-join-requests/` WP-2 over a real database — the storage
 * (T013's database half, T015), the port-origin `create` with its limit and
 * one-open rule (T052, T064), `submit`'s routing (T035, T045), `withdraw`,
 * `reject` and `approve` into the target or a branch with the placement rules
 * of R-27 / R-28 (T056, T056b), the audit sentinels (T036), the two
 * subscribers (T042) and the expiry sweep (T065). Everything runs as a
 * server-side caller, under a system scope with no administrator.
 */
describe('organization join requests (191 WP-2)', () => {
  let h: BackendServerHandle;
  type JoinRequests = OrganizationJoinRequestPort & {
    sweepInScope(now?: Date): Promise<{ expiredCount: number; skippedCount: number }>;
    hasExpirable(now?: Date): Promise<boolean>;
    onAccountAnonymized(customerAccountId: string): Promise<void>;
  };
  let port: JoinRequests;
  let accounts: CustomerAccountCommandPort;
  let membership: MembershipPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const S = { note: 'S191-NOTE', reason: 'S191-REASON' } as const;
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: join requests', fn);
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;

  async function registrant(verified = true) {
    const created = await asSystem(() =>
      accounts.createStandalone({
        email: `join-${stamp}-${seq++}@example.test`,
        password: 'a-very-strong-password-191',
        firstName: 'Reg',
        lastName: 'Istrant',
      }),
    );
    if (verified) await asSystem(() => accounts.markEmailVerified(created.id, { verifiedAt: new Date() }));
    return created;
  }

  async function companyWithBranch(options: { administrators?: number } = {}) {
    const em = h.em().fork();
    const company = await seedAdHocOrganization(em, `Join company ${stamp} ${seq++}`);
    const branch = await seedAdHocOrganization(em, `Join branch ${stamp} ${seq++}`, { parent: company });
    for (let i = 0; i < (options.administrators ?? 1); i += 1) {
      em.create(CustomerAccount, {
        organizationId: company.id,
        organizationRoleId: await predefinedRoleIdOf(em, company.id, 'administrator'),
        email: `join-admin-${stamp}-${seq++}@example.test`,
        passwordHash: await hashPassword('a-very-strong-password-191'),
        firstName: 'Ada',
        lastName: 'Admin',
      });
    }
    await em.flush();
    return { company, branch };
  }

  const entries = (requestId: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'organization_join_request', objectId: requestId }, { orderBy: { actedAt: 'asc' } });

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<JoinRequests>('organizationJoinRequestPort');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    membership = h.container.resolve<MembershipPort>('membershipPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('creates a pending, routed request for a confirmed account, and refuses a second open one', async () => {
    const { company } = await companyWithBranch();
    const account = await registrant();

    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id, note: `  ${S.note}  ` }));

    expect(request).toMatchObject({
      state: 'pending',
      origin: 'port',
      routing: 'organization_administrators',
      operatorReason: null,
      note: S.note,
      version: 1,
      placementOrganizationId: null,
    });
    await expect(asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_OPEN,
    });
    expect(await asSystem(() => port.findOpenForAccount(account.id))).toMatchObject({ id: request.id });
    const [entry] = await entries(request.id);
    expect(entry).toMatchObject({ action: 'organization.join_request.create' });
    expect(JSON.stringify([entry!.stateBefore, entry!.stateAfter])).not.toMatch(new RegExp(`${S.note}|${company.id}`));
  });

  it('holds one open request per account in the database too, and the placement only on an approved row', async () => {
    const { company } = await companyWithBranch();
    const account = await registrant();
    await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
    const insert = (state: string, placement: string | null) =>
      sql(
        `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id", "language", "expires_at", "created_at", "updated_at", "placement_organization_id", "granted_organization_role_id", "decided_at")
         values (gen_random_uuid(), ?, ?, ?, 'port', 'operator', 'PL0000000000', 'en', now(), now(), now(), ?, ?, ?)`,
        [company.id, account.id, state, placement, placement, state === 'pending' ? null : new Date()],
      );
    await expect(insert('pending', null)).rejects.toThrow(/organization_join_requests_open_per_account_uq/);
    await expect(insert('rejected', company.id)).rejects.toThrow(/organization_join_requests_placement_check/);
  });

  it('awaits confirmation, then submit routes it to the operator when the company has no administrator', async () => {
    const { company } = await companyWithBranch({ administrators: 0 });
    const account = await registrant(false);
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
    expect(request).toMatchObject({ state: 'awaiting_email_confirmation', routing: null, submittedAt: null });

    const { makeSubmitJoinRequestCommand } = await import(
      '../../../../packages/modules/organizations/dist/backend/commands/join-request-transitions.command.js'
    );
    const submitted = await asSystem(() =>
      h.container.resolve<{ run<T>(command: unknown): Promise<T> }>('commandBus').run<{ view: unknown }>(
        makeSubmitJoinRequestCommand(
          { decidedBy: async () => 'organization_administrators' as const, activeAdministratorCount: async () => 0 },
          { requestId: request.id },
        ),
      ),
    );
    expect(submitted.view).toMatchObject({ state: 'pending', routing: 'operator', operatorReason: 'no_active_administrator', version: 2 });
  });

  it('refuses the target’s request past the daily limit (20 by default) before anything is written', async () => {
    const { company } = await companyWithBranch();
    const earlier = await registrant();
    // Twenty attempts already made today, whatever became of them (R-15).
    await sql(
      `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id", "language", "expires_at", "created_at", "updated_at", "decided_at", "decided_by_kind")
       select gen_random_uuid(), ?, ?, 'rejected', 'port', 'organization_administrators', 'PL0000000000', 'en', now(), now(), now(), now(), 'system'
       from generate_series(1, 20)`,
      [company.id, earlier.id],
    );
    const late = await registrant();
    await expect(asSystem(() => port.requestToJoin({ customerAccountId: late.id, organizationId: company.id }))).rejects.toMatchObject({
      statusCode: 429,
      code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT,
    });
    expect(await asSystem(() => port.findOpenForAccount(late.id))).toBeNull();
  });

  describe('the store day of the daily limit (FR-081, research R-15)', () => {
    const cookies = { b2b_session: 'stub-admin-session' };
    const setZone = (value: unknown) =>
      h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/settings/organizations.join_requests.time_zone/value',
        cookies,
        payload: { scope: 'all', value },
      });
    const seedAttempts = (organizationId: string, accountId: string, createdAt: Date) =>
      sql(
        `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id", "language", "expires_at", "created_at", "updated_at", "decided_at", "decided_by_kind")
         select gen_random_uuid(), ?, ?, 'rejected', 'port', 'organization_administrators', 'PL0000000000', 'en', now(), ?, ?, now(), 'system'
         from generate_series(1, 20)`,
        [organizationId, accountId, createdAt, createdAt],
      );

    afterAll(async () => {
      await setZone('Europe/Warsaw');
    });

    it('counts from the latest midnight in Europe/Warsaw, not in UTC', async () => {
      const { makeCreateJoinRequestCommand } = await import(
        '../../../../packages/modules/organizations/dist/backend/commands/join-request-create.command.js'
      );
      const bus = h.container.resolve<{ run<T>(command: unknown): Promise<T> }>('commandBus');
      const reads = h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort');
      const create = async (organizationId: string, now: Date) => {
        const account = await registrant();
        return asSystem(async () =>
          bus.run<{ view: { state: string } }>(
            makeCreateJoinRequestCommand(
              {
                decidedBy: async () => 'organization_administrators' as const,
                activeAdministratorCount: async () => 1,
                settings: async () => ({ expiryDays: 14, dailyLimit: 20, timeZone: 'Europe/Warsaw' }),
              },
              { account: (await reads.findById(account.id))!, organizationId, now },
            ),
          ),
        );
      };
      const { company } = await companyWithBranch();
      // Twenty attempts at 23:30 in Warsaw on 1 December (22:30 UTC, CET).
      await seedAttempts(company.id, (await registrant()).id, new Date('2026-12-01T22:30:00Z'));

      // 23:50 in Warsaw: the same store day — refused.
      await expect(create(company.id, new Date('2026-12-01T22:50:00Z'))).rejects.toMatchObject({
        statusCode: 429,
        code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT,
      });
      // 00:10 in Warsaw on 2 December, still 1 December in UTC: a new store day — admitted.
      expect((await create(company.id, new Date('2026-12-01T23:10:00Z'))).view).toMatchObject({ state: 'pending' });
    });

    it('reads organizations.join_requests.time_zone, and refuses a zone the runtime does not know', async () => {
      const refused = await setZone('Mars/Olympus_Mons');
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().error.code).toBe(ERROR_CODES.VALIDATION_FAILED);

      const accepted = await setZone('Pacific/Kiritimati');
      expect(accepted.statusCode, accepted.body).toBeLessThan(400);
      const { dailyWindowStart } = await import(
        '../../../../packages/modules/organizations/dist/backend/services/join-request-daily-limit.js'
      );
      // Twenty attempts one second before the later of the two days' starts:
      // inside one zone's day and outside the other's, whichever that is now.
      const now = new Date();
      const kiritimati = dailyWindowStart(now, 'Pacific/Kiritimati') as Date;
      const warsaw = dailyWindowStart(now, 'Europe/Warsaw') as Date;
      const at = new Date(Math.max(kiritimati.getTime(), warsaw.getTime()) - 1000);
      const { company } = await companyWithBranch();
      await seedAttempts(company.id, (await registrant()).id, at);

      const late = await registrant();
      const outcome = asSystem(() => port.requestToJoin({ customerAccountId: late.id, organizationId: company.id }));
      if (kiritimati.getTime() > warsaw.getTime()) {
        // The attempts were yesterday in Kiritimati (today in Warsaw): admitted.
        await expect(outcome).resolves.toMatchObject({ state: 'pending' });
      } else {
        // The attempts were today in Kiritimati (yesterday in Warsaw): refused.
        await expect(outcome).rejects.toMatchObject({ statusCode: 429, code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT });
      }
    });
  });

  it('approves into the target as Member by default: one child move with source join_request, one decided event', async () => {
    const { company } = await companyWithBranch();
    const account = await registrant();
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
    const decided: OrganizationJoinRequestDecidedEvent[] = [];
    const moves: Array<{ source: string }> = [];
    const offDecided = h.eventBus.on(ORGANIZATION_JOIN_REQUEST_DECIDED_EVENT as never, (payload: unknown) => {
      if ((payload as OrganizationJoinRequestDecidedEvent).requestId === request.id) decided.push(payload as OrganizationJoinRequestDecidedEvent);
    });
    const offMoved = h.eventBus.on(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, (payload) => {
      const moved = payload as unknown as { customerAccountId: string; source: string };
      if (moved.customerAccountId === account.id) moves.push(moved);
    });
    try {
      const approved = await asSystem(() => port.approve({ requestId: request.id, expectedVersion: 1 }));
      const member = await predefinedRoleIdOf(h.em().fork(), company.id, 'member');
      expect(approved).toMatchObject({ state: 'approved', placementOrganizationId: company.id, grantedOrganizationRoleId: member, decidedByKind: 'system', version: 2 });
      expect(await h.em().fork().findOneOrFail(CustomerAccount, { id: account.id })).toMatchObject({ organizationId: company.id, organizationRoleId: member });
      expect(moves).toEqual([expect.objectContaining({ source: 'join_request' })]);
      expect(decided).toEqual([expect.objectContaining({ outcome: 'approved', placementOrganizationId: company.id })]);
      const [, approveEntry] = await entries(request.id);
      expect(approveEntry?.stateAfter).toMatchObject({ state: 'approved', placement: 'target', organizationRoleId: member });
      // The open request was not withdrawn by its own move.
      expect((await asSystem(() => port.findOpenForAccount(account.id))) ?? null).toBeNull();
    } finally {
      offDecided();
      offMoved();
    }
  });

  it('approves into a branch with a role of the branch, never recording the branch id; refuses a role of the company and a stale version', async () => {
    const { company, branch } = await companyWithBranch();
    const account = await registrant();
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
    const companyMember = await predefinedRoleIdOf(h.em().fork(), company.id, 'member');
    const branchAdmin = await predefinedRoleIdOf(h.em().fork(), branch.id, 'administrator');

    await expect(
      asSystem(() => port.approve({ requestId: request.id, placementOrganizationId: branch.id, organizationRoleId: companyMember })),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(asSystem(() => port.approve({ requestId: request.id, expectedVersion: 7 }))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED,
    });

    const placements = await asSystem(() => port.listPlacements({ requestId: request.id }));
    expect(placements.items.map((item) => [item.organizationId, item.isTarget, item.depth])).toEqual([
      [company.id, true, 0],
      [branch.id, false, 1],
    ]);

    const approved = await asSystem(() =>
      port.approve({ requestId: request.id, placementOrganizationId: branch.id, organizationRoleId: branchAdmin, expectedVersion: 1 }),
    );
    expect(approved).toMatchObject({ state: 'approved', organizationId: company.id, placementOrganizationId: branch.id, grantedOrganizationRoleId: branchAdmin });
    expect(await h.em().fork().findOneOrFail(CustomerAccount, { id: account.id })).toMatchObject({ organizationId: branch.id });
    const written = await entries(request.id);
    expect(written.at(-1)?.stateAfter).toMatchObject({ placement: 'branch' });
    expect(JSON.stringify(written.map((entry) => [entry.stateBefore, entry.stateAfter]))).not.toContain(branch.id);
  });

  /**
   * T056b — a `beforeCommit` veto on `organization.join_request.approve`, and
   * one on its child `customer_account.organization.change`, each roll the
   * whole approval back: the request `pending` at its version, the account in
   * its personal Organization, no entry of either action, no outbox row of the
   * `afterCommit` hook, no decided event. The composition's `commandBus` is a
   * bus over the same ORM, audit log and event bus whose sealed registry holds
   * the fixture hook module; the port resolves it per call.
   */
  describe.each([
    ['organization.join_request.approve', ORGANIZATION_HOOKABLE_ACTIONS.joinRequestApprove],
    ['customer_account.organization.change', CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.changeOrganization],
  ] as const)('a beforeCommit veto on %s', (_label, vetoed) => {
    it('leaves nothing written, recorded, queued or announced', async () => {
      const { company } = await companyWithBranch();
      const account = await registrant();
      const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
      const [home] = await sql<Array<{ organization_id: string }>>(`select "organization_id" from "customer_accounts" where "id" = ?`, [account.id]);
      const before = await h.em().fork().count(AuditLogEntry, { objectId: { $in: [request.id, account.id] } });
      // WP-4 — the create's own notice row (its `afterCommit` hook) predates the veto.
      const outboxBefore = await sql(`select 1 from "command_outbox" where "object_id" in (?, ?)`, [request.id, account.id]);

      const hooks = sealedCommandHookRegistry({
        hookableActions: [
          ...(organizationsManifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'organizations', ...declaration })),
          ...(customerAccountsManifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'customer_accounts', ...declaration })),
        ],
        moduleDependencies: { [VETO_MODULE]: ['organizations', 'customer_accounts'] },
        hooks: [
          {
            moduleId: VETO_MODULE,
            entries: [
              {
                id: 'refuse',
                on: vetoed,
                phase: 'beforeCommit',
                handler: async () => {
                  throw new CommandHookRefusal(409, VETO.JOIN_REQUEST_VETO_FIXTURE_REFUSED, 'Not this one.');
                },
              },
              { id: 'notice', on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestApprove, phase: 'afterCommit', handler: async () => undefined },
            ],
          },
        ],
      });
      const container = h.container as unknown as AwilixContainer<{ commandBus: CommandBus; auditLogService: AuditPort }>;
      const original = container.registrations['commandBus']!;
      container.register({ commandBus: asValue(new CommandBus(h.orm, container.cradle.auditLogService, h.eventBus, { hooks })) });
      const decided: unknown[] = [];
      const off = h.eventBus.on(ORGANIZATION_JOIN_REQUEST_DECIDED_EVENT as never, (payload: unknown) => {
        if ((payload as OrganizationJoinRequestDecidedEvent).requestId === request.id) decided.push(payload);
      });
      try {
        await expect(asSystem(() => port.approve({ requestId: request.id, expectedVersion: 1 }))).rejects.toMatchObject({
          statusCode: 409,
          code: VETO.JOIN_REQUEST_VETO_FIXTURE_REFUSED,
        });
      } finally {
        container.register({ commandBus: original });
        off();
      }
      expect(await asSystem(() => port.findOpenForAccount(account.id))).toMatchObject({ id: request.id, state: 'pending', version: 1 });
      expect(await sql(`select "organization_id" from "customer_accounts" where "id" = ?`, [account.id])).toEqual([home]);
      expect(await h.em().fork().count(AuditLogEntry, { objectId: { $in: [request.id, account.id] } })).toBe(before);
      expect(await sql(`select 1 from "command_outbox" where "object_id" in (?, ?)`, [request.id, account.id])).toEqual(outboxBefore);
      expect(decided).toEqual([]);
    });
  });

  it('refuses a blocked branch with placement_not_active, leaving the request pending at its version; a placement outside the tree is 404', async () => {
    const { company, branch } = await companyWithBranch();
    const { company: other } = await companyWithBranch();
    await sql(`update "organizations" set "status" = 'blocked' where "id" = ?`, [branch.id]);
    const account = await registrant();
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));

    await expect(asSystem(() => port.approve({ requestId: request.id, placementOrganizationId: branch.id }))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE,
      details: [expect.objectContaining({ issue: 'placement_not_active' })],
    });
    await expect(asSystem(() => port.approve({ requestId: request.id, placementOrganizationId: other.id }))).rejects.toMatchObject({ statusCode: 404 });
    expect(await asSystem(() => port.findOpenForAccount(account.id))).toMatchObject({ state: 'pending', version: 1 });
    expect((await asSystem(() => port.listPlacements({ requestId: request.id }))).items.map((item) => item.organizationId)).toEqual([company.id]);
  });

  it('rejects with a reason and withdraws, each a decided request that is never left', async () => {
    const { company } = await companyWithBranch();
    const rejected = await registrant();
    const r1 = await asSystem(() => port.requestToJoin({ customerAccountId: rejected.id, organizationId: company.id }));
    expect(await asSystem(() => port.reject({ requestId: r1.id, reason: S.reason, expectedVersion: 1 }))).toMatchObject({
      state: 'rejected',
      rejectionReason: S.reason,
    });
    const withdrawn = await registrant();
    const r2 = await asSystem(() => port.requestToJoin({ customerAccountId: withdrawn.id, organizationId: company.id }));
    expect(await asSystem(() => port.withdraw({ requestId: r2.id }))).toMatchObject({ state: 'withdrawn', decidedByKind: 'system' });
    await expect(asSystem(() => port.approve({ requestId: r2.id }))).rejects.toMatchObject({ code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED });
    const written = await entries(r1.id);
    expect(written.at(-1)?.stateAfter).toMatchObject({ hasRejectionReason: true });
    expect(JSON.stringify(written.map((entry) => entry.stateAfter))).not.toContain(S.reason);
  });

  it('withdraws the open request when the account is moved by another path, and erases the texts on anonymisation', async () => {
    const { company } = await companyWithBranch();
    const { company: elsewhere } = await companyWithBranch();
    const account = await registrant();
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id, note: S.note }));

    await asSystem(() => membership.changeOrganization({ customerAccountId: account.id, organizationId: elsewhere.id, source: 'integration' }));
    const [row] = await sql<Array<{ state: string; note: string | null }>>(`select "state", "note" from "organization_join_requests" where "id" = ?`, [request.id]);
    expect(row).toMatchObject({ state: 'withdrawn', note: S.note });

    await port.onAccountAnonymized(account.id);
    const [erased] = await sql<Array<{ note: string | null }>>(`select "note" from "organization_join_requests" where "id" = ?`, [request.id]);
    expect(erased?.note).toBeNull();
    expect((await entries(request.id)).map((entry) => entry.action)).toContain('organization.join_request.erase_texts');
  });

  it('the sweep expires an overdue request, including one never confirmed', async () => {
    const { company } = await companyWithBranch();
    const account = await registrant(false);
    const request = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: company.id }));
    await sql(`update "organization_join_requests" set "expires_at" = now() - interval '1 minute' where "id" = ?`, [request.id]);

    expect(await port.hasExpirable()).toBe(true);
    const result = await asSystem(() => port.sweepInScope());
    expect(result.expiredCount).toBeGreaterThanOrEqual(1);
    const [row] = await sql<Array<{ state: string; decided_by_kind: string }>>(
      `select "state", "decided_by_kind" from "organization_join_requests" where "id" = ?`,
      [request.id],
    );
    expect(row).toEqual({ state: 'expired', decided_by_kind: 'system' });
  });
});
