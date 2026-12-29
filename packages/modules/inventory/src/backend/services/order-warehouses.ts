import type { InventoryStockReadPort } from '@endora-commerce/contracts';

/** The warehouses an order of `organizationId` on a channel can draw from. None means that nothing can be ordered. */
export type OrderWarehouses = (salesChannelId: string, organizationId: string | null) => Promise<string[]>;

/** What the product page, a request for the back-in-stock message and the message itself go by. */
export function createOrderWarehouses(
  stock: Pick<InventoryStockReadPort, 'listChannelWarehouses'>,
  /** The organization's own warehouses; `null` or none when it has no such list. */
  allowedFor: (organizationId: string) => Promise<string[] | null>,
): OrderWarehouses {
  return async (salesChannelId, organizationId) => {
    const ids = (await stock.listChannelWarehouses(salesChannelId)).map((warehouse) => warehouse.warehouseId);
    const allowed = organizationId === null ? [] : ((await allowedFor(organizationId)) ?? []);
    return allowed.length > 0 ? ids.filter((id) => allowed.includes(id)) : ids;
  };
}
