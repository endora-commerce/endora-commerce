/**
 * The port interfaces `inventory` publishes whose signature carries a MikroORM
 * `EntityManager`, and **nothing that exists at runtime** (feature 080, T048;
 * D-169, D-171).
 *
 * `tsc` compiles this file to `export {};`. That is the property D-171 makes
 * the boundary decision on — *a subpath is contract surface iff the module it
 * resolves to exports no runtime binding* — and it is why this declaration has
 * its own file rather than sitting on top of a service module, which exports
 * the class beside it. A consumer naming that file names the owner's
 * implementation, whatever `import type` erases; a consumer naming this one
 * names a declaration and can name nothing else.
 *
 * **This is not yet a supported specifier and the ledger still counts it.**
 * `inventory` is not a workspace package, so there is no `exports` map for this
 * to be a subpath of, and `check:module-boundary` reads `orders`' relative
 * import exactly as it read the two entity imports it replaces — D-171 says so
 * in as many words: `resolveModulePackage` returns `null` for any specifier
 * starting with `.`, so an unconverted reach has no subpath for the exemption
 * to apply to, and reaching the exempt state takes three separable edits
 * (package the owner, publish the interface, rewrite the specifier). This file
 * is the second of those three, taken early because it is the one that does not
 * need the module to move.
 *
 * The rest of this module's surface is in `@endora-commerce/contracts` and
 * belongs there — `InventoryStockReadPort`, `InventoryFulfilmentPlanningPort`,
 * `InventoryStockImportPort` and `InventoryProductThresholdWritePort` are
 * contract DTOs end to end, and the planning port is pure over its arguments.
 * This one qualifies for `./ports` on D-171's own test — *"does this signature
 * stop the interface living in `packages/contracts`"* — and the answer is its
 * `EntityManager` parameter, which that package may not name because `admin`
 * and `storefront` both compile it (FR-034).
 *
 * No entity class leaves by this door, type-only included (D-168).
 */
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * What one candidate warehouse holds for one order line, under the write lock
 * {@link InventoryReservationApplyPort.lockAvailabilityForPlacement} took — a
 * published record and never the managed `stock_levels` row (D-77's first
 * narrowing).
 *
 * `available` is `onHand - reserved` at the moment of the lock, and is `0` for
 * a warehouse that holds no row for the line at all: an absent row and a row at
 * zero are the same answer to *"how many can I promise"*, and the difference —
 * whether an `insert` or an `update` follows — is this module's to know.
 */
export interface PlacementStockSnapshot {
  readonly warehouseId: string;
  readonly available: number;
}

/**
 * What one candidate warehouse holds for one product (and variant) of a
 * basket, under the write lock
 * {@link InventoryReservationApplyPort.lockStockForPlacement} took — the same
 * published record as {@link PlacementStockSnapshot}, keyed by the line it
 * answers, and never the managed `stock_levels` row (D-77's first narrowing).
 *
 * `available` is `onHand - reserved` as the locking read returned it, and `0`
 * for a warehouse that holds no row for the line: an absent row and a row at
 * zero are the same answer to *"how many can I promise"*.
 */
export interface PlacementLineStockSnapshot {
  readonly productId: string;
  readonly variantId: string | null;
  /**
   * The variant of the stock row the line draws on (issue #3558): the line's own, or `null` while
   * the product's variants share its stock. **Two lines with the same product and the same
   * `stockVariantId` draw on the same pieces**, so a caller that plans line by line counts them
   * together under this key, not under `variantId`. Absent from an implementation made before it:
   * the row is then the line's own.
   */
  readonly stockVariantId?: string | null;
  readonly warehouseId: string;
  readonly available: number;
}

/**
 * One order whose allocations {@link InventoryReservationApplyPort.consumeForOrderItems} takes off
 * the stock (issue #3841): its lines, as `orders` holds them, and the source systems that hold a
 * `synced` external reference of it.
 */
export interface StockConsumeOrder {
  readonly orderId: string;
  readonly items: ReadonlyArray<{ orderItemId: string; productId: string; variantId: string | null }>;
  /** The systems with a `synced` external reference on the order; empty when there is none. */
  readonly syncedSystems: readonly string[];
}

/** What consuming one order did. */
export interface StockConsumeOrderResult {
  readonly orderId: string;
  /** Allocations taken off the stock. */
  readonly consumed: number;
  /** Pieces those allocations held. */
  readonly units: number;
  /** Allocations left to a stock synchronisation's next run, untouched. */
  readonly leftToStockRun: number;
  /** Pieces taken off per order line, for the lines that had any. */
  readonly lines: ReadonlyArray<{ orderItemId: string; units: number }>;
}

/**
 * One product's on-hand change made by a consumption, announced after the caller's commit through
 * {@link InventoryReservationApplyPort.announceConsumed}. A published record of the change, which
 * the caller passes back unread.
 */
export interface ConsumedStockChange {
  readonly productId: string;
  readonly warehouseId: string;
  readonly variantId: string | null;
  /** What counted for the product over every warehouse before, and after. */
  readonly before: number;
  readonly after: number;
  readonly cumulativeBefore: number;
  /** What counted in each warehouse before (issue #4013). */
  readonly warehousesBefore?: ReadonlyArray<{ readonly warehouseId: string; readonly onHand: number }>;
}

/**
 * One order {@link InventoryReservationApplyPort.classifySentBeforeUpgrade} asks about (issue #3898): an
 * order in a sent status whose pieces were never taken off the stock, with its lines, the systems that
 * confirmed it, and when it was sent.
 */
export interface SentStockSettlementOrder {
  readonly orderId: string;
  readonly items: ReadonlyArray<{ orderItemId: string; productId: string; variantId: string | null }>;
  /** The systems with a `synced` external reference on the order; empty when there is none. */
  readonly syncedSystems: readonly string[];
  /**
   * When the pieces left: `from` equals `to` when the moment is known exactly, otherwise the earliest
   * and the latest instant it can have been.
   */
  readonly sentWindow: { readonly from: Date; readonly to: Date };
}

/**
 * What the settling of a sent order does with one allocation (issue #3898):
 *
 * - `consume` — takes the pieces off `on_hand` and `reserved`, as a sending does;
 * - `free` — takes them off `reserved` only: `on_hand` already lacks them, and what can be ordered
 *   rises by them;
 * - `left_to_run` — nothing: a stock synchronisation of the warehouse releases it;
 * - `listed` — nothing: what the stock holds cannot be told, and the operator decides.
 */
export type SentStockSettlementOutcome = 'consume' | 'free' | 'left_to_run' | 'listed';

/**
 * Why an allocation has its {@link SentStockSettlementOutcome}.
 *
 * - `left_to_stock_run` — a system that confirmed the order synchronises the warehouse;
 * - `counted_by_hand_after_sent` — a quantity was written by hand, or by a stock file, after the
 *   order could have been sent, and after the warehouse's last stock synchronisation;
 * - `run_snapshot_after_sent` — the last synchronisation read the stock after the pieces left;
 * - `run_snapshot_before_sent` — it read the stock before they left, and completed after;
 * - `run_may_have_left_row` — it read the stock after they left, but the row is a variant's of a
 *   product counted per variant, which a run naming only the product leaves alone;
 * - `run_snapshot_in_sent_window` — it read the stock while they may have been leaving;
 * - `nothing_since_sent` — nothing wrote the quantity since they left;
 * - `history_before_audit` — they may have left before stock files were recorded;
 * - `on_hand_short` — the row holds fewer pieces than the consumes taking from it;
 * - `operator_confirmed` — an operator confirmed that on hand is the shelf count.
 *
 * @extensible unknown values: show the allocation as listed, with the code as its reason.
 */
export type SentStockSettlementReason =
  | 'left_to_stock_run'
  | 'counted_by_hand_after_sent'
  | 'run_snapshot_after_sent'
  | 'run_snapshot_before_sent'
  | 'run_may_have_left_row'
  | 'run_snapshot_in_sent_window'
  | 'nothing_since_sent'
  | 'history_before_audit'
  | 'on_hand_short'
  | 'operator_confirmed';

/**
 * Where an allocation's settling stands: `pending` until it is applied, then `done`; or
 * `changed_since_preview` when the stock or the allocation changed after the preview, or `skipped`.
 * A preview answers `pending` for every allocation.
 */
export type SentStockSettlementState = 'pending' | 'done' | 'changed_since_preview' | 'skipped';

/** One open allocation of a {@link SentStockSettlementOrder}, classified. */
export interface SentStockSettlementItem {
  readonly allocationId: string;
  readonly orderId: string;
  readonly orderItemId: string;
  readonly productId: string;
  /** The order line's variant. */
  readonly variantId: string | null;
  readonly warehouseId: string;
  /** The pieces the allocation holds. */
  readonly units: number;
  readonly outcome: SentStockSettlementOutcome;
  readonly reason: SentStockSettlementReason;
  readonly state: SentStockSettlementState;
  /** The `stock_levels` row `on_hand` comes off: the one the product's stock mode counts; `null` when missing. */
  readonly countedLevelId: string | null;
  /** The row `reserved` comes off: the one the allocation was reserved on; `null` when missing. */
  readonly reservedLevelId: string | null;
}

/**
 * The classified allocations of a settlement as {@link InventoryReservationApplyPort.totalSentBeforeUpgrade}
 * reads them: one entry per product, row pair and outcome is enough, with the pieces summed.
 */
export interface SentStockSettlementMove {
  readonly productId: string;
  readonly countedLevelId: string | null;
  readonly reservedLevelId: string | null;
  readonly outcome: SentStockSettlementOutcome;
  readonly units: number;
}

/**
 * What settling changes of one product, over every warehouse: what counts on hand, what is reserved
 * on any of its rows, and what can be ordered, before and after. `orderableAfter − orderableBefore` is
 * what freeing reservations adds to what can be ordered; a consume adds nothing.
 */
export interface SentStockSettlementProduct {
  readonly productId: string;
  readonly onHandBefore: number;
  readonly onHandAfter: number;
  readonly reservedBefore: number;
  readonly reservedAfter: number;
  readonly orderableBefore: number;
  readonly orderableAfter: number;
}

/** What {@link InventoryReservationApplyPort.totalSentBeforeUpgrade} answers. */
export interface SentStockSettlementTotal {
  /**
   * The counted rows whose consumes take more pieces than they hold: every consume from one of them
   * is `listed`, with the reason `on_hand_short`. Ascending, in lower case.
   */
  readonly shortLevelIds: string[];
  /** One entry per product of a move, ascending by product id, with those consumes left out. */
  readonly products: SentStockSettlementProduct[];
}

/**
 * A cache key for the batches of one settlement (issue #3898): the history of stock files and imports
 * is read once per key and refreshed from its head on every later call, so it never hides a write made
 * after it was read. Any string the caller keeps for one run; the settlement's id is the natural one.
 */
export type SentStockSettlementRunKey = string;

/** One stored item a batch of {@link InventoryReservationApplyPort.settleSentBeforeUpgrade} executes. */
export interface SentStockSettlementPlanItem {
  readonly allocationId: string;
  readonly outcome: SentStockSettlementOutcome;
  readonly reason: SentStockSettlementReason;
  readonly units: number;
  readonly countedLevelId: string | null;
  readonly reservedLevelId: string | null;
  /**
   * When the operator confirmed a listed item as a free (`free`, `operator_confirmed`): it is applied
   * while the rules still list it, on the same rows, and nothing counted the row since this moment.
   * Without it such an item is never applied.
   */
  readonly confirmedAt?: Date | null;
  /**
   * The reason the item was listed for, kept when the operator confirmed it. A line listed as
   * `on_hand_short` is found as a consume under the lock, which is as it was.
   */
  readonly listedReason?: SentStockSettlementReason | null;
}

/** What a batch did with one stored item, and what the rules found for it under the locks. */
export interface SentStockSettlementApplied {
  readonly allocationId: string;
  /**
   * `done` — applied as stored; `changed_since_preview` — the rules found another outcome or other
   * rows, a count or a run wrote the row after the preview, or a consume's row holds fewer pieces now;
   * `skipped` — the allocation is no longer open, or the stored outcome settles nothing.
   */
  readonly state: Exclude<SentStockSettlementState, 'pending'>;
  /** What the rules found under the locks; `null` when the allocation is no longer open. */
  readonly outcome: SentStockSettlementOutcome | null;
  readonly reason: SentStockSettlementReason | null;
  readonly units: number;
}

/** What {@link InventoryReservationApplyPort.settleSentBeforeUpgrade} answers for one batch. */
export interface SentStockSettlementApplyAnswer {
  /** One entry per stored item of the batch, in allocation order. */
  readonly items: SentStockSettlementApplied[];
  /** Per order, its allocations still open after the batch, those left to a stock run not counted. */
  readonly orders: Array<{ readonly orderId: string; readonly openLeft: number }>;
  /** Per product of the batch, its figures as the locks found them and as the batch left them. */
  readonly products: SentStockSettlementProduct[];
}

/**
 * How many pieces of one product a whole settlement took off on hand — the sum over its batches of
 * `onHandBefore − onHandAfter` — as {@link InventoryReservationApplyPort.announceSettled} takes it.
 */
export interface SentStockSettlementChange {
  readonly productId: string;
  readonly onHandTaken: number;
  /**
   * The same pieces per warehouse (issue #4013). Without it a product whose low-stock thresholds are
   * per warehouse is left out of the low-stock message.
   */
  readonly warehouses?: ReadonlyArray<{ readonly warehouseId: string; readonly onHandTaken: number }>;
}

/**
 * Container name: `inventoryReservationApplyPort`. Owner: `inventory`.
 *
 * The stock reservation order placement performs, run on the **caller's**
 * `EntityManager` (D-169). `orders` is the one consumer, and the methods are
 * the four steps of one protocol: lock the candidates of the whole basket
 * ({@link InventoryReservationApplyPort.lockStockForPlacement}), apply each
 * line's plan, record the allocations once the order items exist, and release
 * them if the order is later cancelled.
 *
 * **The seam is not a defect in the design, it *is* the design.**
 * `stock_allocations_order_item_fk` (`stock_allocations.order_item_id` ->
 * `order_items.id`, `on delete restrict`,
 * `inventory/migrations/20260818T081243_inventory_stock_allocation_order_item_fk.ts`)
 * means an allocation row cannot exist before its order item does, and the
 * order items are not committed until placement returns — so a port that opened
 * its own transaction could not satisfy a foreign key against rows it cannot
 * see. The `PESSIMISTIC_WRITE` on `stock_levels` is the other half of the same
 * fact: it has to be held by the transaction that writes the order, or two
 * placements allocate the same unit
 * (`test/contract/orders/place-stock-race.test.ts`), and a `reserved` increment
 * committed separately would survive a placement that then rolled back. A
 * foreign key needs the **table** and never the class (D-169), so that
 * constraint stands while this module publishes no entity class by name.
 *
 * **The policy half is not here, and neither is the read half.** Which
 * warehouse a line is allocated to is `InventoryFulfilmentPlanningPort`, pure
 * over its arguments; the channel → warehouse binding and every standalone
 * stock read are `InventoryStockReadPort`, on this module's own
 * `EntityManager`. Both live in `@endora-commerce/contracts` and stay there. A
 * read handed an `EntityManager` is a write seam re-opened to serve a read
 * (D-169), and `candidatesFor` is the worked example of the difference: it
 * answers the richer question and answers it outside the caller's transaction,
 * which is precisely why it cannot take the lock this port's first method
 * takes.
 *
 * **Owner off:** this module is switchable (`inventory.enabled`), and `orders`
 * declares the edge `degrades-without` rather than binding it —
 * `stock_allocations_order_item_fk` obliges `inventory` to declare `orders`, so
 * the edge cannot be declared back, and an acknowledged edge would keep the
 * bind and make that control unusable, because `orders` is non-deactivatable.
 * So placement asks the effective-state seam for this module's own id once,
 * before the reservation block, and skips it whole; the cancellation path asks
 * the same question before releasing. The literal is deliberately not spelled
 * here: `check-entry-presence`'s tree proof blanks that expression out of the
 * one file of each module that carries it, and a second file carrying it in
 * prose makes that proof ambiguous. With this module off an order is placed without
 * reserving stock and a cancellation releases nothing — which is what
 * `inventory.enabled`'s own description promises an operator, and what the
 * platform did **not** do before D-94.4, when every placement locked
 * `stock_levels`, incremented `reserved` and inserted `stock_allocations` rows
 * with the module switched off (issue #188).
 */
export interface InventoryReservationApplyPort {
  /**
   * Lock the row of every basket line in every candidate warehouse under
   * `PESSIMISTIC_WRITE`, with **one** ordered read, and answer what each holds
   * (issue #2898).
   *
   * The rows are locked ascending by (product, variant with no variant first,
   * warehouse) — the order a stock synchronisation's completion and
   * {@link InventoryReservationApplyPort.releaseForOrderItems} take
   * `stock_levels` rows in, so none of the three waits for a row another holds
   * while holding one that other needs. Every candidate row of every line is
   * locked, whether or not the plan ends up touching it: the lock order has to
   * be fixed before the plan exists. The values are the ones read under the
   * lock, never an earlier read the identity map still holds.
   *
   * One entry per distinct `(productId, variantId)` of `lines` and warehouse of
   * `warehouseIds`, in that lock order; a warehouse with no row for the line
   * answers `available: 0`, and no row is created here. A line listed twice is
   * answered once: what the first of two lines of the same product reserves is
   * the caller's to take off before it plans the second, as the figure is read
   * once. `em` is required and must be inside the caller's open transaction
   * (D-169): the lock is held until the order commits, and
   * {@link InventoryReservationApplyPort.reserveForPlacement} on the same `em`
   * writes to the rows read here without reading them again. Called again on an
   * `em` that has reserved since, it flushes that `em` first, so the answer
   * includes the reservation.
   *
   * A very large basket is read in several statements of at most 1000 lines,
   * issued in the same order, so the bind parameters stay far below
   * PostgreSQL's limit and the lock order holds across them.
   */
  lockStockForPlacement(
    em: EntityManager,
    input: {
      lines: ReadonlyArray<{ productId: string; variantId: string | null }>;
      warehouseIds: readonly string[];
    },
  ): Promise<PlacementLineStockSnapshot[]>;
  /**
   * Lock the line's row in each candidate warehouse under
   * `PESSIMISTIC_WRITE` and answer what each holds.
   *
   * `em` is **required** (D-169). Its one caller was `placeOrder`, which always
   * passed the `EntityManager` its own transaction runs on; an optional
   * parameter is what lets the same method double as a standalone read, and
   * that is a lie about a lock whose whole content is that it is held until the
   * order commits. The standalone read is a different method on a different
   * port and takes no `EntityManager`: `InventoryStockReadPort.candidatesFor`.
   *
   * One entry per requested warehouse, in the order requested, so the caller
   * can zip it against the channel binding it already holds.
   *
   * Placement no longer calls it: locked one line at a time, a basket's rows
   * are not taken in one order. It stays for the deprecation release a stable
   * port method is removed after (`specs/conventions/contract-surface.md`), and
   * answers through the same ordered read as `lockStockForPlacement`.
   *
   * @deprecated since 0.117.0; use {@link InventoryReservationApplyPort.lockStockForPlacement} instead.
   */
  lockAvailabilityForPlacement(
    em: EntityManager,
    input: {
      productId: string;
      variantId: string | null;
      warehouseIds: readonly string[];
    },
  ): Promise<PlacementStockSnapshot[]>;
  /**
   * Apply the allocation plan: raise `reserved` by the planned quantity in each
   * named warehouse, opening a row at `onHand = 0` where the line has none.
   *
   * Runs on the same `em` as the lock above, and is the write that lock exists
   * to protect: a row that lock read is written without being read again, and
   * a row it found absent is opened here. It is not flushed here: the caller's
   * transaction flushes it beside the order items whose foreign key holds the
   * allocation rows, which is the statement order the reservation has always
   * had.
   */
  reserveForPlacement(
    em: EntityManager,
    input: {
      productId: string;
      variantId: string | null;
      allocations: ReadonlyArray<{ warehouseId: string; quantity: number }>;
    },
  ): Promise<void>;
  /**
   * Record one allocation row per `(order item, warehouse)` pair, so an admin
   * can trace fulfilment provenance and so cancellation has something to
   * release.
   *
   * Called **after** the order items are flushed and required to be:
   * `stock_allocations_order_item_fk` is `on delete restrict`, so the row
   * cannot exist before its order item does.
   *
   * `productId` and `variantId` are the order line's (issue #3558): with them
   * the row records which stock row holds the reservation, so its release finds
   * that row even after the product began to count stock per variant. Without
   * them the release falls back to the line's own (product, variant, warehouse).
   */
  recordAllocationsForOrderItems(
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
  ): Promise<void>;
  /**
   * Release every un-released allocation held by the named order items,
   * decrementing each affected `reserved` counter and stamping `released_at`.
   *
   * Idempotent: a second run over the same items releases nothing, because
   * already-released rows are filtered out by `released_at is null`. `em` is
   * the transaction the caller opened for the cancellation — a different
   * transaction from placement's, and required for the same reason: the
   * counter decrement and the `released_at` stamp are one operation.
   *
   * **`em` must be inside an open transaction** (`em.transactional(…)`), since
   * `specs/219-erp-stock-sync/`: the allocations and the stock rows are read
   * `for update`, and MikroORM refuses a pessimistic lock outside a
   * transaction. The allocations are locked ascending by id and the stock rows
   * ascending by (product, variant, warehouse) — the order a stock
   * synchronisation's completion and an order placement take them in.
   *
   * Each allocation is given back to the row it was reserved on, whatever the
   * product's stock is shared by today (issue #3558).
   *
   * The caller passes the line's product and variant because `stock_allocations`
   * records the warehouse and the order item and not the product; resolving it
   * here would mean this module reading `order_items`, which belongs to
   * `orders`.
   *
   * **`syncedSystems`** (issue #3841) — passed for a sent order only: the systems with a `synced`
   * external reference on it. An allocation {@link InventoryReservationApplyPort.consumeForOrderItems}
   * leaves to a stock run is then not released either, and counted in `leftToStockRun`: that
   * system's figure already lacks the pieces, and its next completed run releases the allocation.
   * Absent, every allocation still held is released, as before.
   */
  releaseForOrderItems(
    em: EntityManager,
    input: {
      items: ReadonlyArray<{
        orderItemId: string;
        productId: string;
        variantId: string | null;
      }>;
      syncedSystems?: readonly string[];
    },
  ): Promise<{ released: number; leftToStockRun?: number }>;
  /**
   * Take the pieces of every un-released allocation of the named orders off the stock, because
   * they left the warehouse with the order (issue #3841): `onHand` and `reserved` both go down by
   * the allocation's quantity, each clamped at 0 as the release clamps, and the allocation is
   * stamped `consumed_at` and `released_at` with one instant. What can be ordered,
   * `max(0, onHand − reserved)`, therefore never rises.
   *
   * Once per allocation: an allocation already released — by a cancellation or a stock
   * synchronisation — or already consumed is not touched, and a second run takes nothing.
   *
   * **Left to the stock run.** An allocation is not consumed when its order has a `synced`
   * external reference from a system that has completed a stock synchronisation of the
   * allocation's warehouse: that system's figure already accounts for the order, and its next run
   * releases the allocation.
   *
   * `reserved` comes off the row the allocation was reserved on, and `onHand` off the row the
   * product's stock mode counts — the product's own row while its variants share it — so an order
   * reserved on a variant's row before the upgrade is taken off the stock that counts.
   *
   * **`em` must be inside an open transaction.** The products' stock mode is held shared first, as
   * a placement holds it, then the allocations are locked ascending by id, then the stock rows
   * ascending by (product, variant, warehouse) — the order a placement and a synchronisation's
   * completion take them in. Several orders may be passed at once; the locks are still taken in one
   * statement each.
   *
   * `changes` holds one entry per product whose on-hand changed; pass it to
   * {@link InventoryReservationApplyPort.announceConsumed} once the transaction has committed.
   */
  consumeForOrderItems(
    em: EntityManager,
    input: { orders: readonly StockConsumeOrder[] },
  ): Promise<{ orders: StockConsumeOrderResult[]; changes: ConsumedStockChange[] }>;
  /**
   * Announce what a committed {@link InventoryReservationApplyPort.consumeForOrderItems} changed:
   * one `inventory.adjusted.v1` per product, with what counted before, so a product's low-stock
   * alert fires once for a sending however many allocations it had. Back in stock cannot fire on
   * a decrease.
   */
  announceConsumed(input: { changes: readonly ConsumedStockChange[] }): Promise<void>;
  /**
   * Tells whoever waits for one of these products that an order can take it again (issue #377).
   *
   * Call it **after** the transaction of {@link InventoryReservationApplyPort.releaseForOrderItems}
   * has committed: the messages go out from a queue, which reads the stock itself. It never throws;
   * a message that cannot be sent is in the log.
   */
  announceRelease(input: { productIds: readonly string[] }): Promise<void>;
  /**
   * Classify the open allocations of orders sent without their pieces being taken off the stock —
   * sent before 0.118.0, while `orders.stock.consume_on_sent` was off, or placed straight into a sent
   * status (issue #3898) — by what the stock has been told since each order was sent.
   *
   * Per allocation, in this order: left to the stock run of a system that confirmed the order (the
   * rule {@link InventoryReservationApplyPort.consumeForOrderItems} applies); **listed** when a quantity
   * was written by hand or by a stock file after the order could have been sent and after the
   * warehouse's last completed synchronisation — for a variant's row of a product counted per variant,
   * whatever the synchronisation did, as a run may leave such a row alone; when that synchronisation
   * completed after the order could have been sent, **free** the reservation only if it read the stock
   * after the pieces left (**listed** for such a variant's row), **consume** if it read it before, and
   * **listed** otherwise; with nothing written since, **consume**, or **listed** when the order may
   * have been sent before stock files were recorded. A consume whose counted row is missing is
   * **listed**. A consume takes `on_hand` from the row the product's stock mode counts and `reserved`
   * from the row the allocation was reserved on, as a sending does; both rows are answered.
   *
   * The last rule, that the consumes of a row holding fewer pieces than they take are listed, needs
   * every allocation of the settlement: it is {@link InventoryReservationApplyPort.totalSentBeforeUpgrade}'s.
   *
   * Writes nothing and locks nothing: it answers every allocation as `pending`. `em` is the caller's
   * and needs no transaction; the count history is read through the kernel's audit log, one
   * statement at a time.
   */
  classifySentBeforeUpgrade(
    em: EntityManager,
    input: { orders: readonly SentStockSettlementOrder[]; runKey?: SentStockSettlementRunKey },
  ): Promise<{ items: SentStockSettlementItem[] }>;
  /**
   * The totals of a settlement of sent orders (issue #3898) from all of its classified allocations,
   * summed per product, row pair and outcome: which counted rows hold fewer pieces than their consumes
   * take, and what each product's figures become with those consumes left out — on hand, reserved and
   * what can be ordered, before and after, from the rows as they stand. Writes nothing and locks nothing.
   */
  totalSentBeforeUpgrade(
    em: EntityManager,
    input: { moves: readonly SentStockSettlementMove[] },
  ): Promise<SentStockSettlementTotal>;
  /**
   * Applies one batch of a stored settlement of sent orders (issue #3898), on `em`, which must be in a
   * transaction that has locked the batch's orders `for update`, by id. Takes the products' stock mode
   * shared, the allocations `for update` by id and the products' stock rows in the allocations'
   * warehouses `for update` by (product, variant nulls first, warehouse) — the order every stock writer
   * takes — then classifies `orders` again and writes only what it finds: an item is applied when its
   * allocation is still open, the rules give the stored outcome on the same rows, no count write and no
   * run reached the row after `asOf`, and a consume's row still holds the pieces. A consume takes
   * `on_hand` and `reserved`, clamped at 0; a free takes `reserved` only; both end the allocation. Emits
   * nothing: the caller announces once for the whole settlement, with {@link announceSettled} and, for
   * the products a free made orderable again, {@link announceRelease}.
   */
  settleSentBeforeUpgrade(
    em: EntityManager,
    input: {
      orders: readonly SentStockSettlementOrder[];
      plan: readonly SentStockSettlementPlanItem[];
      asOf: Date;
      runKey?: SentStockSettlementRunKey;
    },
  ): Promise<SentStockSettlementApplyAnswer>;
  /**
   * Tells, once, which products a finished settlement of sent orders took to their low-stock threshold
   * or below (issue #3898): one digest e-mail with the message id
   * `inventory.low-stock-digest:<settlementId>`, so a second call sends nothing new. No per-product
   * event; a product whose on hand did not fall is left out.
   */
  announceSettled(
    em: EntityManager,
    input: { settlementId: string; changes: readonly SentStockSettlementChange[] },
  ): Promise<void>;
}
