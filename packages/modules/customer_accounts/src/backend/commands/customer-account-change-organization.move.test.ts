import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountRecord,
  type MembershipChangeInput,
  type MembershipDetachCommandInput,
  type OrganizationRecord,
} from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { CustomerAccount } from '../entities/customer-account.entity.js';
import { makeChangeOrganizationCommand, type ChangeOrganizationCommandDeps } from './customer-account-change-organization.command.js';

/**
 * Issue #1407 — `customer_account.organization.change` in the mode `move` asks
 * `organizations` whether the account may join the target before it writes:
 * a personal Organization belongs to the person it was made for (owner
 * decision), and the rule is that module's. Since #2188 it is asked on the
 * Command's own transaction (`PersonalOrganizationProvisionApi
 * .assertMembershipAllowedWithin(em, …)`), so a legacy personal Organization's
 * row lock serialises two moves into it. The refusal comes inside the Command,
 * before the holder lock and the flush. Over an in-memory account; the rule itself is
 * `backend/test/integration/personal_organizations/personal-organization-service.test.ts`.
 */

const FROM = '00000000-0000-4000-8000-000000140701';
const TARGET = '00000000-0000-4000-8000-000000140702';
const ACCOUNT = '00000000-0000-4000-8000-000000140703';
const FROM_MEMBER = '00000000-0000-4000-8000-000000140704';
const TARGET_MEMBER = '00000000-0000-4000-8000-000000140705';
const OWN_PERSONAL = '00000000-0000-4000-8000-000000140706';
const OWN_PERSONAL_ADMIN = '00000000-0000-4000-8000-000000140707';
const TARGET_ADMIN = '00000000-0000-4000-8000-000000140708';
const COMPANY = '00000000-0000-4000-8000-000000140709';
const COMPANY_MEMBER = '00000000-0000-4000-8000-000000140710';
const COMPANY_ADMIN = '00000000-0000-4000-8000-000000140711';
const SOMEONE_ELSE = '00000000-0000-4000-8000-000000140712';

function organization(id: string, isPersonal: boolean): OrganizationRecord {
  return { id, name: `Org ${id.slice(-2)}`, isPersonal, deletedAt: null, mergedIntoOrganizationId: null } as unknown as OrganizationRecord;
}

/**
 * `owner`: the account `TARGET` records as its own (`personalAccountId`);
 * `null` for a legacy personal Organization with none. Default: `ACCOUNT`.
 * `inTarget`: the account already stands in `TARGET` with its Member role.
 */
function world(options: { refuse?: boolean; owner?: string | null; inTarget?: boolean } = {}) {
  const owner = options.owner === undefined ? ACCOUNT : options.owner;
  const account = {
    id: ACCOUNT,
    organizationId: options.inTarget ? TARGET : FROM,
    organizationRoleId: options.inTarget ? TARGET_MEMBER : FROM_MEMBER,
    deletedAt: null,
  } as unknown as CustomerAccount;
  let flushed = 0;
  let locked = 0;
  const asked: Array<[string, string]> = [];
  const askedOn: unknown[] = [];
  const em = {
    findOne: async () => account,
    flush: async () => {
      flushed += 1;
    },
    execute: async () => {
      locked += 1;
      return [];
    },
  };
  const roles: Record<string, Record<string, 'administrator' | 'member'>> = {
    [FROM]: { [FROM_MEMBER]: 'member' },
    [TARGET]: { [TARGET_MEMBER]: 'member', [TARGET_ADMIN]: 'administrator' },
    [COMPANY]: { [COMPANY_MEMBER]: 'member', [COMPANY_ADMIN]: 'administrator' },
  };
  const deps: ChangeOrganizationCommandDeps = {
    roles: {
      findRole: async (organizationId, roleId) => {
        const kind = roles[organizationId]?.[roleId];
        return kind ? ({ id: roleId, kind, name: kind } as never) : null;
      },
      predefinedRoleId: async (organizationId, kind) =>
        Object.entries(roles[organizationId] ?? {}).find(([, k]) => k === kind)?.[0] ?? 'missing',
    },
    organizations: () => ({ findById: async (id: string) => organization(id, id === TARGET) }),
    // #2188 — the single-owner rule on the Command's own transaction.
    personalMembership: () => ({
      assertMembershipAllowedWithin: async (onEm: unknown, organizationId: string, customerAccountId: string) => {
        asked.push([organizationId, customerAccountId]);
        askedOn.push(onEm);
        if (options.refuse) {
          throw new HttpError(422, ERROR_CODES.ORGANIZATION_PERSONAL, 'refused', {
            code: 'assign_member',
            organizationId,
            organizationName: 'Org 02',
          });
        }
      },
    }),
    personalOwnership: () => ({
      isOwnPersonalOrganization: async (organizationId: string, customerAccountId: string) =>
        organizationId === TARGET && owner !== null && owner === customerAccountId,
    }),
    recordMerge: () => ({ getWithin: async () => null }),
    // 191 WP-1 — the detach's destination: the account's own personal Organization.
    personalOrganizations: () => ({
      provisionFor: async () => ({ id: OWN_PERSONAL, administratorRoleId: OWN_PERSONAL_ADMIN }),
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
  return { account, deps, ctx, em, flushed: () => flushed, locked: () => locked, asked, askedOn };
}

const moveInput = (overrides: Partial<MembershipChangeInput> = {}): MembershipChangeInput => ({
  customerAccountId: ACCOUNT,
  organizationId: TARGET,
  source: 'operator',
  ...overrides,
});

const run = <T>(fn: () => Promise<T>) => withSystemScope('test: membership move', fn);

describe('customer_account.organization.change — the mode move into a personal Organization (#1407)', () => {
  it('refuses the move when organizations refuses the membership, before any lock or write', async () => {
    const w = world({ refuse: true });
    await expect(run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx))).rejects.toMatchObject({
      statusCode: 422,
      code: 'ORGANIZATION_PERSONAL',
      details: { code: 'assign_member', organizationId: TARGET },
    });
    expect(w.asked).toEqual([[TARGET, ACCOUNT]]);
    // #2188 — asked on the Command's own transaction, not a fresh one.
    expect(w.askedOn).toEqual([w.em]);
    expect(w.flushed()).toBe(0);
    expect(w.locked()).toBe(0);
    expect(w.account.organizationId).toBe(FROM);
  });

  /**
   * Issue #2147 — `organizations` lets only the owner into a personal
   * Organization, so the account it allows comes back to its own: with the
   * role provisioning gave it (Administrator, owner ruling PR-3 of spec 170),
   * not the target's Member.
   */
  it('moves the owner back into its own personal Organization as its Administrator', async () => {
    const w = world();
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx));
    expect(w.asked).toEqual([[TARGET, ACCOUNT]]);
    expect(w.flushed()).toBe(1);
    expect(w.account).toMatchObject({ organizationId: TARGET, organizationRoleId: TARGET_ADMIN });
    expect(outcome.result).toMatchObject({ changed: true, organizationRoleId: TARGET_ADMIN });
  });

  it('keeps the role a caller names for a personal Organization (#2147)', async () => {
    const w = world();
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationRoleId: TARGET_MEMBER })).run(w.ctx));
    expect(w.account).toMatchObject({ organizationId: TARGET, organizationRoleId: TARGET_MEMBER });
  });

  it('still moves into a company as its Member when no role is named (#2147)', async () => {
    const w = world();
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: COMPANY })).run(w.ctx));
    expect(w.asked).toEqual([[COMPANY, ACCOUNT]]);
    expect(w.account).toMatchObject({ organizationId: COMPANY, organizationRoleId: COMPANY_MEMBER });
  });

  /**
   * Review of PR #2186 — the Administrator default is the **recorded owner's**,
   * not anyone's who stands in a personal Organization. A member another
   * customer's personal Organization took before #1407, re-assigned to it with
   * no role named, skips step 6 (same Organization) and must not be promoted.
   */
  it('keeps a non-owner already in a personal Organization its Member when no role is named', async () => {
    const w = world({ owner: SOMEONE_ELSE, inTarget: true });
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx));
    expect(w.account).toMatchObject({ organizationId: TARGET, organizationRoleId: TARGET_MEMBER });
    expect(w.account.organizationRoleId).not.toBe(TARGET_ADMIN);
    expect(outcome.result).toMatchObject({ changed: false, organizationRoleId: TARGET_MEMBER });
    expect(w.flushed()).toBe(0);
  });

  it('never defaults to Administrator in a legacy personal Organization with no recorded owner', async () => {
    const w = world({ owner: null, inTarget: true });
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx));
    expect(w.account).toMatchObject({ organizationId: TARGET, organizationRoleId: TARGET_MEMBER });
    expect(outcome.result).toMatchObject({ changed: false, organizationRoleId: TARGET_MEMBER });
  });

  it('gives the recorded owner standing in its own personal Organization as Member its Administrator back', async () => {
    const w = world({ inTarget: true });
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx));
    expect(w.account).toMatchObject({ organizationId: TARGET, organizationRoleId: TARGET_ADMIN });
    expect(outcome.result).toMatchObject({ changed: true, organizationRoleId: TARGET_ADMIN });
  });

  it('does not ask for a role change inside the Organization the account already belongs to', async () => {
    const w = world();
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: FROM })).run(w.ctx));
    expect(w.asked).toEqual([]);
  });

  it('does not ask for a detach, whose target is the account’s own personal Organization (191 WP-1)', async () => {
    const w = world({ refuse: true });
    const detach: MembershipDetachCommandInput = { customerAccountId: ACCOUNT, source: 'operator', mode: 'detach_to_personal' };
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, detach).run(w.ctx));
    expect(w.asked).toEqual([]);
    expect(w.account).toMatchObject({ organizationId: OWN_PERSONAL, organizationRoleId: OWN_PERSONAL_ADMIN });
    expect(outcome.result).toMatchObject({ mode: 'detach_to_personal', changed: true });
  });
});
