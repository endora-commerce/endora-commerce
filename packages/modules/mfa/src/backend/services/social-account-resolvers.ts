import type { AdminUserReadPort, CustomerSocialLoginPort } from '@endora-commerce/contracts';
import type { SocialIdentityDeps } from './social-identity-service.js';

/**
 * The accounts a Google or Microsoft sign-in may end in, asked of the two modules that own them (issue
 * #3110). Both ports are read per call; no `catch`, for the reason `account-identity.ts` gives.
 *
 * An administrator is matched only while active. `findByEmail` folds the address the provider reports and
 * leaves out a deleted one (issue #249).
 */
export function createSocialAccountResolvers(
  customers: CustomerSocialLoginPort,
  admins: Pick<AdminUserReadPort, 'findByEmail'>,
): SocialIdentityDeps {
  return {
    resolveCustomerByEmail: (email) => customers.resolveByEmail(email),
    resolveCustomerById: (id) => customers.resolveById(id),
    autoCreateCustomer: (email, context) => customers.autoCreate(email, context),
    resolveAdminByEmail: async (email) => {
      const admin = await admins.findByEmail(email, { activeOnly: true });
      return admin?.status === 'active' ? { id: admin.id } : null;
    },
  };
}
