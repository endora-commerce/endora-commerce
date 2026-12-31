import type { EntityManager } from '@mikro-orm/postgresql';
import {
  fulfilmentStrategySchema,
  mayOrderBelowZero,
  resolveAllocations,
  resolveEffectiveFulfilmentStrategy,
  type CandidateWarehouse,
  type CatalogProductReadPort,
  type ChannelWarehouse,
  type EffectiveFulfilment,
  type InventoryOrderabilityPort,
  type InventoryStockReadPort,
  type OrderableLineShortage,
} from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { INVENTORY_SETTING_CODES } from '../../manifest.js';
import { readAllowNegativeStock } from './allow-negative-stock.js';
import { orderableStockRows } from './stock-scope.js';

/**
 * `inventoryOrderabilityPort`: which basket lines an order would be refused for.
 *
 * It repeats the placement's walk (`orders`' `OrderService`, over `lockStockForPlacement`) without
 * its locks: the same candidate warehouses, the same counted rows, the same strategy functions, each
 * line planned against what the ones before it left. A refused line takes nothing, so the lines after
 * it are judged as if the buyer had removed it.
 * `backend/test/integration/inventory/line-orderability.test.ts` holds the two together.
 */
export class LineOrderabilityService implements InventoryOrderabilityPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds'>,
    private readonly stock: Pick<InventoryStockReadPort, 'listOrderWarehouses'>,
    private readonly settings: SettingsReadPort,
  ) {}

  async shortagesFor(
    input: Parameters<InventoryOrderabilityPort['shortagesFor']>[0],
  ): Promise<Map<string, OrderableLineShortage>> {
    const shortages = new Map<string, OrderableLineShortage>();
    if (input.lines.length === 0) return shortages;
    const products = new Map(
      (await this.catalogProducts.findByIds([...new Set(input.lines.map((line) => line.productId))])).map((p) => [p.id, p]),
    );
    // As the placement: a line whose product does not track stock is never judged.
    const lines = input.lines.filter((line) => products.get(line.productId)?.manageStock ?? true);
    if (lines.length === 0) return shortages;

    const channelId = input.salesChannelId;
    const warehouses = await this.#orderWarehouses(input);
    const channelDefault: EffectiveFulfilment = {
      strategy: await this.#setting(INVENTORY_SETTING_CODES.FULFILMENT_STRATEGY, channelId, fulfilmentStrategySchema, 'default_first'),
      warehouseOrder: await this.#setting(
        INVENTORY_SETTING_CODES.FULFILMENT_STRATEGY_WAREHOUSE_ORDER,
        channelId,
        z.array(z.string()),
        [],
      ),
    };
    const allowNegativeStock = await readAllowNegativeStock(this.settings, channelId);
    const showsNumbers = (await this.#setting(INVENTORY_SETTING_CODES.DISPLAY_MODE, channelId, z.string(), 'band')) === 'exact';

    const rows = await orderableStockRows(
      this.emFactory(),
      lines.map((line) => line.productId),
      warehouses.map((warehouse) => warehouse.warehouseId),
    );
    const initial = new Map(rows.map((row) => [stockKey(row.productId, row.variantId, row.warehouseId), row.available]));
    // The product of a line without any row has none left, whichever way it counts.
    const perVariant = new Set(rows.flatMap((row) => (row.variantId ? [row.productId] : [])));
    const left = new Map(initial);

    for (const line of lines) {
      const product = products.get(line.productId);
      const stockVariantId = perVariant.has(line.productId.toLowerCase()) ? (line.variantId ?? null) : null;
      const keyIn = (warehouseId: string): string => stockKey(line.productId, stockVariantId, warehouseId);
      const candidates = (from: ReadonlyMap<string, number>): CandidateWarehouse[] =>
        warehouses.map((warehouse) => ({ ...warehouse, available: from.get(keyIn(warehouse.warehouseId)) ?? 0 }));
      const plan = {
        ...resolveEffectiveFulfilmentStrategy(
          { strategy: product?.fulfilmentStrategy ?? null, warehouseOrder: product?.fulfilmentStrategyWarehouseOrder ?? null },
          input.organization ?? { strategy: null, warehouseOrder: null },
          channelDefault,
        ),
        backorderEnabled: mayOrderBelowZero(product, allowNegativeStock),
      };
      const outcome = resolveAllocations({ ...plan, quantity: line.quantity, candidateWarehouses: candidates(left) });
      if (outcome.ok) {
        for (const allocation of outcome.allocations) {
          const key = keyIn(allocation.warehouseId);
          left.set(key, (left.get(key) ?? 0) - allocation.quantity);
        }
        continue;
      }
      const fits = (from: ReadonlyMap<string, number>, quantity: number): boolean =>
        resolveAllocations({ ...plan, quantity, candidateWarehouses: candidates(from) }).ok;
      shortages.set(line.key, {
        soldOut: !fits(initial, 1),
        orderableQuantity: showsNumbers ? largestFitting(line.quantity, (quantity) => fits(left, quantity)) : null,
      });
    }
    return shortages;
  }

  /**
   * The warehouses an order of this basket can draw from, in the placement's order: the one place that
   * asks. None means that nothing which tracks stock can be ordered, never "all of them".
   */
  #orderWarehouses(basket: { salesChannelId: string; organizationId: string | null }): Promise<ChannelWarehouse[]> {
    return this.stock.listOrderWarehouses(basket.salesChannelId, basket.organizationId);
  }

  /** The channel's value, or the manifest's default when it cannot be read, as the placement does. */
  async #setting<T>(code: string, channelId: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
    try {
      return await this.settings.get(code, channelId, schema);
    } catch (err) {
      rethrowIfModuleDisabled(err);
      return fallback;
    }
  }
}

const stockKey = (productId: string, variantId: string | null, warehouseId: string): string =>
  `${productId}|${variantId ?? ''}|${warehouseId}`.toLowerCase();

/** The largest quantity below `above` that `fits`; whether one fits only falls as it grows. */
function largestFitting(above: number, fits: (quantity: number) => boolean): number {
  let low = 0;
  let high = above;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return low;
}
