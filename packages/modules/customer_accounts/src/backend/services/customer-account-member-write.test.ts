import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerAccountMemberWriteService } from './customer-account-ports.js';

/**
 * Issue #2146 — `CustomerAccountMemberWritePort.attachToOrganization` writes the
 * account row directly, with no Command in front of it, so the single-owner
 * rule of a personal Organization (#1407) has to be asked here: an overlay or
 * an integration calling the port must not bind an account into someone else's
 * personal Organization. The rule is `organizations`'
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

function world(options: { refuse?: boolean } = {}) {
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
  let transactions = 0;
  const tx = {
    findOne: async () => account,
    flush: async () => {
      flushed += 1;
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
  const personalMembership: Pick<PersonalOrganizationProvisionApi, 'assertMembershipAllowedWithin'> = {
    assertMembershipAllowedWithin: async (onEm, organizationId, customerAccountId) => {
      within.push(onEm);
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
  const audit = {
    recordWithin: (_em: unknown, input: { action: string }) => {
      audited.push(input.action);
      return input as never;
    },
    record: async (input: { action: string }) => {
      audited.push(input.action);
      return input as never;
    },
  };
  const service = new CustomerAccountMemberWriteService(
    () => em as never,
    async () => new Set<string>(),
    personalMembership,
    audit as never,
  );
  return { account, service, asked, audited, within, tx, flushed: () => flushed, transactions: () => transactions };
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
  });

  it('asks on the transaction the write runs in, not on a connection of its own', async () => {
    const w = world();
    await run(() => w.service.attachToOrganization(ACCOUNT, TARGET, TARGET_ROLE));
    expect(w.transactions()).toBe(1);
    expect(w.within).toEqual([w.tx]);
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
