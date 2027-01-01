import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type { SentStockSettlementOutcome, SentStockSettlementProduct } from '@endora-commerce/mod-inventory/ports';

/** Where a settlement stands. `previewing`, `previewed` and `applying` are open; one at a time. */
export type OrderStockSettlementStatus = 'previewing' | 'previewed' | 'applying' | 'finished' | 'abandoned';

/** The statuses of an open settlement, which the unique partial index allows one of. */
export const OPEN_STOCK_SETTLEMENT_STATUSES: readonly OrderStockSettlementStatus[] = ['previewing', 'previewed', 'applying'];

/** What a settlement's preview found, as `totals` keeps it. */
export interface OrderStockSettlementTotals {
  /** Orders with at least one open allocation. */
  readonly orders: number;
  readonly allocations: number;
  readonly byOutcome: Readonly<Record<SentStockSettlementOutcome, { readonly allocations: number; readonly units: number }>>;
  /** Per product: what counts on hand, what is reserved and what can be ordered, before and after. */
  readonly products: readonly SentStockSettlementProduct[];
  /** What the apply wrote, once it started (issue #3898, part 2). */
  readonly applied?: OrderStockSettlementApplied;
}

/** Allocations and pieces. */
export interface StockSettlementCount {
  readonly allocations: number;
  readonly units: number;
}

/** One product's change by the apply, summed over its batches. */
export interface StockSettlementProductChange {
  readonly productId: string;
  /** Pieces taken off on hand. */
  readonly onHandTaken: number;
  /** Pieces no longer reserved. */
  readonly reservedFreed: number;
  /** How much more can be ordered. */
  readonly orderableAdded: number;
}

/**
 * What the apply of a settlement wrote, as found under the locks — never what the preview stored. Each
 * batch adds its own; the finish adds how it differs from the preview.
 */
export interface OrderStockSettlementApplied {
  /** Applied as stored, per outcome. */
  readonly done: Readonly<Record<'consume' | 'free', StockSettlementCount>>;
  /** Left as they are: the rules found another outcome, a count or a run wrote the row, or the order moved on. */
  readonly changedSincePreview: StockSettlementCount;
  /** Left as they are: the allocation was no longer open — released by a cancel, or taken by a live consume. */
  readonly skipped: StockSettlementCount;
  /** Per product, by lower-case product id. */
  readonly products: Readonly<Record<string, StockSettlementProductChange>>;
  /** At the finish: what was done less what the preview stored, per outcome it writes. */
  readonly deltaByOutcome?: Readonly<Record<'consume' | 'free', StockSettlementCount>>;
  /** At the finish: whether anything was written otherwise than the preview said. */
  readonly differsFromPreview?: boolean;
}

/**
 * OrderStockSettlement — one settling of the stock of orders sent without their pieces being taken
 * off (issue #3898): prepared by an operator as a stored preview, then applied or abandoned.
 *
 * At most one is open at a time: `order_stock_settlements_one_open` is a unique partial index on a
 * constant over the open statuses, declared by the migration, since `@Unique` cannot express a
 * `where`.
 *
 * Global, with system scope: it settles the stock every organization's orders share, and names those
 * orders only by id, in its items. It is written by this module's Commands only.
 */
@GlobalEntity()
@Entity({ tableName: 'order_stock_settlements' })
export class OrderStockSettlement {
  [OptionalProps]?:
    | 'id'
    | 'createdBy'
    | 'totals'
    | 'previewCursor'
    | 'startedAt'
    | 'finishedAt'
    | 'digestSentAt'
    | 'lastError'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'text' })
  status!: OrderStockSettlementStatus;

  /** When the preview read the stock; an apply leaves a row a count wrote after it. */
  @Property({ type: 'datetime' })
  asOf!: Date;

  /** The administrator who prepared it; `null` from the command line. */
  @Property({ type: 'uuid', nullable: true })
  createdBy?: string | null = null;

  @Property({ type: 'json' })
  totals: OrderStockSettlementTotals | Record<string, never> = {};

  /** The last order a batch of the preview recorded; the next batch starts after it. */
  @Property({ type: 'uuid', nullable: true })
  previewCursor?: string | null = null;

  @Property({ type: 'datetime', nullable: true })
  startedAt?: Date | null = null;

  @Property({ type: 'datetime', nullable: true })
  finishedAt?: Date | null = null;

  @Property({ type: 'datetime', nullable: true })
  digestSentAt?: Date | null = null;

  /** The last failure's message, truncated. Never a stack. */
  @Property({ type: 'text', nullable: true })
  lastError?: string | null = null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
