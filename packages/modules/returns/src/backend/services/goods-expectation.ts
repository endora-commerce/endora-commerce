import type { OrderReadPort, OrderReturnContext, OrderReturnedQuantity, ShipmentReadPort } from '@endora-commerce/contracts';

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

/**
 * Whether an order has nothing left to deliver and still holds its goods: every unit was given
 * back, it is neither completed nor in a terminal status, and it has no shipment other than a
 * failed one. The operator may have sent the goods without recording it, so this says that the
 * order is to be looked at, never that nothing was sent.
 */
export async function orderHoldsReturnedGoods(
  deps: GoodsExpectationDeps & {
    readonly orders: Pick<OrderReadPort, 'isTerminal'>;
    readonly returned: (orderId: string) => Promise<ReadonlyArray<Pick<OrderReturnedQuantity, 'orderItemId' | 'quantity'>>>;
  },
  orderId: string,
  order: Pick<OrderReturnContext, 'completingStatusEnteredAt' | 'lines'>,
): Promise<boolean> {
  if (order.completingStatusEnteredAt !== null) return false;
  const returned = new Map<string, number>();
  for (const line of await deps.returned(orderId)) {
    returned.set(line.orderItemId, (returned.get(line.orderItemId) ?? 0) + line.quantity);
  }
  if (order.lines.some((line) => (returned.get(line.orderItemId) ?? 0) < line.purchasedQty)) return false;
  if ((await deps.orders.isTerminal(orderId)) !== false) return false;
  return !deps.isPresent() || !(await deps.shipments.hasShipmentOf(orderId));
}
