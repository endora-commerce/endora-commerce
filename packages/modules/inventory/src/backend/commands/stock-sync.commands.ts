import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  STOCK_SYNC_RETENTION_DAYS,
  STOCK_SYNC_TTL_MINUTES,
  STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX,
  type OrderItemSyncedReference,
  type StockSyncSkuList,
  type StockSyncVariantStock,
  type StockSyncStatus,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { DEFAULT_WAREHOUSE_ID, Warehouse } from '../entities/warehouse.entity.js';
import { StockSync } from '../entities/stock-sync.entity.js';
import { countedRows, lockProductsForRun, perVariantProducts, switchToPerVariant, type PerVariantSwitch } from '../services/stock-scope.js';
import type { StockLevelChange } from './stock-level.commands.js';
import { recordStockSyncSource } from '../services/stock-run-ownership.js';

/**
 * The full stock synchronisation's Commands (`specs/219-erp-stock-sync/`,
 * Constitution XIII): `stock_sync.start`, `stock_sync.stage_batch`,
 * `stock_sync.complete` and `stock_sync.expire`.
 *
 * **Only the completion is audited** (FR-021). The other three write the
 * session and its staged rows, which change no stock and are their own record:
 * the `stock_syncs` row says when a run started, what it received and how it
 * ended. They run as Commands anyway, so every write of this module goes
 * through the bus and its middleware; each answers `skipAudit`.
 *
 * **A refusal that has to persist is returned, not thrown.** A thrown refusal
 * rolls the Command's transaction back, and with it a status the refusal
 * itself depends on — an expired session found by a batch would be refused as
 * expired and stay `open` in the table. So a Command that finds an expired
 * session closes it and *answers* the refusal; the service throws it after
 * the commit. A refusal that writes nothing (an unknown session, a missing
 * batch, a duplicate SKU) is thrown as usual, which is also what keeps the
 * session open for the caller to send what is missing (FR-004).
 *
 * The SQL is set-based and on the Command's transactional `em`: a completion
 * touches every product-level row of a warehouse, and a row-at-a-time ORM
 * write of five thousand levels does not fit SC-001.
 */
export const STOCK_SYNC_START_ACTION = 'stock_sync.start';
export const STOCK_SYNC_STAGE_BATCH_ACTION = 'stock_sync.stage_batch';
export const STOCK_SYNC_COMPLETE_ACTION = 'stock_sync.complete';
export const STOCK_SYNC_EXPIRE_ACTION = 'stock_sync.expire';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** The most a `stock_levels.on_hand` holds; a sum of quantities may exceed it. */
const POSTGRES_INT_MAX = 2_147_483_647;

/** A refusal a Command answers after a write it must keep (see the file header). */
export interface StockSyncRefusal {
  readonly refused: 'not_open';
  readonly status: StockSyncStatus;
}

/** The session row, as the locking read answers it. */
interface SessionRow {
  id: string;
  warehouse_id: string;
  status: StockSyncStatus;
  snapshot_at: Date;
  source_system: string | null;
  expires_at: Date;
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.STOCK_SYNC_NOT_FOUND, 'Stock synchronisation not found.');
}

/** `select … for update` on the session, so a batch cannot land in a session being completed. */
async function lockSession(em: EntityManager, syncId: string): Promise<SessionRow> {
  const rows = (await em.execute(
    `select "id", "warehouse_id", "status", "snapshot_at", "source_system", "expires_at"
       from "stock_syncs" where "id" = ? for update`,
    [syncId],
  )) as SessionRow[];
  const row = rows[0];
  if (!row) throw notFound();
  return row;
}

/** What a completion adds to the session row it closes. */
interface CompletionCounts {
  batchCount: number;
  changed: number;
  zeroed: number;
  releasedAllocations: number;
  variantStock: StockSyncVariantStock;
}

/**
 * Takes a session out of `open`: writes what it received — and, for a
 * completion, what it changed — onto its row, then deletes its staged items
 * (FR-025).
 *
 * **One statement on the session row, never two.** A start that waits on the
 * session's row lock while its holder updates that row a second time in the
 * same transaction deadlocks with it in PostgreSQL (`while locking tuple` —
 * reproduced by the concurrency cases of the contract suite when a completion
 * wrote its counts in a statement of their own).
 */
async function closeSession(
  em: EntityManager,
  syncId: string,
  status: Exclude<StockSyncStatus, 'open'>,
  now: Date,
  completion: CompletionCounts | null = null,
): Promise<void> {
  await em.execute(
    `update "stock_syncs" s
        set "status" = ?,
            "finished_at" = ?,
            "completed_at" = ?,
            "batch_count" = ?,
            "changed_count" = ?,
            "zeroed_count" = ?,
            "released_allocations_count" = ?,
            "variant_stock" = ?::jsonb,
            "received_batches" = coalesce(agg."batches", '[]'::jsonb),
            "received_count" = coalesce(agg."received", 0),
            "recognised_count" = coalesce(agg."recognised", 0),
            "unknown_count" = coalesce(agg."unknown", 0),
            "unknown_skus" = coalesce(unk."skus", '[]'::jsonb)
       from (select jsonb_agg(distinct "batch_number" order by "batch_number") as "batches",
                    count(*)::int as "received",
                    count("product_id")::int as "recognised",
                    (count(*) - count("product_id"))::int as "unknown"
               from "stock_sync_items" where "sync_id" = ?) agg,
            (select jsonb_agg(u."sku" order by u."sku") as "skus"
               from (select "sku" from "stock_sync_items"
                      where "sync_id" = ? and "product_id" is null
                      order by "sku" limit ${STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX}) u) unk
      where s."id" = ?`,
    [
      status,
      now,
      completion ? now : null,
      completion?.batchCount ?? null,
      completion?.changed ?? 0,
      completion?.zeroed ?? 0,
      completion?.releasedAllocations ?? 0,
      completion ? JSON.stringify(completion.variantStock) : null,
      syncId,
      syncId,
      syncId,
    ],
  );
  await em.execute(`delete from "stock_sync_items" where "sync_id" = ?`, [syncId]);
}

/**
 * The warehouse row, `for no key update` — the lock a start and a completion
 * of one warehouse serialise on (FR-008). `no key update` rather than `update`:
 * it conflicts with itself and with a write of the row, but not with the
 * `key share` a new `stock_levels` row takes on its warehouse, so an order
 * placement opening a level is never queued behind a synchronisation for it.
 */
async function lockWarehouse(
  em: EntityManager,
  where: { id: string } | { code: string },
): Promise<{ id: string; code: string } | null> {
  const rows = (await em.execute(
    `select "id", "code" from "warehouses" where ${'id' in where ? '"id"' : '"code"'} = ? for no key update`,
    ['id' in where ? where.id : where.code],
  )) as Array<{ id: string; code: string }>;
  return rows[0] ?? null;
}

/** The latest snapshot a completed run of the warehouse holds, or `null`. */
async function lastCompletedSnapshot(em: EntityManager, warehouseId: string): Promise<Date | null> {
  const rows = (await em.execute(
    `select max("snapshot_at") as "snapshot_at" from "stock_syncs"
      where "warehouse_id" = ? and "status" = 'completed'`,
    [warehouseId],
  )) as Array<{ snapshot_at: Date | null }>;
  return rows[0]?.snapshot_at ? new Date(rows[0].snapshot_at) : null;
}

/** Expires a session found open past its deadline; `true` when it did (FR-007). */
async function expireIfDue(em: EntityManager, row: SessionRow, now: Date): Promise<boolean> {
  if (row.status !== 'open' || new Date(row.expires_at).getTime() > now.getTime()) return false;
  await closeSession(em, row.id, 'expired', now);
  return true;
}

// ---------------------------------------------------------------------------
// stock_sync.start
// ---------------------------------------------------------------------------

export interface StockSyncStartValues {
  syncId: string;
  snapshotAt: Date;
  warehouseCode: string | null;
  sourceSystem: string | null;
  apiKeyId: string | null;
  now: Date;
}

export interface StockSyncStartResult {
  sync: StockSync;
  warehouseCode: string;
}

/**
 * `stock_sync.start` — opens a session on one warehouse.
 *
 * In order: the warehouse is locked, which serialises this with another start
 * and with a completion of the same warehouse — a completion takes the same
 * lock first, so the check that follows reads what a completion that held it
 * committed; `snapshotAt` is held to the last completed run of it; finished
 * sessions past retention are deleted, except the newest completed run of
 * each warehouse, which anchors that check (FR-025); every open session past
 * its deadline, of any warehouse, is expired; the open session of this
 * warehouse is superseded (FR-008) — locked first, so a batch in flight lands
 * before the supersession or is refused after it; and the new session is
 * inserted.
 *
 * Lock order, shared with the completion: warehouse, then session. A batch
 * and a status read take the session alone.
 */
export function makeStartStockSyncCommand(values: StockSyncStartValues): Command<StockSyncStartResult> {
  return {
    action: STOCK_SYNC_START_ACTION,
    objectType: 'stock_sync',
    objectId: values.syncId,
    run: async ({ em }) => {
      const warehouse = await lockWarehouse(
        em,
        values.warehouseCode === null ? { id: DEFAULT_WAREHOUSE_ID } : { code: values.warehouseCode },
      );
      if (!warehouse) throw new HttpError(404, ERROR_CODES.WAREHOUSE_NOT_FOUND, 'Warehouse not found.');

      const lastSnapshotAt = await lastCompletedSnapshot(em, warehouse.id);
      if (lastSnapshotAt !== null && values.snapshotAt.getTime() <= lastSnapshotAt.getTime()) {
        throw new HttpError(
          422,
          ERROR_CODES.STOCK_SYNC_SNAPSHOT_INVALID,
          `snapshotAt must be later than the last completed synchronisation of this warehouse (${lastSnapshotAt.toISOString()}).`,
          { lastSnapshotAt: lastSnapshotAt.toISOString() },
        );
      }

      // FR-025 — the newest completed run of each warehouse stays whatever its
      // age: it is what the check above, and the operator's "last
      // synchronisation", read.
      await em.execute(
        `delete from "stock_syncs"
          where "status" <> 'open' and "finished_at" < ?
            and "id" not in (select distinct on ("warehouse_id") "id" from "stock_syncs"
                              where "status" = 'completed'
                              order by "warehouse_id", "snapshot_at" desc)`,
        [new Date(values.now.getTime() - STOCK_SYNC_RETENTION_DAYS * DAY_MS)],
      );

      const open = (await em.execute(
        `select "id", "warehouse_id", "status", "snapshot_at", "source_system", "expires_at"
           from "stock_syncs"
          where "status" = 'open' and ("expires_at" <= ? or "warehouse_id" = ?)
          order by "id" for update`,
        [values.now, warehouse.id],
      )) as SessionRow[];
      for (const row of open) {
        if (await expireIfDue(em, row, values.now)) continue;
        await closeSession(em, row.id, 'superseded', values.now);
      }

      const sync = em.create(StockSync, {
        id: values.syncId,
        warehouseId: warehouse.id,
        status: 'open',
        snapshotAt: values.snapshotAt,
        sourceSystem: values.sourceSystem,
        apiKeyId: values.apiKeyId,
        startedAt: values.now,
        expiresAt: new Date(values.now.getTime() + STOCK_SYNC_TTL_MINUTES * MINUTE_MS),
      });
      await em.persist(sync).flush();
      return { result: { sync, warehouseCode: warehouse.code }, skipAudit: true };
    },
  };
}

// ---------------------------------------------------------------------------
// stock_sync.stage_batch
// ---------------------------------------------------------------------------

/** One item of a batch, its SKU already resolved and its quantity clamped. */
export interface StagedItem {
  sku: string;
  quantity: number;
  /** The product the SKU belongs to: its own SKU, or the SKU of its variant `variantId`. */
  productId: string | null;
  variantId: string | null;
}

export interface StockSyncStageBatchValues {
  syncId: string;
  batchNumber: number;
  items: readonly StagedItem[];
  now: Date;
}

/**
 * `stock_sync.stage_batch` — replaces one batch's staged items (FR-002,
 * FR-003). A SKU another batch of the session already holds is refused, with
 * the SKUs named, before anything is written (FR-010).
 */
export function makeStageStockSyncBatchCommand(
  values: StockSyncStageBatchValues,
): Command<StockSyncRefusal | { staged: true }> {
  return {
    action: STOCK_SYNC_STAGE_BATCH_ACTION,
    objectType: 'stock_sync',
    objectId: values.syncId,
    run: async ({ em }) => {
      const row = await lockSession(em, values.syncId);
      if (await expireIfDue(em, row, values.now)) {
        return { result: { refused: 'not_open', status: 'expired' }, skipAudit: true };
      }
      if (row.status !== 'open') return { result: { refused: 'not_open', status: row.status }, skipAudit: true };

      const skus = JSON.stringify(values.items.map((item) => item.sku));
      const elsewhere = (await em.execute(
        `select "sku" from "stock_sync_items"
          where "sync_id" = ? and "batch_number" <> ?
            and "sku" in (select jsonb_array_elements_text(?::jsonb))
          order by "sku"`,
        [values.syncId, values.batchNumber, skus],
      )) as Array<{ sku: string }>;
      if (elsewhere.length > 0) throw duplicateSkus(elsewhere.map((r) => r.sku));

      await em.execute(`delete from "stock_sync_items" where "sync_id" = ? and "batch_number" = ?`, [
        values.syncId,
        values.batchNumber,
      ]);
      await em.execute(
        `insert into "stock_sync_items" ("id", "sync_id", "batch_number", "sku", "quantity", "product_id", "variant_id")
         select gen_random_uuid(), ?, ?, x."sku", x."quantity", x."product_id", x."variant_id"
           from jsonb_to_recordset(?::jsonb) as x("sku" text, "quantity" int, "product_id" uuid, "variant_id" uuid)`,
        [
          values.syncId,
          values.batchNumber,
          JSON.stringify(
            values.items.map((item) => ({
              sku: item.sku,
              quantity: item.quantity,
              product_id: item.productId,
              variant_id: item.variantId,
            })),
          ),
        ],
      );
      return { result: { staged: true }, skipAudit: true };
    },
  };
}

/** `422 STOCK_SYNC_DUPLICATE_SKU`, naming the SKUs (FR-010). */
export function duplicateSkus(skus: readonly string[]): HttpError {
  const named = [...new Set(skus)].sort();
  return new HttpError(
    422,
    ERROR_CODES.STOCK_SYNC_DUPLICATE_SKU,
    `A SKU may appear once in a synchronisation: ${named.slice(0, 20).join(', ')}${named.length > 20 ? ', …' : ''}.`,
    { skus: named },
  );
}

// ---------------------------------------------------------------------------
// stock_sync.complete
// ---------------------------------------------------------------------------

export interface StockSyncCompleteValues {
  syncId: string;
  batchCount: number;
  apiKeyId: string | null;
  now: Date;
  /**
   * FR-016 — of these order lines, the ones whose order the session's source
   * system had accepted by `snapshotAt`. `orders`' answer, through its port.
   */
  syncedLines: (system: string, orderItemIds: readonly string[], notAfter: Date) => Promise<OrderItemSyncedReference[]>;
  /** Issue #3558 — the products and the variants they have now. `catalog`'s answer, through its port. */
  variantsOfProducts: (productIds: readonly string[]) => Promise<ProductVariants[]>;
}

export interface ProductVariants {
  productId: string;
  sku: string;
  variants: Array<{ id: string; sku: string }>;
}

export type StockSyncCompleteResult =
  | StockSyncRefusal
  | {
      refused?: undefined;
      alreadyCompleted: boolean;
      changes: StockLevelChange[];
      /** What each product named by its variants' SKUs had in all warehouses, for the low-stock check. */
      variantTotals: Array<{ productId: string; warehouseId: string; before: number; after: number; ofVariants: true }>;
      /** The products this run made count stock per variant, whose deleted variants' rows are retired after the commit (issue #3793). */
      switched: string[];
      /** The products a reservation of which was released. */
      releasedProducts: string[];
    };

/** What a run does with the products it named by the SKUs of their variants (issue #3558). */
interface VariantPlan {
  /** The variants whose quantity is used. */
  variantIds: string[];
  /** The products whose variants' stock this run sets: a variant it left out gets 0. */
  productIds: string[];
  /** Of those, the products whose variants share their stock until this run. */
  toSwitch: string[];
  /**
   * Products that go on sharing their stock, although the run named variants of them and not the
   * product: it gets the sum of what they have.
   */
  shared: Array<{ product_id: string; quantity: number }>;
  /** Products that go on sharing their stock, by SKU: some variant is missing from the run. */
  partial: string[];
  /** The same, by SKU: another warehouse has stock of the product, which would count nowhere. */
  stockElsewhere: string[];
  variantsNotInRun: string[];
  skuByProduct: Map<string, string>;
  /** One named variant of each product that switches. */
  anyVariant: Map<string, string>;
}

/**
 * Decides, under the lock that holds each product's stock mode, whose quantities count. What the run
 * left out counts as nothing, for a variant as for a product (FR-005a):
 *
 * - a product that counts stock per variant takes the quantities of the variants named, and the
 *   others get 0. All get 0 when the run left the product out altogether, or named only its own SKU
 *   with the quantity 0;
 * - a product with shared stock takes them only when the run names every variant it has and no other
 *   warehouse has stock of the product, and counts per variant from then on. Otherwise it goes on
 *   sharing its stock, because a switch would sell out the variants left out in every warehouse, or
 *   what another warehouse has, for good. It gets the quantity sent under its own SKU, or else the
 *   sum of the variants named.
 */
async function planVariants(em: EntityManager, values: StockSyncCompleteValues, warehouseId: string): Promise<VariantPlan> {
  const plan: VariantPlan = {
    variantIds: [],
    productIds: [],
    toSwitch: [],
    shared: [],
    partial: [],
    stockElsewhere: [],
    variantsNotInRun: [],
    skuByProduct: new Map(),
    anyVariant: new Map(),
  };
  const rows = (await em.execute(
    `select "product_id", "variant_id", "quantity" from "stock_sync_items" where "sync_id" = ? and "variant_id" is not null`,
    [values.syncId],
  )) as Array<{ product_id: string; variant_id: string; quantity: number }>;
  const named = new Map(rows.map((row) => [row.variant_id, Number(row.quantity)]));
  const productIds = [...new Set(rows.map((row) => row.product_id))];
  const nothingLeft = (
    (await em.execute(
      `select distinct sl."product_id" from "stock_levels" sl
        where sl."warehouse_id" = ? and sl."variant_id" is not null and sl."retired_at" is null and ${PER_VARIANT('sl')}
          and not exists (select 1 from "stock_sync_items" i
                           where i."sync_id" = ? and i."product_id" = sl."product_id"
                             and (i."variant_id" is not null or i."quantity" > 0))`,
      [warehouseId, values.syncId],
    )) as Array<{ product_id: string }>
  ).map((row) => row.product_id);
  if (productIds.length + nothingLeft.length === 0) return plan;
  await lockProductsForRun(em, { toSwitch: productIds, toRead: nothingLeft });
  // Asked again under the lock: an operator may have returned a product to shared stock meanwhile.
  const perVariant = await perVariantProducts(em, [...productIds, ...nothingLeft]);
  plan.productIds.push(...nothingLeft.filter((id) => perVariant.has(id)));
  if (rows.length === 0) return plan;
  const elsewhere = new Set(
    (
      (await em.execute(
        `select distinct "product_id" from "stock_levels"
          where "variant_id" is null and "on_hand" > 0 and "warehouse_id" <> ?
            and "product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
        [warehouseId, JSON.stringify(productIds)],
      )) as Array<{ product_id: string }>
    ).map((row) => row.product_id),
  );
  const namedItself = new Set(
    (
      (await em.execute(
        `select "product_id" from "stock_sync_items"
          where "sync_id" = ? and "variant_id" is null and "product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)`,
        [values.syncId, JSON.stringify(productIds)],
      )) as Array<{ product_id: string }>
    ).map((row) => row.product_id),
  );
  for (const { productId, sku, variants } of await values.variantsOfProducts(productIds)) {
    plan.skuByProduct.set(productId, sku);
    const inRun = variants.filter((variant) => named.has(variant.id));
    const partial = inRun.length < Math.max(1, variants.length);
    if (!perVariant.has(productId) && (partial || elsewhere.has(productId))) {
      if (!namedItself.has(productId)) {
        const sum = inRun.reduce((total, variant) => total + named.get(variant.id)!, 0);
        plan.shared.push({ product_id: productId, quantity: Math.min(sum, POSTGRES_INT_MAX) });
      }
      (partial ? plan.partial : plan.stockElsewhere).push(sku);
      continue;
    }
    plan.productIds.push(productId);
    plan.variantIds.push(...inRun.map((variant) => variant.id));
    if (perVariant.has(productId)) plan.variantsNotInRun.push(...variants.filter((v) => !named.has(v.id)).map((v) => v.sku));
    else {
      plan.toSwitch.push(productId);
      plan.anyVariant.set(productId, inRun[0]!.id);
    }
  }
  return plan;
}

/** The pieces of each product that count, over all warehouses. */
async function countedTotals(em: EntityManager, productIds: readonly string[]): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const rows = (await em.execute(
    `select product_id, sum(on_hand) as on_hand from stock_levels sl
      where product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) and ${countedRows('sl')} group by product_id`,
    [JSON.stringify(productIds)],
  )) as Array<{ product_id: string; on_hand: string }>;
  const totals = new Map(productIds.map((id) => [id, 0]));
  for (const row of rows) totals.set(row.product_id, Number(row.on_hand));
  return totals;
}

function skuList(skus: readonly string[]): StockSyncSkuList {
  return { count: skus.length, skus: [...skus].sort().slice(0, STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX) };
}

/** The condition that the product of the row `alias` counts stock per variant. */
const PER_VARIANT = (alias: string): string =>
  `exists (select 1 from "inventory_per_variant_products" pv where pv."product_id" = ${alias}."product_id")`;

/**
 * `stock_sync.complete` — applies the staged stock to the warehouse in this
 * one transaction (FR-005, SC-002).
 *
 * 1. The session's warehouse is locked, then the session — the order a start
 *    takes them in — and the session is held to being open, to not having been
 *    overtaken by a completed run with a later snapshot (FR-008), to being
 *    complete (FR-004) and to having recognised a product (FR-009). A
 *    completed session answers as it did, and writes nothing (FR-006).
 * 2. The products named by the SKUs of their variants are locked, as an operator's write of one
 *    variant locks its product, and it is decided whose quantities count (issue #3558,
 *    {@link planVariants}). The warehouse stays first, here and in a start only: nobody who holds a
 *    product, a reservation or a stock row asks for the lock this takes on it.
 * 3. The reservations the run may release or move are locked by id — before
 *    the stock levels, which is the order an order cancellation takes them in —
 *    and `orders` is asked which of their lines the ERP already holds (FR-016).
 * 4. The stock rows the run writes are locked, which serialises this with order
 *    placement and with a cancellation's release. All three take `stock_levels`
 *    rows ascending by (product, variant, warehouse), so none waits for a row
 *    another holds while holding one that other needs. Products of which every
 *    variant was named begin to count stock per variant.
 * 5. A row is opened for each product or variant named that has none and a
 *    quantity above 0; every product-level row gets its quantity — the sum of the
 *    variants named, for a product that shares its stock and was not named itself —
 *    or 0 when the synchronisation left the product out (FR-005a). Every variant
 *    named gets its own, and one that was left out 0. Only `on_hand` is written.
 * 6. The allocations of 3. are released and their `reserved` taken off,
 *    relative to the locked row (FR-015, FR-016).
 * 7. The session is closed with its counts; the staged items go. A run that names its source
 *    system records it in `stock_sync_sources` for the warehouse (issue #3841). An allocation a
 *    sent order already consumed is released by nobody: it is not `released_at is null` in 3.
 *
 * Audited when it changed a level or released an allocation (FR-021).
 */
export function makeCompleteStockSyncCommand(values: StockSyncCompleteValues): Command<StockSyncCompleteResult> {
  return {
    action: STOCK_SYNC_COMPLETE_ACTION,
    objectType: 'stock_sync',
    objectId: values.syncId,
    run: async ({ em }) => {
      // The warehouse first, as a start takes it: read without a lock, it can
      // only be the session's own — a session never changes warehouse.
      const located = (await em.execute(`select "warehouse_id" from "stock_syncs" where "id" = ?`, [
        values.syncId,
      ])) as Array<{ warehouse_id: string }>;
      if (!located[0]) throw notFound();
      await lockWarehouse(em, { id: located[0].warehouse_id });
      const row = await lockSession(em, values.syncId);
      if (row.status === 'completed') {
        return { result: { alreadyCompleted: true, changes: [], variantTotals: [], switched: [], releasedProducts: [] }, skipAudit: true };
      }
      if (await expireIfDue(em, row, values.now)) {
        return { result: { refused: 'not_open', status: 'expired' }, skipAudit: true };
      }
      if (row.status !== 'open') return { result: { refused: 'not_open', status: row.status }, skipAudit: true };

      // FR-008, the completion's own guard: a run with an older snapshot than a
      // completed one would overwrite newer stock. A start refuses such a run
      // under the same warehouse lock, so this answers a state nothing writes
      // today — and closes the session as superseded rather than apply it.
      const overtaking = await lastCompletedSnapshot(em, row.warehouse_id);
      if (overtaking !== null && overtaking.getTime() >= new Date(row.snapshot_at).getTime()) {
        await closeSession(em, row.id, 'superseded', values.now);
        return { result: { refused: 'not_open', status: 'superseded' }, skipAudit: true };
      }

      const received = (await em.execute(
        `select distinct "batch_number" from "stock_sync_items" where "sync_id" = ? order by "batch_number"`,
        [values.syncId],
      )) as Array<{ batch_number: number }>;
      const receivedSet = new Set(received.map((r) => Number(r.batch_number)));
      const missingBatches: number[] = [];
      for (let n = 1; n <= values.batchCount; n += 1) if (!receivedSet.has(n)) missingBatches.push(n);
      const unexpectedBatches = [...receivedSet].filter((n) => n > values.batchCount).sort((a, b) => a - b);
      if (missingBatches.length > 0 || unexpectedBatches.length > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.STOCK_SYNC_INCOMPLETE,
          describeIncomplete(values.batchCount, missingBatches, unexpectedBatches),
          { batchCount: values.batchCount, missingBatches, unexpectedBatches },
        );
      }

      const counted = (await em.execute(
        `select count(*)::int as "received", count("product_id")::int as "recognised"
           from "stock_sync_items" where "sync_id" = ?`,
        [values.syncId],
      )) as Array<{ received: number; recognised: number }>;
      if (Number(counted[0]?.recognised ?? 0) === 0) {
        throw new HttpError(
          422,
          ERROR_CODES.STOCK_SYNC_EMPTY,
          'The synchronisation recognised no product, so completing it would set the whole warehouse to 0. Nothing was changed.',
          { received: Number(counted[0]?.received ?? 0) },
        );
      }

      const warehouseId = row.warehouse_id;
      const snapshotAt = new Date(row.snapshot_at);

      // 2. Issue #3558 — the products named by the SKUs of their variants. Their lock comes before
      // every row, as in a placement and in an operator's write of one variant.
      const plan = await planVariants(em, values, warehouseId);

      // 3. The reservations this run may release or move, by id and before any stock row: the order
      // an order cancellation takes them in.
      const held = (await em.execute(
        `select a."id", a."order_item_id" from "stock_allocations" a
          where a."released_at" is null
            and ((? and a."warehouse_id" = ?)
                 or a."stock_level_id" in (select sl."id" from "stock_levels" sl
                                            where sl."variant_id" is null
                                              and sl."product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)))
          order by a."id" for update of a`,
        [row.source_system !== null, warehouseId, JSON.stringify(plan.toSwitch)],
      )) as Array<{ id: string; order_item_id: string }>;
      // FR-016 — the lines the ERP's figure already contains.
      const lines =
        row.source_system === null || held.length === 0
          ? []
          : await values.syncedLines(row.source_system, [...new Set(held.map((a) => a.order_item_id))], snapshotAt);
      const lineById = new Map(lines.map((line) => [line.orderItemId, line]));
      const contained = held.filter((a) => lineById.has(a.order_item_id)).map((a) => a.id);

      // 4. Every stock row this run writes, in one statement and in the order placement and release
      // take them (see above): the product-level rows of the warehouse, the rows of every variant
      // it sets, the rows the reservations above are on, and all rows of a product that switches.
      await em.execute(
        `select "id" from "stock_levels"
          where ("warehouse_id" = ?
                 and ("variant_id" is null or "product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)))
             or "product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)
             or "id" in (select a."stock_level_id" from "stock_allocations" a
                          where a."id" in (select (jsonb_array_elements_text(?::jsonb))::uuid))
          order by "product_id", "variant_id" nulls first, "warehouse_id" for update`,
        [
          warehouseId,
          JSON.stringify(plan.productIds),
          JSON.stringify(plan.toSwitch),
          JSON.stringify(contained),
        ],
      );
      const switched = await switchToPerVariant(em, plan.toSwitch);
      const totalsBefore = await countedTotals(em, plan.productIds);
      for (const product of switched) totalsBefore.set(product.productId, product.countedBefore);

      // 5a. A row for each product and variant named that has none and something to hold. The
      // quantity of a product that counts per variant is used nowhere, so it is not written.
      await em.execute(
        `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
         select gen_random_uuid(), i."product_id", i."variant_id", ?, 0, 0, ?, ?
           from (select distinct "product_id", "variant_id" from "stock_sync_items"
                  where "sync_id" = ? and "product_id" is not null and "quantity" > 0) i
          where case when i."variant_id" is null then not ${PER_VARIANT('i')}
                     else i."variant_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) end
            and not exists (select 1 from "stock_levels" sl
                             where sl."warehouse_id" = ? and sl."variant_id" is not distinct from i."variant_id"
                               and sl."product_id" = i."product_id")
         on conflict do nothing`,
        [warehouseId, values.now, values.now, values.syncId, JSON.stringify(plan.variantIds), warehouseId],
      );
      if (plan.shared.length > 0) {
        await em.execute(
          `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
           select gen_random_uuid(), i."product_id", null, ?, 0, 0, ?, ?
             from jsonb_to_recordset(?::jsonb) as i("product_id" uuid, "quantity" int)
            where i."quantity" > 0
              and not exists (select 1 from "stock_levels" sl
                               where sl."warehouse_id" = ? and sl."variant_id" is null and sl."product_id" = i."product_id")
           on conflict do nothing`,
          [warehouseId, values.now, values.now, JSON.stringify(plan.shared), warehouseId],
        );
      }

      // 5b. Every product-level row: its quantity, or 0 when the product was left out altogether.
      // Statements keyed by an index each (`stock_levels_product_id_index`,
      // `stock_sync_items_sync_product_index`), so the plan does not depend on
      // statistics the staged rows have not had time to get: one statement over
      // a joined CTE took 8 s for 5000 products on a nested loop. The self-join
      // on the primary key is what returns the value before the update.
      type ChangedRow = { product_id: string; variant_id: string | null; before: number; after: number };
      const named = (await em.execute(
        `update "stock_levels" sl
            set "on_hand" = i."quantity", "updated_at" = ?
           from "stock_levels" old, "stock_sync_items" i
          where i."sync_id" = ? and i."product_id" is not null and i."variant_id" is null
            and sl."product_id" = i."product_id" and sl."warehouse_id" = ? and sl."variant_id" is null
            and old."id" = sl."id" and old."on_hand" <> i."quantity" and not ${PER_VARIANT('sl')}
         returning sl."product_id", null as "variant_id", old."on_hand" as "before", sl."on_hand" as "after"`,
        [values.now, values.syncId, warehouseId],
      )) as ChangedRow[];
      const summed =
        plan.shared.length === 0
          ? []
          : ((await em.execute(
              `update "stock_levels" sl
                  set "on_hand" = i."quantity", "updated_at" = ?
                 from "stock_levels" old, jsonb_to_recordset(?::jsonb) as i("product_id" uuid, "quantity" int)
                where sl."product_id" = i."product_id" and sl."warehouse_id" = ? and sl."variant_id" is null
                  and old."id" = sl."id" and old."on_hand" <> i."quantity"
               returning sl."product_id", null as "variant_id", old."on_hand" as "before", sl."on_hand" as "after"`,
              [values.now, JSON.stringify(plan.shared), warehouseId],
            )) as ChangedRow[]);
      const zeroed = (await em.execute(
        `update "stock_levels" sl
            set "on_hand" = 0, "updated_at" = ?
           from "stock_levels" old
          where old."id" = sl."id" and sl."warehouse_id" = ? and sl."variant_id" is null and old."on_hand" <> 0
            and not ${PER_VARIANT('sl')}
            and not exists (select 1 from "stock_sync_items" i
                             where i."sync_id" = ? and i."product_id" = sl."product_id")
         returning sl."product_id", null as "variant_id", old."on_hand" as "before", 0 as "after"`,
        [values.now, warehouseId, values.syncId],
      )) as ChangedRow[];
      // 5c. The variants that have nothing here, according to the run: it left them out, or their product.
      const zeroedVariants =
        plan.productIds.length === 0
          ? []
          : ((await em.execute(
              `update "stock_levels" sl
                  set "on_hand" = 0, "updated_at" = ?
                 from "stock_levels" old
                where old."id" = sl."id" and sl."warehouse_id" = ? and sl."variant_id" is not null and sl."retired_at" is null
                  and old."on_hand" <> 0 and sl."product_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)
                  and sl."variant_id" not in (select (jsonb_array_elements_text(?::jsonb))::uuid)
               returning sl."product_id", sl."variant_id", old."on_hand" as "before", 0 as "after"`,
              [values.now, warehouseId, JSON.stringify(plan.productIds), JSON.stringify(plan.variantIds)],
            )) as ChangedRow[]);
      // 5d. The variants named.
      const ofVariants =
        plan.variantIds.length === 0
          ? []
          : ((await em.execute(
              `update "stock_levels" sl
                  set "on_hand" = i."quantity", "updated_at" = ?
                 from "stock_levels" old, "stock_sync_items" i
                where i."sync_id" = ? and i."variant_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid)
                  and sl."product_id" = i."product_id" and sl."warehouse_id" = ? and sl."variant_id" = i."variant_id"
                  and old."id" = sl."id" and old."on_hand" <> i."quantity"
               returning sl."product_id", sl."variant_id", old."on_hand" as "before", sl."on_hand" as "after"`,
              [values.now, values.syncId, JSON.stringify(plan.variantIds), warehouseId],
            )) as ChangedRow[]);

      // 6. FR-016 — release, relative to the rows this transaction holds. Only from a row whose
      // quantity the ERP answers for in this run. That is every row but those of the variants of a
      // product that counts per variant and that the run named only by its own SKU: their quantity
      // was not used, they kept theirs, and the reservation goes on counting.
      let releasedAllocations = 0;
      let releasedProducts: string[] = [];
      if (contained.length > 0) {
        const positions = (await em.execute(
          `select a."id", a."order_item_id", a."quantity", sl."product_id", sl."variant_id"
             from "stock_allocations" a left join "stock_levels" sl on sl."id" = a."stock_level_id"
            where a."id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and a."warehouse_id" = ?`,
          [JSON.stringify(contained), warehouseId],
        )) as Array<{ id: string; order_item_id: string; quantity: number; product_id: string | null; variant_id: string | null }>;
        // A reservation that names no row was made on the row of its line's own product and variant.
        const placed = positions.map((a) => {
          const line = lineById.get(a.order_item_id)!;
          const onRow = a.product_id !== null;
          return {
            id: a.id,
            quantity: Number(a.quantity),
            product_id: onRow ? a.product_id! : line.productId,
            variant_id: onRow ? a.variant_id : line.variantId,
          };
        });
        const perVariant = await perVariantProducts(em, placed.map((a) => a.product_id));
        const answeredFor = new Set(plan.productIds);
        const releasable = placed.filter(
          (a) => a.variant_id === null || !perVariant.has(a.product_id) || answeredFor.has(a.product_id),
        );
        const released = (await em.execute(
          `update "stock_allocations" set "released_at" = ?
            where "id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and "released_at" is null
           returning "id"`,
          [values.now, JSON.stringify(releasable.map((a) => a.id))],
        )) as Array<{ id: string }>;
        releasedAllocations = released.length;
        if (released.length > 0) releasedProducts = [...new Set(releasable.map((a) => a.product_id))];
        if (released.length > 0) {
          await em.execute(
            `update "stock_levels" sl
                set "reserved" = greatest(0, sl."reserved" - r."quantity"), "updated_at" = ?
               from (select x."product_id", x."variant_id", sum(x."quantity")::int as "quantity"
                       from jsonb_to_recordset(?::jsonb) as x("product_id" uuid, "variant_id" uuid, "quantity" int)
                      group by x."product_id", x."variant_id") r
              where sl."warehouse_id" = ? and sl."variant_id" is not distinct from r."variant_id" and sl."product_id" = r."product_id"`,
            [values.now, JSON.stringify(releasable), warehouseId],
          );
        }
      }

      // 7. Close with the counts.
      const changedCount = named.length + summed.length + ofVariants.length;
      const zeroedCount = zeroed.length + zeroedVariants.length;
      const variantStock = await reportVariants(em, values.syncId, plan);
      await closeSession(em, values.syncId, 'completed', values.now, {
        batchCount: values.batchCount,
        changed: changedCount,
        zeroed: zeroedCount,
        releasedAllocations,
        variantStock,
      });
      // Issue #3841 — the source system now synchronises this warehouse: an allocation here of an
      // order it confirmed is left to its runs, and not taken off the stock when the order is sent.
      if (row.source_system !== null) await recordStockSyncSource(em, row.source_system, warehouseId, values.now);

      const change = (c: ChangedRow): StockLevelChange => ({
        productId: c.product_id,
        warehouseId,
        variantId: c.variant_id,
        before: Number(c.before),
        after: Number(c.after),
      });
      const changes: StockLevelChange[] = [
        ...[...named, ...summed, ...zeroed].map(change),
        ...announceVariants([...ofVariants, ...zeroedVariants].map(change), switched, totalsBefore, warehouseId, plan),
      ];
      const totalsAfter = await countedTotals(em, plan.productIds);
      const variantTotals = plan.productIds.map((productId) => ({
        productId,
        // A run changes one warehouse, and a product that it switches had stock in no other.
        warehouseId,
        before: totalsBefore.get(productId) ?? 0,
        after: totalsAfter.get(productId) ?? 0,
        ofVariants: true as const,
      }));
      const result: StockSyncCompleteResult = {
        alreadyCompleted: false,
        changes,
        variantTotals,
        switched: switched.map((product) => product.productId),
        releasedProducts,
      };
      if (changes.length === 0 && releasedAllocations === 0) return { result, skipAudit: true };

      const warehouse = await em.findOne(Warehouse, { id: warehouseId });
      return {
        result,
        before: null,
        // Counts, never rows (FR-021): what the run did, readable after a rename.
        after: {
          syncId: values.syncId,
          warehouseId,
          warehouseCode: warehouse?.code ?? null,
          snapshotAt: snapshotAt.toISOString(),
          sourceSystem: row.source_system,
          apiKeyId: values.apiKeyId,
          batchCount: values.batchCount,
          received: Number(counted[0]?.received ?? 0),
          recognised: Number(counted[0]?.recognised ?? 0),
          unknown: Number(counted[0]?.received ?? 0) - Number(counted[0]?.recognised ?? 0),
          changed: changedCount,
          zeroed: zeroedCount,
          releasedAllocations,
          ...(switched.length > 0 ? { nowCountedPerVariant: switched } : {}),
        },
      };
    },
  };
}

/**
 * One event per variant whose quantity changed. A product has several of them in one run, so none can
 * tell the product's total before the run by its own difference: each says what counted once the
 * changes before it had been applied, the increases first, so that a product comes back in stock once.
 * A product that switched and changed no quantity is announced too: its total changed.
 */
function announceVariants(
  changed: readonly StockLevelChange[],
  switched: readonly PerVariantSwitch[],
  totalsBefore: ReadonlyMap<string, number>,
  warehouseId: string,
  plan: VariantPlan,
): StockLevelChange[] {
  const running = new Map(totalsBefore);
  const announced = [...changed]
    .sort((a, b) => b.after - b.before - (a.after - a.before))
    .map((change) => {
      const cumulativeBefore = running.get(change.productId) ?? 0;
      running.set(change.productId, cumulativeBefore + change.after - change.before);
      return { ...change, cumulativeBefore };
    });
  const seen = new Set(changed.map((change) => change.productId));
  for (const { productId, countedBefore } of switched) {
    const variantId = plan.anyVariant.get(productId);
    if (seen.has(productId) || variantId === undefined) continue;
    announced.push({ productId, warehouseId, variantId, before: 0, after: 0, cumulativeBefore: countedBefore });
  }
  return announced;
}

/** What the run says about the products it named by the SKUs of their variants. */
async function reportVariants(
  em: EntityManager,
  syncId: string,
  plan: VariantPlan,
): Promise<StockSyncVariantStock> {
  const ignored = (await em.execute(
    `select i."sku" from "stock_sync_items" i
      where i."sync_id" = ? and i."variant_id" is null and i."quantity" > 0 and ${PER_VARIANT('i')}
        and not exists (select 1 from "stock_sync_items" v
                         where v."sync_id" = i."sync_id" and v."product_id" = i."product_id" and v."variant_id" is not null)`,
    [syncId],
  )) as Array<{ sku: string }>;
  return {
    switchedToPerVariant: skuList(plan.toSwitch.map((id) => plan.skuByProduct.get(id)!)),
    stockLeftElsewhere: skuList(plan.stockElsewhere),
    partialProducts: skuList(plan.partial),
    variantsNotInRun: skuList(plan.variantsNotInRun),
    ignoredProductQuantities: skuList(ignored.map((item) => item.sku)),
  };
}

function describeIncomplete(batchCount: number, missing: readonly number[], unexpected: readonly number[]): string {
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`missing batches: ${listNumbers(missing)}`);
  if (unexpected.length > 0) parts.push(`batches above ${batchCount}: ${listNumbers(unexpected)}`);
  return `The synchronisation is not complete (${parts.join('; ')}). Nothing was changed; send what is missing and complete again.`;
}

function listNumbers(numbers: readonly number[]): string {
  return numbers.length > 20 ? `${numbers.slice(0, 20).join(', ')}, …` : numbers.join(', ');
}

// ---------------------------------------------------------------------------
// stock_sync.expire
// ---------------------------------------------------------------------------

/**
 * `stock_sync.expire` — the lazy half of FR-007 for a status read: a session
 * found open past its deadline is expired before it is answered, so what the
 * caller reads is what the table holds.
 */
export function makeExpireStockSyncCommand(values: { syncId: string; now: Date }): Command<boolean> {
  return {
    action: STOCK_SYNC_EXPIRE_ACTION,
    objectType: 'stock_sync',
    objectId: values.syncId,
    run: async ({ em }) => {
      const row = await lockSession(em, values.syncId);
      return { result: await expireIfDue(em, row, values.now), skipAudit: true };
    },
  };
}
