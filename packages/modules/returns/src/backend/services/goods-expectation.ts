import type { OrderReturnContext, ShipmentReadPort } from '@endora-commerce/contracts';

export interface GoodsExpectationDeps {
  /** `shipments` (`degrades-without`): while it is off, the order alone decides. */
  readonly isPresent: () => boolean;
  readonly shipments: Pick<ShipmentReadPort, 'hasShipmentOf'>;
}

/**
 * Whether the goods of an order a consumer withdraws from now never left the
 * shop (issue #905): nobody has worked on the order, and it has no shipment
 * other than a failed one. Whatever the shop cannot know waits for the goods,
 * until an operator says that none are coming.
 */
export async function goodsNeverSent(
  deps: GoodsExpectationDeps,
  orderId: string,
  order: Pick<OrderReturnContext, 'completingStatusEnteredAt' | 'notStartedByShop'>,
): Promise<boolean> {
  if (order.completingStatusEnteredAt !== null || order.notStartedByShop !== true) return false;
  return !deps.isPresent() || !(await deps.shipments.hasShipmentOf(orderId));
}
