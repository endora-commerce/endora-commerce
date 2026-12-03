import { predefinedRoleIdOn } from './organization-role-store.js';
import type { PersonalOrganizationProvisionApi } from '../../ports/index.js';
import type { PersonalOrganizationService } from './personal-organization-service.js';

/**
 * `personalOrganizationProvisionApi` over a {@link PersonalOrganizationService}:
 * the co-transactional seam, every method on the caller's `EntityManager`.
 */
export function personalOrganizationProvisionApi(
  service: Pick<PersonalOrganizationService, 'provisionCommand' | 'assertMembershipAllowed'>,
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
  };
}
