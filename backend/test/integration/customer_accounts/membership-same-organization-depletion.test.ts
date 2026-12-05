import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type MembershipPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2226 — `customer_account.organization.change` in the mode `move`, with
 * the account's **own** Organization as the target and a role other than
 * *Administrator*, is a demotion. The last-administrator guard ran only when
 * the source and the target differed, so through `membershipPort` a company's
 * last active Administrator could be demoted, leaving the company with none —
 * the state `409 ORG_OWNER_DEPLETION` exists to prevent.
 */
describe('membershipPort — a same-Organization move that demotes (issue #2226)', () => {
  let h: BackendServerHandle;
  let membership: MembershipPort;

  const committed = () => h.em().fork();

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: same-organization move', fn);

  async function company(): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Same-org move company', ?, 'active', 'vat_payer', '{}'::jsonb, ?, now(), now())`,
      [id, `SO${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`, `/${id}/`],
    );
    return id;
  }

  async function account(
    organizationId: string,
    kind: 'administrator' | 'member',
    options: { blocked?: boolean } = {},
  ): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","blocked_at","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ada', 'Same',
               (select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?), ?, now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}@same-org-move.example`, organizationId, kind, options.blocked ? new Date() : null],
    );
    return id;
  }

  async function roleId(organizationId: string, kind: 'administrator' | 'member'): Promise<string> {
    const [row] = await sql<{ id: string }>(
      committed(),
      `select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?`,
      [organizationId, kind],
    );
    return row!.id;
  }

  async function roleOf(customerAccountId: string): Promise<string> {
    const [row] = await sql<{ organization_role_id: string }>(
      committed(),
      `select "organization_role_id" from "customer_accounts" where "id" = ?`,
      [customerAccountId],
    );
    return row!.organization_role_id;
  }

  async function entries(customerAccountId: string): Promise<number> {
    const [row] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from "audit_log_entries"
        where "action" = 'customer_account.organization.change' and "object_id" = ?`,
      [customerAccountId],
    );
    return row!.n;
  }

  const moveInto = (customerAccountId: string, organizationId: string, organizationRoleId: string) =>
    asWorker(() => membership.changeOrganization({ customerAccountId, organizationId, organizationRoleId, source: 'integration' }));

  beforeAll(async () => {
    h = await setupBackendServer();
    membership = h.container.resolve<MembershipPort>('membershipPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('refuses 409 ORG_OWNER_DEPLETION for the last active Administrator moved into its own company with a non-admin role', async () => {
    const companyId = await company();
    const sole = await account(companyId, 'administrator');
    // A blocked Administrator cannot act, so it does not keep the company administered.
    await account(companyId, 'administrator', { blocked: true });

    await expect(moveInto(sole, companyId, await roleId(companyId, 'member'))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ORG_OWNER_DEPLETION,
    });
    expect(await roleOf(sole)).toBe(await roleId(companyId, 'administrator'));
    expect(await entries(sole)).toBe(0);
  });

  it('demotes an Administrator another active Administrator stands beside', async () => {
    const companyId = await company();
    const first = await account(companyId, 'administrator');
    await account(companyId, 'administrator');
    const member = await roleId(companyId, 'member');

    expect(await moveInto(first, companyId, member)).toMatchObject({
      changed: true,
      fromOrganizationId: companyId,
      toOrganizationId: companyId,
      organizationRoleId: member,
    });
    expect(await roleOf(first)).toBe(member);
    expect(await entries(first)).toBe(1);
  });

  it('answers the sole Administrator kept in its own company as its Administrator unchanged, recording nothing', async () => {
    const companyId = await company();
    const sole = await account(companyId, 'administrator');
    const administrator = await roleId(companyId, 'administrator');

    expect(await moveInto(sole, companyId, administrator)).toMatchObject({ changed: false, organizationRoleId: administrator });
    expect(await roleOf(sole)).toBe(administrator);
    expect(await entries(sole)).toBe(0);
  });
});
