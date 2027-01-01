import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CandidateWarehouse,
  ChannelWarehouse,
  InventoryStockReadPort,
  OrganizationRestrictionPort,
  StockLevelRecord,
  WarehouseChannelAssignmentRecord,
  WarehouseRecord,
} from '@endora-commerce/contracts';
import { StockAllocation } from '../entities/stock-allocation.entity.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import { lowStockSql } from './low-stock-rule.js';
import { countedRows, perVariantProducts, productStockMode } from './stock-scope.js';
import {
  DEFAULT_WAREHOUSE_CODE,
  DEFAULT_WAREHOUSE_ID,
  Warehouse,
} from '../entities/warehouse.entity.js';
import { WarehouseChannelAssignment } from '../entities/warehouse-channel-assignment.entity.js';

/**
 * The stock read model `inventory` publishes (feature 075, Phase P).
 *
 * `orders` reads stock at placement, and it does so through a **dynamic**
 * import inside a method body — invisible to a reviewer scanning the import
 * block, which is why the boundary check was taught to see one. What it
 * assembles there is this module's business: candidate warehouses for a line
 * on a channel, with `available = onHand - reserved`, joined across three
 * tables and ordered by warehouse code.
 *
 * `candidatesFor` is therefore the method with no direct predecessor — the
 * others are transcriptions. It exists because the assembly, not the rows, is
 * what the caller wanted, and assembling it in `orders` put this module's join
 * in another module's transaction.
 */
export class InventoryStockReadService implements InventoryStockReadPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Whose warehouses an organization may order from; `organizations` is a declared dependency. */
    private readonly organizationRestriction: OrganizationRestrictionPort,
  ) {}

  async listStockForProducts(
    productIds: readonly string[],
    options?: { warehouseId?: string },
  ): Promise<StockLevelRecord[]> {
    if (productIds.length === 0) return [];
    const em = this.emFactory();
    const rows = await em.find(StockLevel, {
      productId: { $in: [...productIds] },
      ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
    });
    const perVariant = await perVariantProducts(em, productIds);
    return rows.map((row) => ({
      ...toStockLevelRecord(row),
      counted: !row.retiredAt && Boolean(row.variantId) === perVariant.has(row.productId),
    }));
  }

  /**
   * The allocations a cancellation has not released, for the order items asked
   * about (`specs/142-order-transition-atomicity/`, D9).
   *
   * `released_at is null` is the same predicate the release itself filters on,
   * so this answers exactly the rows a release would still touch. Plain
   * records, never the rows: a `StockAllocation` handed across the seam would
   * be a managed entity the caller could mutate and flush.
   */
  async unreleasedAllocationsForOrderItems(
    orderItemIds: readonly string[],
  ): Promise<Array<{ orderItemId: string; warehouseId: string; quantity: number }>> {
    if (orderItemIds.length === 0) return [];
    const rows = await this.emFactory().find(
      StockAllocation,
      { orderItemId: { $in: [...orderItemIds] }, releasedAt: null },
      { orderBy: { orderItemId: 'asc', warehouseId: 'asc' } },
    );
    return rows.map((row) => ({
      orderItemId: row.orderItemId,
      warehouseId: row.warehouseId,
      quantity: row.quantity,
    }));
  }

  async listWarehouses(options?: { activeOnly?: boolean }): Promise<WarehouseRecord[]> {
    const rows = await this.emFactory().find(
      Warehouse,
      options?.activeOnly ? { active: true } : {},
      { orderBy: { code: 'asc' } },
    );
    return rows.map(toWarehouseRecord);
  }

  async listChannelAssignments(
    salesChannelId: string,
  ): Promise<WarehouseChannelAssignmentRecord[]> {
    const rows = await this.emFactory().find(
      WarehouseChannelAssignment,
      { salesChannelId },
      { orderBy: { sortOrder: 'asc', id: 'asc' } },
    );
    return rows.map(toWarehouseChannelAssignmentRecord);
  }

  /**
   * The channel → warehouse binding placement allocates against (D-94.4).
   *
   * This was a knex join inside `orders`' placement transaction —
   * `warehouse_channel_assignments as a` joined to `warehouses as w`, two of
   * this module's tables named by hand in another module's method body, with
   * the empty-channel fallback spelled out of a UUID constant copied from
   * `warehouse.entity.ts`. Both halves are this module's business, so both are
   * here: the ordering placement walks (`isDefault desc, sortOrder asc,
   * createdAt asc`, which is *not* `listChannelAssignments`' ordering) and the
   * default-warehouse fallback.
   *
   * The fallback is not dead code kept for tests. The boot-time
   * `WarehouseChannelReconciler` binds the default warehouse to every channel,
   * so a production deployment does not reach it — but a seed-skipped
   * environment, and a channel whose only bound warehouses have been
   * deactivated, both do, and answering nothing there would refuse every line
   * rather than allocate against the default.
   *
   * Read through this module's own `EntityManager`, deliberately: it is the
   * *binding*, not the stock. The caller reads and locks `stock_levels` itself,
   * on its own transaction — see the port's doc comment for why
   * `candidatesFor` cannot stand in here.
   */
  async listChannelWarehouses(salesChannelId: string): Promise<ChannelWarehouse[]> {
    const em = this.emFactory();
    const assignments = await em.find(
      WarehouseChannelAssignment,
      { salesChannelId },
      { orderBy: { isDefault: 'desc', sortOrder: 'asc', createdAt: 'asc' } },
    );
    if (assignments.length > 0) {
      const warehouses = await em.find(Warehouse, {
        active: true,
        id: { $in: assignments.map((a) => a.warehouseId) },
      });
      const byId = new Map(warehouses.map((w) => [w.id, w]));
      const bound = assignments.flatMap((assignment) => {
        const warehouse = byId.get(assignment.warehouseId);
        // The `active` filter is a join condition, not a post-filter with a
        // fabricated stand-in: a deactivated warehouse is not a candidate.
        if (!warehouse) return [];
        return [
          {
            warehouseId: assignment.warehouseId,
            warehouseCode: warehouse.code,
            isDefault: assignment.isDefault,
          },
        ];
      });
      if (bound.length > 0) return bound;
    }
    return [
      {
        warehouseId: DEFAULT_WAREHOUSE_ID,
        warehouseCode: DEFAULT_WAREHOUSE_CODE,
        isDefault: true,
      },
    ];
  }

  async listOrderWarehouses(salesChannelId: string, organizationId: string | null): Promise<ChannelWarehouse[]> {
    const ofChannel = await this.listChannelWarehouses(salesChannelId);
    if (organizationId === null) return ofChannel;
    // No `catch`: a failed read refuses the order rather than reading as "no limit".
    const assigned = await this.organizationRestriction.allowedIdsFor(organizationId, 'warehouseIds');
    if (assigned === null || assigned.length === 0) return ofChannel;
    return ofChannel.filter(({ warehouseId }) => assigned.includes(warehouseId));
  }

  async candidatesFor(input: {
    productId: string;
    variantId?: string | null;
    salesChannelId: string | null;
  }): Promise<CandidateWarehouse[]> {
    const em = this.emFactory();

    // Which warehouses serve this channel. No channel, or a channel nobody
    // assigned a warehouse to, means "every active warehouse" — the same
    // fallback the availability resolver already applies, so a deployment that
    // never configured the channel mapping keeps working.
    const assignments =
      input.salesChannelId === null
        ? []
        : await em.find(WarehouseChannelAssignment, { salesChannelId: input.salesChannelId });
    const assignedIds = assignments.map((a) => a.warehouseId);
    const defaultIds = new Set(assignments.filter((a) => a.isDefault).map((a) => a.warehouseId));

    const warehouses = await em.find(
      Warehouse,
      { active: true, ...(assignedIds.length > 0 ? { id: { $in: assignedIds } } : {}) },
      { orderBy: { code: 'asc' } },
    );
    if (warehouses.length === 0) return [];

    // Issue #3558 — the row the variant draws on. While the variants share the product's stock,
    // whatever is reserved on any row of the product is taken off its quantity, as at placement.
    const shared = (await productStockMode(em, input.productId)) === 'shared';
    const stockVariantId = shared ? null : (input.variantId ?? null);
    const stock = await em.find(StockLevel, {
      productId: input.productId,
      ...(shared ? {} : { variantId: stockVariantId }),
      warehouseId: { $in: warehouses.map((w) => w.id) },
    });
    const byWarehouse = new Map<string, number>();
    for (const row of stock) {
      const onHand = (row.variantId ?? null) === stockVariantId ? row.onHand : 0;
      byWarehouse.set(row.warehouseId, (byWarehouse.get(row.warehouseId) ?? 0) + onHand - row.reserved);
    }

    return warehouses.map((warehouse) => {
      return {
        warehouseId: warehouse.id,
        warehouseCode: warehouse.code,
        available: byWarehouse.get(warehouse.id) ?? 0,
        isDefault: defaultIds.has(warehouse.id),
      };
    });
  }

  /**
   * Issue #1624 — the Inventory list's low / out definitions
   * (`StockLevelService.listRoster`) as a correlated predicate for `catalog`'s
   * products list. Correlated on `stock_levels`' leading `product_id` index
   * column, so it is one index probe per candidate row, inside the caller's
   * statement — nothing is loaded into the process.
   */
  stockStatePredicate(
    state: 'low' | 'out',
    columns: { productId: string; manageStock: string; lowStockThreshold: string; lowStockThresholdMode?: string },
  ): { sql: string; params: string[] } {
    const productId = quotedColumn(columns.productId);
    const manageStock = quotedColumn(columns.manageStock);
    const threshold = quotedColumn(columns.lowStockThreshold);
    if (state === 'low') {
      const mode = columns.lowStockThresholdMode === undefined ? null : quotedColumn(columns.lowStockThresholdMode);
      return { sql: lowStockSql({ productId, manageStock, threshold, mode }), params: [] };
    }
    // `count(*) > 0`: an aggregate without `group by` answers one row even over
    // no rows, and a product with no stock row is neither low nor out.
    const stocked = `select 1 from stock_levels sl where sl.product_id = ${productId} and ${countedRows('sl')} having count(*) > 0`;
    return { sql: `(${manageStock} is not false and exists (${stocked} and coalesce(sum(sl.on_hand), 0) <= 0))`, params: [] };
  }
}

export function toWarehouseRecord(warehouse: Warehouse): WarehouseRecord {
  return {
    id: warehouse.id,
    name: warehouse.name,
    code: warehouse.code,
    active: warehouse.active,
    description: warehouse.description ?? null,
    address: warehouse.address ?? null,
    contactName: warehouse.contactName ?? null,
    contactEmail: warehouse.contactEmail ?? null,
    contactPhone: warehouse.contactPhone ?? null,
    defaultLowStockThreshold: warehouse.defaultLowStockThreshold ?? null,
    createdAt: warehouse.createdAt,
    updatedAt: warehouse.updatedAt,
  };
}

export function toStockLevelRecord(level: StockLevel): StockLevelRecord {
  return {
    id: level.id,
    productId: level.productId,
    variantId: level.variantId ?? null,
    warehouseId: level.warehouseId,
    onHand: level.onHand,
    reserved: level.reserved,
    createdAt: level.createdAt,
    updatedAt: level.updatedAt,
  };
}

export function toWarehouseChannelAssignmentRecord(
  assignment: WarehouseChannelAssignment,
): WarehouseChannelAssignmentRecord {
  return {
    id: assignment.id,
    warehouseId: assignment.warehouseId,
    salesChannelId: assignment.salesChannelId,
    isDefault: assignment.isDefault,
    sortOrder: assignment.sortOrder,
    createdAt: assignment.createdAt,
  };
}

/**
 * A caller's column reference, accepted only as one or two double-quoted
 * lower-case identifiers (`"id"`, `"products"."id"`), so the predicate above can
 * splice it without a request value ever reaching the SQL.
 */
export function quotedColumn(ref: string): string {
  if (!/^"[a-z_][a-z0-9_]*"(\."[a-z_][a-z0-9_]*")?$/.test(ref)) {
    throw new Error(`inventoryStockReadPort: "${ref}" is not a quoted column reference.`);
  }
  return ref;
}
