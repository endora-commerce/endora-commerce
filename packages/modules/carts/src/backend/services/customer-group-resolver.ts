import type { CustomerAccountReadPort, OrganizationDetailsPort } from '@endora-commerce/contracts';
import type { Cart } from '../entities/cart.entity.js';

export interface CustomerGroupPorts {
  customerAccounts: CustomerAccountReadPort;
  organizations: OrganizationDetailsPort;
}

/**
 * The effective customer group of a cart's owner (issue #177).
 *
 * The chain is the platform's one answer to "which group is this buyer in":
 * the account's own group, else the Organization's, else none. The pricing
 * engine spells it as `context.customerGroupId ?? organization.customerGroupId`
 * and `pwa`'s push audience builder as `account.customerGroupId ?? orgGroup`;
 * this is the same rule for the promotion engine, which had been receiving a
 * hard-coded `null` on every cart path since the field was introduced.
 *
 * Both rows arrive over their owners' published ports, so a switched-off
 * `customer_accounts` or `organizations` refuses here rather than answering
 * "no group" — which reads as a legitimate answer and is not one: it silently
 * withdraws every group-targeted discount from every buyer.
 *
 * An anonymous cart has neither an account nor an Organization and resolves to
 * `null`, which is the correct answer rather than a degraded one.
 */
export async function resolveCartCustomerGroupId(
  ports: CustomerGroupPorts,
  owner: { customerAccountId: string | null; organizationId: string | null },
): Promise<string | null> {
  if (owner.customerAccountId) {
    const account = await ports.customerAccounts.findById(owner.customerAccountId);
    if (account?.customerGroupId) return account.customerGroupId;
  }
  if (owner.organizationId) {
    const organization = await ports.organizations.findById(owner.organizationId);
    if (organization?.customerGroupId) return organization.customerGroupId;
  }
  return null;
}

/**
 * `specs/182-related-payers/` FR-112 — the customer group a cart's promotions are judged for: on a
 * payer's commercial terms the payer's, otherwise the buyer's effective one.
 */
export async function resolvePromotionGroupId(
  ports: CustomerGroupPorts,
  cart: Partial<Pick<Cart, 'customerAccountId' | 'organizationId' | 'buyingForTerms' | 'buyingForOrganizationId'>>,
): Promise<string | null> {
  if (cart.buyingForTerms === 'payer' && cart.buyingForOrganizationId) {
    return (await ports.organizations.findById(cart.buyingForOrganizationId))?.customerGroupId ?? null;
  }
  return resolveCartCustomerGroupId(ports, {
    customerAccountId: cart.customerAccountId ?? null,
    organizationId: cart.organizationId ?? null,
  });
}
