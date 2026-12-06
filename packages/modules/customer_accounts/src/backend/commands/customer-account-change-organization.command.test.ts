import { describe, expect, it } from 'vitest';
import type { CustomerAccountRecord, MembershipChangeInput, MembershipDetachCommandInput, OrganizationRecord } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import type { CustomerAccount } from '../entities/customer-account.entity.js';
import { makeChangeOrganizationCommand, type ChangeOrganizationCommandDeps } from './customer-account-change-organization.command.js';

/**
 * `specs/191-membership-join-requests/` T018 (`contracts/membership-port.md`
 * §3, research R-4, R-5) — `customer_account.organization.change` in the modes
 * `move` and `detach_to_personal`, over an in-memory account. The mode `merge`
 * is `customer-account-change-organization.merge.test.ts`.
 */

const COMPANY = '00000000-0000-4000-8000-000000191c01';
const BRANCH = '00000000-0000-4000-8000-000000191c02';
const PERSONAL = '00000000-0000-4000-8000-000000191c03';
const OTHER_PERSONAL = '00000000-0000-4000-8000-000000191c04';
const ACCOUNT = '00000000-0000-4000-8000-000000191c05';
const COMPANY_ADMIN = '00000000-0000-4000-8000-000000191c06';
const COMPANY_MEMBER = '00000000-0000-4000-8000-000000191c07';
const BRANCH_ADMIN = '00000000-0000-4000-8000-000000191c08';
const BRANCH_MEMBER = '00000000-0000-4000-8000-000000191c09';
const BRANCH_BUYER = '00000000-0000-4000-8000-000000191c0a';
const PERSONAL_ADMIN = '00000000-0000-4000-8000-000000191c0b';
const OTHER_PERSONAL_ADMIN = '00000000-0000-4000-8000-000000191c0c';
const ANOTHER_ADMIN = '00000000-0000-4000-8000-000000191c0d';

type Kind = 'administrator' | 'member' | 'custom';
const ROLES: Record<string, Record<string, Kind>> = {
  [COMPANY]: { [COMPANY_ADMIN]: 'administrator', [COMPANY_MEMBER]: 'member' },
  [BRANCH]: { [BRANCH_ADMIN]: 'administrator', [BRANCH_MEMBER]: 'member', [BRANCH_BUYER]: 'custom' },
  [PERSONAL]: { [PERSONAL_ADMIN]: 'administrator' },
  [OTHER_PERSONAL]: { [OTHER_PERSONAL_ADMIN]: 'administrator' },
};
const PERSONAL_ORGS = new Set([PERSONAL, OTHER_PERSONAL]);

function world(options: { organizationId?: string; roleId?: string; otherAdministrators?: string[]; deleted?: boolean } = {}) {
  const account = {
    id: ACCOUNT,
    email: 'anna@example.test',
    firstName: 'Anna',
    lastName: 'Nowak',
    organizationId: options.organizationId ?? COMPANY,
    organizationRoleId: options.roleId ?? COMPANY_ADMIN,
    deletedAt: options.deleted ? new Date() : null,
  } as unknown as CustomerAccount;
  let flushed = 0;
  let locked = 0;
  const provisioned: Array<{ customerAccountId: string; salesChannelId: string | null }> = [];
  const em = {
    findOne: async () => account,
    flush: async () => {
      flushed += 1;
    },
    // Issue #2211 — the one account lock: the account, plus — when the guard
    // applies — the source's administrators (counted in `locked`).
    execute: async (_sql: string, params: string[]) => {
      if (params.length === 1) {
        return [{ id: ACCOUNT, organization_id: account.organizationId, organization_role_id: account.organizationRoleId, deleted_at: null, blocked_at: null }];
      }
      locked += 1;
      return [ACCOUNT, ...(options.otherAdministrators ?? [])].map((id) => ({
        id,
        organization_id: params[1],
        organization_role_id: params[2],
        deleted_at: null,
        blocked_at: null,
      }));
    },
    refresh: async (row: unknown) => row,
  };
  const deps: ChangeOrganizationCommandDeps = {
    // Issue #1966 — `organizations`' facts, on the Command's own em.
    organizationFacts: () => ({
      findRole: async (organizationId, roleId) => {
        const kind = ROLES[organizationId]?.[roleId];
        return kind ? ({ id: roleId, kind, name: kind } as never) : null;
      },
      predefinedRoleId: async (organizationId, kind) =>
        Object.entries(ROLES[organizationId] ?? {}).find(([, k]) => k === kind)?.[0] ?? 'missing',
      organization: async (id: string) =>
        ROLES[id] ? ({ id, isPersonal: PERSONAL_ORGS.has(id), deletedAt: null, mergedIntoOrganizationId: null } as unknown as OrganizationRecord) : null,
      isPersonalLocked: async () => {
        throw new Error('test: the move reads the source through organization(), not the depletion guard’s read');
      },
      isOwnPersonalOrganization: async () => false,
    }),
    // Issue #1407 — the move's personal-membership rule allows every move here
    // (`customer-account-change-organization.move.test.ts` refuses).
    personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }),
    recordMerge: () => ({ getWithin: async () => null }),
    personalOrganizations: () => ({
      provisionFor: async (_context, input) => {
        provisioned.push({ customerAccountId: input.customerAccountId, salesChannelId: input.salesChannelId });
        return { id: PERSONAL, administratorRoleId: PERSONAL_ADMIN };
      },
    }),
    toRecord: async (row) => ({ id: row.id, organizationId: row.organizationId }) as unknown as CustomerAccountRecord,
  };
  const ctx = {
    em,
    run: async () => {
      throw new Error('the fake provisioner runs no child');
    },
    actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null },
  } as unknown as CommandContext;
  return { account, deps, ctx, flushed: () => flushed, locked: () => locked, provisioned };
}

const move = (overrides: Partial<MembershipChangeInput> = {}): MembershipChangeInput => ({
  customerAccountId: ACCOUNT,
  organizationId: BRANCH,
  source: 'integration',
  ...overrides,
});
const detach: MembershipDetachCommandInput = { customerAccountId: ACCOUNT, source: 'operator', mode: 'detach_to_personal' };

describe('customer_account.organization.change — the mode move', () => {
  it('defaults the role to the target’s Member (R-4)', async () => {
    const w = world({ otherAdministrators: [ANOTHER_ADMIN] });
    const outcome = await makeChangeOrganizationCommand(w.deps, move()).run(w.ctx);
    expect(w.account).toMatchObject({ organizationId: BRANCH, organizationRoleId: BRANCH_MEMBER });
    expect(outcome.result).toMatchObject({ mode: 'move', changed: true, organizationRoleId: BRANCH_MEMBER, toOrganizationId: BRANCH });
  });

  it('writes a named role of the target', async () => {
    const w = world({ otherAdministrators: [ANOTHER_ADMIN] });
    await makeChangeOrganizationCommand(w.deps, move({ organizationRoleId: BRANCH_BUYER })).run(w.ctx);
    expect(w.account).toMatchObject({ organizationId: BRANCH, organizationRoleId: BRANCH_BUYER });
  });

  it('answers a role of another Organization 404, writing nothing', async () => {
    const w = world({ otherAdministrators: [ANOTHER_ADMIN] });
    await expect(makeChangeOrganizationCommand(w.deps, move({ organizationRoleId: COMPANY_MEMBER })).run(w.ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
    expect(w.flushed()).toBe(0);
  });

  it('answers a missing target 404 and a missing or deleted account CUSTOMER_NOT_FOUND', async () => {
    const w = world();
    await expect(
      makeChangeOrganizationCommand(w.deps, move({ organizationId: '00000000-0000-4000-8000-000000191cff' })).run(w.ctx),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    const gone = world({ deleted: true });
    await expect(makeChangeOrganizationCommand(gone.deps, move()).run(gone.ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: 'CUSTOMER_NOT_FOUND',
    });
  });

  it('writes, audits and emits nothing when the account already is there with that role', async () => {
    const w = world({ organizationId: BRANCH, roleId: BRANCH_MEMBER });
    const command = makeChangeOrganizationCommand(w.deps, move());
    const outcome = await command.run(w.ctx);
    expect(outcome).toMatchObject({ skipAudit: true, result: { changed: false } });
    expect(w.flushed()).toBe(0);
    expect(command.event?.(outcome.result)).toBeUndefined();
  });

  it('refuses the last administrator of a company under the holder lock (R-5)', async () => {
    const w = world();
    await expect(makeChangeOrganizationCommand(w.deps, move()).run(w.ctx)).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORG_OWNER_DEPLETION',
    });
    expect(w.locked()).toBe(1);
    expect(w.flushed()).toBe(0);
  });

  it('never refuses leaving a personal Organization', async () => {
    const w = world({ organizationId: PERSONAL, roleId: PERSONAL_ADMIN });
    const outcome = await makeChangeOrganizationCommand(w.deps, move()).run(w.ctx);
    expect(w.locked()).toBe(0);
    expect(outcome.result).toMatchObject({ changed: true, fromOrganizationId: PERSONAL });
    expect(outcome.after).toMatchObject({ mode: 'move', source: 'integration' });
  });
});

describe('customer_account.organization.change — the mode detach_to_personal', () => {
  it('provisions the account’s own personal Organization and moves it there as its Administrator', async () => {
    const w = world({ roleId: COMPANY_MEMBER });
    const command = makeChangeOrganizationCommand(w.deps, detach);
    const outcome = await command.run(w.ctx);
    expect(w.provisioned).toEqual([{ customerAccountId: ACCOUNT, salesChannelId: null }]);
    expect(w.account).toMatchObject({ organizationId: PERSONAL, organizationRoleId: PERSONAL_ADMIN });
    expect(outcome.result).toMatchObject({
      mode: 'detach_to_personal',
      changed: true,
      fromOrganizationId: COMPANY,
      toOrganizationId: PERSONAL,
      organizationRoleId: PERSONAL_ADMIN,
    });
    expect(outcome.after).toMatchObject({ mode: 'detach_to_personal', source: 'operator' });
    expect(command.hookData?.(outcome.result)).toMatchObject({
      mode: 'detach_to_personal',
      fromOrganizationIsPersonal: false,
      toOrganizationIsPersonal: true,
    });
    expect(command.event?.(outcome.result)?.payload).toMatchObject({ mode: 'detach_to_personal', toOrganizationId: PERSONAL });
  });

  it('refuses detaching the last administrator of a company', async () => {
    const w = world();
    await expect(makeChangeOrganizationCommand(w.deps, detach).run(w.ctx)).rejects.toMatchObject({ code: 'ORG_OWNER_DEPLETION' });
    expect(w.flushed()).toBe(0);
  });

  it('is a no-op for an account already in its own personal Organization', async () => {
    const w = world({ organizationId: PERSONAL, roleId: PERSONAL_ADMIN });
    const outcome = await makeChangeOrganizationCommand(w.deps, detach).run(w.ctx);
    expect(outcome).toMatchObject({ skipAudit: true, result: { changed: false, mode: 'detach_to_personal' } });
    expect(w.flushed()).toBe(0);
  });

  it('re-binds an account whose Organization row is missing (the pre-D-178 repair)', async () => {
    const w = world({ organizationId: '00000000-0000-4000-8000-000000191cee', roleId: COMPANY_MEMBER });
    const outcome = await makeChangeOrganizationCommand(w.deps, { ...detach, source: 'personal_organization_repair' }).run(w.ctx);
    expect(w.locked()).toBe(0);
    expect(w.account).toMatchObject({ organizationId: PERSONAL, organizationRoleId: PERSONAL_ADMIN });
    expect(outcome.after).toMatchObject({ source: 'personal_organization_repair' });
  });
});
