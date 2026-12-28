import type { CustomerSignInStep } from '@endora-commerce/contracts';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { CartService } from './cart-service.js';

/**
 * What a customer sign-in does with the basket filled while signed out (issue #3096; feature 027 R-09,
 * feature 037): merge it into the customer's.
 *
 * The channel is the sign-in's: the guest basket of that store merges into the customer's basket of that
 * store, and a basket of another store is left alone (`specs/154-sales-channel-access/`,
 * contracts/basket-attribution.md §3). The step runs inside the sign-in request, whose scope carries the
 * resolved channel; a federated sign-in names the one it was started on (issue #1188).
 */
export function createGuestBasketMergeStep(
  carts: Pick<CartService, 'mergeAnonymousIntoCustomer'>,
): CustomerSignInStep {
  return {
    code: 'carts.merge_guest_basket',
    contributorModuleId: 'carts',
    run: async ({ customerAccountId, organizationId, cookies, salesChannelId }) => {
      const token = cookies['b2b_cart_anon'];
      if (!token) return;
      return {
        cartMerge: await carts.mergeAnonymousIntoCustomer(token, {
          customerAccountId,
          organizationId,
          salesChannelId: salesChannelId ?? getResolvedChannel().id,
        }),
      };
    },
  };
}
