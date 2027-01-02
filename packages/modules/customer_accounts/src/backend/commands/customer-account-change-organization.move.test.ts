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
const TARGET = '0000000a-0000-4000-8000-000000140702';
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
const FROM_ADMIN = '00000000-0000-4000-8000-000000140713';
const OTHER_ADMIN = '00000000-0000-4000-8000-000000140714';
// Issue #2211 — a company whose id sorts below the source's.
const LOW_COMPANY = '00000000-0000-4000-8000-000000140700';
const LOW_MEMBER = '00000000-0000-4000-8000-000000140715';

function organization(id: string, isPersonal: boolean): OrganizationRecord {
  return { id, name: `Org ${id.slice(-2)}`, isPersonal, deletedAt: null, mergedIntoOrganizationId: null } as unknown as OrganizationRecord;
}

/**
 * `owner`: the account `TARGET` records as its own (`personalAccountId`);
 * `null` for a legacy personal Organization with none. Default: `ACCOUNT`.
 * `inTarget`: the account already stands in `TARGET` with its Member role.
 */
function world(
  options: {
    refuse?: boolean;
    owner?: string | null;
    inTarget?: boolean;
    /** Issue #2211 — the account is an administrator of the company it leaves, beside `otherAdministrators`. */
    administrator?: boolean;
    otherAdministrators?: string[];
    /** Runs inside the account lock, as a write another transaction committed first. */
    beforeLock?: (account: CustomerAccount) => void;
    /** Issue #2234 — a role deletion commits while the move waits in Phase 1: the role's second read finds nothing. */
    roleDeletedWhileWaiting?: boolean;
  } = {},
) {
  const owner = options.owner === undefined ? ACCOUNT : options.owner;
  const account = {
    id: ACCOUNT,
    organizationId: options.inTarget ? TARGET : FROM,
    organizationRoleId: options.inTarget ? TARGET_MEMBER : options.administrator ? FROM_ADMIN : FROM_MEMBER,
    deletedAt: null,
  } as unknown as CustomerAccount;
  const findOptions: unknown[] = [];
  let flushed = 0;
  let locked = 0;
  let marked = 0;
  const asked: Array<[string, string]> = [];
  const askedOn: unknown[] = [];
  // Issue #1966 — every Organization read with its lock, the em the facts
  // were bound to, and the order the reads and the membership rule ran in.
  const organizationReads: Array<[string, 'for_share' | 'none']> = [];
  const factsOn: unknown[] = [];
  const steps: string[] = [];
  const em = {
    findOne: async (_entity: unknown, _where: unknown, findOptionsGiven?: unknown) => {
      findOptions.push(findOptionsGiven ?? {});
      return account;
    },
    flush: async () => {
      flushed += 1;
    },
    // Issue #2211 — the one account lock: the subject, and the administrators when the guard applies.
    execute: async (sql: string, params: string[]) => {
      // Issue #3627 — the stored history values are marked as from before the move.
      if (sql.includes('customer_account_value_changes')) {
        marked += 1;
        return [];
      }
      locked += 1;
      steps.push(params.length > 1 ? `accounts:${params[0]}+administrators:${params[1]}` : `accounts:${params[0]}`);
      options.beforeLock?.(account);
      const administrators = params.length > 1 ? [...(options.otherAdministrators ?? []), ACCOUNT] : [];
      return [
        { id: ACCOUNT, organization_id: params[1] ?? FROM, organization_role_id: params[2] ?? FROM_MEMBER, deleted_at: null, blocked_at: null },
        ...administrators
          .filter((id) => id !== ACCOUNT)
          .map((id) => ({ id, organization_id: params[1], organization_role_id: params[2], deleted_at: null, blocked_at: null })),
      ];
    },
    refresh: async (row: unknown) => {
      steps.push('reload');
      return row;
    },
  };
  const roles: Record<string, Record<string, 'administrator' | 'member'>> = {
    [FROM]: { [FROM_MEMBER]: 'member', [FROM_ADMIN]: 'administrator' },
    [LOW_COMPANY]: { [LOW_MEMBER]: 'member' },
    [TARGET]: { [TARGET_MEMBER]: 'member', [TARGET_ADMIN]: 'administrator' },
    [COMPANY]: { [COMPANY_MEMBER]: 'member', [COMPANY_ADMIN]: 'administrator' },
  };
  const deps: ChangeOrganizationCommandDeps = {
    // Issue #1966 — `organizations`' facts, bound to the Command's own em; each
    // Organization read is recorded with its lock, after the steps before it.
    organizationFacts: (onEm) => ({
      findRole: async (organizationId, roleId) => {
        const reads = steps.filter((step) => step.startsWith('role:')).length;
        steps.push(`role:${roleId}`);
        if (options.roleDeletedWhileWaiting && reads > 0) return null;
        const kind = roles[organizationId]?.[roleId];
        return kind ? ({ id: roleId, kind, name: kind } as never) : null;
      },
      predefinedRoleId: async (organizationId, kind) =>
        Object.entries(roles[organizationId] ?? {}).find(([, k]) => k === kind)?.[0] ?? 'missing',
      organization: async (id: string, lock) => {
        organizationReads.push([id, lock]);
        factsOn.push(onEm);
        steps.push(`organization:${id}:${lock}`);
        return organization(id, id === TARGET);
      },
      isPersonalLocked: async () => {
        throw new Error('test: the move reads the source through organization(), not the depletion guard’s read');
      },
      isOwnPersonalOrganization: async (organizationId: string, customerAccountId: string) =>
        organizationId === TARGET && owner !== null && owner === customerAccountId,
    }),
    // #2188 — the single-owner rule on the Command's own transaction.
    personalMembership: () => ({
      assertMembershipAllowedWithin: async (onEm: unknown, organizationId: string, customerAccountId: string) => {
        asked.push([organizationId, customerAccountId]);
        askedOn.push(onEm);
        steps.push('assert-membership');
        if (options.refuse) {
          throw new HttpError(422, ERROR_CODES.ORGANIZATION_PERSONAL, 'refused', {
            code: 'assign_member',
            organizationId,
            organizationName: 'Org 02',
          });
        }
      },
    }),
    recordMerge: () => ({ getWithin: async () => null }),
    // 191 WP-1 — the detach's destination: the account's own personal Organization.
    personalOrganizations: () => ({
      provisionFor: async () => {
        steps.push('provision');
        return { id: OWN_PERSONAL, administratorRoleId: OWN_PERSONAL_ADMIN };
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
  return { account, deps, ctx, em, flushed: () => flushed, locked: () => locked, marked: () => marked, asked, askedOn, organizationReads, factsOn, steps, findOptions };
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

  it('compares the Organization asked for in one spelling: the one the account is in stays a no-op', async () => {
    const w = world({ owner: SOMEONE_ELSE, inTarget: true });
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: TARGET.toUpperCase() })).run(w.ctx));
    expect(outcome.result).toMatchObject({ changed: false, toOrganizationId: TARGET });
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

/**
 * Issue #1966 — the move reads the target and the source on its own
 * transaction. Issue #2211 — in the lock order of `lockOrganizations`
 * (`customer-account-role-rules.ts`): the account and the target read unlocked,
 * then the Organization rows in ascending id (the source `for share`, the target
 * through the membership rule), then one account lock, then the reload.
 */
describe('customer_account.organization.change — the lock order (#1966, #2211)', () => {
  it('a move reads the account and target unlocked, takes the Organizations in id order, then locks the account', async () => {
    const w = world();
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: COMPANY })).run(w.ctx));
    // FROM (…701) sorts below COMPANY (…709): the source first.
    expect(w.steps).toEqual([
      `organization:${COMPANY}:none`,
      `role:${COMPANY_MEMBER}`,
      `organization:${FROM}:for_share`,
      'assert-membership',
      `organization:${COMPANY}:for_share`,
      `role:${COMPANY_MEMBER}`,
      `accounts:${ACCOUNT}`,
      'reload',
    ]);
    expect(w.findOptions).toEqual([{}]);
    expect(w.factsOn).toEqual([w.em, w.em, w.em]);
    // Issue #3627 — the stored history values are marked as from before the move.
    expect(w.marked()).toBe(1);
  });

  it('asks the membership rule first when the target’s id sorts below the source’s', async () => {
    const w = world();
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: LOW_COMPANY })).run(w.ctx));
    // Issue #2234 — inside the target's one lock step: the rule, then the share.
    expect(w.steps).toEqual([
      `organization:${LOW_COMPANY}:none`,
      `role:${LOW_MEMBER}`,
      'assert-membership',
      `organization:${LOW_COMPANY}:for_share`,
      `organization:${FROM}:for_share`,
      `role:${LOW_MEMBER}`,
      `accounts:${ACCOUNT}`,
      'reload',
    ]);
  });

  it('locks the company’s administrators with an administrator who leaves it, in the one account lock', async () => {
    const w = world({ administrator: true, otherAdministrators: [OTHER_ADMIN] });
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: COMPANY })).run(w.ctx));
    expect(w.steps.filter((step) => step.startsWith('accounts:'))).toEqual([`accounts:${ACCOUNT}+administrators:${FROM}`]);
    expect(w.account.organizationId).toBe(COMPANY);
  });

  it('refuses 409 ORG_OWNER_DEPLETION when no other administrator is locked', async () => {
    const w = world({ administrator: true });
    await expect(run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: COMPANY })).run(w.ctx))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ORG_OWNER_DEPLETION,
    });
    expect(w.flushed()).toBe(0);
  });

  it.each([
    ['moved to another Organization', (account: CustomerAccount): void => void (account.organizationId = LOW_COMPANY)],
    ['given another role', (account: CustomerAccount): void => void (account.organizationRoleId = FROM_ADMIN)],
  ] as const)('refuses 409 VERSION_CONFLICT when the account was %s while the move waited', async (_name, change) => {
    const w = world({ beforeLock: change });
    await expect(run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: COMPANY })).run(w.ctx))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.VERSION_CONFLICT,
    });
    expect(w.flushed()).toBe(0);
  });

  it('answers as its no-op when a concurrent identical move committed while it waited (Phase 3, #2234)', async () => {
    const w = world({
      beforeLock: (account) => {
        account.organizationId = COMPANY;
        account.organizationRoleId = COMPANY_MEMBER;
      },
    });
    const outcome = await run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: COMPANY })).run(w.ctx));
    expect(outcome.skipAudit).toBe(true);
    expect(outcome.result).toMatchObject({ changed: false, toOrganizationId: COMPANY, organizationRoleId: COMPANY_MEMBER });
    expect(w.flushed()).toBe(0);
    expect(w.marked()).toBe(0);
  });

  it('a detach holds its source for share, locks the account, and only then provisions its destination', async () => {
    const w = world();
    const detach: MembershipDetachCommandInput = { customerAccountId: ACCOUNT, source: 'operator', mode: 'detach_to_personal' };
    await run(() => makeChangeOrganizationCommand(w.deps, detach).run(w.ctx));
    expect(w.organizationReads).toEqual([[FROM, 'for_share']]);
    // A detach is exempt from #2234: no target share, no role read.
    expect(w.steps).toEqual([`organization:${FROM}:for_share`, `accounts:${ACCOUNT}`, 'reload', 'provision']);
  });

  /**
   * Issue #2226 — a move into the account's own Organization with another role
   * is a demotion in place: guarded as `change_role` guards one, with the
   * administrators in the one account lock. Issue #2234 — after the
   * Organization `for share` and the role read again.
   */
  it('refuses 409 ORG_OWNER_DEPLETION for the sole administrator moved into its own company with another role', async () => {
    const w = world({ administrator: true });
    await expect(
      run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: FROM, organizationRoleId: FROM_MEMBER })).run(w.ctx)),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });
    expect(w.steps).toEqual([
      `organization:${FROM}:none`,
      `role:${FROM_MEMBER}`,
      `organization:${FROM}:for_share`,
      `role:${FROM_MEMBER}`,
      `accounts:${ACCOUNT}+administrators:${FROM}`,
      'reload',
    ]);
    expect(w.asked).toEqual([]);
    expect(w.flushed()).toBe(0);
  });

  it('demotes an administrator in place when another active administrator is locked beside it', async () => {
    const w = world({ administrator: true, otherAdministrators: [OTHER_ADMIN] });
    const outcome = await run(() =>
      makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: FROM, organizationRoleId: FROM_MEMBER })).run(w.ctx),
    );
    expect(outcome.result).toMatchObject({ changed: true, fromOrganizationId: FROM, toOrganizationId: FROM, organizationRoleId: FROM_MEMBER });
    expect(w.account.organizationRoleId).toBe(FROM_MEMBER);
  });

  it('has no personal exemption for a demotion in place: a personal Organization is not left', async () => {
    const w = world({ inTarget: true });
    w.account.organizationRoleId = TARGET_ADMIN;
    await expect(
      run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: TARGET, organizationRoleId: TARGET_MEMBER })).run(w.ctx)),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });
    expect(w.account.organizationRoleId).toBe(TARGET_ADMIN);
  });

  it('locks only the account when a move in place promotes', async () => {
    const w = world({ inTarget: true });
    await run(() =>
      makeChangeOrganizationCommand(w.deps, moveInput({ organizationId: TARGET, organizationRoleId: TARGET_ADMIN })).run(w.ctx),
    );
    expect(w.steps.filter((step) => step.startsWith('accounts:'))).toEqual([`accounts:${ACCOUNT}`]);
    expect(w.account.organizationRoleId).toBe(TARGET_ADMIN);
  });

  it('holds its Organization for share when a move in place changes the role (#2234)', async () => {
    const w = world({ inTarget: true });
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx));
    expect(w.organizationReads).toEqual([
      [TARGET, 'none'],
      [TARGET, 'for_share'],
    ]);
  });

  it('locks no Organization when the account already stands in the Organization with the role', async () => {
    const w = world({ owner: SOMEONE_ELSE, inTarget: true });
    await run(() => makeChangeOrganizationCommand(w.deps, moveInput()).run(w.ctx));
    expect(w.organizationReads).toEqual([[TARGET, 'none']]);
    expect(w.locked()).toBe(0);
  });

  /**
   * Issue #2234 — a role deletion committed while the move waited on the
   * Organization: the role's second read finds it gone, and the move is refused
   * `404` before any account lock, rather than failing its foreign key.
   */
  it.each([
    ['within the Organization', FROM, FROM_ADMIN],
    ['into another Organization', COMPANY, COMPANY_ADMIN],
  ] as const)('refuses a move %s 404 when its role was deleted while it waited', async (_name, organizationId, organizationRoleId) => {
    const w = world({ roleDeletedWhileWaiting: true });
    await expect(
      run(() => makeChangeOrganizationCommand(w.deps, moveInput({ organizationId, organizationRoleId })).run(w.ctx)),
    ).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND, message: 'Organization role not found.' });
    expect(w.steps.at(-1)).toBe(`role:${organizationRoleId}`);
    expect(w.steps.indexOf(`organization:${organizationId}:for_share`)).toBeLessThan(w.steps.length - 1);
    expect(w.locked()).toBe(0);
    expect(w.flushed()).toBe(0);
  });
});
