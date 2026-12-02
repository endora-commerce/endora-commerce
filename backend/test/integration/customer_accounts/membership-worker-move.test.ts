import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  ERROR_CODES,
  type AuthSessionPort,
  type CustomerAccountOrganizationChangedEvent,
  type MembershipPort,
} from '@endora-commerce/contracts';
import { AuditLogEntry, enterSystemScope, hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * `specs/191-membership-join-requests/` T021 (US1, SC-004, FR-006 – FR-009,
 * `contracts/membership-port.md` §7) — an ERP-style worker, in a detached
 * system scope with no administrator anywhere, moves a member of a company to
 * one of its branches, which has no administrator of its own:
 *
 * - one `customer_account.organization.change` entry with the `system` actor
 *   (no administrator id) and `source: 'integration'`;
 * - exactly one `customer_account.organization_changed.v1`, carrying the source;
 * - the person's session survives and their next authenticated request
 *   resolves the branch;
 * - the old Organization's basket stays as it was: the move writes the
 *   account row alone, and the basket is the Organization's;
 * - the company's last administrator is refused and nothing is written.
 */
describe('membershipPort from a worker (191 T021)', () => {
  let h: BackendServerHandle;
  let membership: MembershipPort;
  let sessions: AuthSessionPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: ERP membership sync', fn);

  async function account(organizationId: string, kind: 'member' | 'administrator'): Promise<CustomerAccount> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
      email: `membership-worker-${stamp}-${seq++}@example.test`,
      passwordHash: await hashPassword('a-very-strong-password-1831'),
      firstName: 'Ada',
      lastName: 'Mover',
    });
    await em.persist(row).flush();
    return row;
  }

  async function companyWithBranch() {
    const em = h.em().fork();
    const company = await seedAdHocOrganization(em, `Membership company ${stamp} ${seq++}`);
    const branch = await seedAdHocOrganization(em, `Membership branch ${stamp} ${seq++}`, { parent: company });
    return { company, branch };
  }

  const reread = (id: string) => h.em().fork().findOneOrFail(CustomerAccount, { id });
  const entries = (id: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'customer_account', objectId: id }, { orderBy: { actedAt: 'asc' } });

  beforeAll(async () => {
    h = await setupBackendServer();
    membership = h.container.resolve<MembershipPort>('membershipPort');
    sessions = h.container.resolve<AuthSessionPort>('authSessionPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('moves a member to a branch with no administrator: system actor, source, one event, the next request sees the branch', async () => {
    const { company, branch } = await companyWithBranch();
    await account(company.id, 'administrator');
    const mover = await account(company.id, 'member');
    const session = await sessions.createSession({ kind: 'customer', customerAccountId: mover.id });
    const basket = randomUUID();
    const sql = <T extends object[]>(query: string, params: unknown[]) => h.em().fork().getConnection().execute(query, params) as Promise<T>;
    await sql(
      `insert into "carts" ("id","organization_id","status","approval_status","last_activity_at","version","created_at","updated_at")
       values (?, ?, 'active', 'not_required', now(), 1, now(), now())`,
      [basket, company.id],
    );
    const basketRow = () =>
      sql<Array<{ organization_id: string; status: string; version: number; updated_at: Date }>>(
        `select "organization_id", "status", "version", "updated_at" from "carts" where "id" = ?`,
        [basket],
      );
    const basketBefore = await basketRow();
    const announced: CustomerAccountOrganizationChangedEvent[] = [];
    const off = h.eventBus.on(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, (payload) => {
      if ((payload as CustomerAccountOrganizationChangedEvent).customerAccountId === mover.id) {
        announced.push(payload as CustomerAccountOrganizationChangedEvent);
      }
    });

    try {
      const result = await asWorker(() =>
        membership.changeOrganization({ customerAccountId: mover.id, organizationId: branch.id, source: 'integration' }),
      );

      const branchMember = await predefinedRoleIdOf(h.em().fork(), branch.id, 'member');
      expect(result).toMatchObject({ changed: true, mode: 'move', fromOrganizationId: company.id, toOrganizationId: branch.id });
      expect(await reread(mover.id)).toMatchObject({ organizationId: branch.id, organizationRoleId: branchMember });

      const written = await entries(mover.id);
      expect(written.map((entry) => entry.action)).toEqual(['customer_account.organization.change']);
      expect(written[0]!.actorAdminUserId ?? null).toBeNull();
      expect(written[0]!.stateAfter).toMatchObject({
        mode: 'move',
        source: 'integration',
        changedFields: ['organizationId', 'organizationRoleId'],
      });
      expect(JSON.stringify(written[0]!.stateAfter)).not.toContain(branch.id);

      expect(announced).toHaveLength(1);
      expect(announced[0]).toMatchObject({ source: 'integration', fromOrganizationId: company.id, toOrganizationId: branch.id });
      // FR-009 — the old Organization's basket stays, untouched.
      expect(await basketRow()).toEqual(basketBefore);
      expect(basketBefore[0]).toMatchObject({ organization_id: company.id, status: 'active', version: 1 });
    } finally {
      off();
    }

    // The session survives the move (OR-5); the next request resolves the branch (FR-008).
    expect(await sessions.loadSession(session.cookieValue)).not.toBeNull();
    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me', cookies: { b2b_session: session.cookieValue } });
    expect(me.statusCode).toBe(200);
    const body = me.json() as { data: { customerAccount: { organizationId: string }; organization: { id: string } | null } };
    expect(body.data.customerAccount.organizationId).toBe(branch.id);
    expect(body.data.organization?.id).toBe(branch.id);
  });

  it('refuses moving the company’s last administrator and writes nothing', async () => {
    const { company, branch } = await companyWithBranch();
    const admin = await account(company.id, 'administrator');

    await expect(
      asWorker(() => membership.changeOrganization({ customerAccountId: admin.id, organizationId: branch.id, source: 'integration' })),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });

    expect((await reread(admin.id)).organizationId).toBe(company.id);
    expect(await entries(admin.id)).toEqual([]);
  });

  it('detaches a member to their own personal Organization, provisioned in the same Command', async () => {
    const { company } = await companyWithBranch();
    await account(company.id, 'administrator');
    const leaver = await account(company.id, 'member');

    const result = await asWorker(() => membership.detachToPersonal({ customerAccountId: leaver.id, source: 'integration' }));

    expect(result).toMatchObject({ changed: true, mode: 'detach_to_personal', fromOrganizationId: company.id });
    const row = await reread(leaver.id);
    expect(row.organizationId).toBe(result.toOrganizationId);
    expect(row.organizationRoleId).toBe(await predefinedRoleIdOf(h.em().fork(), result.toOrganizationId, 'administrator'));
    expect((await entries(leaver.id)).map((entry) => entry.action)).toEqual(['customer_account.organization.change']);

    // Again: already there — nothing written, nothing recorded.
    const again = await asWorker(() => membership.detachToPersonal({ customerAccountId: leaver.id, source: 'integration' }));
    expect(again.changed).toBe(false);
    expect(await entries(leaver.id)).toHaveLength(1);
  });
});
