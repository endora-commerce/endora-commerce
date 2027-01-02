import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { lenientId, lenientIds, lenientInteger, lenientSwitch, lenientText, openChoice } from './lenient-query.js';
import type { BulkImportReport } from './import-export.js';

/**
 * Inventory module contracts — feature 010 multi-warehouse rewrite.
 * Source of truth per Constitution Principle V; the backend re-uses
 * these schemas as route validators and the frontends consume the
 * inferred TS types.
 *
 * See specs/010-inventory-module/contracts/ for the HTTP contract docs.
 *
 * Foundation 001 schemas (`stockLevelSchema`, `adjustStockRequestSchema`,
 * `availabilityNotificationRequestSchema`) are preserved at the bottom
 * of the file for backward compatibility with the existing admin
 * inventory routes; new code should consume the feature-010 schemas.
 */

// ---------------------------------------------------------------------------
// Warehouses
// ---------------------------------------------------------------------------

export const warehouseAddressSchema = z.object({
  street: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  postalCode: z.string().nullable().optional(),
  countryCode: z.string().nullable().optional(),
});
export type WarehouseAddress = z.infer<typeof warehouseAddressSchema>;

export const warehouseContactSchema = z.object({
  name: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  phone: z.string().nullable().optional(),
});
export type WarehouseContact = z.infer<typeof warehouseContactSchema>;

export const warehouseSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1).max(160),
  code: z.string().min(1).max(64),
  active: z.boolean(),
  description: z.string().nullable(),
  address: warehouseAddressSchema.nullable(),
  contact: warehouseContactSchema.nullable(),
  /**
   * Per-warehouse fallback low-stock threshold. Applied when the
   * Product itself has no `lowStockThreshold`. NULL means: no fallback
   * from this warehouse — system falls through to the global threshold.
   */
  defaultLowStockThreshold: z.number().int().nonnegative().nullable(),
  totals: z
    .object({
      products: z.number().int().nonnegative(),
      onHand: z.number().int().nonnegative(),
      isDefaultForChannelCount: z.number().int().nonnegative(),
    })
    .optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Warehouse = z.infer<typeof warehouseSchema>;

export const createWarehouseRequestSchema = z.object({
  name: z.string().min(1).max(160),
  code: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_-]*[a-z0-9]$/),
  active: z.boolean().optional(),
  description: z.string().max(2000).nullable().optional(),
  address: warehouseAddressSchema.nullable().optional(),
  contact: warehouseContactSchema.nullable().optional(),
  defaultLowStockThreshold: z.number().int().nonnegative().nullable().optional(),
});
export type CreateWarehouseRequest = z.infer<typeof createWarehouseRequestSchema>;

export const updateWarehouseRequestSchema = z
  .object({
    name: z.string().min(1).max(160).optional(),
    active: z.boolean().optional(),
    description: z.string().max(2000).nullable().optional(),
    address: warehouseAddressSchema.nullable().optional(),
    contact: warehouseContactSchema.nullable().optional(),
    defaultLowStockThreshold: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();
export type UpdateWarehouseRequest = z.infer<typeof updateWarehouseRequestSchema>;

// ---------------------------------------------------------------------------
// Warehouse ↔ Sales channel assignment
// ---------------------------------------------------------------------------

export const warehouseChannelAssignmentSchema = z.object({
  id: uuidSchema,
  warehouseId: uuidSchema,
  warehouseName: z.string(),
  warehouseCode: z.string(),
  isDefault: z.boolean(),
  sortOrder: z.number().int(),
  assignedAt: isoDateTimeSchema,
});
export type WarehouseChannelAssignment = z.infer<typeof warehouseChannelAssignmentSchema>;

export const assignWarehouseToChannelRequestSchema = z.object({
  warehouseId: uuidSchema,
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});
export type AssignWarehouseToChannelRequest = z.infer<typeof assignWarehouseToChannelRequestSchema>;

export const patchWarehouseChannelAssignmentRequestSchema = z
  .object({
    isDefault: z.boolean().optional(),
    sortOrder: z.number().int().nonnegative().optional(),
  })
  .strict();
export type PatchWarehouseChannelAssignmentRequest = z.infer<
  typeof patchWarehouseChannelAssignmentRequestSchema
>;

// ---------------------------------------------------------------------------
// Stock levels + Inventory landing
// ---------------------------------------------------------------------------

export const inventoryLandingKpisSchema = z.object({
  totalProductsTracked: z.number().int().nonnegative(),
  totalOnHand: z.number().int().nonnegative(),
  outOfStockCount: z.number().int().nonnegative(),
  lowStockCount: z.number().int().nonnegative(),
  perWarehouseTotals: z.array(
    z.object({
      warehouseId: uuidSchema,
      warehouseCode: z.string(),
      onHand: z.number().int().nonnegative(),
    }),
  ),
});
export type InventoryLandingKpis = z.infer<typeof inventoryLandingKpisSchema>;

export const stockDisplayBandSchema = z.enum([
  'high',
  'medium',
  'low',
  'out_of_stock',
  'available',
]);
export type StockDisplayBand = z.infer<typeof stockDisplayBandSchema>;

export const productStockModeSchema = z.enum(['shared', 'per_variant']);
export type ProductStockMode = z.infer<typeof productStockModeSchema>;

/**
 * `POST /api/v1/admin/inventory/products/:productId/share-stock` — the product's stock serves all
 * its variants again. `levels` is what the product has now, for all variants together: the
 * quantity stored on the product may be out of date, so a warehouse left out gets 0.
 */
export const shareProductStockRequestSchema = z.object({
  levels: z
    .array(z.object({ warehouseId: uuidSchema, onHand: z.number().int().nonnegative() }))
    .max(1000)
    .refine((levels) => new Set(levels.map((level) => level.warehouseId.toLowerCase())).size === levels.length, {
      message: 'A warehouse is named twice.',
    }),
});
export type ShareProductStockRequest = z.infer<typeof shareProductStockRequestSchema>;

export const shareProductStockResponseSchema = z.object({
  data: z.object({
    productId: uuidSchema,
    stockMode: productStockModeSchema,
    /** False when the variants shared the product's stock already. */
    changed: z.boolean(),
    /** Warehouses with stock of the product that `levels` left out: they now count 0. */
    zeroedWarehouses: z.array(z.object({ id: uuidSchema, code: z.string(), name: z.string() })),
  }),
});
export type ShareProductStockResponse = z.infer<typeof shareProductStockResponseSchema>;

/**
 * `POST /api/v1/admin/inventory/products/:productId/split-stock` — issue #3558: from now on each
 * variant of the product has its own stock. `levels` names every variant at least once, so that none
 * is sold out unnoticed; a variant has 0 in a warehouse where it is not named.
 */
export const splitProductStockRequestSchema = z.object({
  levels: z
    .array(z.object({ variantId: uuidSchema, warehouseId: uuidSchema, onHand: z.number().int().nonnegative() }))
    .min(1)
    .max(10_000)
    .refine((levels) => new Set(levels.map((level) => `${level.variantId}:${level.warehouseId}`.toLowerCase())).size === levels.length, {
      message: 'A variant is named twice for one warehouse.',
    }),
});
export type SplitProductStockRequest = z.infer<typeof splitProductStockRequestSchema>;

export const splitProductStockResponseSchema = z.object({
  data: z.object({
    productId: uuidSchema,
    stockMode: productStockModeSchema,
    /** Warehouses with stock of the product for which `levels` names no variant: they now count 0. */
    zeroedWarehouses: z.array(z.object({ id: uuidSchema, code: z.string(), name: z.string() })),
  }),
});
export type SplitProductStockResponse = z.infer<typeof splitProductStockResponseSchema>;

/**
 * Issue #3841 — what the reserved pieces of a stock row are. Until an order's pieces are taken off
 * the stock, they stay reserved after the order is sent, and are still counted in `onHand`.
 *
 * - `reservedSent` — reserved by orders in a status in which the goods have left the seller
 *   (`shipment_sent`, `completed`); never more than `reserved`.
 * - `reservedNotSent` — the rest of `reserved`: `reservedSent + reservedNotSent = reserved`.
 * - `available` — `onHand − reserved`, what can still be ordered; negative on a backorder.
 */
const reservedSplitShape = {
  reservedNotSent: z.number().int().nonnegative(),
  reservedSent: z.number().int().nonnegative(),
  available: z.number().int(),
};

/**
 * `GET /api/v1/admin/inventory/products/:productId/variant-levels` — issue #3558: the variants of a
 * product with the stock each has in every warehouse where it has a row. While `stockMode` is
 * `shared` the product's own stock serves them all and these quantities count nowhere.
 */
export const productVariantLevelsResponseSchema = z.object({
  data: z.object({
    productId: uuidSchema,
    stockMode: productStockModeSchema,
    variants: z.array(
      z.object({
        variantId: uuidSchema,
        sku: z.string(),
        /** `Colour: Red · Size: M`, in the language of the request; the SKU when the variant has no values. */
        label: z.string(),
        levels: z.array(
          z.object({
            warehouseId: uuidSchema,
            onHand: z.number().int().nonnegative(),
            reserved: z.number().int().nonnegative(),
            ...reservedSplitShape,
          }),
        ),
        /**
         * Issue #3841 — pieces of the variant reserved by orders already sent or completed, by
         * warehouse, whichever stock row they are reserved on: while the variants share the
         * product's stock they are on the product's row. Only warehouses with more than 0.
         */
        sentByWarehouse: z.array(z.object({ warehouseId: uuidSchema, quantity: z.number().int().positive() })),
      }),
    ),
    /** Ordered pieces that are reserved on the product's stock and move to their variants with the first quantity of one. */
    movableReserved: z.number().int().nonnegative(),
  }),
});
export type ProductVariantLevelsResponse = z.infer<typeof productVariantLevelsResponseSchema>;

export const stockLevelRowSchema = z.object({
  productId: uuidSchema,
  productSku: z.string(),
  productName: z.string(),
  manageStock: z.boolean(),
  backorderEnabled: z.boolean(),
  lowStockThreshold: z.number().int().nullable(),
  lowStockThresholdMode: z.enum(['cumulative', 'per_warehouse']),
  perWarehouse: z.array(
    z.object({
      warehouseId: uuidSchema,
      warehouseCode: z.string(),
      onHand: z.number().int().nonnegative(),
      reserved: z.number().int().nonnegative(),
      ...reservedSplitShape,
      /**
       * Effective low-stock threshold for this (product, warehouse).
       * Resolved via: explicit row in `product_warehouse_low_stock_thresholds`
       * → `warehouses.default_low_stock_threshold` fallback → null.
       * Surfaced regardless of mode so the admin UI can render it.
       */
      lowStockThreshold: z.number().int().nullable(),
    }),
  ),
  cumulativeOnHand: z.number().int().nonnegative(),
  /** Issue #3841 — the sums of `perWarehouse`'s `reserved`, `reservedNotSent`, `reservedSent` and `available`. */
  cumulativeReserved: z.number().int().nonnegative(),
  cumulativeReservedNotSent: z.number().int().nonnegative(),
  cumulativeReservedSent: z.number().int().nonnegative(),
  cumulativeAvailable: z.number().int(),
  /**
   * Issue #3558 — `shared`: the product's own stock serves all its variants. `per_variant`: each
   * variant has its own, and a quantity set for the product itself does not count.
   */
  stockMode: productStockModeSchema.optional(),
  displayBand: stockDisplayBandSchema,
  isLowStock: z.boolean(),
  isOutOfStock: z.boolean(),
});
export type StockLevelRow = z.infer<typeof stockLevelRowSchema>;

/**
 * Bulk replace per-warehouse low-stock thresholds for one product.
 * The submitted set is the new truth: any (product, warehouse) row not
 * mentioned here is deleted. Pass `threshold: null` in an entry to
 * delete that single entry while keeping others.
 */
export const setProductWarehouseLowStockThresholdsRequestSchema = z.object({
  productId: uuidSchema,
  thresholds: z.array(
    z.object({
      warehouseId: uuidSchema,
      threshold: z.number().int().nonnegative().nullable(),
    }),
  ),
});
export type SetProductWarehouseLowStockThresholdsRequest = z.infer<
  typeof setProductWarehouseLowStockThresholdsRequestSchema
>;

/**
 * Issue #4013 — `GET /api/v1/admin/inventory`. With `recent=true` the figures may be up to a minute
 * old: enough for the home page, which asks each time the panel is opened.
 */
export const inventoryFiguresQuerySchema = z.object({
  recent: z.enum(['true', 'false']).optional(),
});

/** `GET /api/v1/admin/inventory/low-stock`; `limit` answers the first products of the report. */
export const lowStockReportQuerySchema = inventoryFiguresQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const setStockLevelRequestSchema = z.object({
  productId: uuidSchema,
  warehouseId: uuidSchema,
  variantId: uuidSchema.optional(),
  onHand: z.number().int().nonnegative(),
  /**
   * Issue #3558 — how the caller saw the product count its stock. When it counts another way by now,
   * nothing is written and the answer is `409 STOCK_MODE_CHANGED`. Left out, nothing is compared.
   */
  expectedStockMode: productStockModeSchema.optional(),
});
export type SetStockLevelRequest = z.infer<typeof setStockLevelRequestSchema>;

// ---------------------------------------------------------------------------
// Thresholds + display mode
// ---------------------------------------------------------------------------

export const inventoryDisplayModeSchema = z.enum([
  'exact',
  'band',
  'available_or_not',
]);
export type InventoryDisplayMode = z.infer<typeof inventoryDisplayModeSchema>;

export const thresholdTripleSchema = z.object({
  high: z.number().int().nullable(),
  medium: z.number().int().nullable(),
  low: z.number().int().nullable(),
});
export type ThresholdTriple = z.infer<typeof thresholdTripleSchema>;

export const inventoryThresholdsSchema = z.object({
  global: thresholdTripleSchema,
  perCategory: z.array(
    z.object({ categoryId: uuidSchema }).merge(thresholdTripleSchema),
  ),
  perProduct: z.array(
    z.object({ productId: uuidSchema }).merge(thresholdTripleSchema),
  ),
});
export type InventoryThresholds = z.infer<typeof inventoryThresholdsSchema>;

export const patchInventoryThresholdsRequestSchema = z
  .object({
    global: thresholdTripleSchema.partial().optional(),
    perCategory: z
      .array(
        z.object({ categoryId: uuidSchema }).merge(thresholdTripleSchema.partial()),
      )
      .optional(),
    perProduct: z
      .array(
        z.object({ productId: uuidSchema }).merge(thresholdTripleSchema.partial()),
      )
      .optional(),
  })
  .strict();
export type PatchInventoryThresholdsRequest = z.infer<
  typeof patchInventoryThresholdsRequestSchema
>;

// Storefront-public stock read

export const storefrontProductStockSchema = z.object({
  productId: uuidSchema,
  manageStock: z.boolean(),
  backorderEnabled: z.boolean(),
  displayMode: inventoryDisplayModeSchema,
  /** This and the fields below go by the pieces an order can still take: on hand less reserved, in the channel's warehouses. */
  displayBand: stockDisplayBandSchema,
  /** The number of those pieces, in the display mode `exact` only. */
  exactOnHand: z.number().int().nullable(),
  isOutOfStock: z.boolean(),
  showNotifyButton: z.boolean(),
  /**
   * Issue #377 — the stock of each variant, when every variant has its own. Absent while they share
   * the product's stock: the fields above then hold for each of them.
   */
  variants: z
    .array(
      z.object({
        variantId: uuidSchema,
        displayBand: stockDisplayBandSchema,
        exactOnHand: z.number().int().nullable(),
        isOutOfStock: z.boolean(),
        showNotifyButton: z.boolean(),
      }),
    )
    .optional(),
});
export type StorefrontProductStock = z.infer<typeof storefrontProductStockSchema>;

// ---------------------------------------------------------------------------
// Notify when available
// ---------------------------------------------------------------------------

export const availabilityNotificationStatusSchema = z.enum([
  'queued',
  'notified',
  'cancelled',
]);
export type AvailabilityNotificationStatus = z.infer<
  typeof availabilityNotificationStatusSchema
>;

export const availabilityNotificationSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  productName: z.string().optional(),
  productSku: z.string().optional(),
  customerAccountId: uuidSchema.nullable(),
  email: z.string().email(),
  status: availabilityNotificationStatusSchema,
  queuedAt: isoDateTimeSchema,
  notifiedAt: isoDateTimeSchema.nullable(),
});
export type AvailabilityNotification = z.infer<typeof availabilityNotificationSchema>;

export const subscribeAvailabilityNotificationRequestSchema = z.object({
  productId: uuidSchema,
  email: z.string().email(),
});
export type SubscribeAvailabilityNotificationRequest = z.infer<
  typeof subscribeAvailabilityNotificationRequestSchema
>;

export const patchAvailabilityNotificationRequestSchema = z.object({
  status: z.literal('cancelled'),
});
export type PatchAvailabilityNotificationRequest = z.infer<
  typeof patchAvailabilityNotificationRequestSchema
>;

// ---------------------------------------------------------------------------
// Fulfilment strategy
// ---------------------------------------------------------------------------

export const fulfilmentStrategySchema = z.enum([
  'any',
  'default_first',
  'lowest_stock_first',
  'highest_stock_first',
  'defined_order',
]);
export type FulfilmentStrategy = z.infer<typeof fulfilmentStrategySchema>;

// ---------------------------------------------------------------------------
// Stock import
// ---------------------------------------------------------------------------

/**
 * `stock_kept_per_variant` — issue #3792: the product counts stock per variant, so its own quantity,
 * which is all a warehouse file writes, would count in no total; the row is not stored.
 */
export const stockImportErrorSchema = z.object({
  row: z.number().int().positive(),
  sku: z.string(),
  reason: z.enum(['product_not_found', 'invalid_quantity', 'malformed_row', 'stock_kept_per_variant']),
});
export type StockImportError = z.infer<typeof stockImportErrorSchema>;

export const stockImportResultSchema = z.object({
  rowsRead: z.number().int().nonnegative(),
  rowsApplied: z.number().int().nonnegative(),
  rowsSkipped: z.number().int().nonnegative(),
  errors: z.array(stockImportErrorSchema),
});
export type StockImportResult = z.infer<typeof stockImportResultSchema>;

// ---------------------------------------------------------------------------
// Full stock synchronisation pushed by an ERP (`specs/219-erp-stock-sync/`)
// ---------------------------------------------------------------------------

/** The most items one batch may carry (FR-014). */
export const STOCK_SYNC_MAX_ITEMS_PER_BATCH = 1000;
/** The highest batch number, and so the most batches one synchronisation may have (FR-014). */
export const STOCK_SYNC_MAX_BATCHES = 1000;
/** Minutes from its start after which an uncompleted synchronisation expires (FR-007). */
export const STOCK_SYNC_TTL_MINUTES = 60;
/** How far in the future a `snapshotAt` may lie, in minutes: clock drift, not intent. */
export const STOCK_SYNC_SNAPSHOT_FUTURE_TOLERANCE_MINUTES = 5;
/** Days a finished synchronisation is kept before a later start deletes it (FR-025). */
export const STOCK_SYNC_RETENTION_DAYS = 30;
/** The most unknown SKUs a summary lists; `counts.unknown` carries the full number. */
export const STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX = 100;

/** The int4 range `stock_levels.on_hand` holds. */
const INT4_MAX = 2_147_483_647;

/**
 * `open` until completed; `superseded` when a later start of the same warehouse
 * replaced it; `expired` when it was not completed within
 * {@link STOCK_SYNC_TTL_MINUTES}. Only `completed` ever changed stock.
 */
export const stockSyncStatusSchema = z.enum(['open', 'completed', 'superseded', 'expired']);
export type StockSyncStatus = z.infer<typeof stockSyncStatusSchema>;

/**
 * `POST /api/v1/external/inventory/stock-syncs` — start a synchronisation.
 *
 * - `snapshotAt` — when the ERP **read** the stock, not when it sends it. An
 *   order whose external reference turned `synced` at or before it is already
 *   in the ERP's figure (FR-016).
 * - `warehouseCode` — the Default warehouse when absent.
 * - `sourceSystem` — the system key the ERP's integration records order
 *   references under; without it no allocation is released (FR-019). The same
 *   shape as `orderExternalReferenceSystemSchema` in the orders contracts.
 */
export const startStockSyncRequestSchema = z.object({
  snapshotAt: isoDateTimeSchema,
  warehouseCode: z.string().min(1).max(64).optional(),
  sourceSystem: z
    .string()
    .max(64)
    .regex(/^[a-z][a-z0-9_.-]*$/, 'A system key is lower-case letters, digits, "_", "-" or "." and starts with a letter.')
    .optional(),
});
export type StartStockSyncRequest = z.infer<typeof startStockSyncRequestSchema>;

/**
 * One stock line. `sku` matches a product's SKU exactly — no trimming, no case
 * folding. `quantity` is an integer; a negative one is stored as 0 (an ERP's
 * available-to-sell goes negative on oversale), a fraction is refused.
 */
export const stockSyncItemSchema = z.object({
  sku: z.string().min(1).max(255),
  quantity: z.number().int().min(-INT4_MAX).max(INT4_MAX),
});
export type StockSyncItem = z.infer<typeof stockSyncItemSchema>;

/** `PUT …/stock-syncs/{syncId}/batches/{batchNumber}` — the body. */
export const stockSyncBatchRequestSchema = z.object({
  items: z.array(stockSyncItemSchema).min(1).max(STOCK_SYNC_MAX_ITEMS_PER_BATCH),
});
export type StockSyncBatchRequest = z.infer<typeof stockSyncBatchRequestSchema>;

/** `POST …/stock-syncs/{syncId}/complete` — the body. */
export const completeStockSyncRequestSchema = z.object({
  batchCount: z.number().int().min(1).max(STOCK_SYNC_MAX_BATCHES),
});
export type CompleteStockSyncRequest = z.infer<typeof completeStockSyncRequestSchema>;

/** The answer to a start, under `data`. */
export const stockSyncStartedSchema = z.object({
  syncId: uuidSchema,
  status: z.literal('open'),
  snapshotAt: isoDateTimeSchema,
  warehouseCode: z.string(),
  sourceSystem: z.string().nullable(),
  expiresAt: isoDateTimeSchema,
  maxItemsPerBatch: z.number().int().positive(),
  maxBatches: z.number().int().positive(),
});
export type StockSyncStarted = z.infer<typeof stockSyncStartedSchema>;

/** The answer to a batch, under `data`. `unknownSkus` lists every SKU of the batch no product and no variant holds. */
export const stockSyncBatchResultSchema = z.object({
  syncId: uuidSchema,
  batchNumber: z.number().int().positive(),
  received: z.number().int().nonnegative(),
  recognised: z.number().int().nonnegative(),
  unknownSkus: z.array(z.string()),
});
export type StockSyncBatchResult = z.infer<typeof stockSyncBatchResultSchema>;

/**
 * What a synchronisation did, or holds so far.
 *
 * - `received` — items staged; `recognised` — of those, the ones whose SKU a
 *   product or a variant holds; `unknown` — the rest (all of them, while `unknownSkus`
 *   lists at most {@link STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX}).
 * - `changed` — stock levels of named products whose on-hand the completion
 *   changed (a level it had to open counts when the quantity is not 0).
 * - `zeroed` — stock levels of products the synchronisation left out whose
 *   on-hand the completion set from a non-zero value to 0.
 * - `releasedAllocations` — order allocations released because the ERP's
 *   figure already contained them (FR-016).
 *
 * The last three are 0 until the synchronisation completed.
 */
export const stockSyncCountsSchema = z.object({
  received: z.number().int().nonnegative(),
  recognised: z.number().int().nonnegative(),
  unknown: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  zeroed: z.number().int().nonnegative(),
  releasedAllocations: z.number().int().nonnegative(),
});
export type StockSyncCounts = z.infer<typeof stockSyncCountsSchema>;

/** `count` SKUs, of which `skus` lists at most {@link STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX}, ascending. */
export const stockSyncSkuListSchema = z.object({
  count: z.number().int().nonnegative(),
  skus: z.array(z.string()),
});
export type StockSyncSkuList = z.infer<typeof stockSyncSkuListSchema>;

/**
 * Issue #3558 — what a completed synchronisation did with the products it named by the SKUs of
 * their variants.
 *
 * - `switchedToPerVariant` — products whose variants shared their stock. The run named every one of
 *   their variants and no other warehouse had stock of the product, so each variant has its own
 *   stock from now on, in every warehouse.
 * - `stockLeftElsewhere` — products with shared stock of which the run named every variant, and that
 *   have a quantity in another warehouse. It would count nowhere once the variants had their own
 *   stock, so nothing was switched.
 * - `partialProducts` — products with shared stock of which the run named some variants only.
 *   Nothing was switched. Like the products above, they go on sharing their stock in every
 *   warehouse and have the sum of the variants named, or the quantity sent under their own SKU.
 * - `variantsNotInRun` — variants the run left out, of products that count stock per variant and
 *   that it did name. They have 0 now.
 * - `ignoredProductQuantities` — products that count stock per variant and that the run named only
 *   by their own SKU, with a quantity above 0. Nothing says which variants have it, so it was not
 *   used and the variants kept theirs.
 */
export const stockSyncVariantStockSchema = z.object({
  switchedToPerVariant: stockSyncSkuListSchema,
  stockLeftElsewhere: stockSyncSkuListSchema,
  partialProducts: stockSyncSkuListSchema,
  variantsNotInRun: stockSyncSkuListSchema,
  ignoredProductQuantities: stockSyncSkuListSchema,
});
export type StockSyncVariantStock = z.infer<typeof stockSyncVariantStockSchema>;

/**
 * `GET …/stock-syncs/{syncId}`, the answer to a completion, and the admin's
 * last synchronisation. `receivedBatches` is ascending; `completedAt` is set
 * only on `completed`.
 */
export const stockSyncSummarySchema = z.object({
  syncId: uuidSchema,
  status: stockSyncStatusSchema,
  snapshotAt: isoDateTimeSchema,
  warehouseCode: z.string(),
  sourceSystem: z.string().nullable(),
  startedAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
  completedAt: isoDateTimeSchema.nullable(),
  receivedBatches: z.array(z.number().int().positive()),
  counts: stockSyncCountsSchema,
  unknownSkus: z.array(z.string()),
  /** `null` until the synchronisation completed, and on one completed by an older release. */
  variantStock: stockSyncVariantStockSchema.nullable().optional(),
});
export type StockSyncSummary = z.infer<typeof stockSyncSummarySchema>;

/** `GET /api/v1/admin/inventory/stock-syncs/latest` — `null` when no synchronisation ever completed. */
export const latestStockSyncResponseSchema = z.object({
  data: stockSyncSummarySchema.nullable(),
});
export type LatestStockSyncResponse = z.infer<typeof latestStockSyncResponseSchema>;

// ---------------------------------------------------------------------------
// Foundation 001 backward-compat schemas (preserved)
// ---------------------------------------------------------------------------

export const stockLevelSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  onHand: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative(),
  updatedAt: isoDateTimeSchema,
});
export type StockLevel = z.infer<typeof stockLevelSchema>;

export const adjustStockRequestSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.optional(),
  /** Signed delta — positive for receipts, negative for write-offs. */
  delta: z.number().int(),
  reason: z.string().optional(),
});
export type AdjustStockRequest = z.infer<typeof adjustStockRequestSchema>;

export const availabilityNotificationRequestSchema = z.object({
  variantId: uuidSchema.optional(),
});
export type AvailabilityNotificationRequest = z.infer<
  typeof availabilityNotificationRequestSchema
>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `inventory` publishes to the three modules that read
// it (feature 075, Phase P) — `orders` at placement, `import_export` for the
// stock adapter, and the dev seed.
// ---------------------------------------------------------------------------

/**
 * The deterministic id of the warehouse every install seeds.
 *
 * Published as a **constant, not a port** (FR-013): switching `inventory` off
 * does not change what the seeded id is, and `orders` compares against it when
 * a line names no warehouse.
 */
export const DEFAULT_WAREHOUSE_ID = '00000000-0000-4000-8000-00000000d017';

/**
 * A warehouse as it crosses a module boundary — never the ORM entity.
 *
 * `address` reuses {@link WarehouseAddress}, declared above for the HTTP
 * surface: the column stores exactly that JSONB shape, so a second
 * declaration would be two names for one blob.
 */
export interface WarehouseRecord {
  id: string;
  name: string;
  code: string;
  active: boolean;
  description: string | null;
  address: WarehouseAddress | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  defaultLowStockThreshold: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One product's stock in one warehouse. `available` is `onHand - reserved`. */
export interface StockLevelRecord {
  id: string;
  productId: string;
  variantId: string | null;
  warehouseId: string;
  onHand: number;
  reserved: number;
  /**
   * Whether the row's `onHand` counts (issue #3558): the product's own row while its variants share
   * the product's stock, a variant's row once the product counts per variant. Never the row of a
   * deleted variant. Answered by `listStockForProducts`.
   */
  counted?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * One **active** warehouse bound to a sales channel, in the order placement
 * walks them. See {@link InventoryStockReadPort.listChannelWarehouses}.
 */
export interface ChannelWarehouse {
  warehouseId: string;
  warehouseCode: string;
  isDefault: boolean;
}

/** Which warehouses serve which sales channel, and in what order. */
export interface WarehouseChannelAssignmentRecord {
  id: string;
  warehouseId: string;
  salesChannelId: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: Date;
}

/**
 * Container name: `inventoryStockReadPort`. Owner: `inventory`.
 *
 * `orders` reads stock at placement to pick warehouses, and `import_export`
 * reads it to export a stock sheet. Both reach the `StockLevel` entity today,
 * and `orders` does so through a **dynamic** import inside a method body —
 * invisible to a reviewer scanning the import block, which is why the boundary
 * check was taught to see one.
 *
 * `candidatesFor` answers the question `orders` actually asks: which
 * warehouses can serve this line on this channel, with how much available,
 * already shaped for {@link resolveAllocations}. Assembling that from three
 * tables is this module's business, and it was being assembled in `orders`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `inventory` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface InventoryStockReadPort {
  listStockForProducts(
    productIds: readonly string[],
    options?: { warehouseId?: string },
  ): Promise<StockLevelRecord[]>;
  listWarehouses(options?: { activeOnly?: boolean }): Promise<WarehouseRecord[]>;
  listChannelAssignments(salesChannelId: string): Promise<WarehouseChannelAssignmentRecord[]>;
  /**
   * The **active** warehouses bound to a channel, joined with their codes and
   * ordered the way placement walks them: `isDefault desc, sortOrder asc,
   * createdAt asc`. When the channel has no active warehouse bound, this
   * answers the seeded default warehouse — the fallback lives here rather than
   * in the caller, which is where it used to be spelled out of a UUID constant
   * copied from `warehouse.entity.ts` (D-94.4).
   *
   * Not a widening of {@link listChannelAssignments}: that one has a different
   * ordering and a different consumer, and both should keep saying what they
   * mean.
   *
   * **`candidatesFor` is not the method for the placement call site**, and the
   * distinction matters more than it looks. `candidatesFor` computes
   * availability through this module's own `EntityManager`, so it neither
   * takes nor holds the `PESSIMISTIC_WRITE` on `stock_levels` that stops two
   * concurrent placements allocating the same unit
   * (`test/contract/orders/place-stock-race.test.ts`). Placement therefore
   * takes the channel → warehouse binding from here and reads and locks the
   * stock rows itself, on its own transaction.
   */
  listChannelWarehouses(salesChannelId: string): Promise<ChannelWarehouse[]>;
  /**
   * The warehouses an order of `organizationId` on this channel may take stock from (issue #3840):
   * {@link listChannelWarehouses}, in its order, narrowed to the warehouses assigned to the
   * organization. An organization with none assigned, and `null` for a visitor who belongs to none,
   * leaves the channel's as they are.
   *
   * **The empty answer means that nothing which tracks stock can be ordered**, not "no limit": the
   * organization's list names none of the channel's warehouses.
   *
   * Ask this, and not {@link listChannelWarehouses}, wherever a buyer is told what an order can
   * take, so that the product page, the basket and the placement agree.
   */
  listOrderWarehouses(salesChannelId: string, organizationId: string | null): Promise<ChannelWarehouse[]>;
  /**
   * Candidate warehouses for one product line on one channel, ordered by
   * warehouse code, with `available = onHand - reserved`. An empty answer
   * means the line cannot be allocated anywhere, which is not the same as an
   * error.
   *
   * Read outside any caller's transaction — see the warning on
   * {@link listChannelWarehouses}.
   */
  candidatesFor(input: {
    productId: string;
    variantId?: string | null;
    salesChannelId: string | null;
  }): Promise<CandidateWarehouse[]>;
  /**
   * The allocations still held for the given order items — the rows a
   * cancellation has not released (`specs/142-order-transition-atomicity/`, D9).
   *
   * Asked by `orders`' repair command, which may not read this module's tables:
   * it knows which orders are cancelled and has to learn which of them still
   * hold stock before it proposes to release anything. One row per allocation,
   * so an order item split across warehouses answers more than once. An empty
   * input answers the empty list without a query.
   *
   * Read across organisations: the caller is an operator command listing every
   * tenant's stranded orders, and an allocation carries no organisation of its
   * own.
   */
  unreleasedAllocationsForOrderItems(
    orderItemIds: readonly string[],
  ): Promise<Array<{ orderItemId: string; warehouseId: string; quantity: number }>>;
  /**
   * The Inventory list's *Low stock* / *Out of stock* as a SQL predicate over
   * the caller's own product row, for `catalog`'s admin products list to place
   * inside its statement so the database filters and pages (issue #1624; the
   * owner allowed cross-module subqueries through a port, ruling on #955).
   *
   * `columns` names the caller's columns as quoted identifiers — for example
   * `"products"."id"` — and anything else is refused, so nothing a request
   * carries can reach the SQL. The predicate reads `stock_levels`, summed over
   * warehouses and variants, and never names the caller's table itself:
   *
   * - `out` — stock is managed and the cumulative on-hand is 0 or less;
   * - `low` — what the Inventory list marks as low: stock is managed and the cumulative on-hand is
   *   above 0 and at or below the product's threshold, or the highest default of its warehouses when
   *   it has none; for a product with a threshold per warehouse, one warehouse or more is above 0 and
   *   at or below its own (issue #4013). `lowStockThresholdMode` names the column that tells the two
   *   kinds apart; without it every product is judged by its total.
   *
   * A product with no stock row matches neither. Executes nothing; `?` in `sql`
   * binds `params` in order.
   */
  stockStatePredicate(
    state: 'low' | 'out',
    columns: { productId: string; manageStock: string; lowStockThreshold: string; lowStockThresholdMode?: string },
  ): { sql: string; params: string[] };
}

/** A basket line as {@link InventoryOrderabilityPort} judges it. */
export interface OrderableLineInput {
  /** The caller's own key: the answer is a map by it. */
  key: string;
  productId: string;
  variantId?: string | null;
  /** In pieces, as the order would take it. */
  quantity: number;
}

/** Why an order of the line would be refused for its stock. */
export interface OrderableLineShortage {
  /** `true` when not one piece can be ordered; `false` when only the quantity is too high. */
  soldOut: boolean;
  /**
   * How many pieces the line can have, and only where the channel shows its buyers exact numbers
   * (`inventory.display_mode` = `exact`); `null` everywhere else.
   */
  orderableQuantity: number | null;
}

/**
 * Container name: `inventoryOrderabilityPort`. Owner: `inventory`.
 *
 * Whether an order of these lines would be refused for its stock, before anybody places it: the one
 * reader for the basket, the checkout, quick order, saved lists and ordering again. It answers what
 * the placement would answer at this moment, from the same rows and by the same rules: the
 * channel's warehouses, `onHand - reserved`, the variant's own stock or the shared one, the
 * fulfilment strategy, and what the lines before it in the basket take.
 *
 * Advisory: it locks nothing, so the placement can still refuse a line this answered nothing about.
 *
 * **Owner off:** the seam fails closed. A consumer declares the edge `degrades-without` and asks
 * for the owner's presence first; an order is then placed without a stock check, so nothing is short.
 */
export interface InventoryOrderabilityPort {
  /** The lines that would be refused, by `key`; a line that can be ordered has no entry. */
  shortagesFor(input: {
    salesChannelId: string;
    /** The basket's organization; `null` for a guest. */
    organizationId: string | null;
    /** The organization's own fulfilment strategy, as the placement reads it; absent for none. */
    organization?: FulfilmentLayer;
    /** In the order of the basket. */
    lines: readonly OrderableLineInput[];
  }): Promise<Map<string, OrderableLineShortage>>;
}

// --- the bulk import surface -------------------------------------------------
//
// D-74, the second half of the same ruling `catalog` carries: `import_export`
// held this module's `StockLevel` class, wrote it inside its own transaction,
// and named the seeded warehouse by a UUID literal copied out of
// `warehouse.entity.ts`. All three go with the port — a caller has a SKU and a
// quantity, not a warehouse id.

/**
 * One row of a stock-level import.
 *
 * `productSku` rather than a product id: a spreadsheet addresses a product the
 * way an operator does, and resolving it is this module's business because it
 * is this module that decides a row addressing nothing is a rejected row.
 * `variantId` absent or `null` addresses the simple-product baseline level.
 *
 * `warehouseCode` names the warehouse by its unique `code`; a row without one
 * applies to the seeded default warehouse, as every row of the stock file did
 * before it had a warehouse column (issue #3792). A code that names no warehouse
 * refuses the row (`unknown_warehouse`). A row for a switched-off warehouse is
 * accepted, and writes nothing, when `onHand` is the quantity stored there (0 when
 * none is), and is refused otherwise (`inactive_warehouse`). Two rows of one call for the same product, variant and
 * warehouse are both refused (`repeated_stock_row`, or
 * `repeated_stock_row_no_warehouse` when they name no warehouse), and so is a row
 * without a variant for a product that counts stock per variant
 * (`stock_kept_per_variant`).
 */
export interface StockLevelImportRow {
  productSku: string;
  variantId?: string | null;
  onHand: number;
  warehouseCode?: string;
}

/**
 * Container name: `inventoryStockImportPort`. Owner: `inventory`.
 *
 * **`errors` no longer means that nothing was stored** (issue #3558): every row that can be stored
 * is, and `errors` names the others by their index in `rows`. A caller reads `imported`. The rows of
 * products without a variant row in the call are one transaction with one audit entry; the products
 * with one follow in small transactions with an entry each, so that no order waits for the whole
 * call. A product's rows are never split. When the store fails part-way, what is stored stays and
 * `errors` names every row that may not be; a call that throws knows of no stored row. Sending the same rows
 * again is safe either way: quantities are absolute, and an equal one changes nothing. With `inventory` off the call answers 503
 * `MODULE_DISABLED`; the caller is expected to decide presence before offering
 * the surface at all.
 */
export interface InventoryStockImportPort {
  importStockLevels(rows: readonly StockLevelImportRow[]): Promise<BulkImportReport>;
}

// --- the per-warehouse threshold copy ----------------------------------------

/** How many `(product, warehouse)` thresholds the copy wrote. */
export interface ProductThresholdCopyResult {
  copied: number;
}

/**
 * Container name: `inventoryProductThresholdWritePort`. Owner: `inventory`.
 *
 * Issue #185. `catalog` duplicates a product and carries the source's
 * per-warehouse low-stock thresholds over to the copy — with an
 * `insert … select` against `product_warehouse_low_stock_thresholds`, a table
 * this module owns and this module's migration creates. Four things were absent
 * from that statement at once: no import specifier, so the boundary check could
 * not see it; no gate, so the write proceeded with this module switched off; no
 * declared edge; and no audit row on this side, so rows appeared here with
 * nothing here having decided they should.
 *
 * The copy is therefore published rather than ledgered. It runs as one Command
 * on **this module's own transaction**, not the caller's: the duplication
 * commits its product row before it asks, an alerting profile is an indication
 * on a product rather than part of what makes one, and a duplicate that lost
 * its thresholds is exactly the duplicate an operator gets when this module was
 * never installed. Rolling a whole duplication back over it would be the wrong
 * trade in the other direction.
 *
 * **Owner off:** `catalog` declares this name `degrades-without` and decides
 * presence in front of the gate, so a duplicate made while this module is off
 * carries no per-warehouse thresholds and the duplication itself succeeds. The
 * gate `providePort` wraps this in stays real for any caller that forgets.
 */
export interface InventoryProductThresholdWritePort {
  /**
   * Copy every `(warehouse, threshold)` the source product carries onto the
   * target, overwriting a row the target already holds for the same warehouse.
   * A source with no thresholds answers `{ copied: 0 }` and records nothing —
   * the same rule the channel-membership service applies to an idempotent add.
   */
  copyProductWarehouseThresholds(input: {
    sourceProductId: string;
    targetProductId: string;
  }): Promise<ProductThresholdCopyResult>;
}

// --- the two pure allocation functions ---------------------------------------
//
// Relocated here from `inventory/services/` (feature 075, Phase P, FR-013).
// Both are pure over their arguments — candidate warehouses in, an allocation
// decision out — so switching `inventory` off cannot change the answer and a
// gated port answering 503 would be a bug rather than a degrade.
//
// `orders` calls both at placement, inside its own transaction, through a
// dynamic import. Publishing them removes the dynamic import rather than
// wrapping it.

export interface FulfilmentLayer {
  strategy: FulfilmentStrategy | null | undefined;
  warehouseOrder: string[] | null | undefined;
}

export interface EffectiveFulfilment {
  strategy: FulfilmentStrategy;
  warehouseOrder: string[];
}

/**
 * Effective fulfilment-strategy resolver (feature 010).
 *
 * The warehouse-picking strategy used to reserve stock at order placement is
 * configurable at three levels, resolved with precedence:
 *
 *   Product > Organization > Sales Channel (setting) > platform default
 *
 * Product and organisation each contribute an optional override layer; the
 * sales-channel layer, and the platform default behind it, are resolved
 * upstream by the settings module and arrive already collapsed into
 * `channelDefault`. The first layer with a non-null `strategy` wins and
 * supplies **both** its `strategy` and its `warehouseOrder` — the warehouse
 * walk for `defined_order` never mixes across layers.
 */
export function resolveEffectiveFulfilmentStrategy(
  product: FulfilmentLayer,
  organization: FulfilmentLayer,
  channelDefault: EffectiveFulfilment,
): EffectiveFulfilment {
  for (const layer of [product, organization]) {
    if (layer.strategy) {
      return { strategy: layer.strategy, warehouseOrder: layer.warehouseOrder ?? [] };
    }
  }
  return channelDefault;
}

/**
 * Whether a layer chooses `defined_order` and lists no warehouse (issue #3920). It is refused where it is
 * saved; one that is stored all the same takes stock as `default_first` does.
 */
export function definedOrderWithoutWarehouses(
  strategy: string | null | undefined,
  warehouseOrder: readonly string[] | null | undefined,
): boolean {
  return strategy === 'defined_order' && (warehouseOrder ?? []).length === 0;
}

export interface CandidateWarehouse {
  warehouseId: string;
  warehouseCode: string;
  /** `onHand - reserved`. */
  available: number;
  isDefault: boolean;
}

export interface AllocationDecision {
  warehouseId: string;
  quantity: number;
  /**
   * True when this allocation is going through with insufficient stock
   * because the product has `backorderEnabled = true`.
   */
  isBackorder: boolean;
}

export interface ResolveAllocationsInput {
  quantity: number;
  candidateWarehouses: CandidateWarehouse[];
  strategy: FulfilmentStrategy;
  /** When `defined_order`, the configured warehouse-id list to walk; an empty one walks as `default_first`. */
  warehouseOrder?: string[];
  /**
   * When the product allows backorder, lines that cannot be fully fulfilled
   * still go through; the unfulfilled remainder is flagged as a backorder
   * against the first-choice warehouse.
   */
  backorderEnabled: boolean;
}

/**
 * Whether a product may be ordered with nothing left (issue #3884): its own `backorderEnabled` and the
 * channel's `inventory.allow_negative_stock`, both. The one rule of the shop's stock answer, the basket
 * check, the placement, the feeds and the external catalogue API.
 */
export function mayOrderBelowZero(
  product: { backorderEnabled?: boolean | undefined } | null | undefined,
  allowNegativeStock: boolean,
): boolean {
  return allowNegativeStock && product?.backorderEnabled === true;
}

export type AllocationOutcome =
  | { ok: true; allocations: AllocationDecision[] }
  | { ok: false; reason: 'insufficient_stock' };

/**
 * Fulfilment-strategy resolver (feature 010 / FR-029…FR-033, research §R4).
 *
 * Picks a list of `(warehouseId, quantity)` allocations for a single order
 * line given the available candidate warehouses and the resolved strategy.
 * Tie-break on equal `available` quantities is warehouse-code lexical order —
 * deterministic and documented.
 *
 * Of the five strategies only `default_first` **splits** a line across
 * warehouses; the others pick a single warehouse per line and refuse the line
 * if that warehouse cannot fully satisfy the requested quantity.
 */
export function resolveAllocations(input: ResolveAllocationsInput): AllocationOutcome {
  const { quantity, candidateWarehouses, backorderEnabled } = input;
  const strategy = definedOrderWithoutWarehouses(input.strategy, input.warehouseOrder) ? 'default_first' : input.strategy;
  if (candidateWarehouses.length === 0) {
    // No warehouses at all: even a backorder has nothing to be flagged against.
    return { ok: false, reason: 'insufficient_stock' };
  }

  switch (strategy) {
    case 'any':
      return pickFirstWhole(quantity, sortByCode(candidateWarehouses), backorderEnabled);

    case 'default_first': {
      const preferred = candidateWarehouses.find((w) => w.isDefault);
      const others = sortByCode(candidateWarehouses.filter((w) => !w.isDefault));
      const ordered = preferred ? [preferred, ...others] : others;
      return splitAcross(quantity, ordered, backorderEnabled);
    }

    case 'lowest_stock_first': {
      const candidates = candidateWarehouses
        .filter((w) => w.available >= quantity)
        .sort(
          (a, b) => a.available - b.available || a.warehouseCode.localeCompare(b.warehouseCode),
        );
      // Nobody has enough: a backorder goes where the most pieces are (issue #3917).
      return pickFirstWhole(quantity, candidates.length > 0 ? candidates : sortByMostStock(candidateWarehouses), backorderEnabled);
    }

    case 'highest_stock_first':
      return pickFirstWhole(quantity, sortByMostStock(candidateWarehouses), backorderEnabled);

    case 'defined_order': {
      const order = input.warehouseOrder ?? [];
      const byId = new Map(candidateWarehouses.map((w) => [w.warehouseId, w]));
      const ordered = order
        .map((id) => byId.get(id))
        .filter((w): w is CandidateWarehouse => Boolean(w));
      return pickFirstWhole(quantity, ordered, backorderEnabled);
    }
  }
}

function sortByCode(list: CandidateWarehouse[]): CandidateWarehouse[] {
  return [...list].sort((a, b) => a.warehouseCode.localeCompare(b.warehouseCode));
}

function sortByMostStock(list: CandidateWarehouse[]): CandidateWarehouse[] {
  return [...list].sort((a, b) => b.available - a.available || a.warehouseCode.localeCompare(b.warehouseCode));
}

function pickFirstWhole(
  quantity: number,
  ordered: CandidateWarehouse[],
  backorderEnabled: boolean,
): AllocationOutcome {
  for (const w of ordered) {
    if (w.available >= quantity) {
      return {
        ok: true,
        allocations: [{ warehouseId: w.warehouseId, quantity, isBackorder: false }],
      };
    }
  }
  if (backorderEnabled && ordered.length > 0) {
    return {
      ok: true,
      allocations: [{ warehouseId: ordered[0]!.warehouseId, quantity, isBackorder: true }],
    };
  }
  return { ok: false, reason: 'insufficient_stock' };
}

function splitAcross(
  quantity: number,
  ordered: CandidateWarehouse[],
  backorderEnabled: boolean,
): AllocationOutcome {
  const allocations: AllocationDecision[] = [];
  let remaining = quantity;
  for (const w of ordered) {
    if (remaining <= 0) break;
    if (w.available <= 0) continue;
    const take = Math.min(w.available, remaining);
    allocations.push({ warehouseId: w.warehouseId, quantity: take, isBackorder: false });
    remaining -= take;
  }
  if (remaining === 0) return { ok: true, allocations };
  if (backorderEnabled && ordered.length > 0) {
    const first = ordered[0]!;
    const existing = allocations.find((a) => a.warehouseId === first.warehouseId);
    if (existing) {
      existing.quantity += remaining;
      existing.isBackorder = true;
    } else {
      allocations.push({ warehouseId: first.warehouseId, quantity: remaining, isBackorder: true });
    }
    return { ok: true, allocations };
  }
  return { ok: false, reason: 'insufficient_stock' };
}

/**
 * Container name: `inventoryFulfilmentPlanningPort`. Owner: `inventory`.
 *
 * The warehouse-picking **policy** placement runs, published (D-94.4).
 *
 * `orders` used to reach both halves through `await import(
 * '../../inventory/services/…')` inside the placement method body: a dynamic
 * import, invisible to a reviewer scanning the import block, of the rules that
 * decide which warehouse serves a line. Publishing them stops the policy being
 * something `orders` can re-implement by editing an import.
 *
 * Two methods and not two more on {@link InventoryStockReadPort}: a *read*
 * port that also decides policy makes its own name a lie. Both are **pure over
 * their arguments** — no `EntityManager`, no table, no clock — so the contract
 * stays FR-034-clean and the caller may run them inside its own transaction
 * without the owner ever touching it.
 */
export interface InventoryFulfilmentPlanningPort {
  /**
   * Product > Organization > Sales Channel (already collapsed into
   * `channelDefault`) > platform default. See
   * {@link resolveEffectiveFulfilmentStrategy}.
   */
  resolveEffectiveStrategy(
    product: FulfilmentLayer,
    organization: FulfilmentLayer,
    channelDefault: EffectiveFulfilment,
  ): EffectiveFulfilment;
  /**
   * One line's allocation plan over the candidate warehouses the caller has
   * already read **and locked**. See {@link resolveAllocations}.
   */
  planAllocations(input: ResolveAllocationsInput): AllocationOutcome;
}

/**
 * Container name: `inventoryAvailabilityPort`. Owner: `inventory`.
 *
 * One product's display band and its channel-public in-stock flag, in batch,
 * for a caller that is projecting a catalogue outward — `catalog`'s external
 * product surface and `product_feeds`' generation pipeline.
 *
 * The pieces an order can still take, on hand less reserved, in the warehouses
 * an order on the sales channel is placed against (issue #377: what the shop's
 * stock answer counts), mapped through the product / category / global threshold chain. A product
 * with no stock rows still gets an entry: `out_of_stock`, or `available` when
 * stock is not managed for it. That is what makes the result usable as a map —
 * a caller can tell "no stock" from "not asked about".
 *
 * `backorder` is there only with `inStock: false`: nothing is left, and an order on the channel takes the
 * product all the same ({@link mayOrderBelowZero}, issue #3884). Left out, the product is sold out.
 *
 * The shape was declared inline in a composition root's local type and in this
 * module's own cradle, twice, and the `providePort` call carried no type
 * argument at all — so a consumer resolving it had nothing to name and
 * `check:port-shape` had nothing to compare the registration to. Published in
 * `specs/110-instance-repository/` T118c, when the first consumer stopped being
 * a root.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. `catalog` declares this edge `degrades-without` and decides
 * presence in front of the gate, which is a consumer's judgement about its own
 * surface and not a property of this port; `product_feeds` binds it, because a
 * feed whose availability column is silently absent is worse than a run that
 * stops and records why.
 */
export interface InventoryAvailabilityPort {
  resolveAvailabilityBands(
    productIds: string[],
    salesChannelId: string,
    /** The organization the answer is for, whose own warehouses narrow the channel's (issue #3840). */
    organizationId?: string | null,
  ): Promise<Map<string, { band: StockDisplayBand; inStock: boolean; backorder?: true }>>;
  /**
   * The same `inStock`, for a variant (issue #3571): the product's stock while its variants share
   * it, the variant's own once the product counts stock per variant. By variant id, with an entry
   * for every variant asked for.
   */
  resolveVariantAvailability(
    variants: ReadonlyArray<{ productId: string; variantId: string }>,
    salesChannelId: string,
  ): Promise<Map<string, { inStock: boolean; backorder?: true }>>;
}

// ---------------------------------------------------------------------------
// Requests of the admin stock lists (issue #3744)
// ---------------------------------------------------------------------------

/** `GET /api/v1/admin/inventory/levels`. */
export const stockLevelListQuerySchema = z.object({
  productId: lenientId(),
  warehouseId: lenientId(),
  q: z.string().trim().describe('Part of a product name or SKU.').optional(),
  low: lenientSwitch('1', 'true').describe('Only levels at or below their low-stock threshold.'),
  out: lenientSwitch('1', 'true').describe('Only levels with nothing available.'),
  page: lenientInteger({ min: 0 }).describe('The first page is 0.'),
  pageSize: lenientInteger({ min: 1, max: 500 }),
});
export type StockLevelListQuery = z.infer<typeof stockLevelListQuerySchema>;

/** `GET /api/v1/admin/inventory/legacy`. */
export const legacyStockLevelListQuerySchema = z.object({
  productId: lenientIds(),
  /** An empty value is refused here: the route never read one as "no limit". */
  limit: z.preprocess((value) => (value === '' ? Number.NaN : value), lenientInteger({ min: 1, max: 500 })).optional(),
});
export type LegacyStockLevelListQuery = z.infer<typeof legacyStockLevelListQuerySchema>;

/** `GET /api/v1/admin/inventory/availability-notifications`. */
export const availabilityNotificationListQuerySchema = z.object({
  productId: lenientIds(),
  status: openChoice(['queued', 'notified', 'cancelled']),
  page: lenientInteger({ min: 0, unreadable: 0 }).describe('The first page is 0.'),
  pageSize: lenientInteger({ min: 1, max: 200 }),
});
export type AvailabilityNotificationListQuery = z.infer<typeof availabilityNotificationListQuerySchema>;

/** `PATCH /api/v1/admin/inventory/availability-notifications/:id`: a request can only be cancelled. */
export const cancelAvailabilityNotificationRequestSchema = z.object({ status: z.literal('cancelled') });
export type CancelAvailabilityNotificationRequest = z.infer<typeof cancelAvailabilityNotificationRequestSchema>;

/** `GET /api/v1/admin/warehouses`. */
export const warehouseListQuerySchema = z.object({
  activeOnly: lenientSwitch('true'),
  withTotals: z
    .preprocess((value) => value !== 'false', z.boolean())
    .describe('Whether each warehouse carries its stock totals. They are left out for `false` only.')
    .optional(),
  page: lenientInteger({ min: 0, unreadable: 0 }).describe('The first page is 0.'),
  pageSize: lenientInteger({ min: 1, max: 200 }),
});
export type WarehouseListQuery = z.infer<typeof warehouseListQuerySchema>;

/** `POST /api/v1/admin/inventory/import`: the file's text and the warehouse it is for. */
export const stockCsvImportRequestSchema = z.object({
  csv: z.string().min(1).describe('The file, with a `sku,onHand` header row.'),
  warehouseId: z.preprocess((value) => (typeof value === 'number' ? String(value) : value), z.string().min(1)),
});
export type StockCsvImportRequest = z.infer<typeof stockCsvImportRequestSchema>;

/** The query of `POST /api/v1/admin/inventory/import`. */
export const stockCsvImportQuerySchema = z.object({
  dryRun: lenientSwitch('true').describe('Checks the file and writes nothing.'),
  fileName: lenientText().describe('The file name, for the audit entry.'),
});
export type StockCsvImportQuery = z.infer<typeof stockCsvImportQuerySchema>;
