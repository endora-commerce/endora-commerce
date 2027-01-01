import type { OrderReturnContextPort, OrganizationDetailsPort, WithdrawalFunctionReadPort } from '@endora-commerce/contracts';
import { placedByConsumer } from '../domain/consumer-order.js';
import { isLineReturnable } from './return-eligibility.js';

/** `withdrawalFunctionReadPort` — where a consumer withdraws from an order (issue #905). */
export class WithdrawalFunctionReadService implements WithdrawalFunctionReadPort {
  constructor(
    private readonly deps: {
      readonly orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
      readonly organizationDetails: Pick<OrganizationDetailsPort, 'findById'>;
      /** The address of a channel's store in a language, without a trailing slash; `''` when there is none. */
      readonly storefrontOrigin: (salesChannelId: string, language: string) => Promise<string>;
    },
  ) {}

  async addressForOrder(orderId: string, language: string): Promise<string | null> {
    const order = await this.deps.orderContext.getReturnContext(orderId);
    if (!order) return null;
    // The form would only answer that nothing of this order can be returned.
    if (!order.lines.some((line) => isLineReturnable(line.returnableAtPurchase))) return null;
    const organization = order.organizationId ? await this.deps.organizationDetails.findById(order.organizationId) : null;
    if (!placedByConsumer(order, organization)) return null;
    const origin = await this.deps.storefrontOrigin(order.salesChannelId, language);
    return origin === '' ? null : `${origin}/orders/${orderId}/withdraw`;
  }
}
