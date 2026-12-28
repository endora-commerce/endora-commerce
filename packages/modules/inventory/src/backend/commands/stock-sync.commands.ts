import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  STOCK_SYNC_RETENTION_DAYS,
  STOCK_SYNC_TTL_MINUTES,
  STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX,
  type OrderItemSyncedReference,
  type StockSyncStatus,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { DEFAULT_WAREHOUSE_ID, Warehouse } from '../entities/warehouse.entity.js';
import { StockSync } from '../entities/stock-sync.entity.js';
import type { StockLevelChange } from './stock-level.commands.js';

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
  productId: string | null;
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
        `insert into "stock_sync_items" ("id", "sync_id", "batch_number", "sku", "quantity", "product_id")
         select gen_random_uuid(), ?, ?, x."sku", x."quantity", x."product_id"
           from jsonb_to_recordset(?::jsonb) as x("sku" text, "quantity" int, "product_id" uuid)`,
        [
          values.syncId,
          values.batchNumber,
          JSON.stringify(values.items.map((item) => ({ sku: item.sku, quantity: item.quantity, product_id: item.productId }))),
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
}

export type StockSyncCompleteResult =
  | StockSyncRefusal
  | { refused?: undefined; alreadyCompleted: boolean; changes: StockLevelChange[] };

/**
 * `stock_sync.complete` — applies the staged stock to the warehouse in this
 * one transaction (FR-005, SC-002).
 *
 * 1. The session's warehouse is locked, then the session — the order a start
 *    takes them in — and the session is held to being open, to not having been
 *    overtaken by a completed run with a later snapshot (FR-008), to being
 *    complete (FR-004) and to having recognised a product (FR-009). A
 *    completed session answers as it did, and writes nothing (FR-006).
 * 2. With a source system, the warehouse's unreleased allocations are locked —
 *    before the stock levels, which is the order an order cancellation takes
 *    them in — and `orders` is asked which of their lines the ERP already
 *    holds (FR-016).
 * 3. The warehouse's product-level stock rows are locked in `product_id`
 *    order, which serialises this with order placement and with a
 *    cancellation's release. All three take `stock_levels` rows ascending by
 *    (product, variant, warehouse), so none waits for a row another holds
 *    while holding one that other needs.
 * 4. A row is opened for each named product that has none and a quantity
 *    above 0; every product-level row gets its quantity, or 0 when the
 *    synchronisation left it out (FR-005a). Only `on_hand` is written.
 * 5. The allocations of 2. are released and their `reserved` taken off,
 *    relative to the locked row (FR-015, FR-016).
 * 6. The session is closed with its counts; the staged items go.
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
        return { result: { alreadyCompleted: true, changes: [] }, skipAudit: true };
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

      // 2. FR-016 — the allocations the ERP's figure already contains.
      let releasable: Array<{ id: string; productId: string; quantity: number }> = [];
      if (row.source_system !== null) {
        const held = (await em.execute(
          `select a."id", a."order_item_id", a."quantity", sl."product_id", sl."variant_id" as "level_variant_id"
             from "stock_allocations" a
             left join "stock_levels" sl on sl."id" = a."stock_level_id"
            where a."warehouse_id" = ? and a."released_at" is null
            order by a."id" for update of a`,
          [warehouseId],
        )) as Array<{
          id: string;
          order_item_id: string;
          quantity: number;
          product_id: string | null;
          level_variant_id: string | null;
        }>;
        if (held.length > 0) {
          const lines = await values.syncedLines(
            row.source_system,
            [...new Set(held.map((a) => a.order_item_id))],
            snapshotAt,
          );
          // Reservations on a product's own row only: variant levels are out of scope, written and
          // released by nobody here. While the variants share the product's stock, a line that
          // names a variant is reserved on the product's row too (issue #3558), so the row decides,
          // not the line. A reservation that names no row was made on the row of its line's own key.
          const lineById = new Map(lines.map((line) => [line.orderItemId, line]));
          releasable = held.flatMap((a) => {
            const line = lineById.get(a.order_item_id);
            if (!line || (a.product_id === null ? line.variantId !== null : a.level_variant_id !== null)) return [];
            return [{ id: a.id, productId: a.product_id ?? line.productId, quantity: Number(a.quantity) }];
          });
        }
      }

      // 3. Serialise with placement and release, in their order (see above).
      await em.execute(
        `select "id" from "stock_levels"
          where "warehouse_id" = ? and "variant_id" is null
          order by "product_id" for update`,
        [warehouseId],
      );

      // 4a. A row for each named product that has none and something to hold.
      await em.execute(
        `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
         select gen_random_uuid(), i."product_id", null, ?, 0, 0, ?, ?
           from (select distinct "product_id" from "stock_sync_items"
                  where "sync_id" = ? and "product_id" is not null and "quantity" > 0) i
          where not exists (select 1 from "stock_levels" sl
                             where sl."warehouse_id" = ? and sl."variant_id" is null and sl."product_id" = i."product_id")
         on conflict do nothing`,
        [warehouseId, values.now, values.now, values.syncId, warehouseId],
      );

      // 4b. Every product-level row: its quantity, or 0 when left out. Two
      // statements, each keyed by an index (`stock_levels_product_id_index`,
      // `stock_sync_items_sync_product_index`), so the plan does not depend on
      // statistics the staged rows have not had time to get: one statement over
      // a joined CTE took 8 s for 5000 products on a nested loop. The self-join
      // on the primary key is what returns the value before the update.
      const named = (await em.execute(
        `update "stock_levels" sl
            set "on_hand" = i."quantity", "updated_at" = ?
           from "stock_levels" old, "stock_sync_items" i
          where i."sync_id" = ? and i."product_id" is not null
            and sl."product_id" = i."product_id" and sl."warehouse_id" = ? and sl."variant_id" is null
            and old."id" = sl."id" and old."on_hand" <> i."quantity"
         returning sl."product_id", old."on_hand" as "before", sl."on_hand" as "after"`,
        [values.now, values.syncId, warehouseId],
      )) as Array<{ product_id: string; before: number; after: number }>;
      const zeroed = (await em.execute(
        `update "stock_levels" sl
            set "on_hand" = 0, "updated_at" = ?
           from "stock_levels" old
          where old."id" = sl."id" and sl."warehouse_id" = ? and sl."variant_id" is null and old."on_hand" <> 0
            and not exists (select 1 from "stock_sync_items" i
                             where i."sync_id" = ? and i."product_id" = sl."product_id")
         returning sl."product_id", old."on_hand" as "before", 0 as "after"`,
        [values.now, warehouseId, values.syncId],
      )) as Array<{ product_id: string; before: number; after: number }>;
      const changed = [
        ...named.map((c) => ({ ...c, named: true })),
        ...zeroed.map((c) => ({ ...c, named: false })),
      ];

      // 5. FR-016 — release, relative to the row this transaction holds.
      let releasedAllocations = 0;
      if (releasable.length > 0) {
        const released = (await em.execute(
          `update "stock_allocations" set "released_at" = ?
            where "id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and "released_at" is null
           returning "id"`,
          [values.now, JSON.stringify(releasable.map((a) => a.id))],
        )) as Array<{ id: string }>;
        const releasedIds = new Set(released.map((r) => r.id));
        const perProduct = new Map<string, number>();
        for (const allocation of releasable) {
          if (!releasedIds.has(allocation.id)) continue;
          perProduct.set(allocation.productId, (perProduct.get(allocation.productId) ?? 0) + allocation.quantity);
        }
        releasedAllocations = releasedIds.size;
        if (perProduct.size > 0) {
          await em.execute(
            `update "stock_levels" sl
                set "reserved" = greatest(0, sl."reserved" - r."quantity"), "updated_at" = ?
               from jsonb_to_recordset(?::jsonb) as r("product_id" uuid, "quantity" int)
              where sl."warehouse_id" = ? and sl."variant_id" is null and sl."product_id" = r."product_id"`,
            [
              values.now,
              JSON.stringify([...perProduct].map(([productId, quantity]) => ({ product_id: productId, quantity }))),
              warehouseId,
            ],
          );
        }
      }

      // 6. Close with the counts.
      const changedCount = changed.filter((c) => c.named).length;
      const zeroedCount = changed.length - changedCount;
      await closeSession(em, values.syncId, 'completed', values.now, {
        batchCount: values.batchCount,
        changed: changedCount,
        zeroed: zeroedCount,
        releasedAllocations,
      });

      const changes: StockLevelChange[] = changed.map((c) => ({
        productId: c.product_id,
        warehouseId,
        variantId: null,
        before: Number(c.before),
        after: Number(c.after),
      }));
      const result: StockSyncCompleteResult = { alreadyCompleted: false, changes };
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
        },
      };
    },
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
