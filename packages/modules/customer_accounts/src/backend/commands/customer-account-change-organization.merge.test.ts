import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  recordMergeScopeReason,
  type CustomerAccountRecord,
  type MembershipChangeInput,
  type OrganizationRecord,
  type RecordMergeRecord,
} from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectHookableCommand } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import type { CustomerAccount } from '../entities/customer-account.entity.js';
import { makeChangeOrganizationCommand, type ChangeOrganizationCommandDeps } from './customer-account-change-organization.command.js';

/**
 * `specs/192-organization-merge/` T068 (`contracts/membership-merge-mode.md`
 * §4) — `customer_account.organization.change` in the mode `merge`, over an
 * in-memory account: accepted only inside its own merge's scope, exempt from
 * the last-administrator refusal that a `move` meets, the role must be the
 * survivor's, and the event and hook data say `merge`. The batch over a real
 * database, the conformance helper and a hook veto are
 * `backend/test/integration/customer_accounts/organization-merge-participant.test.ts`.
 */

const LOSER = '00000000-0000-4000-8000-000000192e01';
const SURVIVOR = '00000000-0000-4000-8000-000000192e02';
const ACCOUNT = '00000000-0000-4000-8000-000000192e03';
const MERGE = '00000000-0000-4000-8000-000000192e04';
const LOSER_ADMIN = '00000000-0000-4000-8000-000000192e05';
const SURVIVOR_ADMIN = '00000000-0000-4000-8000-000000192e06';
const SURVIVOR_MEMBER = '00000000-0000-4000-8000-000000192e07';
const ELSEWHERE = '00000000-0000-4000-8000-000000192e08';
const ELSEWHERE_MEMBER = '00000000-0000-4000-8000-000000192e09';

function organization(id: string): OrganizationRecord {
  return { id, isPersonal: false, deletedAt: null, mergedIntoOrganizationId: null } as unknown as OrganizationRecord;
}

function world(
  options: {
    mergeState?: RecordMergeRecord['state'];
    /** Where the account is when the Command locks it (default: the loser's Administrator). */
    account?: { organizationId: string; organizationRoleId: string; deletedAt?: Date | null };
  } = {},
) {
  const account = {
    id: ACCOUNT,
    organizationId: options.account?.organizationId ?? LOSER,
    organizationRoleId: options.account?.organizationRoleId ?? LOSER_ADMIN,
    deletedAt: options.account?.deletedAt ?? null,
  } as unknown as CustomerAccount;
  let flushed = 0;
  let locked = 0;
  let marked = 0;
  const organizationReads: Array<[string, 'for_share' | 'none']> = [];
  /** Issue #2234 — the Organization reads and the account read, in order. */
  const steps: string[] = [];
  const em = {
    findOne: async (_entity: unknown, _where: unknown, findOptions?: { lockMode?: unknown }) => {
      steps.push(findOptions?.lockMode === undefined ? 'account' : 'account:locked');
      return account;
    },
    flush: async () => {
      flushed += 1;
    },
    // Issue #2211 — the one account lock of a move; the only administrator
    // of the loser is the account itself. The mode merge takes none.
    execute: async (sql: string, params: string[]) => {
      // Issue #3627 — the stored history values are marked as from before the move.
      if (sql.includes('customer_account_value_changes')) {
        marked += 1;
        return [];
      }
      locked += 1;
      return [{ id: ACCOUNT, organization_id: params[1] ?? account.organizationId, organization_role_id: params[2] ?? account.organizationRoleId, deleted_at: null, blocked_at: null }];
    },
    refresh: async (row: unknown) => row,
  };
  const roles: Record<string, Record<string, 'administrator' | 'member'>> = {
    [LOSER]: { [LOSER_ADMIN]: 'administrator' },
    [SURVIVOR]: { [SURVIVOR_ADMIN]: 'administrator', [SURVIVOR_MEMBER]: 'member' },
    [ELSEWHERE]: { [ELSEWHERE_MEMBER]: 'member' },
  };
  const deps: ChangeOrganizationCommandDeps = {
    // Issue #1966 — `organizations`' facts, on the Command's own em; each
    // Organization read is recorded with its lock.
    organizationFacts: () => ({
      findRole: async (organizationId, roleId) => {
        const kind = roles[organizationId]?.[roleId];
        return kind ? ({ id: roleId, kind, name: kind } as never) : null;
      },
      predefinedRoleId: async (organizationId, kind) =>
        Object.entries(roles[organizationId] ?? {}).find(([, k]) => k === kind)?.[0] ?? 'missing',
      organization: async (id: string, lock) => {
        organizationReads.push([id, lock]);
        steps.push(`organization:${id}:${lock}`);
        return organization(id);
      },
      isPersonalLocked: async () => {
        throw new Error('test: the move reads the source through organization(), not the depletion guard’s read');
      },
      isOwnPersonalOrganization: async () => false,
    }),
    // Issue #1407 — company Organizations only here, so the rule never refuses.
    personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }),
    recordMerge: () => ({
      getWithin: async () =>
        ({
          id: MERGE,
          hostType: 'organization',
          survivorId: SURVIVOR,
          loserId: LOSER,
          state: options.mergeState ?? 'running',
        }) as RecordMergeRecord,
    }),
    personalOrganizations: () => ({
      provisionFor: async () => {
        throw new Error('a merge provisions nothing');
      },
    }),
    toRecord: async (row) => ({ id: row.id, organizationId: row.organizationId }) as unknown as CustomerAccountRecord,
  };
  const ctx = { em, actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null } } as unknown as CommandContext;
  return { account, deps, ctx, flushed: () => flushed, locked: () => locked, marked: () => marked, organizationReads, steps };
}

const mergeInput = (overrides: Partial<MembershipChangeInput> = {}): MembershipChangeInput => ({
  customerAccountId: ACCOUNT,
  organizationId: SURVIVOR,
  organizationRoleId: SURVIVOR_ADMIN,
  source: 'record_merge',
  merge: { mergeId: MERGE, fromOrganizationId: LOSER },
  ...overrides,
});

const inMerge = <T>(run: () => Promise<T>) => withSystemScope(recordMergeScopeReason(MERGE), run);

describe('customer_account.organization.change — the mode merge', () => {
  it('is the hookable action the manifest declares', () => {
    const w = world();
    expectHookableCommand(makeChangeOrganizationCommand(w.deps, mergeInput()), CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.changeOrganization);
    expect(manifest.hookableActions).toContainEqual(
      expect.objectContaining({ action: 'customer_account.organization.change', objectType: 'customer_account' }),
    );
  });

  it('moves the loser’s last administrator inside its merge, with the mapped role, and says merge', async () => {
    const w = world();
    const command = makeChangeOrganizationCommand(w.deps, mergeInput());
    const outcome = await inMerge(() => command.run(w.ctx));
    expect(w.account).toMatchObject({ organizationId: SURVIVOR, organizationRoleId: SURVIVOR_ADMIN });
    expect(w.locked()).toBe(0);
    // Issue #3627 — a merge changes the account's Organization as well.
    expect(w.marked()).toBe(1);
    // Issue #1966 — a merge reads the archived loser unlocked. Issue #2234 —
    // it holds the survivor, whose role it writes, `for share` before it locks
    // the account: it runs as its own Command, outside its merge's transaction.
    expect(w.steps).toEqual([
      `organization:${SURVIVOR}:for_share`,
      'account:locked',
      `organization:${SURVIVOR}:none`,
      `organization:${LOSER}:none`,
    ]);
    expect(outcome.after).toMatchObject({ mode: 'merge', source: 'record_merge', mergeId: MERGE });
    expect(JSON.stringify(outcome.after)).not.toContain(SURVIVOR);
    const event = command.event?.(outcome.result);
    expect(event?.eventName).toBe('customer_account.organization_changed.v1');
    expect(event?.payload).toMatchObject({ mode: 'merge', mergeId: MERGE, fromOrganizationId: LOSER, toOrganizationId: SURVIVOR });
    expect(command.hookData?.(outcome.result)).toMatchObject({ mode: 'merge', mergeId: MERGE });
  });

  it('refuses the last administrator of a company in the mode move', async () => {
    const w = world();
    const { merge: _merge, ...move } = mergeInput({ source: 'operator' });
    await expect(inMerge(() => makeChangeOrganizationCommand(w.deps, move).run(w.ctx))).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORG_OWNER_DEPLETION',
    });
    expect(w.flushed()).toBe(0);
    // Issue #1966 — a move holds its source for share before it locks the
    // holders; #2234 — and its target, whose role it writes.
    expect(w.organizationReads).toEqual([
      [SURVIVOR, 'none'],
      [LOSER, 'for_share'],
      [SURVIVOR, 'for_share'],
    ]);
  });

  it('refuses the mode merge outside its merge’s scope', async () => {
    const w = world();
    await expect(withSystemScope('integration', () => makeChangeOrganizationCommand(w.deps, mergeInput()).run(w.ctx))).rejects.toMatchObject({
      statusCode: 409,
      code: 'RECORD_MERGE_IN_PROGRESS',
    });
    expect(w.flushed()).toBe(0);
  });

  it('refuses the mode merge for a merge that is not running, or not between these two', async () => {
    const stopped = world({ mergeState: 'needs_attention' });
    await expect(inMerge(() => makeChangeOrganizationCommand(stopped.deps, mergeInput()).run(stopped.ctx))).rejects.toMatchObject({
      code: 'RECORD_MERGE_IN_PROGRESS',
    });
    const other = world();
    await expect(
      inMerge(() =>
        makeChangeOrganizationCommand(other.deps, mergeInput({ merge: { mergeId: MERGE, fromOrganizationId: SURVIVOR } })).run(other.ctx),
      ),
    ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
  });

  it('refuses a role that is not the survivor’s', async () => {
    const w = world();
    await expect(inMerge(() => makeChangeOrganizationCommand(w.deps, mergeInput({ organizationRoleId: LOSER_ADMIN })).run(w.ctx))).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
    expect(w.flushed()).toBe(0);
  });

  /**
   * Issue #2239 — an account already in the survivor is done: its place there
   * is settled and its role is someone else's decision (the merge's own earlier
   * write, or a write the unfrozen survivor allowed since the batch was read).
   * Decided on the locked row, it writes, audits and emits nothing — whatever
   * its role, so the stale mapped role never demotes the survivor's last
   * Administrator.
   */
  describe('an account already in the survivor (issue #2239)', () => {
    const cases: Array<[string, { organizationId: string; organizationRoleId: string; deletedAt?: Date | null }]> = [
      ['with another role than the mapped one', { organizationId: SURVIVOR, organizationRoleId: SURVIVOR_ADMIN }],
      ['with the mapped role', { organizationId: SURVIVOR, organizationRoleId: SURVIVOR_MEMBER }],
      ['removed', { organizationId: SURVIVOR, organizationRoleId: SURVIVOR_ADMIN, deletedAt: new Date('2026-12-01T00:00:00Z') }],
    ];

    it.each(cases)('is a no-op %s: no write, no audit, no event', async (_name, where) => {
      const w = world({ account: where });
      const command = makeChangeOrganizationCommand(w.deps, mergeInput({ organizationRoleId: SURVIVOR_MEMBER }));
      const outcome = await inMerge(() => command.run(w.ctx));
      expect(w.account).toMatchObject({ organizationId: SURVIVOR, organizationRoleId: where.organizationRoleId });
      expect(w.flushed()).toBe(0);
      expect(w.locked()).toBe(0);
      expect(outcome).toMatchObject({ skipAudit: true });
      expect(outcome.result).toMatchObject({
        changed: false,
        mode: 'merge',
        fromOrganizationId: SURVIVOR,
        toOrganizationId: SURVIVOR,
        organizationRoleId: where.organizationRoleId,
      });
      expect(command.event?.(outcome.result)).toBeUndefined();
      // Decided on the locked row, after the survivor's `for share` (#2234).
      expect(w.steps.slice(0, 2)).toEqual([`organization:${SURVIVOR}:for_share`, 'account:locked']);
    });

    it('is still refused outside its merge’s scope', async () => {
      const w = world({ account: { organizationId: SURVIVOR, organizationRoleId: SURVIVOR_ADMIN } });
      await expect(
        withSystemScope('integration', () => makeChangeOrganizationCommand(w.deps, mergeInput({ organizationRoleId: SURVIVOR_MEMBER })).run(w.ctx)),
      ).rejects.toMatchObject({ statusCode: 409, code: 'RECORD_MERGE_IN_PROGRESS' });
      expect(w.account.organizationRoleId).toBe(SURVIVOR_ADMIN);
    });
  });

  it('moves an account still in the loser, without the last-administrator refusal', async () => {
    const w = world({ account: { organizationId: LOSER, organizationRoleId: LOSER_ADMIN } });
    const outcome = await inMerge(() => makeChangeOrganizationCommand(w.deps, mergeInput({ organizationRoleId: SURVIVOR_MEMBER })).run(w.ctx));
    expect(outcome.result).toMatchObject({ changed: true, fromOrganizationId: LOSER, toOrganizationId: SURVIVOR });
    expect(w.account).toMatchObject({ organizationId: SURVIVOR, organizationRoleId: SURVIVOR_MEMBER });
    expect(w.flushed()).toBe(1);
  });

  it('refuses an account in neither the loser nor the survivor', async () => {
    const w = world({ account: { organizationId: ELSEWHERE, organizationRoleId: ELSEWHERE_MEMBER } });
    await expect(inMerge(() => makeChangeOrganizationCommand(w.deps, mergeInput()).run(w.ctx))).rejects.toMatchObject({
      statusCode: 409,
      code: 'RECORD_MERGE_IN_PROGRESS',
    });
    expect(w.flushed()).toBe(0);
    expect(w.account).toMatchObject({ organizationId: ELSEWHERE, organizationRoleId: ELSEWHERE_MEMBER });
  });
});
