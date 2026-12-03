import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MembershipPort } from '@endora-commerce/contracts';
import { enterSystemScope, hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { moveAccountToOrganization, predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * Issue #2147 and the review of PR #2186 — `customer_account.organization.change`
 * in the mode `move`, with no role named, defaults to a personal
 * Organization's *Administrator* **only** for the account that Organization
 * records as its owner (`personalAccountId`). Anyone else standing in it — a
 * member another customer's personal Organization took before #1407, or any
 * member of a legacy one with no recorded owner — keeps the *Member* default.
 *
 * The same-Organization re-assign is the case that matters: `organizations`'
 * membership rule (step 6) is not asked when the account does not move, so
 * the default role is the only thing between such a member and the
 * Administrator role, which `organizations:manage-roles` otherwise gates.
 */
describe('membershipPort — the Administrator default of a personal Organization is its owner’s', () => {
  let h: BackendServerHandle;
  let membership: MembershipPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: personal owner role', fn);
  const reread = (id: string) => h.em().fork().findOneOrFail(CustomerAccount, { id });
  const roleOf = (organizationId: string, kind: 'administrator' | 'member') =>
    predefinedRoleIdOf(h.em().fork(), organizationId, kind);

  async function personalOrganization(personalAccountId: string | null): Promise<Organization> {
    const em = h.em().fork();
    const org = em.create(Organization, {
      name: `Personal ${stamp} ${seq++}`,
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      personalAccountId,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(org).flush();
    return org;
  }

  async function account(
    organizationId: string,
    kind: 'administrator' | 'member',
    id: string = randomUUID(),
  ): Promise<CustomerAccount> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      id,
      organizationId,
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
      email: `personal-owner-role-${stamp}-${seq++}@example.test`,
      passwordHash: await hashPassword('a-very-strong-password-2147'),
      firstName: 'Ada',
      lastName: 'Owner',
    });
    await em.persist(row).flush();
    return row;
  }

  /** An owner standing in the personal Organization that records them, as its Administrator. */
  async function ownerWithPersonal() {
    const ownerId = randomUUID();
    const personal = await personalOrganization(ownerId);
    const owner = await account(personal.id, 'administrator', ownerId);
    return { owner, personal };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    membership = h.container.resolve<MembershipPort>('membershipPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('keeps a non-owner already in someone else’s personal Organization its Member on a re-assign naming no role', async () => {
    const { personal } = await ownerWithPersonal();
    // Before #1407 nothing refused this: another customer, in the owner's
    // personal Organization as its Member. #1407 shipped no data repair.
    const company = await seedAdHocOrganization(h.em().fork(), `Former company ${stamp} ${seq++}`);
    const stranger = await account(company.id, 'member');
    await moveAccountToOrganization(h.em().fork(), stranger.id, personal.id, 'member');
    const member = await roleOf(personal.id, 'member');
    const administrator = await roleOf(personal.id, 'administrator');

    const result = await asWorker(() =>
      membership.changeOrganization({ customerAccountId: stranger.id, organizationId: personal.id, source: 'integration' }),
    );

    expect(result).toMatchObject({ changed: false, organizationRoleId: member });
    const after = await reread(stranger.id);
    expect(after).toMatchObject({ organizationId: personal.id, organizationRoleId: member });
    expect(after.organizationRoleId).not.toBe(administrator);
  });

  it('keeps a member of a legacy personal Organization with no recorded owner its Member on a re-assign naming no role', async () => {
    const legacy = await personalOrganization(null);
    const sole = await account(legacy.id, 'member');
    const member = await roleOf(legacy.id, 'member');

    const result = await asWorker(() =>
      membership.changeOrganization({ customerAccountId: sole.id, organizationId: legacy.id, source: 'integration' }),
    );

    expect(result).toMatchObject({ changed: false, organizationRoleId: member });
    expect(await reread(sole.id)).toMatchObject({ organizationId: legacy.id, organizationRoleId: member });
  });

  it('gives the recorded owner returning from a company the Administrator of their own personal Organization', async () => {
    const { owner, personal } = await ownerWithPersonal();
    const company = await seedAdHocOrganization(h.em().fork(), `Owner company ${stamp} ${seq++}`);
    await account(company.id, 'administrator');
    await moveAccountToOrganization(h.em().fork(), owner.id, company.id, 'member');

    const result = await asWorker(() =>
      membership.changeOrganization({ customerAccountId: owner.id, organizationId: personal.id, source: 'integration' }),
    );

    const administrator = await roleOf(personal.id, 'administrator');
    expect(result).toMatchObject({ changed: true, organizationRoleId: administrator });
    expect(await reread(owner.id)).toMatchObject({ organizationId: personal.id, organizationRoleId: administrator });
  });
});
