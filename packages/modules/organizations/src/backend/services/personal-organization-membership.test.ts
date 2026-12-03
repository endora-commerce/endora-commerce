import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { CustomerAccountMemberWritePort, CustomerAccountReadPort } from '@endora-commerce/contracts';
import { PersonalOrganizationService } from './personal-organization-service.js';
import { personalOrganizationProvisionApi } from './personal-organization-provision-api.js';

/**
 * Issue #2146 — the single-owner rule of a personal Organization (#1407), as
 * the co-transactional seam `PersonalOrganizationProvisionApi
 * .assertMembershipAllowedWithin` asks it: on the **caller's** `EntityManager`,
 * so an Organization written earlier in the caller's transaction is seen, and,
 * for a legacy personal Organization with no recorded owner, under a row lock on
 * that Organization, so two writes into it at once cannot both find it empty.
 * An owned Organization needs no lock: its owner never changes (#1407).
 */

const ORG = '00000000-0000-4000-8000-000000214611';
const OWNER = '00000000-0000-4000-8000-000000214612';
const STRANGER = '00000000-0000-4000-8000-000000214613';

function world(org: { isPersonal: boolean; personalAccountId: string | null }, options: { inTransaction?: boolean; members?: string[] } = {}) {
  const steps: string[] = [];
  const em = {
    findOne: vi.fn(async () => {
      steps.push('findOne');
      return { id: ORG, name: 'Ada Lovelace', ...org };
    }),
    isInTransaction: () => options.inTransaction ?? true,
    execute: vi.fn(async (sql: string) => {
      steps.push(sql.toLowerCase().includes('for update') ? 'lock' : 'execute');
      return [];
    }),
  };
  const read = {
    listByOrganization: vi.fn(async () => {
      steps.push('members');
      return (options.members ?? []).map((id) => ({ id }));
    }),
  } as unknown as CustomerAccountReadPort;
  const service = new PersonalOrganizationService(
    () => {
      throw new Error('test: the seam reads on the caller’s em only');
    },
    { read, write: {} as CustomerAccountMemberWritePort },
  );
  return { em, steps, service, seam: personalOrganizationProvisionApi(service) };
}

describe('PersonalOrganizationProvisionApi.assertMembershipAllowedWithin (#2146)', () => {
  it('forwards the caller’s em to the rule', async () => {
    const w = world({ isPersonal: true, personalAccountId: OWNER });
    const spy = vi.spyOn(w.service, 'assertMembershipAllowed');
    await w.seam.assertMembershipAllowedWithin(w.em as unknown as EntityManager, ORG, OWNER);
    expect(spy).toHaveBeenCalledWith(ORG, OWNER, w.em);
    expect(w.em.findOne).toHaveBeenCalledTimes(1);
  });

  it('refuses another customer in an owned personal Organization, with no lock', async () => {
    const w = world({ isPersonal: true, personalAccountId: OWNER });
    await expect(
      w.seam.assertMembershipAllowedWithin(w.em as unknown as EntityManager, ORG, STRANGER),
    ).rejects.toMatchObject({ statusCode: 422, code: 'ORGANIZATION_PERSONAL', details: { code: 'assign_member', organizationId: ORG } });
    expect(w.steps).toEqual(['findOne']);
  });

  it('locks a legacy ownerless personal Organization before it counts the members, inside a transaction', async () => {
    const w = world({ isPersonal: true, personalAccountId: null });
    await w.seam.assertMembershipAllowedWithin(w.em as unknown as EntityManager, ORG, STRANGER);
    expect(w.steps).toEqual(['findOne', 'lock', 'members']);
  });

  it('still refuses a legacy ownerless personal Organization with another active member', async () => {
    const w = world({ isPersonal: true, personalAccountId: null }, { members: [OWNER] });
    await expect(
      w.seam.assertMembershipAllowedWithin(w.em as unknown as EntityManager, ORG, STRANGER),
    ).rejects.toMatchObject({ statusCode: 422, code: 'ORGANIZATION_PERSONAL' });
  });

  it('takes no lock outside a transaction, where none could be held', async () => {
    const w = world({ isPersonal: true, personalAccountId: null }, { inTransaction: false });
    await w.seam.assertMembershipAllowedWithin(w.em as unknown as EntityManager, ORG, STRANGER);
    expect(w.steps).toEqual(['findOne', 'members']);
  });

  it('leaves a company Organization alone: no lock, no member count', async () => {
    const w = world({ isPersonal: false, personalAccountId: null });
    await w.seam.assertMembershipAllowedWithin(w.em as unknown as EntityManager, ORG, STRANGER);
    expect(w.steps).toEqual(['findOne']);
  });
});
