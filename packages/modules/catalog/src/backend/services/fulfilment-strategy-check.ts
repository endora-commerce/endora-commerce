import { definedOrderWithoutWarehouses, ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

interface FulfilmentFields {
  fulfilmentStrategy?: string | null | undefined;
  fulfilmentStrategyWarehouseOrder?: string[] | null | undefined;
}

/**
 * Issue #3920 — a write may not leave a product with `defined_order` and no warehouse in its list. One stored
 * so before stays, so that the rest of the product can still be saved. `written` holds the fields the write
 * names; a field it leaves out keeps the stored value.
 */
export function assertDefinedOrderHasWarehouses(stored: FulfilmentFields, written: FulfilmentFields, prefix = ''): void {
  const strategy = written.fulfilmentStrategy === undefined ? stored.fulfilmentStrategy : written.fulfilmentStrategy;
  const order =
    written.fulfilmentStrategyWarehouseOrder === undefined
      ? stored.fulfilmentStrategyWarehouseOrder
      : written.fulfilmentStrategyWarehouseOrder;
  if (!definedOrderWithoutWarehouses(strategy, order)) return;
  if (definedOrderWithoutWarehouses(stored.fulfilmentStrategy, stored.fulfilmentStrategyWarehouseOrder)) return;
  throw new HttpError(
    422,
    ERROR_CODES.FULFILMENT_WAREHOUSE_ORDER_REQUIRED,
    'The strategy defined_order needs at least one warehouse in its list.',
    { field: `${prefix}fulfilmentStrategyWarehouseOrder` },
  );
}
