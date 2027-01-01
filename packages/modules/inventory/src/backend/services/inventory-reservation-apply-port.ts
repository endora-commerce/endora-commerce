import { LockMode, QueryOrder } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { StockAllocation } from '../entities/stock-allocation.entity.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import { lockStockLevels } from './stock-level-locks.js';
import type { EventBus } from '@endora-commerce/platform/events';
import { adjustedEvent, INVENTORY_ADJUSTED_EVENT } from '../commands/stock-level.commands.js';
import { consumeFromLevel } from './stock-consumption.js';
import { isLeftToStockRun, readStockSyncSources } from './stock-run-ownership.js';
import { countedRows, lockProductsForReading, perVariantProducts } from './stock-scope.js';
import { classifySentBatch, CountWriteCache, totalSentMoves, type CountWriteAudit } from './sent-stock-settlement.js';
import { applySentBatch } from './sent-stock-settlement-apply.js';
import type {
  ConsumedStockChange,
  InventoryReservationApplyPort,
  PlacementLineStockSnapshot,
  PlacementStockSnapshot,
  SentStockSettlementItem,
  SentStockSettlementMove,
  SentStockSettlementTotal,
  SentStockSettlementOrder,
  SentStockSettlementApplyAnswer,
  SentStockSettlementChange,
  SentStockSettlementPlanItem,
  SentStockSettlementRunKey,
  StockConsumeOrder,
  StockConsumeOrderResult,
} from '../../ports/index.js';

/** `LowStockAlertService.sendDigest`: one e-mail per run id. */
type LowStockDigest = (runId: string, changes: readonly { productId: string; before: number; after: number; ofVariants?: true }[]) => Promise<void>;

/** How many settlement runs keep their history of files and imports at once; one runs at a time. */
const RUN_CACHES_KEPT = 4;

/** The most basket lines one locking read names; see `lockStockForPlacement`. */
const LINES_PER_LOCK_READ = 1000;

/**
 * The keys a line and its stock row are matched by. Lower case, as PostgreSQL
 * answers a `uuid`: a caller may spell an id in upper case, and it still names
 * the row the read locked.
 */
const lineKey = (productId: string, variantId: string | null | undefined): string =>
  `${productId}|${variantId ?? ''}`.toLowerCase();
const levelKey = (productId: string, variantId: string | null | undefined, warehouseId: string): string =>
  `${lineKey(productId, variantId)}|${warehouseId.toLowerCase()}`;

/**
 * PostgreSQL's order of two `uuid`s: byte by byte, which for the canonical
 * lower-case text form is the order of the strings.
 */
const compareIds = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};
/** `variant_id asc nulls first`. */
const compareVariants = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : compareIds(a, b);

/**
 * `inventoryReservationApplyPort` — the stock reservation order placement
 * performs, written on the caller's `EntityManager` (feature 080, T048; D-169).
 *
 * `orders` held this module's `StockLevel` and `StockAllocation` classes for it
 * until T048, and held them **twice**: statically at the top of
 * `order-service.ts` for the reservation, and through an `await import()`
 * inside `releaseAllocations` for the release. The header comment above those
 * static imports claimed D-94.4 had removed the dynamic pair; it had not, and a
 * dynamic import is invisible to a reviewer scanning the block, which is
 * exactly the property a boundary exception must not have. Both spellings are
 * gone with this file.
 *
 * **The transaction is unchanged, and that is the point of the conversion.**
 * The `PESSIMISTIC_WRITE` is still taken on placement's own `EntityManager` and
 * still held until the order commits; the allocation rows are still written
 * after the order items are flushed, because
 * `stock_allocations_order_item_fk` is `on delete restrict`; the release still
 * runs in the transaction `releaseAllocations` opens. What changed is that the
 * statements are written by the module that owns the two tables, and that what
 * crosses the boundary is `PlacementStockSnapshot` — published records —
 * instead of managed rows the consumer could move any column of (D-77's first
 * narrowing).
 *
 * The port's own doc block, in `../ports/index.js`, states the constraint, the
 * lock and the off-state answer.
 */
export class InventoryReservationApplyService implements InventoryReservationApplyPort {
  /** Where {@link announceConsumed} dispatches `inventory.adjusted.v1`; absent, it announces nothing. */
  readonly #events: Pick<EventBus, 'emit'> | undefined;
  /** Where {@link announceRelease} tells the waiting buyers (issue #377); absent, it tells nobody. */
  readonly #announceProducts: (productIds: readonly string[]) => Promise<void>;
  /** The kernel's audit log, which records the count writes a settlement weighs. */
  readonly #audit: CountWriteAudit | undefined;
  /** Where {@link announceSettled} sends its digest; absent, it sends none. */
  readonly #lowStockDigest: LowStockDigest | undefined;
  /** The file and import history per settlement run (issue #3898), the most recent few. */
  readonly #runCaches = new Map<string, CountWriteCache>();

  constructor(
    deps: {
      eventBus?: Pick<EventBus, 'emit'>;
      announceProducts?: (productIds: readonly string[]) => Promise<void>;
      /** Where {@link settleSentBeforeUpgrade} reads the count history (issue #3898); absent, it refuses. */
      audit?: CountWriteAudit;
      /** `LowStockAlertService.sendDigest`, which {@link announceSettled} calls. */
      lowStockDigest?: LowStockDigest;
    } = {},
  ) {
    this.#lowStockDigest = deps.lowStockDigest;
    this.#events = deps.eventBus;
    this.#audit = deps.audit;
    this.#announceProducts = deps.announceProducts ?? (async () => undefined);
  }

  /**
   * The rows `lockStockForPlacement` read, per transaction `EntityManager`, so
   * `reserveForPlacement` on the same `em` writes to them without a read of its
   * own (issue #2898). Keyed weakly: the map goes with the transaction's
   * `EntityManager`, and nothing here outlives the placement. `null` records a
   * row the lock read found absent, which the reservation opens. The managed
   * rows stay inside this module — the port answers records (D-77).
   */
  readonly #lockedForPlacement = new WeakMap<EntityManager, Map<string, StockLevel | null>>();
  /**
   * What the lock read said about each product, per transaction `EntityManager`: whether it
   * counts stock per variant (issue #3558). Held true by the lock on the product, which is
   * taken before the read and kept until the order commits.
   */
  readonly #perVariant = new WeakMap<EntityManager, Map<string, boolean>>();
  /** The `EntityManager`s with a reservation that may not be flushed yet. */
  readonly #reservedOn = new WeakSet<EntityManager>();

  /** The products' stock modes on `em`, each locked and read once per transaction. */
  async #modesOf(em: EntityManager, productIds: readonly string[]): Promise<Map<string, boolean>> {
    const modes = this.#perVariant.get(em) ?? new Map<string, boolean>();
    this.#perVariant.set(em, modes);
    const unknown = [...new Set(productIds.map((id) => id.toLowerCase()))].filter((id) => !modes.has(id));
    if (unknown.length > 0) {
      await lockProductsForReading(em, unknown);
      const perVariant = await perVariantProducts(em, unknown);
      for (const id of unknown) modes.set(id, perVariant.has(id));
    }
    return modes;
  }

  /** The variant of the stock row a line draws on: its own, or none while the product's variants share its stock. */
  async #stockVariantOf(em: EntityManager, line: { productId: string; variantId: string | null }): Promise<string | null> {
    if (line.variantId === null) return null;
    return (await this.#modesOf(em, [line.productId])).get(line.productId.toLowerCase()) ? line.variantId : null;
  }

  async lockStockForPlacement(
    em: EntityManager,
    input: {
      lines: ReadonlyArray<{ productId: string; variantId: string | null }>;
      warehouseIds: readonly string[];
    },
  ): Promise<PlacementLineStockSnapshot[]> {
    const warehouseIds = [...new Map(input.warehouseIds.map((id) => [id.toLowerCase(), id])).values()].sort(compareIds);
    const lines = [
      ...new Map(
        input.lines.map((line) => [lineKey(line.productId, line.variantId), { productId: line.productId, variantId: line.variantId }]),
      ).values(),
    ].sort((a, b) => compareIds(a.productId, b.productId) || compareVariants(a.variantId, b.variantId));
    if (lines.length === 0 || warehouseIds.length === 0) return [];

    // A caller that locks line by line (the deprecated method below) comes back
    // here with an earlier line's reservation still unflushed, and `refresh`
    // would overwrite it with the stored row — two lines of one product could
    // then promise the same units. The ORM's own auto-flush covers a row the
    // reservation opened but not one it only changed, so it is written here.
    // Placement locks once, before it reserves, and never takes this branch.
    //
    // command-coverage-ignore: this writes out what `reserveForPlacement` below
    // changed, earlier than the caller's commit would, and changes nothing of
    // its own. The transaction belongs to the order placement, whose own
    // Command audits it as one operation.
    if (this.#reservedOn.has(em)) {
      await em.flush();
      this.#reservedOn.delete(em);
    }

    // One read, `for update`, ascending by (product, variant with no variant
    // first, warehouse): the order `releaseForOrderItems` below and a stock
    // synchronisation's completion take `stock_levels` rows in. PostgreSQL
    // takes a `for update` row lock as each row leaves the sort, so the order
    // of the `order by` is the order the locks are taken in. Every candidate
    // warehouse of every line is locked, including those the plan will not
    // touch — the plan does not exist yet, and the order cannot wait for it.
    // (The one-row-at-a-time read this replaces argued that a single read
    // would lock rows the plan never touches. Since `specs/219-erp-stock-sync/`
    // placement locked every one of them anyway, in a pass of its own before
    // the per-line reads, so the argument bought nothing but round trips.)
    //
    // `refresh`: the answer is what the row holds under the lock, never a value
    // an earlier read of this `EntityManager` left in its identity map.
    //
    // A basket above `LINES_PER_LOCK_READ` lines is read in several statements,
    // each `2 × lines + warehouses` bind parameters. The lines are sorted
    // first, so every row of one statement sorts after every row of the one
    // before, and the lock order holds across them.
    //
    // The products come before any stock row (`stock-scope.ts`): the read takes
    // all rows of a product whose variants share its stock, because any of them
    // may carry reservations, and only the line's own row of another product.
    const modes = await this.#modesOf(em, lines.map((line) => line.productId));
    const perVariant = (productId: string): boolean => modes.get(productId.toLowerCase()) === true;
    /** `reserved` on the variant rows of a product with shared stock, by the product row's key. */
    const reservedElsewhere = new Map<string, number>();
    const locked = this.#lockedForPlacement.get(em) ?? new Map<string, StockLevel | null>();
    this.#lockedForPlacement.set(em, locked);
    for (let start = 0; start < lines.length; start += LINES_PER_LOCK_READ) {
      const chunk = lines.slice(start, start + LINES_PER_LOCK_READ);
      const rows = await lockStockLevels(em, {
        warehouseId: { $in: warehouseIds },
        $or: chunk.map((line) =>
          perVariant(line.productId) ? { productId: line.productId, variantId: line.variantId } : { productId: line.productId },
        ),
      });
      for (const line of chunk) {
        const stockVariantId = perVariant(line.productId) ? line.variantId : null;
        for (const warehouseId of warehouseIds) {
          const key = levelKey(line.productId, stockVariantId, warehouseId);
          locked.set(key, null);
          reservedElsewhere.set(key, 0);
        }
      }
      for (const row of rows) {
        if (row.variantId && !perVariant(row.productId)) {
          const key = levelKey(row.productId, null, row.warehouseId);
          reservedElsewhere.set(key, (reservedElsewhere.get(key) ?? 0) + row.reserved);
          continue;
        }
        locked.set(levelKey(row.productId, row.variantId ?? null, row.warehouseId), row);
      }
    }

    // Published records, never the managed rows (D-77's first narrowing). An
    // absent row answers `0`, the same promise a row at zero makes; whether
    // the reservation inserts or updates is this module's to know.
    return lines.flatMap((line) => {
      const stockVariantId = perVariant(line.productId) ? line.variantId : null;
      return warehouseIds.map((warehouseId) => {
        const key = levelKey(line.productId, stockVariantId, warehouseId);
        const row = locked.get(key) ?? null;
        return {
          productId: line.productId,
          variantId: line.variantId,
          stockVariantId,
          warehouseId,
          // Issue #3558 — a row that counts in no total sells nothing: the product's own while its
          // variants count on their own, and a deleted variant's.
          available:
            row && !row.retiredAt && !(perVariant(line.productId) && stockVariantId === null)
              ? row.onHand - row.reserved - (reservedElsewhere.get(key) ?? 0)
              : 0,
        };
      });
    });
  }

  async lockAvailabilityForPlacement(
    em: EntityManager,
    input: {
      productId: string;
      variantId: string | null;
      warehouseIds: readonly string[];
    },
  ): Promise<PlacementStockSnapshot[]> {
    // Deprecated (see the port): the one-line case of the basket-wide read,
    // answered in the warehouse order the caller asked for.
    const snapshot = await this.lockStockForPlacement(em, {
      lines: [{ productId: input.productId, variantId: input.variantId }],
      warehouseIds: input.warehouseIds,
    });
    const availableByWarehouseId = new Map(snapshot.map((row) => [row.warehouseId.toLowerCase(), row.available]));
    return input.warehouseIds.map((warehouseId) => ({ warehouseId, available: availableByWarehouseId.get(warehouseId.toLowerCase()) ?? 0 }));
  }

  async reserveForPlacement(
    em: EntityManager,
    input: {
      productId: string;
      variantId: string | null;
      allocations: ReadonlyArray<{ warehouseId: string; quantity: number }>;
    },
  ): Promise<void> {
    // command-coverage-ignore: the stock half of an order placement, inside the
    // caller's transaction. `orders` audits the placement as one operation
    // through its own Command, and a stock movement this module records
    // separately would attribute the same decision twice; the audited stock
    // writes are the admin adjustments in `StockLevelService`, which are
    // decisions in their own right.
    const stockVariantId = await this.#stockVariantOf(em, input);
    const locked = this.#lockedForPlacement.get(em) ?? new Map<string, StockLevel | null>();
    this.#lockedForPlacement.set(em, locked);
    if (input.allocations.length > 0) this.#reservedOn.add(em);
    for (const allocation of input.allocations) {
      const key = levelKey(input.productId, stockVariantId, allocation.warehouseId);
      // The row `lockStockForPlacement` read and locked on this `em`, written
      // without a second read; the managed instance never crosses the seam,
      // which is the whole content of D-77's first narrowing. A row that read
      // did not cover — a caller that locked some other way — is read here,
      // as before issue #2898. (A `findOne` by this non-primary key is a query
      // of its own: the identity map is keyed by the primary key, measured.)
      const row = locked.has(key)
        ? locked.get(key)!
        : await em.findOne(StockLevel, {
            productId: input.productId,
            variantId: stockVariantId,
            warehouseId: allocation.warehouseId,
          });
      if (row) {
        row.reserved += allocation.quantity;
        locked.set(key, row);
        continue;
      }
      // No row for this line in this warehouse: open one so the reserved
      // counter has somewhere to live. Still no on-hand — nothing has arrived,
      // it is only promised. Remembered, so a second line of the same product
      // reserving in the same warehouse raises this row rather than opening a
      // second one. While the variants share the product's stock the row is the
      // product's, never a variant's: a reservation must not decide how a
      // product counts its stock (issue #3558).
      const fresh = em.create(StockLevel, {
        productId: input.productId,
        ...(stockVariantId ? { variantId: stockVariantId } : {}),
        warehouseId: allocation.warehouseId,
        onHand: 0,
        reserved: allocation.quantity,
      });
      em.persist(fresh);
      locked.set(key, fresh);
    }
    // Deliberately not flushed: the caller's transaction flushes this beside
    // the order items whose foreign key holds the allocation rows, which is the
    // statement order the reservation has always had.
  }

  async recordAllocationsForOrderItems(
    em: EntityManager,
    input: {
      allocations: ReadonlyArray<{
        orderItemId: string;
        warehouseId: string;
        quantity: number;
        isBackorder: boolean;
        productId?: string;
        variantId?: string | null;
      }>;
    },
  ): Promise<void> {
    // command-coverage-ignore: the provenance rows of an audited order
    // placement, inside that placement's own transaction — the same reasoning
    // `reserveForPlacement` above carries.
    for (const allocation of input.allocations) {
      // The row it was reserved on, which the line alone does not tell (issue #3558).
      const variantId = allocation.variantId ?? null;
      const level = allocation.productId
        ? this.#lockedForPlacement
            .get(em)
            ?.get(
              levelKey(
                allocation.productId,
                await this.#stockVariantOf(em, { productId: allocation.productId, variantId }),
                allocation.warehouseId,
              ),
            )
        : null;
      em.persist(
        em.create(StockAllocation, {
          ...(level ? { stockLevelId: level.id, variantId } : {}),
          orderItemId: allocation.orderItemId,
          warehouseId: allocation.warehouseId,
          quantity: allocation.quantity,
          isBackorder: allocation.isBackorder,
        }),
      );
    }
    await em.flush();
  }

  async releaseForOrderItems(
    em: EntityManager,
    input: {
      items: ReadonlyArray<{
        orderItemId: string;
        productId: string;
        variantId: string | null;
      }>;
      syncedSystems?: readonly string[];
    },
  ): Promise<{ released: number; leftToStockRun?: number }> {
    // command-coverage-ignore: the stock side of an audited cancellation. The
    // `order.status_transition` Command owns the audit trail for the decision;
    // this is its lifecycle side effect, and mirrors `credit_limits`'
    // reserve/release pair.
    if (input.items.length === 0) return { released: 0 };
    // Requires an open transaction: both reads below lock (`specs/219-erp-stock-sync/`),
    // and MikroORM refuses a pessimistic lock outside one.
    //
    // 1. The allocations, `for update` and ascending by id. A stock
    //    synchronisation's completion releases the allocations an ERP already
    //    holds and locks them the same way first; waiting on that lock re-reads
    //    `released_at`, so an allocation the completion released is not released
    //    — nor its `reserved` taken off — a second time here.
    const allocations = await em.find(
      StockAllocation,
      {
        orderItemId: { $in: input.items.map((i) => i.orderItemId) },
        releasedAt: null,
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { id: QueryOrder.ASC }, refresh: true },
    );
    const leftToRun = input.syncedSystems !== undefined;
    if (allocations.length === 0) return leftToRun ? { released: 0, leftToStockRun: 0 } : { released: 0 };

    // Issue #3841 — a sent order's allocation that `consumeForOrderItems` leaves to a stock run is
    // left to it here too (`stock-run-ownership.ts`): the run's figure already lacks the pieces.
    const sources = leftToRun
      ? await readStockSyncSources(em, input.syncedSystems ?? [], allocations.map((allocation) => allocation.warehouseId))
      : new Set<string>();
    let leftToStockRun = 0;
    const lineByOrderItemId = new Map(input.items.map((i) => [i.orderItemId, i]));
    const affected = allocations.flatMap((allocation) => {
      const line = lineByOrderItemId.get(allocation.orderItemId);
      if (!line) return [];
      if (leftToRun && isLeftToStockRun(allocation.warehouseId, input.syncedSystems ?? [], sources)) {
        leftToStockRun += 1;
        return [];
      }
      return [{ allocation, line }];
    });

    // The row an allocation names is the one it was reserved on, or was moved to
    // when the product began to count per variant (issue #3558). One that names
    // none was made before that was recorded, on the row of its line's own key.
    //
    // 2. The stock rows they decrement, `for update`, ascending by (product,
    //    variant, warehouse) — the order an order placement and a
    //    synchronisation's completion take `stock_levels` rows in, so none of the
    //    three waits for a row another holds while holding one that other needs.
    //    Read under the lock, and `refresh`ed: the decrement is from the value
    //    the row holds now, never from an earlier read a concurrent placement or
    //    completion has since moved.
    const levels =
      affected.length === 0
        ? []
        : await em.find(
            StockLevel,
            {
              $or: affected.map(({ allocation, line }) =>
                allocation.stockLevelId
                  ? { id: allocation.stockLevelId }
                  : { productId: line.productId, variantId: line.variantId, warehouseId: allocation.warehouseId },
              ),
            },
            {
              lockMode: LockMode.PESSIMISTIC_WRITE,
              orderBy: { productId: QueryOrder.ASC, variantId: QueryOrder.ASC_NULLS_FIRST, warehouseId: QueryOrder.ASC },
              refresh: true,
            },
          );
    const levelById = new Map(levels.map((level) => [level.id, level]));
    const levelByKey = new Map(levels.map((level) => [levelKey(level.productId, level.variantId, level.warehouseId), level]));

    const now = new Date();
    for (const { allocation, line } of affected) {
      const row = allocation.stockLevelId
        ? levelById.get(allocation.stockLevelId)
        : levelByKey.get(levelKey(line.productId, line.variantId, allocation.warehouseId));
      // `Math.max(0, …)` rather than a bare subtraction: a counter that has
      // already been corrected by hand must not be driven negative by a release
      // it no longer accounts for.
      if (row) row.reserved = Math.max(0, row.reserved - allocation.quantity);
      allocation.releasedAt = now;
    }
    await em.flush();
    const released = allocations.length - leftToStockRun;
    return leftToRun ? { released, leftToStockRun } : { released };
  }

  async consumeForOrderItems(
    em: EntityManager,
    input: { orders: readonly StockConsumeOrder[] },
  ): Promise<{ orders: StockConsumeOrderResult[]; changes: ConsumedStockChange[] }> {
    // command-coverage-ignore: the stock side of an audited status transition. The
    // `order.status_transition` Command records the decision that the order was sent; this is
    // its follow-up, as the release is a cancellation's.
    const lineByItem = new Map<string, { orderId: string; productId: string; variantId: string | null }>();
    for (const order of input.orders) {
      for (const item of order.items) {
        lineByItem.set(item.orderItemId.toLowerCase(), { orderId: order.orderId, productId: item.productId, variantId: item.variantId });
      }
    }
    const results = new Map<string, { consumed: number; units: number; leftToStockRun: number; lines: Map<string, number> }>(
      input.orders.map((order) => [order.orderId, { consumed: 0, units: 0, leftToStockRun: 0, lines: new Map() }]),
    );
    const answer = (changes: ConsumedStockChange[]): { orders: StockConsumeOrderResult[]; changes: ConsumedStockChange[] } => ({
      orders: input.orders.map((order) => {
        const r = results.get(order.orderId)!;
        return {
          orderId: order.orderId,
          consumed: r.consumed,
          units: r.units,
          leftToStockRun: r.leftToStockRun,
          lines: [...r.lines].map(([orderItemId, units]) => ({ orderItemId, units })),
        };
      }),
      changes,
    });
    if (lineByItem.size === 0) return answer([]);

    // 0. The products' stock mode, held as it is (`stock-scope.ts`): which row counts a variant's
    //    pieces is read below, and a switch to per-variant stock must not move under it. Shared, as
    //    a placement takes it, and first: products, then allocations, then stock rows is the one
    //    order every writer takes (a completion takes products before allocations as well).
    await lockProductsForReading(em, [...new Set([...lineByItem.values()].map((line) => line.productId.toLowerCase()))]);

    // 1. The allocations, `for update`, ascending by id: the order a release and a stock
    //    synchronisation's completion take them in. Waiting on that lock re-reads `released_at`,
    //    so an allocation either of them ended meanwhile is not consumed.
    const allocations = await em.find(
      StockAllocation,
      { orderItemId: { $in: input.orders.flatMap((o) => o.items.map((i) => i.orderItemId)) }, releasedAt: null },
      { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { id: QueryOrder.ASC }, refresh: true },
    );
    if (allocations.length === 0) return answer([]);

    // The ERP rule (`stock-run-ownership.ts`): an allocation of an order a system confirmed, in a
    // warehouse that system synchronises, is left to its next run.
    const syncedByOrder = new Map(input.orders.map((order) => [order.orderId, order.syncedSystems]));
    const sources = await readStockSyncSources(
      em,
      input.orders.flatMap((order) => order.syncedSystems),
      allocations.map((allocation) => allocation.warehouseId),
    );
    const affected = allocations.flatMap((allocation) => {
      const line = lineByItem.get(allocation.orderItemId.toLowerCase());
      if (!line) return [];
      if (isLeftToStockRun(allocation.warehouseId, syncedByOrder.get(line.orderId) ?? [], sources)) {
        results.get(line.orderId)!.leftToStockRun += 1;
        return [];
      }
      return [{ allocation, line }];
    });
    if (affected.length === 0) return answer([]);

    // 2. The stock rows, `for update`, ascending by (product, variant, warehouse) — the release's
    //    read, and the order placement and a completion take them in. Two rows per allocation,
    //    which are often one:
    //    - `reserved` comes off the row the pieces were reserved on: the one the allocation names,
    //      or, for one made before that was recorded, the row of its line's own key — as the
    //      release takes it;
    //    - `on_hand` comes off the row the product's stock mode counts (`countedRows`): the
    //      product's own row while the variants share it, the variant's row otherwise. An order
    //      placed before the upgrade reserved a variant line on the variant's row, opened at 0,
    //      and the upgrade left most such products shared: taking `on_hand` off that row would
    //      clamp at 0, and what can be ordered would rise by the order's pieces.
    const perVariant = await perVariantProducts(em, affected.map(({ line }) => line.productId));
    const isPerVariant = (productId: string): boolean =>
      [...perVariant].some((id) => id.toLowerCase() === productId.toLowerCase());
    const countedKey = (line: { productId: string; variantId: string | null }, warehouseId: string) => ({
      productId: line.productId,
      variantId: line.variantId !== null && isPerVariant(line.productId) ? line.variantId : null,
      warehouseId,
    });
    const levels = await em.find(
      StockLevel,
      {
        $or: affected.flatMap(({ allocation, line }) => [
          allocation.stockLevelId
            ? { id: allocation.stockLevelId }
            : { productId: line.productId, variantId: line.variantId, warehouseId: allocation.warehouseId },
          countedKey(line, allocation.warehouseId),
        ]),
      },
      {
        lockMode: LockMode.PESSIMISTIC_WRITE,
        orderBy: { productId: QueryOrder.ASC, variantId: QueryOrder.ASC_NULLS_FIRST, warehouseId: QueryOrder.ASC },
        refresh: true,
      },
    );
    const levelById = new Map(levels.map((level) => [level.id, level]));
    const levelByKey = new Map(levels.map((level) => [levelKey(level.productId, level.variantId, level.warehouseId), level]));

    const productIds = [...new Set(levels.map((level) => level.productId.toLowerCase()))];
    const countedBefore = await this.#countedOnHand(em, productIds);

    const now = new Date();
    /** The first counted row taken off per product: the warehouse and variant its announcement names. */
    const firstRow = new Map<string, StockLevel>();
    for (const { allocation, line } of affected) {
      const reservedOn = allocation.stockLevelId
        ? levelById.get(allocation.stockLevelId)
        : levelByKey.get(levelKey(line.productId, line.variantId, allocation.warehouseId));
      const counted = countedKey(line, allocation.warehouseId);
      const countedRow = levelByKey.get(levelKey(counted.productId, counted.variantId, counted.warehouseId));
      // Both clamped at 0, as the release clamps `reserved` (`stock-consumption.ts`). A row that is
      // missing holds nothing to take off.
      const left = consumeFromLevel(
        { onHand: countedRow?.onHand ?? 0, reserved: reservedOn?.reserved ?? 0 },
        allocation.quantity,
      );
      if (countedRow) {
        countedRow.onHand = left.onHand;
        const product = countedRow.productId.toLowerCase();
        if (!firstRow.has(product)) firstRow.set(product, countedRow);
      }
      if (reservedOn) reservedOn.reserved = left.reserved;
      allocation.releasedAt = now;
      allocation.consumedAt = now;
      const result = results.get(line.orderId)!;
      result.consumed += 1;
      result.units += allocation.quantity;
      result.lines.set(allocation.orderItemId, (result.lines.get(allocation.orderItemId) ?? 0) + allocation.quantity);
    }
    await em.flush();

    const countedAfter = await this.#countedOnHand(em, productIds);
    const changes: ConsumedStockChange[] = [];
    for (const product of productIds) {
      const before = countedBefore.get(product) ?? 0;
      const after = countedAfter.get(product) ?? 0;
      const row = firstRow.get(product);
      if (!row || before === after) continue;
      changes.push({
        productId: row.productId,
        warehouseId: row.warehouseId,
        variantId: row.variantId ?? null,
        before,
        after,
        cumulativeBefore: before,
      });
    }
    return answer(changes);
  }

  async announceConsumed(input: { changes: readonly ConsumedStockChange[] }): Promise<void> {
    if (!this.#events) return;
    for (const change of input.changes) {
      this.#events.emit(INVENTORY_ADJUSTED_EVENT, adjustedEvent({ ...change }) as never);
    }
  }

  /** What counts of each product's on-hand over every warehouse, read on `em`. */
  async #countedOnHand(em: EntityManager, productIds: readonly string[]): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();
    const rows = (await em.execute(
      `select sl.product_id, coalesce(sum(sl.on_hand), 0)::int as on_hand from stock_levels sl
        where sl.product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) and ${countedRows('sl')}
        group by sl.product_id`,
      [JSON.stringify(productIds)],
    )) as Array<{ product_id: string; on_hand: number }>;
    return new Map(rows.map((row) => [row.product_id.toLowerCase(), Number(row.on_hand)]));
  }

  async announceRelease({ productIds }: { productIds: readonly string[] }): Promise<void> {
    await this.#announceProducts(productIds);
  }

  async classifySentBeforeUpgrade(
    em: EntityManager,
    input: { orders: readonly SentStockSettlementOrder[]; runKey?: SentStockSettlementRunKey },
  ): Promise<{ items: SentStockSettlementItem[] }> {
    // Issue #3898 — reads and writes nothing (`sent-stock-settlement.ts`). A settlement that could not
    // see the count writes would consume what a hand count already took off.
    if (!this.#audit) throw new Error('classifySentBeforeUpgrade needs the audit log, which this instance was built without.');
    return { items: await classifySentBatch(em, this.#audit, input.orders, this.#cacheOf(input.runKey)) };
  }

  async totalSentBeforeUpgrade(em: EntityManager, input: { moves: readonly SentStockSettlementMove[] }): Promise<SentStockSettlementTotal> {
    return totalSentMoves(em, input.moves);
  }

  async settleSentBeforeUpgrade(
    em: EntityManager,
    input: {
      orders: readonly SentStockSettlementOrder[];
      plan: readonly SentStockSettlementPlanItem[];
      asOf: Date;
      runKey?: SentStockSettlementRunKey;
    },
  ): Promise<SentStockSettlementApplyAnswer> {
    if (!this.#audit) throw new Error('settleSentBeforeUpgrade needs the audit log, which this instance was built without.');
    return applySentBatch(em, this.#audit, input, this.#cacheOf(input.runKey));
  }

  async announceSettled(em: EntityManager, input: { settlementId: string; changes: readonly SentStockSettlementChange[] }): Promise<void> {
    const taken = input.changes.filter((change) => change.onHandTaken > 0);
    if (!this.#lowStockDigest || taken.length === 0) return;
    // The digest weighs the delta against the product's on hand now; for a product counted per
    // variant that is the total of its variants (issue #3558).
    const perVariant = await perVariantProducts(em, taken.map((change) => change.productId.toLowerCase()));
    await this.#lowStockDigest(
      input.settlementId,
      taken.map((change) => ({
        productId: change.productId.toLowerCase(),
        before: change.onHandTaken,
        after: 0,
        ...(perVariant.has(change.productId.toLowerCase()) ? { ofVariants: true as const } : {}),
      })),
    );
  }

  /** The cache of `runKey`'s run, kept for the most recent {@link RUN_CACHES_KEPT} runs; none without a key. */
  #cacheOf(runKey: SentStockSettlementRunKey | undefined): CountWriteCache | undefined {
    if (runKey === undefined) return undefined;
    let cache = this.#runCaches.get(runKey);
    if (cache) {
      this.#runCaches.delete(runKey);
    } else {
      cache = new CountWriteCache();
      while (this.#runCaches.size >= RUN_CACHES_KEPT) this.#runCaches.delete(this.#runCaches.keys().next().value!);
    }
    this.#runCaches.set(runKey, cache);
    return cache;
  }

}
