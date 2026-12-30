import type { EntityManager } from '@mikro-orm/postgresql';
import type { ConsumedStockChange, InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';

/**
 * Issue #3841 — the one handler of an order's two stock follow-ups: `stock.consume`, owed when
 * the order enters a sent status from one that is not, and `stock.release`, owed by a cancellation.
 *
 * **They are settled in one order, whichever is claimed first.** Both take the order row `for
 * update`, so two attempts of one order never overlap. Under that lock an order whose consume is
 * in charge — a `stock.consume` still owed, or one that ran with the switch on — is consumed
 * **before** anything is released: its pieces left the warehouse, and a cancellation gives nothing
 * back to the stock. That does not depend on the queue: the sweep claims rows by
 * `next_attempt_at`, so a consume that backed off could otherwise lose to a release that came after
 * it, and the release would hand back `reserved` for pieces that are gone.
 *
 * Any other order releases, as before: one never sent, and one in a sent status that no consume
 * was owed for — sent before the upgrade (settled by #3898), placed straight into a sent status —
 * or whose consume ran with the switch off.
 *
 * **An ERP-confirmed sent order** (a `synced` external reference from a system that synchronises
 * the allocation's warehouse): its allocation is neither consumed nor released, by the send or by
 * a cancel. It stays held until that system's next completed run, which releases it, because the
 * ERP's own figure already lacks the pieces.
 *
 * The inventory side keeps the rest apart: consuming skips an allocation already released, and
 * releasing — by a cancellation or a stock synchronisation — skips one already consumed, each
 * re-reading the allocation under its own lock.
 *
 * `orders.stock.consume_on_sent` off: a consume takes nothing and completes as `switchedOff`, and
 * a release releases what is held, as before the switch existed.
 *
 * **Both tables are written by their owner**, as in `order-allocation-release.ts`: this reads
 * `orders`, `order_items` and `order_external_references`, which `orders` owns, and hands the
 * lines to `inventory`'s port on the transaction opened here. **The caller decides presence
 * first**: the port is gated.
 */

export type StockSettlementKind = 'consume' | 'release';

export interface OrderStockSettlementDeps {
  readonly emFactory: () => EntityManager;
  readonly reservationApply: Pick<
    InventoryReservationApplyPort,
    'consumeForOrderItems' | 'releaseForOrderItems' | 'announceConsumed' | 'announceRelease'
  >;
  /** `orders.stock.consume_on_sent`, read per attempt. */
  readonly consumeOnSent: () => Promise<boolean>;
}

export interface StockConsumeOutcome {
  readonly consumed: number;
  readonly units: number;
  readonly leftToStockRun: number;
  readonly lines: ReadonlyArray<{ orderItemId: string; units: number }>;
}

/** What one attempt did, as it is kept on the follow-up row. */
export type StockSettlementResult =
  | (StockConsumeOutcome & { readonly switchedOff?: never })
  | { readonly consumed: 0; readonly switchedOff: true }
  // `consumedFirst` only when this attempt took pieces off, so a release of an order never sent
  // keeps the result it has always kept.
  // `leftToStockRun` only when an allocation was left to an ERP's run (see below).
  | { readonly released: number; readonly leftToStockRun?: number; readonly consumedFirst?: StockConsumeOutcome };

const NOTHING_CONSUMED: StockConsumeOutcome = { consumed: 0, units: 0, leftToStockRun: 0, lines: [] };

export async function settleOrderStock(
  deps: OrderStockSettlementDeps,
  orderId: string,
  kind: StockSettlementKind,
): Promise<StockSettlementResult> {
  const switchedOn = await deps.consumeOnSent();
  if (kind === 'consume' && !switchedOn) return { consumed: 0, switchedOff: true };

  let changes: ConsumedStockChange[] = [];
  let productIds: string[] = [];
  const result = await deps.emFactory().transactional(async (tx): Promise<StockSettlementResult> => {
    // One stock settlement per order at a time: the lock `releaseOrderAllocations` takes, on a row
    // this module owns, held for this short transaction only. `tx.execute`, never the knex
    // handle, so the reads run on this transaction (issue #200).
    await tx.execute(`select 1 from "orders" where "id" = ? for update`, [orderId]);
    // A consume takes off what is held. A release consumes first only for an order whose consume is
    // in charge: one still owed, or one that ran with the switch on — which a run that left
    // everything to an ERP did, so its release leaves that to the run too.
    const sent =
      kind === 'consume' ||
      (
        await tx.execute<Array<{ one: number }>>(
          `select 1 as "one" from "order_transition_effects"
            where "order_id" = ? and "effect" = 'stock.consume'
              and ("completed_at" is null or coalesce(("result"->>'switchedOff')::boolean, false) = false)
            limit 1`,
          [orderId],
        )
      ).length > 0;
    const itemRows = await tx.execute<Array<{ id: string; product_id: string; variant_id: string | null }>>(
      `select "id", "product_id", "variant_id" from "order_items" where "order_id" = ?`,
      [orderId],
    );
    const items = itemRows.map((r) => ({ orderItemId: r.id, productId: r.product_id, variantId: r.variant_id ?? null }));
    productIds = [...new Set(itemRows.map((r) => r.product_id))];

    let consumed: StockConsumeOutcome | null = null;
    /** The systems that confirmed a sent order, while the switch is on; `null` otherwise. */
    let syncedSystems: string[] | null = null;
    if (sent && switchedOn && items.length > 0) {
      const synced = await tx.execute<Array<{ system: string }>>(
        `select distinct "system" from "order_external_references" where "order_id" = ? and "state" = 'synced'`,
        [orderId],
      );
      syncedSystems = synced.map((row) => row.system);
      const answer = await deps.reservationApply.consumeForOrderItems(tx, {
        orders: [{ orderId, items, syncedSystems }],
      });
      changes = answer.changes;
      const mine = answer.orders[0];
      consumed = mine
        ? { consumed: mine.consumed, units: mine.units, leftToStockRun: mine.leftToStockRun, lines: mine.lines }
        : NOTHING_CONSUMED;
    }
    if (kind === 'consume') return consumed ?? NOTHING_CONSUMED;

    // A sent order's allocation left to an ERP's run is left to it by the release too: the ERP's
    // figure already lacks the pieces, so the cancel neither consumes nor releases it, and the
    // system's next completed run releases it. Only systems that confirmed the order are named, so
    // an order without one releases what is held. Switched off, or never sent: as before.
    const answer =
      items.length === 0
        ? { released: 0 }
        : await deps.reservationApply.releaseForOrderItems(
            tx,
            syncedSystems !== null && syncedSystems.length > 0 ? { items, syncedSystems } : { items },
          );
    const released = {
      released: answer.released,
      ...(answer.leftToStockRun ? { leftToStockRun: answer.leftToStockRun } : {}),
    };
    return consumed !== null && consumed.consumed > 0 ? { ...released, consumedFirst: consumed } : released;
  });
  // After the commit, as every other on-hand change is announced: one event per product.
  if (changes.length > 0) await deps.reservationApply.announceConsumed({ changes });
  // Committed: whoever waits for one of the products can be told that an order can take it again
  // (issue #377), as `releaseOrderAllocations` tells them. Nothing given back, nobody told.
  if ('released' in result && result.released > 0) await deps.reservationApply.announceRelease({ productIds });
  return result;
}
