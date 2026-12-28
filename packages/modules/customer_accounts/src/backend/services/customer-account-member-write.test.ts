import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerAccountMemberWriteService } from './customer-account-ports.js';

/**
 * Issue #2146 — `CustomerAccountMemberWritePort.attachToOrganization` binds an
 * account into an Organization, so the single-owner rule of a personal
 * Organization (#1407) has to be asked on every call: an overlay or an
 * integration calling the port must not bind an account into someone else's
 * personal Organization. Since issue #2474 the write is the
 * `customer_account.attach_organization` Command, and the Command Bus writes
 * its one audit entry on the write's transaction. The rule is `organizations`'
 * (`PersonalOrganizationProvisionApi.assertMembershipAllowedWithin`); this module
 * only asks — on the transaction the write runs in, so the check and the write
 * see the same rows and the rule's lock is held until the write commits.
 * Over an in-memory account; the rule itself is
 * `backend/test/integration/personal_organizations/personal-organization-service.test.ts`.
 */

const ACCOUNT = '00000000-0000-4000-8000-000000214601';
const FROM = '00000000-0000-4000-8000-000000214602';
const FROM_ROLE = '00000000-0000-4000-8000-000000214603';
const TARGET = '00000000-0000-4000-8000-000000214604';
const TARGET_ROLE = '00000000-0000-4000-8000-000000214605';

function world(options: { refuse?: boolean; roleGone?: boolean } = {}) {
  const account = Object.assign(new CustomerAccount(), {
    id: ACCOUNT,
    organizationId: FROM,
    organizationRoleId: FROM_ROLE,
    email: 'ada@example.test',
    firstName: 'Ada',
    lastName: 'Lovelace',
    deletedAt: null,
  });
  let flushed = 0;
  const audited: string[] = [];
  const asked: Array<[string, string]> = [];
  const within: unknown[] = [];
  /** Issue #2234 — the rule, the target's share lock and the role read, in order. */
  const steps: string[] = [];
  let transactions = 0;
  const marked: unknown[] = [];
  const tx = {
    // Issue #3627 — a move marks the stored history values as from before it.
    execute: async (sql: string, params: unknown[]) => {
      expect(sql).toMatch(/^update "customer_account_value_changes" set "before_move" = true/);
      marked.push(...params);
      return [];
    },
    findOne: async () => account,
    flush: async () => {
      flushed += 1;
      steps.push('write');
    },
  };
  const em = {
    findOne: async () => {
      throw new Error('test: the write reads on its transaction only');
    },
    flush: async () => {
      throw new Error('test: the write flushes on its transaction only');
    },
    transactional: async <T>(fn: (inner: typeof tx) => Promise<T>): Promise<T> => {
      transactions += 1;
      return fn(tx);
    },
  };
  const personalMembership: Pick<
    PersonalOrganizationProvisionApi,
    'assertMembershipAllowedWithin' | 'organizationWithin' | 'findRoleWithin'
  > = {
    organizationWithin: async (onEm, organizationId, lock) => {
      within.push(onEm);
      steps.push(`organization:${organizationId}:${lock}`);
      return { id: organizationId, isPersonal: false, deletedAt: null, mergedIntoOrganizationId: null };
    },
    findRoleWithin: async (onEm, _organizationId, roleId) => {
      within.push(onEm);
      steps.push(`role:${roleId}`);
      return options.roleGone ? null : { id: roleId, kind: 'member', name: null };
    },
    assertMembershipAllowedWithin: async (onEm, organizationId, customerAccountId) => {
      within.push(onEm);
      steps.push('assert-membership');
      asked.push([organizationId, customerAccountId]);
      if (options.refuse) {
        throw new HttpError(422, ERROR_CODES.ORGANIZATION_PERSONAL, 'refused', {
          code: 'assign_member',
          organizationId,
          organizationName: 'Grace Hopper',
        });
      }
    },
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (onEm: unknown, input: RecordAuditInput) => {
      if (onEm !== tx) throw new Error('test: the entry is written on the write\'s transaction');
      audited.push(input.action);
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('test: no entry is written outside the transaction');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const commandBus = new CommandBus({ em: { fork: () => em } } as never, audit as never, events as never);
  const service = new CustomerAccountMemberWriteService(
    commandBus as never,
    async () => new Set<string>(),
    personalMembership,
  );
  return { account, service, asked, audited, entries, within, steps, tx, marked, flushed: () => flushed, transactions: () => transactions };
}

const run = <T>(fn: () => Promise<T>) => withSystemScope('test: attachToOrganization', fn);

describe('CustomerAccountMemberWritePort.attachToOrganization — a personal Organization takes no other customer (#2146)', () => {
  it('refuses when organizations refuses the membership, before anything is written or audited', async () => {
    const w = world({ refuse: true });
    await expect(run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE))).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ORGANIZATION_PERSONAL,
      details: { code: 'assign_member', organizationId: TARGET },
    });
    expect(w.asked).toEqual([[TARGET, ACCOUNT]]);
    expect(w.flushed()).toBe(0);
    expect(w.audited).toEqual([]);
    expect(w.account).toMatchObject({ organizationId: FROM, organizationRoleId: FROM_ROLE });
  });

  it('binds the account when organizations allows it — the owner into its own', async () => {
    const w = world();
    const record = await run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE));
    expect(w.asked).toEqual([[TARGET, ACCOUNT]]);
    expect(w.flushed()).toBe(1);
    expect(w.audited).toEqual(['customer_account.attach_organization']);
    expect(record).toMatchObject({ organizationId: TARGET, organizationRoleId: TARGET_ROLE });
    expect(w.marked).toEqual([ACCOUNT]);
  });

  it('asks on the transaction the write runs in, not on a connection of its own', async () => {
    const w = world();
    await run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE));
    expect(w.transactions()).toBe(1);
    expect(w.within).toEqual([w.tx, w.tx, w.tx]);
  });

  it('does not ask for an account already in the target, and answers 404 for an unknown account first', async () => {
    const w = world();
    await run(() => w.service.attachToOrganization(ACCOUNT, FROM, FROM_ROLE));
    expect(w.asked).toEqual([]);
    await expect(run(() => w.service.attachToOrganization('not-a-uuid', TARGET, TARGET_ROLE))).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(w.asked).toEqual([]);
  });
});

/**
 * Issue #2234 — the attach changes an existing account's role, so it takes
 * Phase 1 of the lock order on `lockSubjectAndAdministrators`
 * (`customer-account-role-rules.ts`): the target `for share` after the rule and
 * before the write locks the account, then the role read again.
 */
describe('CustomerAccountMemberWritePort.attachToOrganization — the lock order (#2234)', () => {
  it('holds the target for share after the rule, reads the role again, then writes', async () => {
    const w = world();
    await run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE));
    expect(w.steps).toEqual(['assert-membership', `organization:${TARGET}:for_share`, `role:${TARGET_ROLE}`, 'write']);
  });

  it('holds its Organization for share for a role change in place, where no rule is asked', async () => {
    const w = world();
    await run(() => w.service.attachToOrganization(ACCOUNT, FROM, TARGET_ROLE));
    expect(w.steps).toEqual([`organization:${FROM}:for_share`, `role:${TARGET_ROLE}`, 'write']);
    // No move, so the stored history values stay as they are.
    expect(w.marked).toEqual([]);
  });

  it('refuses 404 when a role deletion committed while it waited, writing and auditing nothing', async () => {
    const w = world({ roleGone: true });
    await expect(run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE))).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
      message: 'Organization role not found.',
    });
    expect(w.flushed()).toBe(0);
    expect(w.audited).toEqual([]);
    expect(w.account).toMatchObject({ organizationId: FROM, organizationRoleId: FROM_ROLE });
  });
});

/**
 * Issue #2474 — the attach is the `customer_account.attach_organization`
 * Command: one entry, written by the Command Bus on the write's transaction,
 * naming the actor of the ambient scope and the move by name — the role by id
 * on each side and the names of what changed, never an Organization id.
 */
describe('CustomerAccountMemberWritePort.attachToOrganization — the customer_account.attach_organization Command (#2474)', () => {
  const ADMIN = '00000000-0000-4000-8000-000000247404';

  it('writes one entry on the transaction, naming the operator and the move by name', async () => {
    const w = world();
    await withSystemScopeActingFor(ADMIN, 'test: an operator attaches an account', () =>
      w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE),
    );
    expect(w.entries).toHaveLength(1);
    expect(w.entries[0]).toMatchObject({
      action: 'customer_account.attach_organization',
      objectType: 'customer_account',
      objectId: ACCOUNT,
      actorAdminUserId: ADMIN,
      impersonatedCustomerAccountId: null,
      actorCustomerAccountId: null,
      stateBefore: { organizationRoleId: FROM_ROLE },
      stateAfter: { organizationRoleId: TARGET_ROLE, changedFields: ['organizationId', 'organizationRoleId'] },
    });
    expect(JSON.stringify(w.entries)).not.toContain(FROM);
    expect(JSON.stringify(w.entries)).not.toContain(TARGET);
  });

  it('a worker\'s attach records the system actor, with no operator', async () => {
    const w = world();
    await run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE));
    expect(w.entries).toHaveLength(1);
    expect(w.entries[0]).toMatchObject({ actorAdminUserId: null, actorCustomerAccountId: null, impersonatedCustomerAccountId: null });
  });
});
