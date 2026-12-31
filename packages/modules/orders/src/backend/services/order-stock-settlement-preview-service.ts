import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type {
  InventoryReservationApplyPort,
  SentStockSettlementOrder,
  SentStockSettlementProduct,
  SentStockSettlementReason,
} from '@endora-commerce/mod-inventory/ports';
import {
  makeAbandonStockSettlementCommand,
  makePrepareStockSettlementCommand,
  StockSettlementOpenError,
} from '../commands/order-stock-settlement.commands.js';
import { ORDER_PLACE_AUDIT_ACTIONS } from '../commands/order-place.command.js';
import { ORDER_STATUS_TRANSITION_ACTION } from '../commands/order-status-transition.command.js';
import {
  OPEN_STOCK_SETTLEMENT_STATUSES,
  OrderStockSettlement,
  type OrderStockSettlementStatus,
  type OrderStockSettlementTotals,
} from '../entities/order-stock-settlement.entity.js';
import { sentWindowOf, type SentMomentEntry } from '../domain/sent-moment.js';
import type { OrderTransitionHistoryReader } from './order-transition-history.js';
import type { OrderStockSettings } from './order-stock-settings.js';

/**
 * Issue #3898, part 1 — preparing the stored preview of settling the stock of orders sent without
 * their pieces being taken off, and abandoning it. **The operator starts it**: nothing here runs at
 * start-up or when a setting changes.
 *
 * **`orders` drives, `inventory` classifies** (design §2). This module owns the selection and when
 * each order was sent (`domain/sent-moment.ts`: `sent_at` when it is set, else the audit log). The
 * selection is **per allocation**: every open allocation of an order in a sent status, in allocation
 * id order. An allocation a completed `stock.consume` took is no longer open, so a partly consumed
 * order is selected for its open lines only and a consumed one not at all; that is `inventory`'s
 * read, as the allocations are its rows. An order sent while the switch was off has `sent_at` and
 * still holds its pieces: it is selected, at that moment. An order whose `stock.consume` is still
 * owed is left out: the follow-up is in charge of it. The count
 * history and the stock rows are `inventory`'s, so the classification is its port's, in preview mode,
 * on this Command's transaction.
 *
 * **It refuses** while `orders.stock.consume_on_sent` is off — sent orders keep their stock then, so
 * there is nothing to settle — and while `inventory` is off, before its port is touched; and while a
 * settlement is open, since one is the most there may be.
 *
 * Callers establish a system scope: this reads every organization's orders, and `CommandBus.run`
 * refuses to run without a tenant context.
 */

/** Orders read per statement, so that no statement names an unbounded number of ids. */
const ORDERS_PER_READ = 500;

/** The 0.118.0 migration that made a sending take the pieces off: after it, every sending is recorded. */
const CONSUME_ON_SENT_MIGRATION = 'Migration20261229T214530OrdersStockConsumeEffect';

export type StockSettlementRefusal =
  | { readonly refused: 'consume_on_sent_off' }
  | { readonly refused: 'inventory_off' }
  | { readonly refused: 'settlement_open'; readonly settlementId: string; readonly status: OrderStockSettlementStatus }
  | { readonly refused: 'not_open'; readonly settlementId: string | null };

/** One allocation the preview lists for the operator to decide on. */
export interface ListedSettlementItem {
  readonly orderBusinessId: string;
  readonly orderId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly warehouseId: string;
  readonly units: number;
  readonly reason: SentStockSettlementReason;
}

export interface StockSettlementPreview {
  readonly settlementId: string;
  readonly asOf: Date;
  readonly orders: number;
  readonly totals: OrderStockSettlementTotals['byOutcome'];
  readonly products: readonly SentStockSettlementProduct[];
  readonly listed: readonly ListedSettlementItem[];
}

export interface OrderStockSettlementPreviewDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly history: OrderTransitionHistoryReader;
  readonly stockSettings: OrderStockSettings;
  readonly isPresent: (moduleId: string) => boolean;
  /** An accessor, so the gated port is not resolved until presence has answered yes. */
  readonly reservationApply: () => Pick<InventoryReservationApplyPort, 'settleSentBeforeUpgrade'>;
}

interface SelectedOrder {
  id: string;
  business_id: string;
  sent_at: Date | string | null;
  placed_at: Date | string;
  created_at: Date | string;
  completed_at: Date | string | null;
}

export class OrderStockSettlementPreviewService {
  constructor(private readonly deps: OrderStockSettlementPreviewDeps) {}

  /** Why a preview cannot be prepared now, or `null` when it can. */
  private async refusal(): Promise<StockSettlementRefusal | null> {
    if (!(await this.deps.stockSettings.consumeOnSent())) return { refused: 'consume_on_sent_off' };
    if (!this.deps.isPresent('inventory')) return { refused: 'inventory_off' };
    return null;
  }

  /** The open settlement, if there is one. */
  async openSettlement(): Promise<{ id: string; status: OrderStockSettlementStatus } | null> {
    const open = await this.deps
      .emFactory()
      .findOne(OrderStockSettlement, { status: { $in: [...OPEN_STOCK_SETTLEMENT_STATUSES] } }, { refresh: true });
    return open ? { id: open.id, status: open.status } : null;
  }

  /**
   * Prepares and stores a preview: a `previewed` settlement, its items and its totals. Writes no
   * stock. Refused while the switch or `inventory` is off, or while a settlement is open.
   */
  async preview(options: { createdBy?: string | null } = {}): Promise<StockSettlementPreview | StockSettlementRefusal> {
    const refused = await this.refusal();
    if (refused) return refused;
    const open = await this.openSettlement();
    if (open) return { refused: 'settlement_open', settlementId: open.id, status: open.status };

    const sentCodes = await this.deps.stockSettings.sentStatusCodes();
    const asOf = new Date();
    const businessIds = new Map<string, string>();
    try {
      const prepared = await this.deps.commandBus.run(
        makePrepareStockSettlementCommand({
          settlementId: randomUUID(),
          asOf,
          createdBy: options.createdBy ?? null,
          select: (em) => this.select(em, sentCodes, asOf, businessIds),
          classify: (em, orders) => this.deps.reservationApply().settleSentBeforeUpgrade(em, { mode: 'preview', orders }),
        }),
      );
      return {
        settlementId: prepared.settlementId,
        asOf: prepared.asOf,
        orders: prepared.totals.orders,
        totals: prepared.totals.byOutcome,
        products: prepared.totals.products,
        listed: prepared.answer.items
          .filter((item) => item.outcome === 'listed')
          .map((item) => ({
            orderBusinessId: businessIds.get(item.orderId.toLowerCase()) ?? item.orderId,
            orderId: item.orderId,
            productId: item.productId,
            variantId: item.variantId,
            warehouseId: item.warehouseId,
            units: item.units,
            reason: item.reason,
          })),
      };
    } catch (error) {
      if (error instanceof StockSettlementOpenError) {
        return { refused: 'settlement_open', settlementId: error.settlementId, status: error.status };
      }
      // Another preview opened between the read above and this one's insert: the index refused it.
      if (error instanceof Error && error.message.includes('order_stock_settlements_one_open')) {
        const winner = await this.openSettlement();
        if (winner) return { refused: 'settlement_open', settlementId: winner.id, status: winner.status };
      }
      throw error;
    }
  }

  /**
   * Abandons the open preview — the one named, or whichever is open — so that another can be
   * prepared. A settlement being applied, finished or already abandoned is not open to it.
   */
  async abandon(settlementId: string | null): Promise<{ settlementId: string } | StockSettlementRefusal> {
    const target = settlementId ?? (await this.openSettlement())?.id ?? null;
    if (target === null) return { refused: 'not_open', settlementId: null };
    const abandoned = await this.deps.commandBus.run(makeAbandonStockSettlementCommand(target));
    return abandoned ?? { refused: 'not_open', settlementId: target };
  }

  /**
   * The selected orders with their lines, the systems that confirmed them and when each was sent, on
   * the Command's transaction. Orders without lines are left out: they hold no allocation.
   */
  private async select(
    em: EntityManager,
    sentCodes: ReadonlySet<string>,
    asOf: Date,
    businessIds: Map<string, string>,
  ): Promise<SentStockSettlementOrder[]> {
    const [upgrade] = await em.execute<Array<{ executed_at: Date | string | null }>>(
      `select min("executed_at") as "executed_at" from "mikro_orm_migrations" where "name" = ?`,
      [CONSUME_ON_SENT_MIGRATION],
    );
    const upgradedAt = upgrade?.executed_at ? new Date(upgrade.executed_at) : asOf;
    const upperBound = upgradedAt < asOf ? upgradedAt : asOf;

    const orders: SentStockSettlementOrder[] = [];
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const page = await em.execute<SelectedOrder[]>(
        `select o."id", o."business_id", o."sent_at", o."placed_at", o."created_at", o."completed_at" from "orders" o
          where o."status" in (select jsonb_array_elements_text(?::jsonb)) and o."id" > ?
            and not exists (
              select 1 from "order_transition_effects" e
               where e."order_id" = o."id" and e."effect" = 'stock.consume' and e."completed_at" is null)
          order by o."id" limit ?`,
        [JSON.stringify([...sentCodes]), after, ORDERS_PER_READ],
      );
      if (page.length === 0) break;
      after = page[page.length - 1]!.id;
      orders.push(...(await this.ordersOf(em, page, sentCodes, upperBound)));
      for (const order of page) businessIds.set(order.id.toLowerCase(), order.business_id);
      if (page.length < ORDERS_PER_READ) break;
    }
    return orders;
  }

  private async ordersOf(
    em: EntityManager,
    page: readonly SelectedOrder[],
    sentCodes: ReadonlySet<string>,
    upperBound: Date,
  ): Promise<SentStockSettlementOrder[]> {
    const ids = JSON.stringify(page.map((order) => order.id));
    const items = await em.execute<Array<{ id: string; order_id: string; product_id: string; variant_id: string | null }>>(
      `select "id", "order_id", "product_id", "variant_id" from "order_items"
        where "order_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) order by "id"`,
      [ids],
    );
    const synced = await em.execute<Array<{ order_id: string; system: string }>>(
      `select distinct "order_id", "system" from "order_external_references"
        where "order_id" in (select (jsonb_array_elements_text(?::jsonb))::uuid) and "state" = 'synced'`,
      [ids],
    );
    // The history is read only for the orders it dates: `sent_at`, where set, is the moment.
    const orderIds = page.filter((order) => order.sent_at === null).map((order) => order.id);
    const [transitions, placements] = await Promise.all([
      this.entriesOf([ORDER_STATUS_TRANSITION_ACTION], orderIds),
      this.entriesOf([ORDER_PLACE_AUDIT_ACTIONS.storefront, ORDER_PLACE_AUDIT_ACTIONS.on_behalf], orderIds),
    ]);

    const group = <T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> => {
      const map = new Map<string, T[]>();
      for (const row of rows) {
        const k = key(row).toLowerCase();
        map.set(k, [...(map.get(k) ?? []), row]);
      }
      return map;
    };
    const itemsOf = group(items, (item) => item.order_id);
    const syncedOf = group(synced, (row) => row.order_id);

    return page.flatMap((order) => {
      const lines = itemsOf.get(order.id.toLowerCase()) ?? [];
      if (lines.length === 0) return [];
      const window = sentWindowOf(
        {
          placedAt: new Date(order.placed_at),
          createdAt: new Date(order.created_at),
          completedAt: order.completed_at === null ? null : new Date(order.completed_at),
          sentAt: order.sent_at === null ? null : new Date(order.sent_at),
          transitions: transitions.get(order.id.toLowerCase()) ?? [],
          placements: placements.get(order.id.toLowerCase()) ?? [],
        },
        sentCodes,
        upperBound,
      );
      return [
        {
          orderId: order.id,
          items: lines.map((line) => ({ orderItemId: line.id, productId: line.product_id, variantId: line.variant_id })),
          syncedSystems: (syncedOf.get(order.id.toLowerCase()) ?? []).map((row) => row.system),
          sentWindow: { from: window.from, to: window.to },
        },
      ];
    });
  }

  /** The orders' audit entries of `actions`, as the sent moment reads them, by lower-case order id. */
  private async entriesOf(actions: readonly string[], orderIds: readonly string[]): Promise<Map<string, SentMomentEntry[]>> {
    const byOrder = new Map<string, SentMomentEntry[]>();
    for (const action of [...new Set(actions)]) {
      const entries = await this.deps.history.findByObjectIds({
        action,
        // Both a transition and a placement are recorded against the order.
        objectType: 'order',
        objectIds: orderIds,
      });
      for (const entry of entries) {
        const status = entry.stateAfter?.['status'];
        const key = entry.objectId.toLowerCase();
        byOrder.set(key, [...(byOrder.get(key) ?? []), { actedAt: new Date(entry.actedAt), status: typeof status === 'string' ? status : null }]);
      }
    }
    return byOrder;
  }
}
