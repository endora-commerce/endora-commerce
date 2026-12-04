import { LockMode } from '@mikro-orm/core';
import { isUuidShape } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Organization } from '../entities/organization.entity.js';
import { OrganizationRole } from '../entities/organization-role.entity.js';
import { predefinedRoleIdOn } from './organization-role-store.js';
import type { PersonalOrganizationProvisionApi } from '../../ports/index.js';
import type { PersonalOrganizationService } from './personal-organization-service.js';

/**
 * `personalOrganizationProvisionApi` over a {@link PersonalOrganizationService}:
 * the co-transactional seam, every method on the caller's `EntityManager`.
 */
export function personalOrganizationProvisionApi(
  service: Pick<PersonalOrganizationService, 'provisionCommand' | 'assertMembershipAllowed' | 'isOwnPersonalOrganization'>,
): PersonalOrganizationProvisionApi {
  return {
    // Read on the caller's `em`: the Organization and its roles exist
    // only inside the caller's still-open transaction (research R-34).
    // `specs/193-admin-form-extensions/` D-300.31 — as the caller's child
    // Command, so its lineage and its transaction are the caller's.
    provisionFor: async ({ em, run }, input) => {
      const org = await run(service.provisionCommand(input, { child: true }));
      return { id: org.id, administratorRoleId: await predefinedRoleIdOn(em, org.id, 'administrator') };
    },
    // Issue #2146 — the single-owner rule, on the caller's transaction.
    assertMembershipAllowedWithin: (em, organizationId, customerAccountId) =>
      service.assertMembershipAllowed(organizationId, customerAccountId, em),

    // Issue #1966 — in the caller's own tenant scope, as `findById` reads.
    organizationWithin: async (em, organizationId, lock) => {
      if (lock === 'for_share' && !em.isInTransaction()) {
        throw new Error('organizationWithin: a share lock needs the caller’s open transaction.');
      }
      if (!isUuidShape(organizationId)) return null;
      const organization =
        lock === 'for_share'
          ? await em.findOne(Organization, { id: organizationId }, { lockMode: LockMode.PESSIMISTIC_READ, refresh: true })
          : await em.findOne(Organization, { id: organizationId });
      if (!organization) return null;
      return {
        id: organization.id,
        isPersonal: organization.isPersonal,
        deletedAt: organization.deletedAt ?? null,
        mergedIntoOrganizationId: organization.mergedIntoOrganizationId ?? null,
      };
    },
    isOwnPersonalOrganizationWithin: (em, organizationId, customerAccountId) =>
      service.isOwnPersonalOrganization(organizationId, customerAccountId, em),
    // Keyed by the one Organization, under system scope, as the provisioning
    // reads its role (R-34): the caller may hold no tenant context of it.
    predefinedRoleIdWithin: (em, organizationId, kind) => predefinedRoleIdOn(em, organizationId, kind),
    findRoleWithin: async (em, organizationId, roleId) => {
      if (!isUuidShape(organizationId) || !isUuidShape(roleId)) return null;
      const role = await withSystemScope(
        "organization roles: a role of one Organization, on the caller's transaction",
        // Issue #2234 — from the database, never the unit of work: a caller
        // reads the role again after waiting on its Organization, and must see
        // a deletion committed meanwhile.
        () => em.findOne(OrganizationRole, { id: roleId, organizationId }, { refresh: true }),
      );
      if (!role) return null;
      return { id: role.id, kind: role.kind, name: role.kind === 'custom' ? (role.name ?? null) : null };
    },
  };
}
