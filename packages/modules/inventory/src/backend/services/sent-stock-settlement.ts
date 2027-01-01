import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  SentStockSettlementItem,
  SentStockSettlementMove,
  SentStockSettlementOrder,
  SentStockSettlementOutcome,
  SentStockSettlementProduct,
  SentStockSettlementReason,
  SentStockSettlementTotal,
} from '../../ports/index.js';
import { consumeFromLevel } from './stock-consumption.js';
import { isLeftToStockRun, readStockSyncSources } from './stock-run-ownership.js';
import { perVariantProducts } from './stock-scope.js';

/**
 * Issue #3898 — settling the stock of orders sent without their pieces being taken off: sent before
 * 0.118.0, while `orders.stock.consume_on_sent` was off, or placed straight into a sent status. Their
 * pieces are still counted in `on_hand` and `reserved` unless something has corrected the stock
 * since, and that is what this reads: the count history of each row, and the warehouse's last stock
 * synchronisation.
 *
 * **What writes a count, and what records it.** A count write is anything that sets `on_hand` to a
 * figure somebody read off the shelf:
 *
 * | Writer | Record | Reaches |
 * | --- | --- | --- |
 * | `stock_level.adjust` | audit, `object_id = <product>:<warehouse>`; no entry for an unchanged value | the product in the warehouse, any variant |
 * | `stock_level.split_product_stock`, `stock_level.share_product_stock` | audit, `object_id = <product>` | the product in every warehouse |
 * | `stock_level.bulk_import` | audit, `state_after.warehouseId` | every row of the warehouse |
 * | `inventory.stock_levels.import` | audit, `state_after.warehouseIds`; absent, every warehouse | every row of those warehouses |
 * | a stock synchronisation | `stock_syncs`: `snapshot_at`, `completed_at` | every product row of a product whose variants share stock: a full run sets what it leaves out to 0 (#3888). **Not every row of a product counted per variant**: a run that names only the product's own SKU, with a quantity above 0, leaves its variants' rows alone (`planVariants`), and what a run named is deleted with its session — so a run is never known to have written such a row |
 *
 * `stock_levels.updated_at` says nothing: a reservation, a release and a run's release all move it.
 * The audit log is never deleted; a run's completion is read from `stock_syncs`, whose retention
 * always keeps the newest completed run of each warehouse — the one run the rules need. Runs exist
 * since 0.117.0, long after the audit floor, so nothing a run follows is unrecorded.
 *
 * **The audit floor.** Stock files left no entry before
 * `Migration20260818T081243InventoryStockAllocationOrderItemFk`; its `executed_at` is the floor, as
 * the shared-variant migration takes it (`20261227T170500_inventory_shared_variant_stock.ts`).
 */

/** The first migration written after stock files began to leave an audit entry. */
export const FILES_AUDITED_SINCE = 'Migration20260818T081243InventoryStockAllocationOrderItemFk';

/** What the rules know of one open allocation. */
export interface SettlementFacts {
  readonly allocationId: string;
  readonly orderId: string;
  readonly orderItemId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly warehouseId: string;
  readonly units: number;
  /** The earliest and the latest instant the order can have been sent; equal when exact. */
  readonly sentFrom: Date;
  readonly sentTo: Date;
  /** A system that confirmed the order synchronises the allocation's warehouse. */
  readonly leftToRun: boolean;
  /** The row `on_hand` comes off: {@link levelKey} of the row the product's stock mode counts. */
  readonly countedKey: string;
  /** Whether that row exists; a missing one holds nothing to take off. */
  readonly countedRowExists: boolean;
  /** Whether that row is a variant's own, of a product counted per variant, which a run may leave alone. */
  readonly countedPerVariant: boolean;
  /** The latest count write that reached that row, or `null` when none did. */
  readonly lastCountWrite: Date | null;
}

/** The newest completed stock synchronisation of a warehouse. */
export interface CompletedRun {
  readonly snapshotAt: Date;
  readonly completedAt: Date;
}

export interface ClassifyContext {
  runOf(warehouseId: string): CompletedRun | null;
  /** When stock files began to be recorded; `null` when it cannot be read, which tells nothing. */
  readonly auditFloor: Date | null;
}

export interface Classification {
  readonly allocationId: string;
  readonly outcome: SentStockSettlementOutcome;
  readonly reason: SentStockSettlementReason;
}

/**
 * Rules 1–4 of design §3, in their order, for every allocation; answered in the order of `facts`.
 * Rule 5 needs every consume of a row, which a batch does not see: it is {@link shortCountedRows}'s,
 * over the whole settlement.
 *
 * 1. Left to a stock run (`stock-run-ownership.ts`).
 * 2. A count write at or after the earliest moment of the sending, and after the last run: listed.
 *    For a variant's row of a product counted per variant, whatever the run did: a run is never known
 *    to have written such a row, so it cannot be taken to have overwritten the count.
 * 3. A run that completed at or after it: free when its snapshot is after the latest moment, consume
 *    when it is before the earliest, listed otherwise. A variant's row of a product counted per
 *    variant is listed instead of freed — the run may have left it holding the pieces — and consumed
 *    when the snapshot is before: whether the run wrote it or not, it still holds them.
 * 4. Nothing written since: listed when the sending may predate the audit floor, else consume.
 *
 * A consume whose counted row is missing is listed as short at once: the row holds nothing.
 */
export function classifySentAllocations(facts: readonly SettlementFacts[], context: ClassifyContext): Classification[] {
  return facts.map((fact): Classification => {
    const classification = firstFour(fact, context);
    if (classification.outcome === 'consume' && !fact.countedRowExists && fact.units > 0) {
      return { allocationId: fact.allocationId, outcome: 'listed', reason: 'on_hand_short' };
    }
    return { allocationId: fact.allocationId, ...classification };
  });
}

function firstFour(
  fact: SettlementFacts,
  context: ClassifyContext,
): { outcome: SentStockSettlementOutcome; reason: SentStockSettlementReason } {
  if (fact.leftToRun) return { outcome: 'left_to_run', reason: 'left_to_stock_run' };
  const lo = fact.sentFrom.getTime();
  const hi = fact.sentTo.getTime();
  const run = context.runOf(fact.warehouseId);
  const written = fact.lastCountWrite?.getTime() ?? null;
  if (written !== null && written >= lo && (fact.countedPerVariant || run === null || written > run.completedAt.getTime())) {
    return { outcome: 'listed', reason: 'counted_by_hand_after_sent' };
  }
  if (run !== null && run.completedAt.getTime() >= lo) {
    const snapshot = run.snapshotAt.getTime();
    if (snapshot > hi) {
      return fact.countedPerVariant ? { outcome: 'listed', reason: 'run_may_have_left_row' } : { outcome: 'free', reason: 'run_snapshot_after_sent' };
    }
    if (snapshot < lo) return { outcome: 'consume', reason: 'run_snapshot_before_sent' };
    return { outcome: 'listed', reason: 'run_snapshot_in_sent_window' };
  }
  if (context.auditFloor === null || lo < context.auditFloor.getTime()) {
    return { outcome: 'listed', reason: 'history_before_audit' };
  }
  return { outcome: 'consume', reason: 'nothing_since_sent' };
}

/**
 * Rule 5: the counted rows whose consumes, over every move of the settlement, take more pieces than
 * the row holds. Every consume of such a row is listed — together, as no one of them can be told to
 * be the one the shelf lacks.
 */
export function shortCountedRows(moves: readonly SentStockSettlementMove[], onHandOf: (levelId: string) => number): Set<string> {
  const taken = new Map<string, number>();
  for (const move of moves) {
    if (move.outcome !== 'consume' || move.countedLevelId === null) continue;
    const key = move.countedLevelId.toLowerCase();
    taken.set(key, (taken.get(key) ?? 0) + move.units);
  }
  return new Set([...taken].filter(([levelId, units]) => onHandOf(levelId) < units).map(([levelId]) => levelId));
}

/**
 * The totals of a settlement from its moves: rule 5, then what each product's figures become with
 * the consumes of a short row left out. A product whose rows are all gone is answered at zero.
 */
export function totalSentSettlement(
  rows: readonly SettlementRow[],
  perVariant: ReadonlySet<string>,
  moves: readonly SentStockSettlementMove[],
): SentStockSettlementTotal {
  const onHand = new Map(rows.map((row) => [row.id.toLowerCase(), row.onHand]));
  const short = shortCountedRows(moves, (levelId) => onHand.get(levelId) ?? 0);
  const applied = moves.filter((move) => !(move.outcome === 'consume' && move.countedLevelId !== null && short.has(move.countedLevelId.toLowerCase())));
  const rowIds = new Map(rows.map((row) => [row.id.toLowerCase(), row.id]));
  const products = settledFigures(
    rows,
    perVariant,
    applied.map((move) => ({
      outcome: move.outcome,
      units: move.units,
      countedRowId: move.countedLevelId === null ? null : (rowIds.get(move.countedLevelId.toLowerCase()) ?? null),
      reservedRowId: move.reservedLevelId === null ? null : (rowIds.get(move.reservedLevelId.toLowerCase()) ?? null),
    })),
  );
  const answered = new Set(products.map((product) => product.productId.toLowerCase()));
  for (const move of moves) {
    if (answered.has(move.productId.toLowerCase())) continue;
    answered.add(move.productId.toLowerCase());
    products.push({ productId: move.productId, onHandBefore: 0, onHandAfter: 0, reservedBefore: 0, reservedAfter: 0, orderableBefore: 0, orderableAfter: 0 });
  }
  products.sort((a, b) => compareIds(a.productId, b.productId));
  return { shortLevelIds: [...short].sort(), products };
}

/** The earliest of `dates`, or `null` for none; a loop, as a spread overflows the stack on a large set. */
export function earliestOf(dates: Iterable<Date>): Date | null {
  let earliest: Date | null = null;
  for (const date of dates) if (earliest === null || date < earliest) earliest = date;
  return earliest;
}

/** One `stock_levels` row as the figures are computed from it. */
export interface SettlementRow {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly warehouseId: string;
  readonly onHand: number;
  readonly reserved: number;
  readonly retired: boolean;
}

/** One allocation's change, on the rows it takes from; a missing row takes nothing. */
export interface SettlementMove {
  readonly outcome: SentStockSettlementOutcome;
  readonly units: number;
  readonly countedRowId: string | null;
  readonly reservedRowId: string | null;
}

/**
 * What each product of `rows` counts before and after `moves`, applied in their order as the
 * settling would apply them: a consume takes `on_hand` off the counted row and `reserved` off the row
 * the allocation was reserved on, both clamped at 0 (`consumeFromLevel`); a free takes `reserved`
 * only, clamped likewise. What can be ordered is summed per warehouse and stock as
 * `orderableStockRows` sums it, never below 0 in a warehouse. `perVariant` holds the products that
 * count stock per variant, in lower case.
 */
export function settledFigures(
  rows: readonly SettlementRow[],
  perVariant: ReadonlySet<string>,
  moves: readonly SettlementMove[],
): SentStockSettlementProduct[] {
  const after = new Map(rows.map((row) => [row.id, { ...row }]));
  for (const move of moves) {
    if (move.outcome !== 'consume' && move.outcome !== 'free') continue;
    const counted = move.countedRowId ? after.get(move.countedRowId) : undefined;
    const reservedOn = move.reservedRowId ? after.get(move.reservedRowId) : undefined;
    if (move.outcome === 'consume') {
      const left = consumeFromLevel({ onHand: counted?.onHand ?? 0, reserved: reservedOn?.reserved ?? 0 }, move.units);
      if (counted) counted.onHand = left.onHand;
      if (reservedOn) reservedOn.reserved = left.reserved;
    } else if (reservedOn) {
      reservedOn.reserved = Math.max(0, reservedOn.reserved - move.units);
    }
  }

  const byProduct = new Map<string, { before: SettlementRow[]; after: SettlementRow[] }>();
  for (const row of rows) {
    const entry = byProduct.get(row.productId) ?? { before: [], after: [] };
    entry.before.push(row);
    entry.after.push(after.get(row.id)!);
    byProduct.set(row.productId, entry);
  }
  return [...byProduct]
    .sort(([a], [b]) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0))
    .map(([productId, entry]) => {
      const isPerVariant = perVariant.has(productId.toLowerCase());
      const before = figuresOf(entry.before, isPerVariant);
      const settled = figuresOf(entry.after, isPerVariant);
      return {
        productId,
        onHandBefore: before.onHand,
        onHandAfter: settled.onHand,
        reservedBefore: before.reserved,
        reservedAfter: settled.reserved,
        orderableBefore: before.orderable,
        orderableAfter: settled.orderable,
      };
    });
}

/** A row that counts: `countedRows` in `stock-scope.ts`, over one product's rows. */
const counts = (row: SettlementRow, isPerVariant: boolean): boolean => !row.retired && (row.variantId === null) === !isPerVariant;

function figuresOf(rows: readonly SettlementRow[], isPerVariant: boolean): { onHand: number; reserved: number; orderable: number } {
  let onHand = 0;
  let reserved = 0;
  const buckets = new Map<string, { counted: boolean; onHand: number; reserved: number }>();
  for (const row of rows) {
    const isCounted = counts(row, isPerVariant);
    if (isCounted) onHand += row.onHand;
    reserved += row.reserved;
    // A product counted per variant draws on its variants' own rows only; a shared one takes the
    // reservations of every row of the product in the warehouse off the product row.
    if (isPerVariant && !isCounted) continue;
    const key = `${row.warehouseId.toLowerCase()}|${isPerVariant ? (row.variantId ?? '').toLowerCase() : ''}`;
    const bucket = buckets.get(key) ?? { counted: false, onHand: 0, reserved: 0 };
    bucket.counted ||= isCounted;
    if (isCounted) bucket.onHand += row.onHand;
    bucket.reserved += row.reserved;
    buckets.set(key, bucket);
  }
  let orderable = 0;
  for (const bucket of buckets.values()) orderable += Math.max(0, bucket.counted ? bucket.onHand - bucket.reserved : 0);
  return { onHand, reserved, orderable };
}

/** `(product, variant, warehouse)` as one key, in lower case. */
export const levelKey = (productId: string, variantId: string | null, warehouseId: string): string =>
  `${productId}|${variantId ?? ''}|${warehouseId}`.toLowerCase();

const jsonIds = (ids: Iterable<string>): string => JSON.stringify([...new Set([...ids].map((id) => id.toLowerCase()))]);
const compareIds = (a: string, b: string): number => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);

interface AllocationRow {
  id: string;
  order_item_id: string;
  warehouse_id: string;
  stock_level_id: string | null;
  quantity: number;
}

interface LevelRow {
  id: string;
  product_id: string;
  variant_id: string | null;
  warehouse_id: string;
  on_hand: number;
  reserved: number;
  retired: boolean;
}

/**
 * {@link InventoryReservationApplyPort.classifySentBeforeUpgrade}: rules 1–4 for every open
 * allocation of `orders`, with the two rows each would take from. Reads only and takes no lock; a
 * handful of statements whatever the number of orders, the ids going in as one JSON array each, and
 * one at a time.
 */
export async function classifySentBatch(
  em: EntityManager,
  audit: CountWriteAudit,
  orders: readonly SentStockSettlementOrder[],
  cache?: CountWriteCache,
): Promise<SentStockSettlementItem[]> {
  return (await classifyInDetail(em, audit, orders, cache)).items;
}

/** What an apply checks besides the outcome: the latest count write on the row, and the warehouse's last run. */
export interface ClassifiedDetail {
  readonly lastCountWrite: Date | null;
  readonly runCompletedAt: Date | null;
}

/** {@link classifySentBatch}, with what the rules read for each item, by lower-case allocation id. */
export async function classifyInDetail(
  em: EntityManager,
  audit: CountWriteAudit,
  orders: readonly SentStockSettlementOrder[],
  cache?: CountWriteCache,
): Promise<{ items: SentStockSettlementItem[]; detail: Map<string, ClassifiedDetail> }> {
  const nothing = { items: [], detail: new Map<string, ClassifiedDetail>() };
  const lineByItem = new Map<string, { order: SentStockSettlementOrder; productId: string; variantId: string | null; orderItemId: string }>();
  for (const order of orders) {
    for (const item of order.items) {
      lineByItem.set(item.orderItemId.toLowerCase(), { order, productId: item.productId, variantId: item.variantId, orderItemId: item.orderItemId });
    }
  }
  if (lineByItem.size === 0) return nothing;

  const allocations = (await em.execute(
    `select a."id", a."order_item_id", a."warehouse_id", a."stock_level_id", a."quantity"
       from "stock_allocations" a
      where a."order_item_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and a."released_at" is null
      order by a."id"`,
    [jsonIds(lineByItem.keys())],
  )) as AllocationRow[];
  const open = allocations.flatMap((allocation) => {
    const line = lineByItem.get(allocation.order_item_id.toLowerCase());
    return line ? [{ allocation, line }] : [];
  });
  if (open.length === 0) return nothing;

  const productIds = [...new Set(open.map(({ line }) => line.productId.toLowerCase()))];
  const warehouseIds = [...new Set(open.map(({ allocation }) => allocation.warehouse_id.toLowerCase()))];
  const perVariant = new Set([...(await perVariantProducts(em, productIds))].map((id) => id.toLowerCase()));
  const rows = await readRows(em, productIds);
  const rowById = new Map(rows.map((row) => [row.id.toLowerCase(), row]));
  const rowByKey = new Map(rows.map((row) => [levelKey(row.productId, row.variantId, row.warehouseId), row]));

  const sources = await readStockSyncSources(
    em,
    orders.flatMap((order) => order.syncedSystems),
    open.map(({ allocation }) => allocation.warehouse_id),
  );
  const since = earliestOf(open.map(({ line }) => line.order.sentWindow.from))!;
  const history = await readCountHistory(em, audit, productIds, warehouseIds, since, cache);

  // The two rows of an allocation, as `consumeForOrderItems` takes them: `reserved` off the row it
  // was reserved on, else its line's own; `on_hand` off the row the product's stock mode counts.
  const placed = open.map(({ allocation, line }) => {
    const reservedOn = allocation.stock_level_id
      ? rowById.get(allocation.stock_level_id.toLowerCase())
      : rowByKey.get(levelKey(line.productId, line.variantId, allocation.warehouse_id));
    const countedVariant = line.variantId !== null && perVariant.has(line.productId.toLowerCase()) ? line.variantId : null;
    const countedKey = levelKey(line.productId, countedVariant, allocation.warehouse_id);
    return { allocation, line, reservedOn, countedKey, countedVariant, counted: rowByKey.get(countedKey) };
  });

  const facts: SettlementFacts[] = placed.map(({ allocation, line, countedKey, countedVariant, counted }) => ({
    allocationId: allocation.id,
    orderId: line.order.orderId,
    orderItemId: line.orderItemId,
    productId: line.productId,
    variantId: line.variantId,
    warehouseId: allocation.warehouse_id,
    units: Number(allocation.quantity),
    sentFrom: line.order.sentWindow.from,
    sentTo: line.order.sentWindow.to,
    leftToRun: isLeftToStockRun(allocation.warehouse_id, line.order.syncedSystems, sources),
    countedKey,
    countedRowExists: counted !== undefined,
    countedPerVariant: countedVariant !== null,
    lastCountWrite: history.lastWrite(line.productId, allocation.warehouse_id),
  }));
  const classified = classifySentAllocations(facts, {
    runOf: (warehouseId) => history.runs.get(warehouseId.toLowerCase()) ?? null,
    auditFloor: history.auditFloor,
  });

  const detail = new Map(
    facts.map((fact) => [
      fact.allocationId.toLowerCase(),
      { lastCountWrite: fact.lastCountWrite, runCompletedAt: history.runs.get(fact.warehouseId.toLowerCase())?.completedAt ?? null },
    ]),
  );
  const items: SentStockSettlementItem[] = facts.map((fact, index) => ({
    allocationId: fact.allocationId,
    orderId: fact.orderId,
    orderItemId: fact.orderItemId,
    productId: fact.productId,
    variantId: fact.variantId,
    warehouseId: fact.warehouseId,
    units: fact.units,
    outcome: classified[index]!.outcome,
    reason: classified[index]!.reason,
    state: 'pending',
    countedLevelId: placed[index]!.counted?.id ?? null,
    reservedLevelId: placed[index]!.reservedOn?.id ?? null,
  }));
  return { items, detail };
}

/**
 * {@link InventoryReservationApplyPort.totalSentBeforeUpgrade}: rule 5 and the figures, over the
 * moves of a whole settlement, from the rows as they stand.
 */
export async function totalSentMoves(em: EntityManager, moves: readonly SentStockSettlementMove[]): Promise<SentStockSettlementTotal> {
  if (moves.length === 0) return { shortLevelIds: [], products: [] };
  const productIds = [...new Set(moves.map((move) => move.productId.toLowerCase()))];
  const perVariant = new Set([...(await perVariantProducts(em, productIds))].map((id) => id.toLowerCase()));
  return totalSentSettlement(await readRows(em, productIds), perVariant, moves);
}

/** Every `stock_levels` row of the products. */
async function readRows(em: EntityManager, productIds: readonly string[]): Promise<SettlementRow[]> {
  const levels = (await em.execute(
    `select "id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", ("retired_at" is not null) as "retired"
       from "stock_levels" where "product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
    [JSON.stringify(productIds)],
  )) as LevelRow[];
  return levels.map((level) => ({
    id: level.id,
    productId: level.product_id,
    variantId: level.variant_id,
    warehouseId: level.warehouse_id,
    onHand: Number(level.on_hand),
    reserved: Number(level.reserved),
    retired: level.retired,
  }));
}

/** What the count history says about a set of products and warehouses. */
interface CountHistory {
  /** The latest count write that reached the product's rows in the warehouse. */
  lastWrite(productId: string, warehouseId: string): Date | null;
  /** The newest completed run of each warehouse, by lower-case id. */
  readonly runs: ReadonlyMap<string, CompletedRun>;
  readonly auditFloor: Date | null;
}

/** What {@link readCountWrites} asks the kernel's audit log: by ids, and one action newest first. */
export type CountWriteAudit = Pick<AuditPort, 'findByObjectIds' | 'query'>;

/** Ids asked per audit read, so that no statement names an unbounded number of them. */
const IDS_PER_AUDIT_READ = 500;
/** Entries read per page of one action, newest first: the most the audit log answers at once. */
const ENTRIES_PER_AUDIT_PAGE = 500;

/** One stock file or import as the cache keeps it: when, its position in the log, and what it reached. */
interface FileWrite {
  readonly at: Date;
  readonly position: { readonly actedAt: Date; readonly id: string };
  /** Lower-case warehouse ids; `null` for an import of an older version, which may have written every one. */
  readonly warehouses: ReadonlyArray<string | null>;
}

/** What the cache holds of one action's entries. */
interface FileHistory {
  readonly writes: FileWrite[];
  readonly ids: Set<string>;
  /** The newest entry read. */
  newest: { actedAt: Date; id: string } | null;
  /** The oldest entry read, where a read further back carries on. */
  oldest: { actedAt: Date; id: string } | null;
  /** Everything from this instant on has been read; `null` when the log was read to its start. */
  coveredFrom: Date | null;
}

/**
 * How far behind the newest entry read a refresh reads again. An entry is stamped when its
 * transaction writes it and is seen when that transaction commits, so one that commits after a newer
 * one was read is up to this much older than it, and still read.
 */
const COMMIT_OVERLAP_MS = 5 * 60_000;

/**
 * The stock files and imports of the audit log, kept across the batches of one run (issue #3898):
 * they are not addressed by product, so without it every batch would read them all again.
 *
 * **It never hides a write made after it was filled.** Every read refreshes it from the head of the
 * log, newest first, down to {@link COMMIT_OVERLAP_MS} behind the newest entry it holds, so a file
 * written during the run — also under the apply's locks — is seen by the next batch. A batch that asks
 * from further back than it holds reads on from where it stopped. Hand counts, splits and shares are
 * addressed by product and read per batch, never kept.
 */
export class CountWriteCache {
  readonly #histories = new Map<string, FileHistory>();

  /** The writes of `action` from `since` on, after reading what is new and, if need be, what is older. */
  async writesOf(
    audit: CountWriteAudit,
    action: string,
    warehousesOf: (stateAfter: Record<string, unknown> | null) => Array<string | null>,
    since: Date,
  ): Promise<readonly FileWrite[]> {
    let history = this.#histories.get(action);
    const take = (entry: { id: string; actedAt: Date; stateAfter?: Record<string, unknown> | null }): void => {
      if (history!.ids.has(entry.id)) return;
      history!.ids.add(entry.id);
      const at = new Date(entry.actedAt);
      history!.writes.push({
        at,
        position: { actedAt: entry.actedAt, id: entry.id },
        warehouses: warehousesOf((entry.stateAfter ?? null) as Record<string, unknown> | null).map((id) => (id === null ? null : id.toLowerCase())),
      });
      if (history!.newest === null || at > new Date(history!.newest.actedAt)) history!.newest = { actedAt: entry.actedAt, id: entry.id };
    };
    /** Reads newest first from `after` until an entry before `until`, or the start of the log; answers whether it reached the start. */
    const read = async (after: { actedAt: Date; id: string } | undefined, until: Date): Promise<boolean> => {
      for (;;) {
        const page = await audit.query({ action, limit: ENTRIES_PER_AUDIT_PAGE, ...(after ? { after } : {}) });
        for (const entry of page) take(entry);
        const last = page[page.length - 1];
        if (last !== undefined) {
          const position = { actedAt: last.actedAt, id: last.id };
          if (history!.oldest === null || new Date(last.actedAt) < new Date(history!.oldest.actedAt)) history!.oldest = position;
        }
        if (last === undefined || page.length < ENTRIES_PER_AUDIT_PAGE) return true;
        if (new Date(last.actedAt) < until) return false;
        after = { actedAt: last.actedAt, id: last.id };
      }
    };

    if (!history) {
      history = { writes: [], ids: new Set(), newest: null, oldest: null, coveredFrom: since };
      this.#histories.set(action, history);
      if (await read(undefined, since)) history.coveredFrom = null;
    } else {
      // What is new: from the head down to a little behind the newest entry held.
      const newest = history.newest;
      // Holding none, that is down to where it has read from.
      await read(
        undefined,
        newest !== null ? new Date(new Date(newest.actedAt).getTime() - COMMIT_OVERLAP_MS) : (history.coveredFrom ?? new Date(-8.64e15)),
      );
      // What is older than held, when this batch asks from before it.
      if (history.coveredFrom !== null && since < history.coveredFrom) {
        const reachedStart = history.oldest === null ? await read(undefined, since) : await read(history.oldest, since);
        history.coveredFrom = reachedStart ? null : since;
      }
    }
    return history.writes.filter((write) => write.at >= since);
  }
}

/**
 * The latest count write of each product in each warehouse, as the audit log records it: a hand
 * count (`stock_level.adjust`, object `<product>:<warehouse>`, so every row of the product there), a
 * split or share of the product's stock (every row of the product), a stock file (its warehouse) and
 * a stock import (the warehouses it names; an entry of an older version names none and may have
 * written every one).
 *
 * The log is the kernel's, so it is asked through its port, outside the caller's transaction: what
 * it holds is committed, and a preview takes no lock. Files and imports are not addressed by product,
 * so they are read newest first and only back to `since` — a write before the earliest moment any of
 * the orders could have been sent changes no classification — and, given a {@link CountWriteCache},
 * once per run.
 */
export async function readCountWrites(
  audit: CountWriteAudit,
  productIds: readonly string[],
  warehouseIds: readonly string[],
  since: Date,
  cache: CountWriteCache = new CountWriteCache(),
): Promise<{ lastWrite(productId: string, warehouseId: string): Date | null }> {
  const latest = new Map<string, Date>();
  const note = (key: string, at: Date): void => {
    const current = latest.get(key);
    if (current === undefined || at > current) latest.set(key, at);
  };
  // An id is recorded as its writer was given it; both cases, so that neither is missed.
  const bothCases = (ids: Iterable<string>): string[] => [...new Set([...ids].flatMap((id) => [id.toLowerCase(), id.toUpperCase()]))];
  const byIds = async (action: string, ids: readonly string[], keyOf: (objectId: string) => string): Promise<void> => {
    for (let start = 0; start < ids.length; start += IDS_PER_AUDIT_READ) {
      const entries = await audit.findByObjectIds({ action, objectType: 'stock_level', objectIds: ids.slice(start, start + IDS_PER_AUDIT_READ) });
      for (const entry of entries) note(keyOf(entry.objectId.toLowerCase()), new Date(entry.actedAt));
    }
  };

  const pairs = productIds.flatMap((productId) => warehouseIds.map((warehouseId) => `${productId}:${warehouseId}`));
  await byIds('stock_level.adjust', bothCases(pairs), (objectId) => `row:${objectId}`);
  for (const action of ['stock_level.split_product_stock', 'stock_level.share_product_stock']) {
    await byIds(action, bothCases(productIds), (objectId) => `product:${objectId}`);
  }

  const wanted = new Set(warehouseIds.map((id) => id.toLowerCase()));
  const filesOf: Record<string, (stateAfter: Record<string, unknown> | null) => Array<string | null>> = {
    'stock_level.bulk_import': (state) => (typeof state?.['warehouseId'] === 'string' ? [state['warehouseId']] : []),
    'inventory.stock_levels.import': (state) => {
      const named = state?.['warehouseIds'];
      return Array.isArray(named) ? named.filter((id): id is string => typeof id === 'string') : [null];
    },
  };
  for (const [action, warehousesOf] of Object.entries(filesOf)) {
    for (const write of await cache.writesOf(audit, action, warehousesOf, since)) {
      for (const warehouseId of write.warehouses) {
        if (warehouseId === null) note('file:*', write.at);
        else if (wanted.has(warehouseId)) note(`file:${warehouseId}`, write.at);
      }
    }
  }

  return {
    lastWrite: (productId, warehouseId) => {
      const dates = [
        latest.get(`row:${productId}:${warehouseId}`.toLowerCase()),
        latest.get(`product:${productId}`.toLowerCase()),
        latest.get(`file:${warehouseId}`.toLowerCase()),
        latest.get('file:*'),
      ];
      return dates.reduce<Date | null>((max, date) => (date !== undefined && (max === null || date > max) ? date : max), null);
    },
  };
}

/**
 * The latest count write per product and warehouse ({@link readCountWrites}), the newest completed
 * run per warehouse and the audit floor.
 */
async function readCountHistory(
  em: EntityManager,
  audit: CountWriteAudit,
  productIds: readonly string[],
  warehouseIds: readonly string[],
  since: Date,
  cache?: CountWriteCache,
): Promise<CountHistory> {
  const writes = await readCountWrites(audit, productIds, warehouseIds, since, cache);
  const runs = (await em.execute(
    `select distinct on (s."warehouse_id") lower(s."warehouse_id"::text) as "warehouse", s."snapshot_at", s."completed_at"
       from "stock_syncs" s
      where s."status" = 'completed' and s."completed_at" is not null
        and s."warehouse_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)
      order by s."warehouse_id", s."snapshot_at" desc`,
    [JSON.stringify(warehouseIds)],
  )) as Array<{ warehouse: string; snapshot_at: Date | string; completed_at: Date | string }>;
  const [floor] = (await em.execute(
    `select min("executed_at") as "executed_at" from "mikro_orm_migrations" where "name" = ?`,
    [FILES_AUDITED_SINCE],
  )) as Array<{ executed_at: Date | string | null }>;

  return {
    lastWrite: writes.lastWrite,
    runs: new Map(
      runs.map((run) => [run.warehouse, { snapshotAt: new Date(run.snapshot_at), completedAt: new Date(run.completed_at) }]),
    ),
    auditFloor: floor?.executed_at ? new Date(floor.executed_at) : null,
  };
}
