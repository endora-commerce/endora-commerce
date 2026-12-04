import type { BuyerSelfServiceGrant } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The kernel's grants for the buyer's own writes this module's manifest lists
 * in `buyerSelfServiceActions` (`specs/189-command-middleware/` D-296.14,
 * issue #2172): the storefront business registration and its join path. The
 * bus honours a `buyerSelfService` claim only with its own action's grant.
 */
export interface OrganizationBuyerSelfServiceGrants {
  /** `organization.register`. */
  readonly register: BuyerSelfServiceGrant;
  /** `organization.join_request.create`, from the registration origin. */
  readonly joinRequest: BuyerSelfServiceGrant;
}

/**
 * Asked once by `registerModule` and closed over by the factories through the
 * plugin's options — never registered in the container. Its own function so
 * the asking is testable without composing the whole module.
 */
export function organizationBuyerSelfServiceGrants(
  ctx: Pick<ModuleContext, 'buyerSelfServiceGrant'>,
): OrganizationBuyerSelfServiceGrants {
  return {
    register: ctx.buyerSelfServiceGrant('organization.register'),
    joinRequest: ctx.buyerSelfServiceGrant('organization.join_request.create'),
  };
}
