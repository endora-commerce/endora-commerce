import { z } from 'zod';
import { uuidSchema } from './common.js';
import { nextActionSchema, placeOrderRequestSchema } from './orders.js';
import { lineQuantitySchema, QUOTE_REQUEST_LINE_ITEMS_MAX, REQUEST_LINE_ITEMS_MAX } from './line-bounds.js';

/**
 * Quick-order contracts (feature 039). The quick-order page lets buyers
 * build a Cart or a Quote Request from a CSV / Excel file (`sku,quantity`
 * plus optional variant-attribute columns), search the catalog by SKU /
 * name / `quick_searchable` attribute, reorder a past order, manage their
 * default ordering preferences, and place a one-click order.
 *
 * The importer is lenient on whitespace + quoting; the import response is a
 * partition of the rows into recognised + rejected, with line numbers
 * preserved so the UI can highlight problem rows.
 */

// --- Shared ----------------------------------------------------------------

/**
 * Admin / sales-rep "act on behalf of" context. When present, the resulting
 * Cart / Quote Request is owned by this customer + organization and priced
 * under that organization's price list (FR-008).
 */
export const quickOrderOnBehalfSchema = z.object({
  customerAccountId: uuidSchema,
  organizationId: uuidSchema,
});
export type QuickOrderOnBehalf = z.infer<typeof quickOrderOnBehalfSchema>;

/**
 * The largest uploaded file the import reads, CSV or .xlsx, in bytes (5 MiB). A larger one is
 * refused with `413 QUICK_ORDER_IMPORT_TOO_LARGE`, `details.code: 'file_bytes'`, before it is read.
 */
export const QUICK_ORDER_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * The most an .xlsx workbook's parts may expand to, all together, in bytes (50 MiB). Measured
 * by unpacking before the workbook is parsed; a workbook over it is refused with
 * `details.code: 'expanded_bytes'`.
 */
export const QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES = 50 * 1024 * 1024;

/** The columns of a workbook row the import reads; a cell further right is not read. */
export const QUICK_ORDER_IMPORT_MAX_COLUMNS = 256;

/** An uploaded file (CSV or .xlsx), sent as base64 so the API owns parsing. */
export const quickOrderUploadFileSchema = z.object({
  filename: z.string().min(1).max(255),
  contentBase64: z.string().min(1).max(20_000_000),
});
export type QuickOrderUploadFile = z.infer<typeof quickOrderUploadFileSchema>;

export const quickOrderRejectionReasonSchema = z.enum([
  'sku_missing',
  'quantity_invalid',
  'product_not_found',
  'product_archived',
  'malformed_row',
  'variant_not_resolved',
  'variant_ambiguous',
  'row_limit_exceeded',
  /** Feature 155 — the product's total across the file is below its pieces minimum (P1). */
  'below_minimum',
]);
export type QuickOrderRejectionReason = z.infer<typeof quickOrderRejectionReasonSchema>;

// --- Import (CSV / Excel → preview) ---------------------------------------

/**
 * Either `csv` (legacy back-compat path) or `file` (CSV or .xlsx upload).
 * `onBehalfOf` is honoured only on the admin endpoint.
 */
export const quickOrderImportRequestSchema = z
  .object({
    csv: z.string().min(1).max(2_000_000).optional(),
    file: quickOrderUploadFileSchema.optional(),
    onBehalfOf: quickOrderOnBehalfSchema.optional(),
  })
  .refine((v) => Boolean(v.csv) || Boolean(v.file), {
    message: 'Either csv or file must be provided.',
  });
export type QuickOrderImportRequest = z.infer<typeof quickOrderImportRequestSchema>;

export const recognizedQuickOrderItemSchema = z.object({
  line: z.number().int().positive(),
  sku: z.string().min(1).max(255),
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  /** Resolved variant SKU when a variant was matched from attribute columns. */
  resolvedVariantSku: z.string().max(255).nullable().optional(),
  quantity: z.number().int().positive(),
  /** Other source lines merged into this one (duplicate SKU, summed qty). */
  mergedFromLines: z.array(z.number().int().positive()).optional(),
  /**
   * Feature 155 — operator's import only: the product's file total is below its pieces
   * minimum. The row stays recognised; the build judges it.
   */
  warning: z
    .object({
      reason: z.literal('below_minimum'),
      minimum: z.number().int().positive(),
      productTotal: z.number().int().nonnegative(),
    })
    .optional(),
});
export type RecognizedQuickOrderItem = z.infer<typeof recognizedQuickOrderItemSchema>;

export const rejectedQuickOrderItemSchema = z.object({
  line: z.number().int().positive(),
  raw: z.string(),
  reason: quickOrderRejectionReasonSchema,
  /** Feature 155 — on `below_minimum`: the product's pieces minimum. */
  minimum: z.number().int().positive().optional(),
  /** Feature 155 — on `below_minimum`: the file total the verdict used. */
  productTotal: z.number().int().nonnegative().optional(),
  /**
   * Issue #3410 — on `product_not_found`: `true` when the SKU matched nothing as written and more
   * than one product or variant has it in a different letter case, so none was chosen. Absent
   * otherwise.
   */
  ambiguousLetterCase: z.boolean().optional(),
});
export type RejectedQuickOrderItem = z.infer<typeof rejectedQuickOrderItemSchema>;

export const quickOrderImportSummarySchema = z.object({
  recognizedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  mergedCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  /** Feature 155 — operator's import only: recognised rows carrying a `warning`. */
  warningCount: z.number().int().nonnegative().optional(),
  /**
   * Issue #3384 — `true` when the file has no usable `sku,quantity` header row; its rows, if any,
   * are each rejected as `malformed_row`. Absent otherwise.
   */
  missingHeader: z.boolean().optional(),
});
export type QuickOrderImportSummary = z.infer<typeof quickOrderImportSummarySchema>;

export const quickOrderImportResponseSchema = z.object({
  recognized: z.array(recognizedQuickOrderItemSchema),
  rejected: z.array(rejectedQuickOrderItemSchema),
  summary: quickOrderImportSummarySchema,
});
export type QuickOrderImportResponse = z.infer<typeof quickOrderImportResponseSchema>;

// --- Preview (the buyer's import, held between the import and the build) ---

/**
 * Issue #809 — the hard maximum of a preview's line cap: the ceiling `quick_order.import_max_rows`
 * is clamped to. The cap itself is that setting's effective value, read when the preview is
 * written (PO ruling of 2026-11-08 on PR #942), and it counts the rows the import read —
 * recognised and rejected — never the rows past its limit, which the preview keeps as one
 * `summary.overflowCount`. So an import never exceeds it; it bounds what adding from search can
 * grow, and a write that adds no line is accepted even above a cap lowered since. Enforced by
 * `PUT /api/v1/quick-order/preview` as `422 VALIDATION_FAILED`,
 * `details: { code: 'too_many_lines', maximum }` (`maximum` = the setting), deliberately not by a
 * schema `.max()`, which would answer 400 — the same shape as {@link QUICK_ORDER_BUILD_MAX_ITEMS}.
 */
export const QUICK_ORDER_PREVIEW_MAX_LINES = 10_000;

/**
 * The largest preview body `PUT /api/v1/quick-order/preview` reads, in bytes; a larger one is
 * refused `413 VALIDATION_FAILED` before it is parsed. A rejected line's raw CSV text is not
 * bounded by the line cap, so the line cap alone does not bound what one buyer may store.
 */
export const QUICK_ORDER_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

/**
 * How long a preview is kept after it was last written, in seconds. A write (`PUT`) starts the
 * window again; a read does not, so a page left open does not keep the buyer's file alive.
 */
export const QUICK_ORDER_PREVIEW_TTL_SECONDS = 60 * 60;

/**
 * Feature 194 — the shape of an API error code a kept `refused` line carries. The preview is
 * buyer-written (`PUT /api/v1/quick-order/preview`), so the code is bounded and shaped rather than
 * free text.
 */
export const QUICK_ORDER_PREVIEW_REFUSAL_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The longest sentence a kept `refused` verdict carries. */
export const QUICK_ORDER_PREVIEW_MESSAGE_MAX = 300;

const previewNotAddedVariantsSchema = z.discriminatedUnion('reason', [
  z.object({
    reason: z.literal('below_minimum'),
    kind: z.enum(['pieces', 'packaging_unit']),
    minimum: z.number().int().positive(),
    productName: z.string().max(255),
    packagingUnitName: z.string().max(255).optional(),
  }),
  z.object({
    reason: z.literal('refused'),
    code: z.string().max(64).regex(QUICK_ORDER_PREVIEW_REFUSAL_CODE_PATTERN),
    /** Issue #2143 — the build's sentence for the code, for a storefront that does not know it. */
    message: z.string().max(QUICK_ORDER_PREVIEW_MESSAGE_MAX).optional(),
  }),
]);

/**
 * After a partial cart build (feature 155, FR-011 (b); widened by feature 194): why the cart did
 * not take a line that stays buildable. `below_minimum` carries the build's product and unit
 * names; `refused` carries the API error code the basket refused the line with. A
 * `product_not_found` line has no verdict: it leaves `recognized` for the preview's `rejected`
 * rows. The storefront writes it; nothing else reads it.
 *
 * A verdict without `reason` was written by 0.113 and earlier, and reads as `below_minimum`
 * (FR-019). The default can go one release after 0.114.0: the preview's TTL is one hour.
 */
export const quickOrderPreviewNotAddedSchema = z.preprocess(
  (value) =>
    value !== null && typeof value === 'object' && !('reason' in value)
      ? { ...value, reason: 'below_minimum' }
      : value,
  previewNotAddedVariantsSchema,
);
export type QuickOrderPreviewNotAdded = z.infer<typeof previewNotAddedVariantsSchema>;

export const quickOrderPreviewRecognizedItemSchema = recognizedQuickOrderItemSchema
  .omit({ warning: true })
  .extend({ notAdded: quickOrderPreviewNotAddedSchema.optional() });
export type QuickOrderPreviewRecognizedItem = z.infer<typeof quickOrderPreviewRecognizedItemSchema>;

/**
 * Issue #809 — the buyer's quick-order preview, as `quick_order` keeps it: one per buyer session,
 * scoped to the buyer's Organization, for {@link QUICK_ORDER_PREVIEW_TTL_SECONDS}. It is the
 * import's response (`quickOrderImportResponseSchema`) as the buyer has since edited it.
 *
 * `GET /api/v1/quick-order/preview` answers `{ data: QuickOrderPreview | null }` (`null`: none,
 * or expired), `PUT` replaces it and answers `{ data: QuickOrderPreview }`, `DELETE` drops it and
 * answers 204. All three need a signed-in buyer, and the session that wrote a preview is the only
 * one that reads it; no preview id travels anywhere.
 */
/**
 * The import's summary, plus what the preview keeps of the rows past the import's limit: how many
 * there were (`overflowCount`) and the limit they were past (`rowLimit`, stamped by the backend
 * when it is absent). The rows themselves are not kept.
 */
export const quickOrderPreviewSummarySchema = quickOrderImportSummarySchema.extend({
  overflowCount: z.number().int().nonnegative().optional(),
  rowLimit: z.number().int().positive().optional(),
});
export type QuickOrderPreviewSummary = z.infer<typeof quickOrderPreviewSummarySchema>;

export const quickOrderPreviewSchema = z.object({
  recognized: z.array(quickOrderPreviewRecognizedItemSchema),
  rejected: z.array(rejectedQuickOrderItemSchema),
  summary: quickOrderPreviewSummarySchema,
  /**
   * Issue #943 — the file lines the last step of a cart build gave a verdict (a line it did not
   * add for a reason other than a full cart), so the step's report names those lines and no
   * others: not the import's own rejected rows, and not a line an earlier step left out. At most
   * one build's worth (`REQUEST_LINE_ITEMS_MAX`). The storefront writes it after a step and drops
   * it on any other write; nothing else reads it.
   */
  stepVerdictLines: z.array(z.number().int().positive()).max(REQUEST_LINE_ITEMS_MAX).optional(),
});
export type QuickOrderPreview = z.infer<typeof quickOrderPreviewSchema>;

/**
 * Issue #3855 — the preview as `GET /api/v1/quick-order/preview` answers it: the stored one, and on a line of a
 * variant the buyer can see, its label in the request's language. The label is read with the
 * preview and never stored; a `PUT` that sends it back has it ignored.
 */
export const quickOrderPreviewReadSchema = quickOrderPreviewSchema.extend({
  recognized: z.array(quickOrderPreviewRecognizedItemSchema.extend({ variantLabel: z.string().optional() })),
});
export type QuickOrderPreviewRead = z.infer<typeof quickOrderPreviewReadSchema>;

// --- Build (confirmed import → Cart or Quote Request) ----------------------

export const quickOrderTargetSchema = z.enum(['cart', 'quote_request']);
export type QuickOrderTarget = z.infer<typeof quickOrderTargetSchema>;

export const quickOrderBuildLineSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.nullable().optional(),
  quantity: lineQuantitySchema,
});
export type QuickOrderBuildLine = z.infer<typeof quickOrderBuildLineSchema>;

/**
 * Feature 155 (FR-038, research R20) — the most items a build to the cart accepts. Enforced by
 * `QuickOrderBuildService.build` as its first step (`422 VALIDATION_FAILED`,
 * `details: { code: 'too_many_items', maximum }`), deliberately not by a schema `.max()`,
 * which would answer 400. A build to a quote request has its own bound,
 * {@link QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS} (issue #943).
 */
export const QUICK_ORDER_BUILD_MAX_ITEMS = REQUEST_LINE_ITEMS_MAX;

/**
 * Issue #943 — the most items a build to a quote request accepts: as many lines as one quote
 * request holds, so a list of up to 1,000 lines becomes one quote request. Refused as
 * {@link QUICK_ORDER_BUILD_MAX_ITEMS} is, with `maximum` naming this value.
 */
export const QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS = QUOTE_REQUEST_LINE_ITEMS_MAX;

/** Issue #943 — the most items a build to `target` accepts. */
export function quickOrderBuildMaxItems(target: QuickOrderTarget): number {
  return target === 'quote_request' ? QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS : QUICK_ORDER_BUILD_MAX_ITEMS;
}

export const quickOrderBuildRequestSchema = z.object({
  target: quickOrderTargetSchema,
  items: z.array(quickOrderBuildLineSchema).min(1),
  onBehalfOf: quickOrderOnBehalfSchema.optional(),
});
export type QuickOrderBuildRequest = z.infer<typeof quickOrderBuildRequestSchema>;

const reportLineBase = {
  /** Zero-based position of the line in the request's `items`. */
  index: z.number().int().nonnegative(),
  /** Echoed from the request line. */
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  quantity: z.number().int().positive(),
  /**
   * Issue #2143 — why the line was not added, in the language of the response, for a client that has no wording of
   * its own for the reason. Absent when the module has no sentence for it.
   */
  message: z.string().optional(),
};

/**
 * Feature 194: one request line a basket build did not add, keyed by its request `index`.
 *
 * - `below_minimum` (feature 155, R8): adding it would leave its product below a minimum.
 * - `product_not_found`: every 404 the basket gave — an unknown id, a product the buyer may not
 *   see, one the channel does not sell, one outside its publication window, or one switched off
 *   in the request's language. It carries the caller's own input and nothing else, so those
 *   causes cannot be told apart (Constitution XII; feature 155 FR-035, threat F1). `.strict()`
 *   holds that: a field added to it fails the schema test.
 * - `refused`: the line resolved and the basket would not write it; `code` is the API error code
 *   it refused the line with (never a 404's).
 */
export const quickOrderBuildReportLineSchema = z.discriminatedUnion('reason', [
  z.object({
    ...reportLineBase,
    reason: z.literal('below_minimum'),
    productName: z.string(),
    kind: z.enum(['pieces', 'packaging_unit']),
    minimum: z.number().int().positive(),
    /** Feature 155 — on a `packaging_unit` refusal: the unit's name, so the report can say which. */
    packagingUnitName: z.string().optional(),
  }),
  z.object({ ...reportLineBase, reason: z.literal('product_not_found') }).strict(),
  z.object({
    ...reportLineBase,
    reason: z.literal('refused'),
    code: z.string().min(1).max(64),
  }),
]);
export type QuickOrderBuildReportLine = z.infer<typeof quickOrderBuildReportLineSchema>;

export const quickOrderBuildResponseSchema = z.object({
  target: quickOrderTargetSchema,
  cartId: uuidSchema.optional(),
  checkoutUrl: z.string().optional(),
  quoteRequestId: uuidSchema.optional(),
  /** Customer-facing business Quote Request ID (shown in confirmations). */
  quoteRequestBusinessId: z.string().optional(),
  /** Feature 194 — target `cart`: how many request lines were added. Absent otherwise. */
  addedCount: z.number().int().nonnegative().optional(),
  /**
   * Feature 155, widened by feature 194 — target `cart`: every request line not added, by
   * `index`, in request order. Always present for target `cart` (empty when every line was
   * added); absent otherwise. `addedCount + rejected.length === items.length`. A build that
   * adds nothing still answers 200, with `addedCount: 0`.
   */
  rejected: z.array(quickOrderBuildReportLineSchema).optional(),
});
export type QuickOrderBuildResponse = z.infer<typeof quickOrderBuildResponseSchema>;

// --- Quick search ----------------------------------------------------------

/** Type-ahead search for SKU / name / quick_searchable attributes. */
export const quickOrderSearchQuerySchema = z.object({
  q: z.string().min(1).max(120),
  limit: z.coerce.number().int().positive().max(50).default(20),
});
export type QuickOrderSearchQuery = z.infer<typeof quickOrderSearchQuerySchema>;

export const quickOrderSearchMatchSchema = z.enum(['sku', 'name', 'attribute']);
export type QuickOrderSearchMatch = z.infer<typeof quickOrderSearchMatchSchema>;

export const quickOrderSearchResultSchema = z.object({
  productId: uuidSchema,
  sku: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'inactive']),
  matchedOn: z.array(quickOrderSearchMatchSchema).optional(),
  /** Issue #3558 — sold in variants: it is added as one of them, from `variants` or its product page. */
  variantRequired: z.boolean(),
  /**
   * Issue #3855 — the product's variants whose own SKU matched, each with its label in the request's language
   * ("Colour: Blue · Size: M"; its SKU when its values have no names). Not all its variants: at
   * most 10, and none while the search text is part of the product's SKU. Absent when there is none.
   */
  variants: z.array(z.object({ variantId: uuidSchema, sku: z.string(), label: z.string() })).optional(),
});
export type QuickOrderSearchResult = z.infer<typeof quickOrderSearchResultSchema>;

// --- Default ordering preferences -----------------------------------------

export const quickOrderPreferenceScopeSchema = z.enum(['organization', 'customer']);
export type QuickOrderPreferenceScope = z.infer<typeof quickOrderPreferenceScopeSchema>;

/**
 * Upsert a scope's defaults. Each field: omitted = leave unchanged;
 * explicit `null` = clear. Authorization is enforced per FR-018.
 */
export const quickOrderPreferenceUpsertSchema = z.object({
  scope: quickOrderPreferenceScopeSchema,
  scopeId: uuidSchema,
  defaultPaymentMethodId: uuidSchema.nullable().optional(),
  defaultDeliveryMethodId: uuidSchema.nullable().optional(),
  defaultBillingAddressId: uuidSchema.nullable().optional(),
  defaultShippingAddressId: uuidSchema.nullable().optional(),
});
export type QuickOrderPreferenceUpsert = z.infer<typeof quickOrderPreferenceUpsertSchema>;

/** Raw stored row for a scope (null fields = unset). */
export const quickOrderPreferenceSchema = z.object({
  scope: quickOrderPreferenceScopeSchema,
  scopeId: uuidSchema,
  defaultPaymentMethodId: uuidSchema.nullable(),
  defaultDeliveryMethodId: uuidSchema.nullable(),
  defaultBillingAddressId: uuidSchema.nullable(),
  defaultShippingAddressId: uuidSchema.nullable(),
});
export type QuickOrderPreference = z.infer<typeof quickOrderPreferenceSchema>;

const preferenceSourceSchema = z.enum(['customer', 'organization']).nullable();

/** Effective defaults for a customer after inheritance + eligibility check. */
export const quickOrderResolvedDefaultsSchema = z.object({
  paymentMethodId: uuidSchema.nullable(),
  deliveryMethodId: uuidSchema.nullable(),
  billingAddressId: uuidSchema.nullable(),
  shippingAddressId: uuidSchema.nullable(),
  source: z.object({
    payment: preferenceSourceSchema,
    delivery: preferenceSourceSchema,
    billing: preferenceSourceSchema,
    shipping: preferenceSourceSchema,
  }),
});
export type QuickOrderResolvedDefaults = z.infer<typeof quickOrderResolvedDefaultsSchema>;

// --- One-click buy ---------------------------------------------------------

/**
 * Why one-click buy is not offered. `permission_required` and
 * `cart_approval_required` (`specs/170-organization-roles/`, FR-050, R-6) are
 * the member's role — no `quick_order.one_click`, or no
 * `carts.order_without_approval` — and are judged first, in that order, before
 * the setting and the defaults.
 */
export const quickOrderOneClickEligibilitySchema = z.object({
  enabled: z.boolean(),
  reason: z
    .enum([
      'permission_required',
      'cart_approval_required',
      'setting_disabled',
      'missing_defaults',
      'ineligible_default',
    ])
    .nullable()
    .optional(),
  /**
   * Issue #3892 — what the order of the product, variant, quantity and unit asked about would cost
   * now, gross: `goods − discount + delivery + paymentSurcharge = total`. Computed as the placement
   * computes it. `null`: it cannot be computed, see `totalRefusal`. Absent: not asked for (no
   * `quantity`), or the buyer is not offered one-click buying.
   */
  total: z
    .object({
      goods: z.number().finite(),
      discount: z.number().finite().nonnegative(),
      delivery: z.number().finite().nonnegative(),
      paymentSurcharge: z.number().finite().nonnegative(),
      total: z.number().finite().nonnegative(),
      currency: z.string().length(3),
    })
    .nullable()
    .optional(),
  /** Why `total` is `null`: the error code the placement would refuse this order with. */
  totalRefusal: z.string().optional(),
});
export type QuickOrderOneClickEligibility = z.infer<typeof quickOrderOneClickEligibilitySchema>;

export const quickOrderOneClickRequestSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.nullable().optional(),
  /** Pieces, or units when `packagingUnitId` is set, as in `POST /cart/items`. Absent: the smallest order. */
  quantity: lineQuantitySchema.optional(),
  /** Order by a packaging unit of the product, as in `POST /cart/items`. */
  packagingUnitId: uuidSchema.optional(),
  idempotencyKey: z.string().max(200).optional(),
  /**
   * Issue #3892 — the total the buyer was shown, as in `POST /orders`: an order that costs more is
   * refused with `409 ORDER_TOTAL_INCREASED` and the total it costs now. Absent: nothing is compared.
   */
  expectedTotal: placeOrderRequestSchema.shape.expectedTotal,
});
export type QuickOrderOneClickRequest = z.infer<typeof quickOrderOneClickRequestSchema>;

export const quickOrderOneClickResponseSchema = z.object({
  order: z.object({
    id: uuidSchema,
    businessId: z.string(),
    status: z.string(),
    total: z.number().finite().nonnegative(),
    currency: z.string().length(3),
  }),
  nextAction: nextActionSchema.nullable(),
});
export type QuickOrderOneClickResponse = z.infer<typeof quickOrderOneClickResponseSchema>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `quick_order` publishes (feature 075, Phase P). One
// cross-module consumer: `customers` renders and edits a buyer's one-click
// defaults from its own customer-detail screen, so the surface and the table
// sit in different modules by design.
// ---------------------------------------------------------------------------

/**
 * Who is writing a preference, for the audit entry. Nothing in this repository
 * reads it since `DefaultPreferencePort.upsert` lost the parameter that took it
 * (issue #2536).
 *
 * @deprecated since 0.117.0; no replacement: the Command Bus takes the actor and the request details from the request.
 */
export interface PreferenceAuditContext {
  actorAdminUserId?: string | null;
  customerAccountId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

/**
 * Who is writing the preference.
 *
 * A discriminated union, not a bag of optional ids, and that is the point: a
 * buyer editing their own defaults, an Organization administrator editing a member's, a
 * salesperson editing an organisation in their reach and a platform admin editing
 * anybody's are four different authorisations, and each carries exactly the
 * one identifier its rule needs. A shape with four optional fields has twelve
 * states the rules cannot answer for.
 *
 * The authorisation itself stays on this module's side of the port.
 */
export type PreferenceActor =
  | { kind: 'customer'; customerAccountId: string }
  /**
   * A member holding the Organization's *Administrator* role — a buyer, not
   * the operator's `platform_admin`. Managing others' defaults is a reserved
   * capability, not a permission (`specs/170-organization-roles/` FR-012),
   * asked of `organizationPermissionPort.isAdministrator`.
   */
  | { kind: 'administrator'; organizationId: string }
  /**
   * A sales representative. Issue #305: their reach is every organisation
   * nobody else governs — assigned, roll-up and unassigned — which no list of
   * ids names, so the actor carries the question rather than an answer.
   */
  | { kind: 'salesperson'; reaches: (organizationId: string) => Promise<boolean> }
  | { kind: 'platform_admin' };

/**
 * Container name: `defaultPreferencePort`. Owner: `quick_order`.
 *
 * `resolveForCustomer` answers with the defaults **already resolved** —
 * falling back through the buyer's saved addresses and the platform's methods
 * — rather than the stored row, because the fallback chain is this module's
 * and a caller reproducing it would reproduce it differently.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `quick_order` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface DefaultPreferencePort {
  resolveForCustomer(customerAccountId: string): Promise<QuickOrderResolvedDefaults>;
  /**
   * Runs as the `quick_order.default_preference.update` Command: the Command
   * Bus takes the audit entry's actor and request details from the request.
   */
  upsert(actor: PreferenceActor, input: QuickOrderPreferenceUpsert): Promise<QuickOrderPreference>;
}
