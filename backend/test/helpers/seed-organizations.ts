import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Organization } from './package-entities.js';
import { CustomerAccount } from './package-entities.js';
import { hashPassword } from '@endora-commerce/platform/kernel';
import {
  TEST_CUSTOMER_EMPTY_ID,
  TEST_CUSTOMER_ID,
  TEST_CUSTOMER_RFQ_ID,
  OTHER_TEST_CUSTOMER_ID,
  OTHER_TEST_ORGANIZATION_ID,
  TEST_ORGANIZATION_ID,
} from './test-actors.js';
import { bindOrganizationsToFixtureChannelsSql } from './sales-channel-access.js';
import { predefinedRoleIdOf } from './seed-organization-roles.js';
import { organizationTreePath } from './organization-tree.js';
import { uniqueNip } from './polish-tax-id.js';

/**
 * Seeds the Organization + CustomerAccount rows that back the stub-session
 * cookies. Every test that uses `requireCustomer` or `resolveCustomerContext`
 * now hits a real DB row — keeps the stub flow compatible with the production
 * auth contract.
 *
 * The test password `stub-password-change-me-1234` is argon2-hashed only once
 * per test file (each file runs in its own fork) so this is cheap.
 */

export const STUB_CUSTOMER_PASSWORD = 'stub-password-change-me-1234';

/**
 * The seeded organization's tax id. Exported because the VAT fake has to agree
 * with it: this row is seeded `vatStatus: 'vat_payer'`, so a validator that
 * answers `failed` for it contradicts the fixture it is validating.
 */
export const TEST_ORGANIZATION_TAX_ID = 'PL0000000099';

/**
 * The **second** organization, seeded on demand and only when a test needs one.
 *
 * `OTHER_TEST_ORGANIZATION_ID` is a constant in `test-actors.ts` and
 * `seedTestOrganizations` does not create a row for it: a fixture that needs
 * two tenants creates the second itself. That was invisible for as long as no
 * table with a real foreign key carried the id — `orders` does not declare one
 * — and it stopped being invisible the moment `invoice_ledger`'s delivery rows
 * gained `organization_id → organizations(id)`, which is where the caller below
 * met a `ForeignKeyConstraintViolationException` over an order whose tenant had
 * no row behind it.
 *
 * Idempotent, so two fixtures in one run may both ask for it, and here rather
 * than in a fixture so that the next caller finds it instead of writing a
 * third spelling of the same five fields (D-100).
 */
export async function seedOtherTestOrganization(em: EntityManager): Promise<void> {
  const existing = await em.findOne(Organization, { id: OTHER_TEST_ORGANIZATION_ID });
  if (existing) return;
  await em.persist(
    em.create(Organization, {
      id: OTHER_TEST_ORGANIZATION_ID,
      name: 'Other Test Organization',
      taxId: 'PL0000000098',
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: {
        street: 'ul. Testowa 98',
        city: 'Warszawa',
        postalCode: '00-901',
        country: 'PL',
      },
    }),
  ).flush();
  // Feature 154 — an Organization with no sales channel may not shop anywhere;
  // bind the stores the harness seeds.
  await bindOrganizationsToFixtureChannelsSql(em, [OTHER_TEST_ORGANIZATION_ID]);
}

/**
 * The buyer behind `stub-customer-session-other-org` (`OTHER_TEST_CUSTOMER_ID`),
 * as a real `customer_accounts` row of `organizationId` — the second test
 * Organization unless a fixture names its own.
 *
 * The stub map resolves that cookie whether or not a row stands behind it, and
 * for as long as nothing read the account the phantom was harmless. Feature
 * 146's negotiation lock reads the owner's account to find its *current*
 * organization, and refuses — deliberately, never defaulting to "allowed" —
 * when the account does not resolve; a fixture that raises a quote request as
 * this buyer therefore needs the row. Idempotent.
 */
export async function seedOtherTestCustomer(
  em: EntityManager,
  organizationId: string = OTHER_TEST_ORGANIZATION_ID,
): Promise<void> {
  if (organizationId === OTHER_TEST_ORGANIZATION_ID) await seedOtherTestOrganization(em);
  const existing = await em.findOne(CustomerAccount, { id: OTHER_TEST_CUSTOMER_ID }, { filters: false });
  if (existing) return;
  await em.persist(
    em.create(CustomerAccount, {
      id: OTHER_TEST_CUSTOMER_ID,
      organizationId,
      email: 'stub-customer-other-org@example.com',
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Stub',
      lastName: 'Other',
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, 'member'),
      emailVerifiedAt: new Date(),
    }),
  ).flush();
}

export async function seedTestOrganizations(em: EntityManager): Promise<void> {
  const passwordHash = await hashPassword(STUB_CUSTOMER_PASSWORD);

  const org = em.create(Organization, {
    id: TEST_ORGANIZATION_ID,
    name: 'Test Organization',
    taxId: TEST_ORGANIZATION_TAX_ID,
    status: 'active',
    vatStatus: 'vat_payer',
    registeredAddress: {
      street: 'ul. Testowa 99',
      city: 'Warszawa',
      postalCode: '00-900',
      country: 'PL',
    },
  });
  await em.persist(org).flush();
  // Feature 154 — an Organization with no sales channel may not shop anywhere;
  // bind the stores the harness seeds.
  await bindOrganizationsToFixtureChannelsSql(em, [TEST_ORGANIZATION_ID]);

  const admin = em.create(CustomerAccount, {
    id: TEST_CUSTOMER_ID,
    organizationId: TEST_ORGANIZATION_ID,
    email: 'stub-customer@example.com',
    passwordHash,
    firstName: 'Stub',
    lastName: 'Customer',
    organizationRoleId: await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'administrator'),
    emailVerifiedAt: new Date(),
  });
  const rfq = em.create(CustomerAccount, {
    id: TEST_CUSTOMER_RFQ_ID,
    organizationId: TEST_ORGANIZATION_ID,
    email: 'stub-customer-rfq@example.com',
    passwordHash,
    firstName: 'Stub',
    lastName: 'RFQ',
    organizationRoleId: await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'member'),
    emailVerifiedAt: new Date(),
  });
  const empty = em.create(CustomerAccount, {
    id: TEST_CUSTOMER_EMPTY_ID,
    organizationId: TEST_ORGANIZATION_ID,
    email: 'stub-customer-empty@example.com',
    passwordHash,
    firstName: 'Stub',
    lastName: 'Empty',
    organizationRoleId: await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'member'),
    emailVerifiedAt: new Date(),
  });
  await em.persist([admin, rfq, empty]).flush();
}

/**
 * A throwaway company Organization, for a fixture that needs a tenant rather
 * than a particular one.
 *
 * It exists because D-178 made `customer_accounts.organization_id` `NOT NULL`:
 * a fixture that used to write an account and nothing else now has to write the
 * tenant that scopes it, and duplicating six lines of address placeholder per
 * test file is how those six lines come to disagree.
 *
 * The tax id is unique per call — the column is globally `@Unique` — and derived
 * from the clock rather than from a counter, so two files seeding inside one
 * run do not collide.
 *
 * Issue #956 — `parent` seeds a child instead of a root, with the real
 * materialized path written by the insert itself (`organizationTreePath`). A
 * root's path comes from the entity's create hook.
 */
export async function seedAdHocOrganization(
  em: EntityManager,
  name = 'Fixture Organization',
  options: { parent?: Pick<Organization, 'id' | 'path'> } = {},
): Promise<Organization> {
  const id = randomUUID();
  const { parent } = options;
  const org = em.create(Organization, {
    id,
    ...(parent ? { parentId: parent.id, path: organizationTreePath(id, parent) } : {}),
    name,
    // Checksum-valid (issue #3292): tests send this id back through registration and the tax id
    // change, which refuse a Polish id whose check digit does not match before any duplicate check.
    taxId: `PL${uniqueNip()}`,
    status: 'active',
    vatStatus: 'vat_payer',
    registeredAddress: {
      street: 'ul. Testowa 1',
      city: 'Warszawa',
      postalCode: '00-001',
      country: 'PL',
    },
  });
  await em.persist(org).flush();
  // Feature 154 — an Organization with no sales channel may not shop anywhere;
  // bind the stores the harness seeds.
  await bindOrganizationsToFixtureChannelsSql(em, [org.id]);
  return org;
}
