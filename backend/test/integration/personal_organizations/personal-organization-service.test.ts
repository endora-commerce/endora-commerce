import { randomUUID } from 'node:crypto';
import { Organization } from '../../helpers/package-entities.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { PersonalOrganizationService } from '../../../../packages/modules/organizations/src/backend/services/personal-organization-service.js';
// `specs/193-admin-form-extensions/` D-300.34 — the provisioning's body on a test's `em`; module-local, never exported.
import { provisionOnEm } from '../../../../packages/modules/organizations/src/backend/services/personal-organization-provision.testing.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { EventBus } from '@endora-commerce/platform/events';
import { transactionBoundCommandBus } from '../../helpers/sales-channels-service.js';
import { AuditLogService } from '@endora-commerce/platform/composition';

/**
 * Feature 051 (T005) — PersonalOrganizationService: idempotent provisioning,
 * individual defaults, and the single-member guard.
 *
 * **The fixtures changed shape with D-178** and the change is that ruling in
 * miniature. Every case here used to create a `CustomerAccount` with
 * `organizationId: null` and then ask the service to fill it in — which is
 * exactly the two-unit-of-work order that left durable tenant-less rows behind
 * whenever the second half failed. The column is `NOT NULL` now, so an account
 * cannot be written before its organisation exists, and the fixtures provision
 * first.
 */
describe('PersonalOrganizationService', () => {
  let db: TestDb;
  let em: EntityManager;
  let svc: PersonalOrganizationService;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    // `specs/193-admin-form-extensions/` D-300.31 — the repair and the detach run `organization.personal.provision` on the bus.
    const audit = new AuditLogService(() => em);
    svc = new PersonalOrganizationService(
      () => em,
      customerAccountPortsFor(() => em),
      audit,
      undefined,
      transactionBoundCommandBus(() => em, audit, new EventBus()),
    );
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  /**
   * An account already standing in its own personal organisation — the shape
   * `createStandalone` writes, in one transaction, since D-178.
   */
  const makePersonalAccount = async (
    over: { email?: string; firstName?: string; lastName?: string } = {},
  ): Promise<CustomerAccount> => {
    const id = randomUUID();
    const email = over.email ?? `p-${Math.random().toString(36).slice(2)}@ex.test`;
    const firstName = over.firstName ?? 'Jan';
    const lastName = over.lastName ?? 'Kowalski';
    const org = await provisionOnEm(svc, em, {
      customerAccountId: id,
      email,
      firstName,
      lastName,
    });
    const account = em.create(CustomerAccount, {
      id,
      organizationId: org.id,
      email,
      passwordHash: 'x'.repeat(60),
      firstName,
      lastName,
    });
    await em.persist(account).flush();
    return account;
  };

  it('provisions a personal org with individual defaults', async () => {
    const account = await makePersonalAccount();
    const org = await em.findOneOrFail(Organization, { id: account.organizationId });

    expect(org.isPersonal).toBe(true);
    expect(org.status).toBe('active');
    expect(org.name).toBe('Jan Kowalski');
    // A private person is charged VAT like any other buyer.
    expect(org.vatStatus).toBe('vat_payer');
    // No tax ID since `specs/177-tax-id-scope/`; the account link replaces it.
    expect(org.taxId ?? null).toBeNull();
    expect(org.personalAccountId).toBe(account.id);
  });

  it('provisionFor is idempotent by account id — never a second org', async () => {
    const id = randomUUID();
    const input = { customerAccountId: id, email: 'twice@ex.test', firstName: 'A', lastName: 'B' };
    const first = await provisionOnEm(svc, em, input);
    const second = await provisionOnEm(svc, em, input);

    expect(second.id).toBe(first.id);
    expect(await em.count(Organization, { personalAccountId: id })).toBe(1);
  });

  it('ensureForCustomerAccountId returns the org the account already stands in', async () => {
    const account = await makePersonalAccount();
    const first = await svc.ensureForCustomerAccountId(account.id);
    const second = await svc.ensureForCustomerAccountId(account.id);

    expect(first.id).toBe(account.organizationId);
    expect(second.id).toBe(first.id);
  });

  it('names the org from the email local-part when no first/last name', async () => {
    const account = await makePersonalAccount({
      firstName: '',
      lastName: '',
      email: 'solo@ex.test',
    });
    const org = await em.findOneOrFail(Organization, { id: account.organizationId });
    expect(org.name).toBe('solo');
  });

  it('provisionPersonalOrganizationFor answers the account own org, not its company (D-178)', async () => {
    const company = await seedAdHocOrganization(em, 'ACME');
    const account = em.create(CustomerAccount, {
      organizationId: company.id,
      email: `member-${Date.now()}@ex.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Anna',
      lastName: 'Nowak',
    });
    await em.persist(account).flush();

    const personal = await svc.provisionPersonalOrganizationFor(account.id);

    expect(personal.id).not.toBe(company.id);
    expect(personal.isPersonal).toBe(true);
    expect(personal.name).toBe('Anna Nowak');
    // It writes no membership: binding the account is the caller's write.
    await em.refresh(account);
    expect(account.organizationId).toBe(company.id);
  });

  /**
   * Issue #1407 — a personal organization belongs to the person it was made
   * for (owner decision): any other customer is refused `422
   * ORGANIZATION_PERSONAL` (token `assign_member`), even once that person is
   * gone. It was `409 VERSION_CONFLICT`, a stale-write code, and nothing
   * called it.
   */
  const refusalOf = (org: Organization) => ({
    statusCode: 422,
    code: 'ORGANIZATION_PERSONAL',
    details: { code: 'assign_member', organizationId: org.id, organizationName: org.name },
  });

  it('refuses another customer moving into a personal org (#1407)', async () => {
    const owner = await makePersonalAccount();
    const stranger = await makePersonalAccount();
    const org = await em.findOneOrFail(Organization, { id: owner.organizationId });
    await expect(svc.assertMembershipAllowed(org.id, stranger.id, em)).rejects.toMatchObject(refusalOf(org));
  });

  it('allows the owner into their own personal org (#1407)', async () => {
    // The owner is matched by `personalAccountId`, so their own active
    // membership is never counted against them.
    const owner = await makePersonalAccount();
    await expect(svc.assertMembershipAllowed(owner.organizationId, owner.id, em)).resolves.toBeUndefined();
  });

  it('refuses another customer even after the owner is deleted (#1407)', async () => {
    const owner = await makePersonalAccount();
    const stranger = await makePersonalAccount();
    owner.deletedAt = new Date();
    await em.flush();
    const org = await em.findOneOrFail(Organization, { id: owner.organizationId });
    await expect(svc.assertMembershipAllowed(org.id, stranger.id, em)).rejects.toMatchObject(refusalOf(org));
  });

  describe('a legacy personal org with no recorded owner (#1407)', () => {
    const legacyOrg = async (): Promise<Organization> => {
      const org = em.create(Organization, {
        name: 'Legacy Person',
        status: 'active',
        vatStatus: 'vat_exempt',
        isPersonal: true,
        personalAccountId: null,
        registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
      });
      await em.persist(org).flush();
      return org;
    };
    const memberOf = async (org: Organization): Promise<CustomerAccount> => {
      const account = em.create(CustomerAccount, {
        organizationId: org.id,
        email: `legacy-${randomUUID().slice(0, 8)}@ex.test`,
        passwordHash: 'x'.repeat(60),
        firstName: 'Legacy',
        lastName: 'Person',
      });
      await em.persist(account).flush();
      return account;
    };

    it('refuses a stranger while another customer is an active member', async () => {
      const org = await legacyOrg();
      await memberOf(org);
      const stranger = await makePersonalAccount();
      await expect(svc.assertMembershipAllowed(org.id, stranger.id, em)).rejects.toMatchObject(refusalOf(org));
    });

    it('allows the account that is its only active member', async () => {
      const org = await legacyOrg();
      const member = await memberOf(org);
      await expect(svc.assertMembershipAllowed(org.id, member.id, em)).resolves.toBeUndefined();
    });

    /**
     * Review of PR #2186 — being let in is not being the owner: with no
     * recorded owner, nobody is, so nobody gets the owner's Administrator
     * default.
     */
    it('is nobody’s own, not even its only active member’s', async () => {
      const org = await legacyOrg();
      const member = await memberOf(org);
      await expect(svc.isOwnPersonalOrganization(org.id, member.id, em)).resolves.toBe(false);
    });
  });

  /**
   * Review of PR #2186 — `isOwnPersonalOrganization` answers whether the
   * account is the one the personal organisation records (`personalAccountId`),
   * which is what `customer_account.organization.change` grants the
   * Administrator default to.
   */
  describe('isOwnPersonalOrganization', () => {
    it('is true for the recorded owner', async () => {
      const owner = await makePersonalAccount();
      await expect(svc.isOwnPersonalOrganization(owner.organizationId, owner.id, em)).resolves.toBe(true);
    });

    it('is false for another customer, member or not', async () => {
      const owner = await makePersonalAccount();
      const stranger = await makePersonalAccount();
      await expect(svc.isOwnPersonalOrganization(owner.organizationId, stranger.id, em)).resolves.toBe(false);
    });

    it('is false for a company and for an id that is not a uuid', async () => {
      const company = await seedAdHocOrganization(em, 'Ownership company');
      const stranger = await makePersonalAccount();
      await expect(svc.isOwnPersonalOrganization(company.id, stranger.id, em)).resolves.toBe(false);
      await expect(svc.isOwnPersonalOrganization('not-a-uuid', stranger.id, em)).resolves.toBe(false);
    });
  });

  it('allows membership on a company org', async () => {
    const company = em.create(Organization, {
      name: 'ACME',
      taxId: `C${Date.now()}`,
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: false,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(company).flush();
    const stranger = await makePersonalAccount();
    await expect(svc.assertMembershipAllowed(company.id, stranger.id, em)).resolves.toBeUndefined();
  });
});
