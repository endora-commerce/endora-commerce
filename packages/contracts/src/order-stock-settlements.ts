import { z } from 'zod';
import { collectionEnvelope, dataEnvelope } from './envelopes.js';

/**
 * Issue #3898, part 3 — the admin API of a stock settlement of sent orders: the orders sent before
 * their pieces were taken off the stock (before 0.118.0, while `orders.stock.consume_on_sent` was
 * off, or placed straight into a sent status), whose pieces still count on hand and reserved.
 *
 * Owned by `orders`, gated by `inventory:write`: the stock is what it changes. Preparing a preview
 * and applying one are queued, and the screen reads the settlement again to follow them.
 */

/** Where a settlement stands. `previewing`, `previewed` and `applying` are open; one at a time. */
export const StockSettlementStatusSchema = z.enum(['previewing', 'previewed', 'applying', 'finished', 'abandoned']);
export type StockSettlementStatus = z.infer<typeof StockSettlementStatusSchema>;

/** What settling one allocation does. */
export const StockSettlementOutcomeSchema = z.enum(['consume', 'free', 'left_to_run', 'listed']);
export type StockSettlementOutcome = z.infer<typeof StockSettlementOutcomeSchema>;

/**
 * Why. An open code, not a closed set: `inventory` may add a reason, and a screen shows one it
 * does not know as listed, by its code. The reasons this release knows are below.
 */
export const StockSettlementReasonSchema = z.string().min(1).max(64);
export type StockSettlementReason = z.infer<typeof StockSettlementReasonSchema>;

/** The reasons this release knows, for the filter and the labels. */
export const KNOWN_STOCK_SETTLEMENT_REASONS = [
  'left_to_stock_run',
  'counted_by_hand_after_sent',
  'run_snapshot_after_sent',
  'run_snapshot_before_sent',
  'run_may_have_left_row',
  'run_snapshot_in_sent_window',
  'nothing_since_sent',
  'history_before_audit',
  'on_hand_short',
  'operator_confirmed',
] as const;

/** Where one item stands in the apply. */
export const StockSettlementItemStateSchema = z.enum(['pending', 'done', 'changed_since_preview', 'skipped']);
export type StockSettlementItemState = z.infer<typeof StockSettlementItemStateSchema>;

export const StockSettlementCountSchema = z.object({
  allocations: z.number().int().nonnegative(),
  units: z.number().int().nonnegative(),
});
export type StockSettlementCount = z.infer<typeof StockSettlementCountSchema>;

/** A count that may fall: the difference of the apply from the preview. */
export const StockSettlementDeltaSchema = z.object({ allocations: z.number().int(), units: z.number().int() });

/** One product's figures as the preview reckons them, before and after. */
export const StockSettlementProductSchema = z.object({
  productId: z.uuid(),
  /** The product's name and SKU as the catalogue has them; `null` when it no longer has the product. */
  name: z.string().nullable(),
  sku: z.string().nullable(),
  onHandBefore: z.number().int(),
  onHandAfter: z.number().int(),
  reservedBefore: z.number().int(),
  reservedAfter: z.number().int(),
  orderableBefore: z.number().int(),
  orderableAfter: z.number().int(),
});
export type StockSettlementProduct = z.infer<typeof StockSettlementProductSchema>;

/** One product's change by the apply. */
export const StockSettlementProductChangeSchema = z.object({
  productId: z.uuid(),
  name: z.string().nullable(),
  sku: z.string().nullable(),
  onHandTaken: z.number().int(),
  reservedFreed: z.number().int(),
  orderableAdded: z.number().int(),
});
export type StockSettlementProductChange = z.infer<typeof StockSettlementProductChangeSchema>;

/** What the apply wrote, as found under the locks — never what the preview stored. */
export const StockSettlementAppliedSchema = z.object({
  done: z.object({ consume: StockSettlementCountSchema, free: StockSettlementCountSchema }),
  changedSincePreview: StockSettlementCountSchema,
  skipped: StockSettlementCountSchema,
  products: z.array(StockSettlementProductChangeSchema),
  /** At the finish: what was done less what the preview stored, per outcome it writes. */
  deltaByOutcome: z.object({ consume: StockSettlementDeltaSchema, free: StockSettlementDeltaSchema }).nullable(),
  /** At the finish: whether anything was written otherwise than the preview said. */
  differsFromPreview: z.boolean().nullable(),
});
export type StockSettlementApplied = z.infer<typeof StockSettlementAppliedSchema>;

/** A settlement: where it stands, its totals and its progress. */
export const StockSettlementSchema = z.object({
  id: z.uuid(),
  status: StockSettlementStatusSchema,
  asOf: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  digestSentAt: z.iso.datetime().nullable(),
  /**
   * Issue #3964 — the shop's IANA time zone, in which the screen shows the moments above: a
   * settlement spans every channel, so it is `sales_channels.time_zone` read for the system-default
   * channel, the default store's zone, or `Europe/Warsaw` when that cannot be read. Optional, so an
   * answer from a server older than the field still parses; a reader without it shows the moments
   * in the browser's zone, unnamed, as before.
   */
  timeZone: z.string().min(1).optional(),
  /** Why the last apply batch failed; it rolled back, and applying again carries on. */
  lastError: z.string().nullable(),
  /** The preview's totals; `null` while it is being prepared. */
  totals: z
    .object({
      orders: z.number().int().nonnegative(),
      allocations: z.number().int().nonnegative(),
      /** Keyed by every outcome, as the stored totals are. */
      byOutcome: z.record(StockSettlementOutcomeSchema, StockSettlementCountSchema),
      products: z.array(StockSettlementProductSchema),
    })
    .nullable(),
  applied: StockSettlementAppliedSchema.nullable(),
  /** The items so far, per state: while previewing, those recorded; while applying, how far it got. */
  progress: z.object({
    items: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    changedSincePreview: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  }),
  /** The reasons among the items, with their counts, for the filter. */
  reasons: z.array(z.object({ reason: StockSettlementReasonSchema, allocations: z.number().int().nonnegative() })),
});
export type StockSettlement = z.infer<typeof StockSettlementSchema>;

export const StockSettlementResponseSchema = dataEnvelope(StockSettlementSchema);
/** The open settlement, else the newest one; `null` when there has never been one. */
export const StockSettlementCurrentResponseSchema = dataEnvelope(StockSettlementSchema.nullable());

/** One allocation of a settlement. */
export const StockSettlementItemSchema = z.object({
  id: z.uuid(),
  allocationId: z.uuid(),
  /** The order, only for a reader who may read orders (`orders:read`); `null` otherwise. */
  order: z.object({ id: z.uuid(), businessId: z.string().nullable() }).nullable(),
  productId: z.uuid(),
  productName: z.string().nullable(),
  productSku: z.string().nullable(),
  variantId: z.uuid().nullable(),
  /**
   * The SKU of the line's variant; `null` for a line without one, and for a variant the catalogue
   * no longer has (then `variantId` is set). Optional: an older release does not answer it.
   */
  variantSku: z.string().nullable().optional(),
  warehouseId: z.uuid(),
  warehouseName: z.string().nullable(),
  units: z.number().int().nonnegative(),
  outcome: StockSettlementOutcomeSchema,
  reason: StockSettlementReasonSchema,
  state: StockSettlementItemStateSchema,
  /** When the operator confirmed it (`operator_confirmed`); `null` otherwise. */
  confirmedAt: z.iso.datetime().nullable(),
});
export type StockSettlementItem = z.infer<typeof StockSettlementItemSchema>;

export const StockSettlementItemsQuerySchema = z.object({
  outcome: StockSettlementOutcomeSchema.optional(),
  reason: StockSettlementReasonSchema.optional(),
  state: StockSettlementItemStateSchema.optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  /** Opaque: the `cursor` of the previous page. */
  cursor: z.string().max(64).optional(),
});
export type StockSettlementItemsQuery = z.infer<typeof StockSettlementItemsQuerySchema>;

export const StockSettlementItemsResponseSchema = collectionEnvelope(StockSettlementItemSchema).extend({
  /** How many items the filter matches, over every page. */
  total: z.number().int().nonnegative(),
});

/**
 * A settlement's path id. A plain string, not a uuid schema: a value of any other shape names no
 * settlement, so the route answers it with the same `404 NOT_FOUND` as a well-formed id that names
 * nothing, before any database read (issue #781), and never `400`.
 */
export const StockSettlementIdParamsSchema = z.object({ id: z.string() });

/**
 * "On hand is now the shelf count: free the reservation", for listed items of a `previewed`
 * settlement: each becomes `free` with the reason `operator_confirmed`. It never consumes.
 */
export const StockSettlementConfirmBodySchema = z.object({
  itemIds: z.array(z.uuid()).min(1).max(200),
});
export type StockSettlementConfirmBody = z.infer<typeof StockSettlementConfirmBodySchema>;

export const StockSettlementConfirmResponseSchema = dataEnvelope(
  z.object({
    /** How many were confirmed; an item that is not listed, or not of this settlement, is left out. */
    confirmed: z.number().int().nonnegative(),
    settlement: StockSettlementSchema,
  }),
);

/** Preparing or applying was queued; read the settlement to follow it. */
export const StockSettlementQueuedResponseSchema = dataEnvelope(z.object({ settlementId: z.uuid(), status: StockSettlementStatusSchema }));
