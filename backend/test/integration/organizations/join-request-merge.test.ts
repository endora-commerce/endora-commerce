import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type CustomerAccountCommandPort,
  type OrganizationJoinRequestPort,
  type OrganizationJoinRequestView,
  type RecordMergeRecord,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { AuditLogEntry, enterSystemScope, hashPassword, type RecordMergeService } from '@endora-commerce/platform/kernel';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { makeMergeStartCommand } from '../../../../packages/modules/organizations/src/backend/commands/merge-start.command.js';

/**
 * `specs/191-membership-join-requests/` architect verdict A2 (2026-12-01) over
 * `specs/192-organization-merge/` — an Organization merge moves the loser's
 * **open** join requests to the survivor (`re_point` in `host-structure`), so
 * one stays decidable; a decided one stays the loser's record. The structure
 * step re-routes each moved `pending` request against the merged company
 * (its active Administrators are the survivor's plus the loser's, who join it
 * in the members phase), and the request's own audit entries are left as they
 * were: the move is recorded in the merge's structure entry, with the loser.
 */
describe('join requests in an Organization merge (191 A2)', () => {
  let h: BackendServerHandle;
  let port: OrganizationJoinRequestPort;
  let accounts: CustomerAccountCommandPort;
  const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: join requests in a merge', fn);
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;
  const cradle = () =>
    h.container.cradle as unknown as {
      commandBus: { run<T>(command: Command<T>): Promise<T> };
      recordMergeService: RecordMergeService;
    };

  async function registrant(verified = true) {
    const created = await asSystem(() =>
      accounts.createStandalone({
        email: `join-merge-${stamp}-${seq++}@example.test`,
        password: 'a-very-strong-password-191',
        firstName: 'Reg',
        lastName: 'Istrant',
      }),
    );
    if (verified) await asSystem(() => accounts.markEmailVerified(created.id, { verifiedAt: new Date() }));
    return created;
  }

  async function companyWith(administrators: number) {
    const em = h.em().fork();
    const company = await seedAdHocOrganization(em, `Join merge ${stamp} ${seq++}`);
    const ids: string[] = [];
    for (let i = 0; i < administrators; i += 1) {
      const account = em.create(CustomerAccount, {
        organizationId: company.id,
        organizationRoleId: await predefinedRoleIdOf(em, company.id, 'administrator'),
        email: `join-merge-admin-${stamp}-${seq++}@example.test`,
        passwordHash: await hashPassword('a-very-strong-password-191'),
        firstName: 'Ada',
        lastName: 'Admin',
      });
      ids.push(account.id);
    }
    await em.flush();
    return { id: company.id, administrators: ids };
  }

  const row = async (id: string) =>
    (
      await sql<Array<{ organization_id: string; state: string; routing: string | null; operator_reason: string | null; version: number }>>(
        `select "organization_id", "state", "routing", "operator_reason", "version" from "organization_join_requests" where "id" = ?`,
        [id],
      )
    )[0]!;

  const entriesOf = (objectType: string, objectId: string) =>
    h.em().fork().find(AuditLogEntry, { objectType, objectId }, { orderBy: { actedAt: 'asc' } });

  async function merge(survivorId: string, loserId: string): Promise<RecordMergeRecord> {
    const record = await runWithTenantContext(admin, () =>
      cradle().commandBus.run(
        makeMergeStartCommand(
          { recordMerge: () => cradle().recordMergeService },
          { mergeId: randomUUID(), survivorId, loserId, fieldChoices: {}, customFieldChoices: {}, source: null, participantCounts: {} },
        ),
      ),
    );
    await cradle().recordMergeService.announce(record.id);
    return record;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<OrganizationJoinRequestPort>('organizationJoinRequestPort');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('a loser with an administrator, and one without', () => {
    let survivor: { id: string; administrators: string[] };
    let loser: { id: string; administrators: string[] };
    let bare: { id: string; administrators: string[] };
    let routed: OrganizationJoinRequestView;
    let unconfirmed: OrganizationJoinRequestView;
    let decided: OrganizationJoinRequestView;
    let toOperator: OrganizationJoinRequestView;
    let routedAccountId: string;
    let entriesBefore: AuditLogEntry[];
    let first: RecordMergeRecord;

    beforeAll(async () => {
      survivor = await companyWith(1);
      loser = await companyWith(1);
      bare = await companyWith(0);
      const account = await registrant();
      routedAccountId = account.id;
      routed = await asSystem(() => port.requestToJoin({ customerAccountId: account.id, organizationId: loser.id }));
      unconfirmed = await asSystem(async () => port.requestToJoin({ customerAccountId: (await registrant(false)).id, organizationId: loser.id }));
      const rejected = await asSystem(async () => port.requestToJoin({ customerAccountId: (await registrant()).id, organizationId: loser.id }));
      decided = await asSystem(() => port.reject({ requestId: rejected.id }));
      toOperator = await asSystem(async () => port.requestToJoin({ customerAccountId: (await registrant()).id, organizationId: bare.id }));
      entriesBefore = await entriesOf('organization_join_request', routed.id);
    });

    it('starts from the routing the loser’s facts gave', () => {
      expect(routed).toMatchObject({ state: 'pending', routing: 'organization_administrators', version: 1 });
      expect(unconfirmed).toMatchObject({ state: 'awaiting_email_confirmation', routing: null });
      expect(decided).toMatchObject({ state: 'rejected' });
      expect(toOperator).toMatchObject({ state: 'pending', routing: 'operator', operatorReason: 'no_active_administrator' });
    });

    it('refuses a new request to the loser while the merge runs (the reference guard)', async () => {
      first = await merge(survivor.id, loser.id);
      await expect(
        asSystem(async () => port.requestToJoin({ customerAccountId: (await registrant()).id, organizationId: loser.id })),
      ).rejects.toMatchObject({ statusCode: 409, code: 'RECORD_MERGE_IN_PROGRESS' });
    });

    it('moves the open requests to the survivor and keeps the decided one on the loser', async () => {
      expect(await h.recordMergeRuntime.run(first.id)).toBe('completed');
      expect(await row(routed.id)).toMatchObject({ organization_id: survivor.id, state: 'pending', routing: 'organization_administrators' });
      expect(await row(unconfirmed.id)).toMatchObject({ organization_id: survivor.id, state: 'awaiting_email_confirmation', routing: null });
      expect(await row(decided.id)).toMatchObject({ organization_id: loser.id, state: 'rejected' });
      // A moved row changed: a decision taken on the version read before the merge is stale.
      expect((await row(routed.id)).version).toBe(2);
    });

    it('re-routes a moved pending request against the merged company', async () => {
      const second = await merge(survivor.id, bare.id);
      expect(await h.recordMergeRuntime.run(second.id)).toBe('completed');
      expect(await row(toOperator.id)).toMatchObject({
        organization_id: survivor.id,
        routing: 'organization_administrators',
        operator_reason: null,
      });
    });

    it('counts the loser’s administrators, who join the survivor only in the members phase, when it routes again', async () => {
      // A blocked loser with an administrator: routed to the operator (target_not_active).
      const blocked = await companyWith(1);
      await sql(`update "organizations" set "status" = 'blocked' where "id" = ?`, [blocked.id]);
      const request = await asSystem(async () => port.requestToJoin({ customerAccountId: (await registrant()).id, organizationId: blocked.id }));
      expect(request).toMatchObject({ routing: 'operator', operatorReason: 'target_not_active' });
      // An active survivor with no administrator of its own.
      const empty = await companyWith(0);

      const third = await merge(empty.id, blocked.id);
      expect(await h.recordMergeRuntime.run(third.id)).toBe('completed');
      expect(await row(request.id)).toMatchObject({ organization_id: empty.id, routing: 'organization_administrators', operator_reason: null });
    });

    it('keeps the request’s own audit entries, and records the move in the structure entry with the loser', async () => {
      const after = await entriesOf('organization_join_request', routed.id);
      expect(after.map((entry) => [entry.id, entry.action, entry.stateAfter])).toEqual(
        entriesBefore.map((entry) => [entry.id, entry.action, entry.stateAfter]),
      );
      const structure = (await entriesOf('organization', survivor.id)).filter((entry) => entry.action === 'organization.merge.structure');
      const moving = structure.find((entry) => (entry.stateAfter?.['ids'] as string[] | undefined)?.includes(routed.id));
      expect(moving?.stateAfter).toMatchObject({ mergeId: first.id, loserId: loser.id });
    });

    it('is decidable on the survivor: the tenant reach is the survivor’s, the stale loser’s reach does not see it', async () => {
      const loserOnly: TenantContext = { mode: 'single-org', organizationId: loser.id, actor: { kind: 'admin', id: TEST_ADMIN_ID } };
      await expect(runWithTenantContext(loserOnly, () => port.approve({ requestId: routed.id }))).rejects.toMatchObject({ statusCode: 404 });
      expect(await row(routed.id)).toMatchObject({ state: 'pending' });

      const approved = await asSystem(() => port.approve({ requestId: routed.id, expectedVersion: 2 }));
      const member = await predefinedRoleIdOf(h.em().fork(), survivor.id, 'member');
      expect(approved).toMatchObject({ state: 'approved', organizationId: survivor.id, placementOrganizationId: survivor.id, grantedOrganizationRoleId: member });
      expect(await h.em().fork().findOneOrFail(CustomerAccount, { id: routedAccountId })).toMatchObject({ organizationId: survivor.id });
      // The loser's administrator is the survivor's now, so the company routing reaches someone.
      expect(await h.em().fork().findOneOrFail(CustomerAccount, { id: loser.administrators[0]! })).toMatchObject({ organizationId: survivor.id });
    });
  });
});
