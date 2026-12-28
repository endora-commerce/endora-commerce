import type { CustomerSignInStep } from '@endora-commerce/contracts';

/** What the step needs of `ComparisonService`. */
export interface GuestComparisonAdoption {
  adoptAnonymousComparison(customerAccountId: string, anonymousToken: string): Promise<unknown>;
}

/** Takes the comparison built while signed out over at sign-in (R-2 / FR-005, issue #3096). */
export function createGuestComparisonStep(comparisons: GuestComparisonAdoption): CustomerSignInStep {
  return {
    code: 'comparisons.adopt_guest_comparison',
    contributorModuleId: 'comparisons',
    run: async ({ customerAccountId, cookies }) => {
      const token = cookies['compare_token'];
      if (token) await comparisons.adoptAnonymousComparison(customerAccountId, token);
    },
  };
}
