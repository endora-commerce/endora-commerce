import type { OrderReturnContext } from '@endora-commerce/contracts';

type BuyerOrganization = { isPersonal: boolean; convertedToCompanyAt?: Date | null } | null | undefined;

/**
 * `specs/177-tax-id-scope/` FR-040 — whether the order's organization was a
 * consumer when the order was placed: personal now, or personal until a
 * conversion to a company that came after the order. The withdrawal right
 * follows the order, not the organization's current kind.
 */
export function organizationWasConsumerAt(
  organization: BuyerOrganization,
  placedAt: Date,
): boolean {
  if (!organization) return false;
  if (organization.isPersonal) return true;
  const convertedAt = organization.convertedToCompanyAt;
  return convertedAt != null && placedAt.getTime() < new Date(convertedAt).getTime();
}

/**
 * Whether a consumer placed the order (issue #905): what the order recorded then, whatever became of
 * the account. An order placed before that was recorded goes by its organization
 * ({@link organizationWasConsumerAt}). A tax ID given at checkout by a personal account does not
 * decide it: the operator sees it on the case.
 */
export function placedByConsumer(
  order: Pick<OrderReturnContext, 'buyerAtPlacement' | 'placedAt'>,
  organization: BuyerOrganization,
): boolean {
  return order.buyerAtPlacement?.personalAccount ?? organizationWasConsumerAt(organization, order.placedAt);
}
