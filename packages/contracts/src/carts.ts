import { z } from 'zod';
import { isoDateTimeSchema, moneySchema, uuidSchema } from './common.js';
import { boundedLineQuantity, lineQuantitySchema } from './line-bounds.js';
import { payerCommercialTermsSchema } from './related-payers.js';
import { twoDecimalAmount } from './money-input.js';

/**
 * Cart + CartItem contracts. The Cart can be anonymous (cookie-held) or
 * logged-in; `mergeAnonymousOnLogin` merges the anonymous basket into the
 * authenticated Cart on sign-in (R-09, FR-010).
 *
 * Feature 027 (Carts consolidation) extends this surface additively with:
 *   - the full cart-view payload (status / approval / discount / dropped
 *     lines / re-resolved per-line pricing)
 *   - the mini-cart payload (lightweight header dropdown)
 *   - coupon application / clear request and per-reason failure body
 *   - the three conversion requests (Cart→QR, QR→Cart, ShoppingList→Cart)
 *   - the organization-cart visibility list + detail
 *   - the per-Organization cart-approval policy toggle
 *   - the admin platform-wide carts list / detail / audit / reject
 */

// ────────────────────────────────────────────────────────────────────────
//  Foundation schemas (preserved verbatim; consumed by the legacy routes)
// ────────────────────────────────────────────────────────────────────────

export const cartItemSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  productSnapshot: z.object({
    sku: z.string(),
    name: z.string(),
    primaryAssetUrl: z.string().url().nullable(),
  }),
  variantId: uuidSchema.nullable(),
  variantSnapshot: z
    .object({
      sku: z.string(),
      label: z.string(),
    })
    .nullable(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
});
export type CartItem = z.infer<typeof cartItemSchema>;

export const cartSchema = z.object({
  id: uuidSchema,
  customerAccountId: uuidSchema.nullable(),
  organizationId: uuidSchema.nullable(),
  anonymousCartToken: z.string().nullable(),
  items: z.array(cartItemSchema),
  subtotal: moneySchema,
  itemCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Cart = z.infer<typeof cartSchema>;

export const addCartItemRequestSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.optional(),
  /**
   * Without `packagingUnitId` this is the number of base pieces. With
   * `packagingUnitId` it is the number of packaging units, and the resulting
   * line quantity is `unit.baseQuantity × quantity` (feature 043). At most
   * `LINE_QUANTITY_MAX` (issue #351).
   */
  quantity: lineQuantitySchema,
  /** Feature 043 — order by a packaging unit (e.g. a pallet) of this product. */
  packagingUnitId: uuidSchema.optional(),
});
export type AddCartItemRequest = z.infer<typeof addCartItemRequestSchema>;

/**
 * Issue #3558 — `POST /api/v1/cart/items/batch`: the members of a set, added together or not at all.
 * More lines than a cart holds answer `CART_LINE_CAP_EXCEEDED`.
 */
export const addCartItemsRequestSchema = z.object({ lines: z.array(addCartItemRequestSchema).min(1) });
export type AddCartItemsRequest = z.infer<typeof addCartItemsRequestSchema>;

// Foundation `updateCartItemRequestSchema` previously required positive
// quantity; feature 027 widens it to allow `0` (which deletes the line)
// per the storefront-cart contract. The old export `updateCartItemRequest`
// is kept as `updateCartItemRequestStrictSchema` for any caller that still
// needs the positive-only check.

export const updateCartItemRequestStrictSchema = z.object({
  quantity: lineQuantitySchema,
});
export type UpdateCartItemRequestStrict = z.infer<typeof updateCartItemRequestStrictSchema>;

/**
 * `0` removes the line; anything else up to `LINE_QUANTITY_MAX` (issue #351,
 * architect ruling R3 — it stopped at 999, below what the add path accepts, so a
 * buyer could add a line they could then not edit).
 */
export const updateCartItemRequestSchema = z.object({
  quantity: boundedLineQuantity(z.number().int().min(0)),
});
export type UpdateCartItemRequest = z.infer<typeof updateCartItemRequestSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — status & approval enums (shared across surfaces)
// ────────────────────────────────────────────────────────────────────────

/**
 * `working` (issue #169): a basket an order is placed from on the customer's
 * behalf, beside their active basket. Never listed and never the customer's
 * basket; it ends `completed` against its order or is removed.
 */
export const cartStatusSchema = z.enum(['active', 'abandoned', 'completed', 'rejected', 'working']);
export type CartStatus = z.infer<typeof cartStatusSchema>;

export const cartApprovalStatusSchema = z.enum([
  'not_required',
  'pending',
  'approved',
  'rejected_by_org_admin',
]);
export type CartApprovalStatus = z.infer<typeof cartApprovalStatusSchema>;

export const cartPrimaryCtaSchema = z.enum([
  'checkout',
  'submit_for_approval',
  'awaiting_approval',
  'blocked_by_organization',
]);
export type CartPrimaryCta = z.infer<typeof cartPrimaryCtaSchema>;

export const couponDropReasonSchema = z.enum([
  'invalid_code',
  'expired',
  'below_min_spend',
  'wrong_channel',
  'wrong_customer_group',
  'wrong_organization',
  'coupon_format_invalid',
  'usage_limit_reached',
]);
export type CouponDropReason = z.infer<typeof couponDropReasonSchema>;

export const cartDroppedLineReasonSchema = z.enum([
  'not_purchasable',
  'out_of_stock',
  'no_price_in_customer_list',
  'removed_by_conversion',
  /** Feature 155 — the line would leave its product below a minimum (R8). */
  'below_minimum',
  /** Issue #3376 — a bundle or a grouped set, which is added from its product page. */
  'composite_product',
  /** Issue #3558 — the product is sold in variants and the line names none. */
  'variant_required',
  /** Issue #3558 — the line's variant was deleted, or is not the product's. */
  'variant_unavailable',
]);
export type CartDroppedLineReason = z.infer<typeof cartDroppedLineReasonSchema>;

export const cartLineUnavailableReasonSchema = z.enum([
  /** Not one piece can be ordered now. */
  'out_of_stock',
  /** Some can, but fewer than the line asks for; `orderableQuantity` says how many where the shop shows numbers. */
  'insufficient_stock',
  'not_purchasable',
  'no_price_in_customer_list',
  /** Issue #3558 — no variant is chosen: the buyer chooses one on the product page. */
  'variant_required',
  /** Issue #3558 — the chosen variant was deleted. */
  'variant_unavailable',
  /** Issue #3558 — the product is sold in variants and has none left: there is nothing to choose. */
  'no_variants',
  /** Issue #3558 — the same on a line priced by a quote: the seller sets the variant on the quote. */
  'awaiting_seller',
]);
export type CartLineUnavailableReason = z.infer<typeof cartLineUnavailableReasonSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — full / mini cart-view response shapes
// ────────────────────────────────────────────────────────────────────────

const couponCodeRegex = /^[A-Z0-9_-]{1,64}$/;

export const cartViewLineSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  /**
   * The product's name in the response language, `null` when it is not known
   * to the reply: the line-mutation replies (`POST`/`PATCH`/`DELETE
   * /api/v1/cart/items…`) do not resolve product names and answer `null` on
   * every line; `GET /api/v1/cart` resolves it (issue #128).
   */
  productName: z.string().nullable(),
  /**
   * Feature 163 (owner decision S1 = A) — `null` when the product is not
   * available at the basket's (channel, language): the line keeps its name and
   * SKU and reads `unavailable`, and links nowhere, because the product page
   * answers 404 there.
   */
  productSlug: z.string().nullable().optional(),
  /** The product's SKU, kept on an unavailable line too. */
  productSku: z.string().nullable().optional(),
  /**
   * Issue #3558 — the variant's own SKU and its label in the response language ("Colour: Red · Size:
   * M"), as they are now. `null` on a line without a variant, on one whose variant was deleted, and
   * in the replies that resolve no product name either.
   */
  variantSku: z.string().nullable().optional(),
  variantLabel: z.string().nullable().optional(),
  /**
   * The picture a listing shows of the product in this basket's sales channel and language, or
   * `null`: it has none, or it is not available there. Answered by `GET /api/v1/cart`
   * (issue #3799); like the name, `null` on the line-mutation replies, which do not resolve it.
   */
  productThumbnailUrl: z.string().nullable().optional(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
  unavailable: z.boolean(),
  unavailableReason: cartLineUnavailableReasonSchema.nullable(),
  /** On `insufficient_stock`: how many pieces can be ordered, only where the channel shows exact stock numbers. */
  orderableQuantity: z.number().int().nonnegative().optional(),
  /**
   * Feature 043 — set when the line was added as a packaging unit (e.g. a
   * pallet). `displayName` already includes the appended unit name.
   */
  packagingUnitName: z.string().nullable().optional(),
  packagingUnitBaseQuantity: z.number().int().positive().nullable().optional(),
  displayName: z.string().nullable().optional(),
  /** Feature 155 — the product's current pieces minimum (null = none); the storefront's input floor. */
  minOrderQuantity: z.number().int().positive().nullable().optional(),
  /** Feature 155 — set when this line is below a current minimum and not exempt (FR-013, FR-028). */
  belowMinimum: z
    .object({
      kind: z.enum(['pieces', 'packaging_unit']),
      minimum: z.number().int().positive(),
      packagingUnitName: z.string().optional(),
    })
    .nullable()
    .optional(),
  /**
   * Issue #436 — the line's VAT rate as a fraction (`0.23`), resolved the way
   * placement resolves it: the product's tax class against the Organization's
   * VAT status and country. Answered by `GET /api/v1/cart`; absent on the
   * line-mutation replies, and `null` when the read could not resolve it.
   */
  taxRate: z.number().finite().nonnegative().nullable().optional(),
  /**
   * Issue #436 — the line's own gross, `round_half_up(lineTotal × (1 + taxRate))`
   * (owner ruling of 2026-10-24). Informational: the line grosses may add up to
   * a cent more or less than the cart's gross, which is the per-rate figure in
   * {@link cartVatSchema}. Present and absent with `taxRate`.
   */
  lineGross: moneySchema.nullable().optional(),
});
export type CartViewLine = z.infer<typeof cartViewLineSchema>;

/** Issue #436 — one rate's row of the cart's VAT: two-place amounts in the cart's currency. */
export const cartVatRowSchema = z.object({
  /** The rate as a fraction, `0.23`. */
  taxRate: z.number().finite().nonnegative(),
  /** The sum of the line nets at this rate. */
  net: z.number().finite(),
  /** `round_half_up(net × taxRate)`, once per rate. */
  vat: z.number().finite(),
  /** `net + vat`. */
  gross: z.number().finite(),
});
export type CartVatRow = z.infer<typeof cartVatRowSchema>;

/**
 * Issue #436 — the cart's VAT under the one VAT method (owner ruling of
 * 2026-10-24): per rate, on the sum of the line nets at that rate, rounded
 * half-up once; gross = net + VAT. The same computation the order makes at
 * placement, for the same lines and rates, so the cart's gross is the order's
 * before the checkout's delivery and payment charges. The rows are the goods'
 * before the discount. A client renders these figures and does not compute VAT itself.
 */
export const cartVatSchema = z.object({
  currency: z.string().length(3),
  /** One row per rate, ascending. */
  rows: z.array(cartVatRowSchema),
  /** The sum of the rows' VAT. */
  vatTotal: z.number().finite(),
  /**
   * What the goods come to before the discount, `subtotal + vatTotal`; with a
   * discount it can be a grosz off, so that less `discount` it is `grandTotalGross`.
   */
  subtotalGross: z.number().finite(),
  /**
   * What the discount takes off `subtotal` (issue #926): it is a gross amount
   * whose net lowers the goods' net, and so their VAT, line by line, by the
   * rule the order is placed under. Optional so that an older reply still parses.
   */
  discountNet: z.number().finite().nonnegative().optional(),
  /** What the buyer pays for the goods after the discount: `subtotalGross` less `discount`. */
  grandTotalGross: z.number().finite(),
});
export type CartVat = z.infer<typeof cartVatSchema>;

export const cartMiniLineSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  /** Answered on every mini line (issue #128); `null` = the line is not a variant. */
  variantId: uuidSchema.nullable().optional(),
  /**
   * Declared since feature 027 and **not answered by the mini view** (issue
   * #128) — it skips the product lookup on purpose (FR-007). A client must
   * treat both as absent.
   */
  productName: z.string().nullable().optional(),
  productThumbnailUrl: z.string().nullable().optional(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
});
export type CartMiniLine = z.infer<typeof cartMiniLineSchema>;

const cartDiscountSchema = z
  .object({
    code: z.string().nullable(),
    amount: z.number().nonnegative(),
    currency: z.string().length(3),
  })
  .nullable();

const cartDroppedLineSchema = z.object({
  productId: uuidSchema,
  productName: z.string(),
  reason: cartDroppedLineReasonSchema,
  /** Feature 155 — the minimum a `below_minimum` line missed. */
  minimum: z.number().int().positive().optional(),
  /**
   * Issue #2143 — why the line was left out, in the language of the response, for a client that has no wording of
   * its own for the reason. Absent when the module has no sentence for it.
   */
  message: z.string().optional(),
});

/** Feature 045 — one applied promotion's contribution to the cart discount. */
export const cartAppliedPromotionSchema = z.object({
  promotionId: uuidSchema,
  couponId: uuidSchema.nullable().default(null),
  /** Issue #4015 — the coupon code it applied by, `null` for an automatic promotion. */
  code: z.string().nullable().optional(),
  amount: z.number().nonnegative(),
  currency: z.string().length(3),
});
export type CartAppliedPromotion = z.infer<typeof cartAppliedPromotionSchema>;

const couponDroppedThisReadSchema = z
  .object({
    code: z.string(),
    reason: couponDropReasonSchema,
  })
  .nullable();

/**
 * Why an approved cart is approved no longer. What the system changed sends the
 * cart back to its approver (`pending`): its coupon no longer counts, or its prices
 * were brought up to date. `cart_changed`: the buyer changed the cart, or the payer
 * it was bought for can no longer be used, which withdraws the approval
 * (`not_required`) until the buyer sends it again. `null` for any other cart.
 */
export const cartApprovalReturnSchema = z.discriminatedUnion('cause', [
  z.object({
    cause: z.literal('coupon_dropped'),
    code: z.string(),
    reason: couponDropReasonSchema,
    returnedAt: isoDateTimeSchema,
  }),
  z.object({ cause: z.literal('prices_updated'), returnedAt: isoDateTimeSchema }),
  z.object({ cause: z.literal('cart_changed'), returnedAt: isoDateTimeSchema }),
]);
export type CartApprovalReturn = z.infer<typeof cartApprovalReturnSchema>;

/**
 * Issue #650 — the rejection of the buyer's previous basket on this channel.
 *
 * A rejection closes the basket it rejects (`status = 'rejected'`), so the
 * buyer's next cart read is a new active basket whose own `approvalStatus` is
 * `not_required` and can never say `rejected_by_org_admin`. Without this the
 * buyer was never told. It is answered while (a) the buyer has a rejected
 * basket on the channel — the most recent one is answered — and
 * (b) the current basket has not been sent for approval since. A basket
 * ordered or converted to a quote request after the rejection ends it too.
 * `null` otherwise, and always `null` for an anonymous basket.
 */
export const cartPreviousRejectionSchema = z.object({
  /** The rejected basket. */
  cartId: uuidSchema,
  rejectedAt: isoDateTimeSchema,
  /** The reason the administrator gave; `null` only for a row stored without one. */
  reason: z.string().nullable(),
  /**
   * Issue #755 — how many of the rejected basket's lines were restored into
   * the basket answered. The basket opened after a rejection starts with them,
   * once; `0` when nothing was restored into this basket (it already existed,
   * the buyer may not create baskets, or nothing could be added).
   */
  restoredLineCount: z.number().int().nonnegative().default(0),
  /**
   * Issue #755 — the rejected basket's lines the restore skipped, because they
   * can no longer be bought here, with the reason. `[]` when none was skipped
   * or nothing was restored.
   */
  skippedLines: z.array(cartDroppedLineSchema).default([]),
});
export type CartPreviousRejection = z.infer<typeof cartPreviousRejectionSchema>;

/**
 * Issue #3375 — the buyer changed Organization, and this basket replaced the one
 * of the Organization they left. Answered from the read that opened it until the
 * buyer changes the basket; `null` otherwise, and when the old basket was empty.
 */
export const cartPreviousOrganizationSchema = z.object({
  /** How many of the old basket's lines came along, priced for the new Organization. */
  carriedLineCount: z.number().int().nonnegative(),
  /** The lines that did not, because they cannot be bought here, with the reason. */
  skippedLines: z.array(cartDroppedLineSchema),
  /** The old basket was made from a quote for that Organization, so nothing came along. */
  quoteLeftBehind: z.boolean(),
  /** The buyer's role in the new Organization does not allow creating a cart, so nothing came along. */
  creationNotAllowed: z.boolean().default(false),
});
export type CartPreviousOrganization = z.infer<typeof cartPreviousOrganizationSchema>;

/**
 * `specs/182-related-payers/` (FR-110, research R-3) — the cart's *Buying for*
 * context: the payer the cart is bought for, and the terms its link carried when
 * it was set. `null` — the buyer's own Organization. With `terms = 'payer'` every
 * price of the cart is the payer's (FR-111).
 */
export const cartBuyingForSchema = z.object({
  organizationId: uuidSchema,
  name: z.string(),
  terms: payerCommercialTermsSchema,
});
export type CartBuyingFor = z.infer<typeof cartBuyingForSchema>;

/**
 * Why a cart read dropped its *Buying for* context and repriced for the buyer
 * (FR-116): the link stopped being usable, its terms changed to the buyer's, or
 * the capability is absent (module off, or switched off on the channel).
 */
export const cartBuyingForResetReasonSchema = z.enum(['link_not_usable', 'terms_changed', 'capability_unavailable']);
export type CartBuyingForResetReason = z.infer<typeof cartBuyingForResetReasonSchema>;

/**
 * `specs/225-cart-approval-limit/` — up to what amount an Organization's carts need
 * no approval: the net value of the goods after every discount, delivery and payment
 * surcharges left out. A cart in another currency needs approval.
 */
export const cartApprovalLimitSchema = z.object({
  amount: twoDecimalAmount(z.number().positive().max(999_999_999_999.99)),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type CartApprovalLimit = z.infer<typeof cartApprovalLimitSchema>;

/**
 * `PUT /api/v1/organization/cart-approval-limit` and its operator twin,
 * `PUT /api/v1/admin/organizations/:id/cart-approval-limit`. `null` removes the
 * limit: every cart of a member whose role needs approval is approved by a person.
 */
export const setCartApprovalLimitRequestSchema = z.strictObject({
  limit: cartApprovalLimitSchema.nullable(),
});
export type SetCartApprovalLimitRequest = z.infer<typeof setCartApprovalLimitRequestSchema>;

/** The Organization's limit, `null` for none, and when it was last set. Answered by both pairs. */
export const cartApprovalLimitViewSchema = z.object({
  limit: cartApprovalLimitSchema.nullable(),
  updatedAt: isoDateTimeSchema.nullable(),
});
export type CartApprovalLimitView = z.infer<typeof cartApprovalLimitViewSchema>;

export const cartFullPayloadSchema = z.object({
  id: uuidSchema.nullable(),
  customerAccountId: uuidSchema.nullable(),
  organizationId: uuidSchema.nullable(),
  salesChannelId: uuidSchema.nullable(),
  anonymousCartToken: z.string().nullable(),
  status: cartStatusSchema,
  approvalStatus: cartApprovalStatusSchema,
  items: z.array(cartViewLineSchema),
  itemCount: z.number().int().nonnegative(),
  subtotal: moneySchema,
  discount: cartDiscountSchema,
  /** Feature 045 — per-promotion breakdown of the cart discount. */
  appliedPromotions: z.array(cartAppliedPromotionSchema).default([]),
  /**
   * The goods' net after the discount, `subtotal − vat.discountNet`. `discount`
   * is a gross reduction (issues #1350, #1396) whose net comes off the lines it
   * applies to (issue #926), as on the order and the invoice. What the buyer
   * pays is `vat.grandTotalGross`.
   */
  grandTotal: moneySchema,
  primaryCta: cartPrimaryCtaSchema,
  droppedLines: z.array(cartDroppedLineSchema),
  couponDroppedThisRead: couponDroppedThisReadSchema,
  /**
   * `null` on the empty basket — the reply for a caller who has no basket yet,
   * whose `id` is `null` too (issue #128). A basket that exists always carries
   * all three.
   */
  createdAt: isoDateTimeSchema.nullable(),
  updatedAt: isoDateTimeSchema.nullable(),
  lastActivityAt: isoDateTimeSchema.nullable(),
  /**
   * Issue #650 — see {@link cartPreviousRejectionSchema}. Additive: a reply
   * without the key parses as `null`.
   */
  previousRejection: cartPreviousRejectionSchema.nullable().default(null),
  /**
   * Issue #3375 — see {@link cartPreviousOrganizationSchema}. Additive: a reply
   * without the key parses as `null`.
   */
  previousOrganization: cartPreviousOrganizationSchema.nullable().default(null),
  /** See {@link cartApprovalReturnSchema}. Additive: a reply without the key parses as `null`. */
  approvalReturn: cartApprovalReturnSchema.nullable().default(null),
  /**
   * The Organization's {@link cartApprovalLimitSchema}, for a buyer whose role needs
   * approval while the cart is in none; `null` otherwise. Additive: a reply without
   * the key parses as `null`.
   */
  approvalLimit: cartApprovalLimitSchema.nullable().default(null),
  /**
   * Issue #436 — see {@link cartVatSchema}. Answered by `GET /api/v1/cart`;
   * `null` on the empty basket, on the line-mutation replies and when the read
   * could not resolve a rate. Additive: a reply without the key parses as `null`.
   */
  vat: cartVatSchema.nullable().default(null),
  /**
   * `specs/182-related-payers/` — see {@link cartBuyingForSchema}. Additive: a
   * reply without the key parses as `null`.
   */
  buyingFor: cartBuyingForSchema.nullable().default(null),
  /**
   * `specs/182-related-payers/` FR-116 — set on the one read that dropped the
   * context, so the storefront can say why the prices changed. `null` otherwise.
   */
  buyingForReset: z.object({ reason: cartBuyingForResetReasonSchema }).nullable().default(null),
});
export type CartFullPayload = z.infer<typeof cartFullPayloadSchema>;

/** `PUT /api/v1/cart/buying-for` (FR-110). `null` returns the cart to the buyer itself. */
export const setCartBuyingForRequestSchema = z.strictObject({
  payerOrganizationId: uuidSchema.nullable(),
});
export type SetCartBuyingForRequest = z.infer<typeof setCartBuyingForRequestSchema>;

/**
 * One line of a repricing (FR-113, FR-114): the unit price before and after the
 * switch. A line with no price in the new context stays in the cart, `unpriced`,
 * with `after = null`; `before = null` for a line that had none either.
 */
export const cartRepricedLineSchema = z
  .object({
    lineId: uuidSchema,
    before: moneySchema.nullable(),
    after: moneySchema.nullable(),
    unpriced: z.boolean(),
  })
  .refine((line) => (line.after === null) === line.unpriced, {
    path: ['after'],
    message: 'An unpriced line has no price after the switch, and a priced one has',
  });
export type CartRepricedLine = z.infer<typeof cartRepricedLineSchema>;

const repricedPromotionSchema = z.object({
  promotionId: uuidSchema,
  /** In the request's language; `null` when the promotion has no name to show. */
  name: z.string().nullable(),
});

/** What switching *Buying for* changed (FR-113). */
export const cartRepricingSummarySchema = z.object({
  lines: z.array(cartRepricedLineSchema),
  promotionsAdded: z.array(repricedPromotionSchema),
  promotionsRemoved: z.array(repricedPromotionSchema),
});
export type CartRepricingSummary = z.infer<typeof cartRepricingSummarySchema>;

/** The reply of `PUT /api/v1/cart/buying-for`: the repriced cart and what changed. */
export const setCartBuyingForResponseSchema = z.object({
  data: cartFullPayloadSchema.extend({ repricing: cartRepricingSummarySchema }),
});
export type SetCartBuyingForResponse = z.infer<typeof setCartBuyingForResponseSchema>;

export const cartFullResponseSchema = z.object({ data: cartFullPayloadSchema });
export type CartFullResponse = z.infer<typeof cartFullResponseSchema>;

/**
 * `GET /api/v1/cart?view=mini` — the header's lightweight basket (feature 027,
 * FR-007).
 *
 * What the route answers is `id`, `itemCount`, `items` and `subtotal`, on an
 * empty basket too. `status`, `approvalStatus`, `grandTotal` and `primaryCta`
 * were declared required here and have **never been answered** by the mini
 * view, which skips the coupon and promotion work they need on purpose; they
 * are optional so the schema describes the wire (issue #128). A client that
 * needs them reads the full view.
 */
export const cartMiniPayloadSchema = z.object({
  id: uuidSchema.nullable(),
  status: cartStatusSchema.optional(),
  approvalStatus: cartApprovalStatusSchema.optional(),
  items: z.array(cartMiniLineSchema),
  itemCount: z.number().int().nonnegative(),
  /**
   * The sum of the lines at their stored unit prices — no re-pricing, no
   * discount. Answered on every mini reply; optional only so a value that
   * parsed before it was declared still parses.
   */
  subtotal: moneySchema.optional(),
  /** As the full view's `grandTotal`: the net after the discount, never below zero. */
  grandTotal: moneySchema.optional(),
  primaryCta: cartPrimaryCtaSchema.optional(),
});
export type CartMiniPayload = z.infer<typeof cartMiniPayloadSchema>;

export const cartMiniResponseSchema = z.object({ data: cartMiniPayloadSchema });
export type CartMiniResponse = z.infer<typeof cartMiniResponseSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — save line to shopping list (US1)
// ────────────────────────────────────────────────────────────────────────

export const saveCartItemToListSchema = z.object({
  shoppingListId: uuidSchema,
});
export type SaveCartItemToList = z.infer<typeof saveCartItemToListSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — up-sells (US1)
// ────────────────────────────────────────────────────────────────────────

export const upsellProductSchema = z.object({
  productId: uuidSchema,
  productName: z.string(),
  productSlug: z.string(),
  productThumbnailUrl: z.string().nullable(),
  /**
   * The net price the catalogue shows for the product to this basket's buyer; the lowest one of a
   * product with variants. `null` for a product sold on request only or that nothing prices.
   */
  unitPrice: moneySchema.nullable(),
  /** Issue #3195 — as {@link ProductSummary}'s: the variants differ in price, so `unitPrice` is a "from". */
  priceVariesByVariant: z.boolean().optional(),
  /**
   * Issue #3164 — the VAT rate this basket is charged for the product, a fraction. Absent or `null`
   * when it could not be resolved: show the net, labelled net.
   */
  vatRate: z.number().finite().nonnegative().nullable().optional(),
  matchCount: z.number().int().positive(),
});
export type UpsellProduct = z.infer<typeof upsellProductSchema>;

export const upsellsResponseSchema = z.object({ data: z.array(upsellProductSchema) });
export type UpsellsResponse = z.infer<typeof upsellsResponseSchema>;

export const cartUpsellsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(24).optional(),
});
export type CartUpsellsQuery = z.infer<typeof cartUpsellsQuerySchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — coupon application (US2)
// ────────────────────────────────────────────────────────────────────────

export const applyCartCouponSchema = z.object({
  code: z.string().regex(couponCodeRegex).nullable(),
});
export type ApplyCartCoupon = z.infer<typeof applyCartCouponSchema>;

export const couponFailureBodySchema = z.object({
  error: z.object({
    code: z.literal('CART_COUPON_REJECTED'),
    message: z.string(),
    details: z.object({
      reason: couponDropReasonSchema,
      shortfall: moneySchema.optional(),
    }),
  }),
});
export type CouponFailureBody = z.infer<typeof couponFailureBodySchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — conversions (US3)
// ────────────────────────────────────────────────────────────────────────

export const convertCartToQrSchema = z.object({
  note: z.string().max(2000).optional(),
});
export type ConvertCartToQr = z.infer<typeof convertCartToQrSchema>;

export const convertCartToQrResponseSchema = z.object({
  data: z.object({
    quoteRequestId: uuidSchema,
    cartId: uuidSchema,
    quoteRequestSlug: z.string(),
  }),
});
export type ConvertCartToQrResponse = z.infer<typeof convertCartToQrResponseSchema>;

export const cartFromQrResponseSchema = z.object({
  data: z.object({
    cartId: uuidSchema,
    appendedLineCount: z.number().int().nonnegative(),
    droppedLines: z.array(cartDroppedLineSchema),
  }),
});
export type CartFromQrResponse = z.infer<typeof cartFromQrResponseSchema>;

export const cartFromShoppingListResponseSchema = z.object({
  data: z.object({
    cartId: uuidSchema,
    appendedLineCount: z.number().int().nonnegative(),
    droppedLines: z.array(cartDroppedLineSchema),
  }),
});
export type CartFromShoppingListResponse = z.infer<typeof cartFromShoppingListResponseSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — organization-carts (US4 visibility + policy + approval)
// ────────────────────────────────────────────────────────────────────────

export const orgCartSummarySchema = z.object({
  id: uuidSchema,
  ownerCustomerAccountId: uuidSchema,
  /**
   * The owner as the members page names a member: first and last name, else
   * the e-mail, else the account id (issue #751; it was the e-mail alone).
   */
  ownerDisplayName: z.string(),
  /** The owner's e-mail, shown beside the name; `null` when the account is gone (issue #751). */
  ownerEmail: z.string().nullable(),
  /**
   * The order a completed cart produced (`carts.completed_order_id`); `null` for
   * any other cart, and for a completed one no order emptied (issue #751).
   */
  orderId: uuidSchema.nullable(),
  status: cartStatusSchema,
  approvalStatus: cartApprovalStatusSchema,
  itemCount: z.number().int().nonnegative(),
  total: moneySchema,
  lastActivityAt: isoDateTimeSchema,
  submittedForApprovalAt: isoDateTimeSchema.nullable(),
});
export type OrgCartSummary = z.infer<typeof orgCartSummarySchema>;

export const orgCartsListResponseSchema = z.object({
  data: z.array(orgCartSummarySchema),
  meta: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    totalCount: z.number().int().nonnegative(),
  }),
});
export type OrgCartsListResponse = z.infer<typeof orgCartsListResponseSchema>;

export const cartAuditFeedEntrySchema = z.object({
  occurredAt: isoDateTimeSchema,
  actorType: z.enum(['customer', 'org_admin', 'platform_admin', 'system', 'sweep']),
  actorDisplayName: z.string().nullable(),
  action: z.string(),
  fromState: z.string().nullable(),
  toState: z.string().nullable(),
  reason: z.string().nullable(),
});
export type CartAuditFeedEntry = z.infer<typeof cartAuditFeedEntrySchema>;

/**
 * @deprecated Since issue #657 — not the shape of `GET
 * /api/v1/organization/carts/:id`, and never was: the route has never answered
 * `cartFullPayloadSchema`'s fields or `auditEntries`, so a real reply fails
 * this schema. Use {@link orgCartDetailViewSchema}, which the route is typed
 * against. Kept, unchanged, until the next breaking-change release removes it.
 */
export const orgCartDetailPayloadSchema = cartFullPayloadSchema.extend({
  ownerCustomerAccountId: uuidSchema,
  ownerDisplayName: z.string(),
  auditEntries: z.array(cartAuditFeedEntrySchema),
});
/** @deprecated Since issue #657 — use {@link OrgCartDetailView}. */
export type OrgCartDetailPayload = z.infer<typeof orgCartDetailPayloadSchema>;

/** @deprecated Since issue #657 — use {@link orgCartDetailViewResponseSchema}. */
export const orgCartDetailResponseSchema = z.object({ data: orgCartDetailPayloadSchema });
/** @deprecated Since issue #657 — use {@link OrgCartDetailViewResponse}. */
export type OrgCartDetailResponse = z.infer<typeof orgCartDetailResponseSchema>;

/**
 * Issue #650 — one line of {@link orgCartDetailViewSchema}: what the
 * administrator is approving, at the price stored on the line.
 */
export const orgCartDetailLineSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  /** The product's name in the response language, the packaging unit appended; `null` when the product is gone. */
  displayName: z.string().nullable(),
  productSku: z.string().nullable(),
  /** The variant's SKU and label as they are now; `null` without a variant or when it was deleted. */
  variantSku: z.string().nullable().optional(),
  variantLabel: z.string().nullable().optional(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
});
export type OrgCartDetailLine = z.infer<typeof orgCartDetailLineSchema>;

/**
 * `GET /api/v1/organization/carts/:id` — the Organization administrator's view
 * of one cart, as the route answers it (issue #650 added `items`).
 *
 * {@link orgCartDetailPayloadSchema} above is not this route's shape and never
 * was: the route has answered the summary fields plus the approval timestamps
 * since feature 027. It is left as published rather than changed under its
 * consumers, and deprecated since issue #657.
 */
export const orgCartDetailViewSchema = orgCartSummarySchema.extend({
  ownerCustomerAccountId: uuidSchema.nullable(),
  approvedAt: isoDateTimeSchema.nullable(),
  rejectedAt: isoDateTimeSchema.nullable(),
  rejectedReason: z.string().nullable(),
  /** See {@link cartApprovalReturnSchema}. Additive: a reply without the key parses as `null`. */
  approvalReturn: cartApprovalReturnSchema.nullable().default(null),
  /**
   * Issue #3634 — the coupon and the discount, the goods' net after it and their
   * VAT, as the buyer's cart read answers them for the prices stored on the lines
   * ({@link cartFullPayloadSchema}); `total` is the lines' net before the discount.
   * What the buyer pays is `vat.grandTotalGross`, delivery and payment charges left
   * out. Additive: a reply without the keys parses as `null`.
   */
  discount: cartDiscountSchema.default(null),
  /** Issue #4015 — what `discount` is made of, as on the buyer's cart. Additive. */
  appliedPromotions: z.array(cartAppliedPromotionSchema).default([]),
  grandTotal: moneySchema.nullable().default(null),
  vat: cartVatSchema.nullable().default(null),
  items: z.array(orgCartDetailLineSchema),
});
export type OrgCartDetailView = z.infer<typeof orgCartDetailViewSchema>;

export const orgCartDetailViewResponseSchema = z.object({ data: orgCartDetailViewSchema });
export type OrgCartDetailViewResponse = z.infer<typeof orgCartDetailViewResponseSchema>;

export const rejectOrgCartSchema = z.object({
  reason: z.string().min(1).max(2000),
});
export type RejectOrgCart = z.infer<typeof rejectOrgCartSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Feature 027 — admin platform-wide carts (US6)
// ────────────────────────────────────────────────────────────────────────

export const adminCartSortSchema = z.enum([
  'last_activity_desc',
  'last_activity_asc',
  'total_desc',
  'total_asc',
  'created_desc',
]);
export type AdminCartSort = z.infer<typeof adminCartSortSchema>;

export const adminCartSummarySchema = z.object({
  id: uuidSchema,
  ownerCustomerAccountId: uuidSchema.nullable(),
  ownerDisplayName: z.string().nullable(),
  organizationId: uuidSchema.nullable(),
  organizationDisplayName: z.string().nullable(),
  salesChannelId: uuidSchema.nullable(),
  salesChannelCode: z.string().nullable(),
  status: cartStatusSchema,
  approvalStatus: cartApprovalStatusSchema,
  itemCount: z.number().int().nonnegative(),
  /**
   * A **net** figure. On the list, the net of the lines before any discount:
   * the list runs no promotions. On the detail, the net after the discount,
   * never below zero — as the cart read's `grandTotal` (issue #1396).
   */
  total: moneySchema,
  appliedPromotionCode: z.string().nullable(),
  lastActivityAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
});
export type AdminCartSummary = z.infer<typeof adminCartSummarySchema>;

export const adminCartsListResponseSchema = z.object({
  data: z.array(adminCartSummarySchema),
  meta: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    totalCount: z.number().int().nonnegative(),
  }),
});
export type AdminCartsListResponse = z.infer<typeof adminCartsListResponseSchema>;

export const adminCartsListQuerySchema = z.object({
  status: z.array(cartStatusSchema).optional(),
  approvalStatus: z.array(cartApprovalStatusSchema).optional(),
  organizationId: uuidSchema.optional(),
  customerAccountId: uuidSchema.optional(),
  salesChannelId: uuidSchema.optional(),
  lastActivityFrom: isoDateTimeSchema.optional(),
  lastActivityTo: isoDateTimeSchema.optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(200).optional(),
  sort: adminCartSortSchema.optional(),
});
export type AdminCartsListQuery = z.infer<typeof adminCartsListQuerySchema>;

export const adminCartLineSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  productName: z.string(),
  variantId: uuidSchema.nullable(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
});
export type AdminCartLine = z.infer<typeof adminCartLineSchema>;

export const adminCartDetailPayloadSchema = adminCartSummarySchema.extend({
  items: z.array(adminCartLineSchema),
  discount: cartDiscountSchema,
  /**
   * What the buyer pays for the goods after the discount, never below zero —
   * the cart read's `vat.grandTotalGross`: VAT per rate on the sum of the line
   * nets, less the gross discount (issue #1396). `null` when a line's rate
   * cannot be resolved.
   */
  totalGross: moneySchema.nullable().default(null),
  convertedToQuoteRequestId: uuidSchema.nullable(),
  submittedForApprovalAt: isoDateTimeSchema.nullable(),
  approvedAt: isoDateTimeSchema.nullable(),
  approvedByCustomerAccountId: uuidSchema.nullable(),
  rejectedAt: isoDateTimeSchema.nullable(),
  rejectedByActor: z.string().nullable(),
  rejectedReason: z.string().nullable(),
});
export type AdminCartDetailPayload = z.infer<typeof adminCartDetailPayloadSchema>;

export const adminCartDetailResponseSchema = z.object({ data: adminCartDetailPayloadSchema });
export type AdminCartDetailResponse = z.infer<typeof adminCartDetailResponseSchema>;

export const adminCartAuditEntrySchema = z.object({
  id: uuidSchema,
  occurredAt: isoDateTimeSchema,
  actorType: z.enum(['customer', 'org_admin', 'platform_admin', 'system', 'sweep']),
  actorId: uuidSchema.nullable(),
  actorDisplayName: z.string().nullable(),
  action: z.string(),
  fromState: z.string().nullable(),
  toState: z.string().nullable(),
  reason: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type AdminCartAuditEntry = z.infer<typeof adminCartAuditEntrySchema>;

export const adminCartAuditResponseSchema = z.object({
  data: z.array(adminCartAuditEntrySchema),
  meta: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    totalCount: z.number().int().nonnegative(),
  }),
});
export type AdminCartAuditResponse = z.infer<typeof adminCartAuditResponseSchema>;

export const adminRejectCartSchema = z.object({
  reason: z.string().min(1).max(2000),
});
export type AdminRejectCart = z.infer<typeof adminRejectCartSchema>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `carts` publishes to the five modules that read it
// (feature 075, Phase P). Plain TypeScript, not Zod: these describe in-process
// calls, not an API boundary.
// ---------------------------------------------------------------------------

/** Who a cart belongs to. `organizationId` is null for a guest-style account. */
export interface CartCustomerContext {
  customerAccountId: string;
  /**
   * Feature 026 US2 — null for guest-style customer accounts that have no
   * organisation. Carts persist `organization_id` nullable, so either case is
   * valid; a no-org cart falls back to platform-default prices.
   */
  organizationId: string | null;
  /**
   * The sales channel whose basket is meant (`specs/154-sales-channel-access/`,
   * FR-030). A customer holds one active basket per channel, created, priced
   * and placed on that channel; every producer passes the channel of its own
   * request — or, for an operator placing an order on a customer's behalf, the
   * channel that order names.
   */
  salesChannelId: string;
}

/**
 * A cart as it crosses a module boundary — a plain shape, never the ORM entity
 * (FR-011). `version` travels because it is the optimistic-lock token a caller
 * has to pass back on a versioned write.
 */
export interface CartRecord {
  id: string;
  customerAccountId: string | null;
  organizationId: string | null;
  /**
   * `specs/182-related-payers/` FR-110 — the payer this basket is bought for and the terms its
   * link carried when chosen; `null` for the buyer's own. Optional so a hand-built record in a
   * test needs neither.
   */
  buyingForOrganizationId?: string | null;
  buyingForTerms?: 'buyer' | 'payer' | null;
  anonymousCartToken: string | null;
  salesChannelId: string | null;
  status: CartStatus;
  approvalStatus: CartApprovalStatus;
  submittedForApprovalAt: Date | null;
  approvedAt: Date | null;
  approvedByCustomerAccountId: string | null;
  rejectedAt: Date | null;
  rejectedByActor: string | null;
  rejectedReason: string | null;
  appliedPromotionCode: string | null;
  convertedToQuoteRequestId: string | null;
  /**
   * The accepted Quote Request whose agreed lines this basket was seeded with
   * (`CartWritePort.replaceItemsForCustomer`'s `sourceQuoteRequestId`), or
   * `null`. The opposite direction from {@link convertedToQuoteRequestId}: that
   * one names the request a basket *became*, this one the request a basket
   * *came from*.
   *
   * **A claim, not a fact, for whoever reads it.** `carts` records what its
   * caller said and judges nothing about the request; `orders` — the one
   * reader — re-reads the request through `quoteRequestReadPort` at placement
   * before it stamps the order.
   */
  sourceQuoteRequestId: string | null;
  abandonmentNotifiedAt: Date | null;
  lastActivityAt: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * One cart line. The money columns stay strings — `decimal`, and the checkout
 * that reads them turns them into order lines verbatim.
 */
export interface CartItemRecord {
  id: string;
  cartId: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  unitPrice: string;
  currency: string;
  recomputedUnitPrice: string | null;
  recomputedAt: Date | null;
  recomputedCurrency: string | null;
  packagingUnitId: string | null;
  packagingUnitName: string | null;
  packagingUnitBaseQuantity: number | null;
  /**
   * Feature 155 (FR-028) — the quantity this line was seeded with from an accepted
   * quote request; `null` for every other line. Written only by
   * `CartWritePort.replaceItemsForCustomer` with a `sourceQuoteRequestId` — it is
   * the line's agreed quantity, the one its agreed price holds at.
   */
  quoteSeededQuantity: number | null;
  /** The agreement's price, independent of the price at the line's current quantity. */
  agreedUnitPrice?: string | null;
  agreedCurrency?: string | null;
  /**
   * Issue #167 — the accepted Quote Request this line's agreement was seeded from; `null` (or
   * absent) on every line that carries none. Written with {@link quoteSeededQuantity}, and read
   * at order placement, which refuses the line at its agreed price once that quote's validity
   * has ended or it is no longer in force.
   */
  quoteRequestId?: string | null;
  /**
   * Feature 160 (FR-030) — which tier priced `unitPrice` (`base`, `catalogue`,
   * `buyer`, `sale`), or `agreed`; `null` for a line priced before the feature.
   * Order placement copies it onto the order line.
   */
  priceSource?: 'agreed' | 'base' | 'catalogue' | 'buyer' | 'sale' | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Feature 155 (FR-028, owner ruling P2; data-model §2) — whether a basket line is
 * exempt from the catalogue's order minimums: it was seeded from an accepted quote,
 * the basket still carries that quote as its source, and the line's quantity equals
 * the quote's. State-based, so 5 → 12 → 5 is exempt again.
 *
 * The per-line half only: `carts` applies it to the basket's mark at face value;
 * `orders` first decides whether the quote source honours exemptions at all (R19).
 */
export function isQuoteSeededLineExempt(
  cart: Pick<CartRecord, 'sourceQuoteRequestId'>,
  item: Pick<CartItemRecord, 'quantity' | 'quoteSeededQuantity'>,
): boolean {
  return (
    cart.sourceQuoteRequestId !== null &&
    item.quoteSeededQuantity !== null &&
    item.quantity === item.quoteSeededQuantity
  );
}

/** A cart with its lines — the unit every consumer actually wants. */
export interface CartWithItems {
  cart: CartRecord;
  items: CartItemRecord[];
}

/** One line to seed a cart with. */
export interface CartSeedLine {
  productId: string;
  variantId?: string | null;
  quantity: number;
  unitPrice: string;
  currency: string;
}

/** What a seeded basket remembers about where its lines came from. */
export interface CartSeedOptions {
  /** The accepted Quote Request these lines are the agreed lines of. */
  sourceQuoteRequestId?: string | null;
  /**
   * Issue #166 — leave out of the basket every seed line that has no price
   * this customer may order it at now (no price list and no price of its own,
   * or sold on request only), and name them in the answer's `unorderable`.
   * A reorder sets it, so the buyer is told rather than handed a basket
   * placement refuses. Ignored for an agreed seed (`sourceQuoteRequestId`),
   * whose lines are priced by their agreement. Absent, such a line is kept at
   * the price it was seeded with, as before.
   */
  dropUnorderable?: boolean;
}

/** A seed line `dropUnorderable` left out, and why (issue #166). */
export interface CartSeedUnorderableLine {
  productId: string;
  variantId: string | null;
  /**
   * `unpriced`: nothing prices it for this customer; `quote_only`: sold on request only;
   * `composite`: a bundle or a grouped set without the products it consists of; `variant_required`: sold in
   * variants, and none is named; `variant_unavailable`: the variant is gone;
   * `out_of_stock`: not one piece of it can be ordered now.
   */
  reason: 'unpriced' | 'quote_only' | 'composite' | 'variant_required' | 'variant_unavailable' | 'out_of_stock';
}

/**
 * Container name: `cartReadPort`. Owner: `carts`.
 *
 * `orders` and `quote_requests` both ask the same question at checkout and at
 * quote conversion: what is this customer's active cart, and what is on it?
 * Six sites spell it as `em.findOne(Cart, { …, status: 'active' })` followed
 * by `em.find(CartItem, { cartId })`, which is two round trips and one place
 * to forget the status filter.
 *
 * **The escalation is settled and the consumer is written down** (feature 080,
 * T048; D-169). This doc block used to say the port had none, and asked whoever
 * settled the question to retire it or name one here.
 *
 * The question was: `orders` reads the cart inside `em.transactional` and ends
 * by clearing it and marking it `completed`, with
 * `test/integration/orders/place-order-failure-preserves-cart.test.ts`
 * asserting that a failed placement leaves the basket intact — and a read
 * through *this* port runs on the owner's own `EntityManager`, outside that
 * transaction, so it could not serve that site. The answer is that there are
 * **two** questions and they take two ports. The completion, and the read that
 * belongs to it, moved into `carts` as `CartPlacementApplyPort` — declared in
 * that module's own `ports/` directory rather than here, because both of its
 * methods take the caller's `EntityManager` and FR-034 keeps a MikroORM type
 * out of a package `admin` and `storefront` both compile.
 *
 * What is left for this port is the read that never had a transaction:
 * `orders`' storefront **total preview**, which opens none and is its consumer
 * today. That split is D-169's rule rather than a preference — a read handed an
 * `EntityManager` is a write seam re-opened to serve a read — and it is why the
 * two ports exist side by side instead of one widening to cover both.
 *
 * When `carts` is off the read fails closed, which is right: a checkout that
 * cannot see the cart must refuse rather than place an empty order.
 *
 * Whether `carts` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CartReadPort {
  findActiveForCustomer(ctx: CartCustomerContext): Promise<CartWithItems | null>;
  findById(cartId: string): Promise<CartWithItems | null>;
  /** Price the already-read checkout snapshot, without reloading or writing the basket. */
  findPriceDrift(input: {
    cart: Readonly<CartRecord>;
    items: readonly Readonly<CartItemRecord>[];
    organizationId: string | null;
  }): Promise<CartLinePriceDrift[]>;
}

/** A basket line whose stored price or currency is no longer current. */
export interface CartLinePriceDrift {
  cartItemId: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  /** Decimal string — the price the line holds. */
  storedUnitPrice: string;
  storedCurrency: string;
  /** Decimal string — the price it may be ordered at now; `null` when it may not be ordered. */
  currentUnitPrice: string | null;
  currentCurrency: string | null;
  /** Feature 160 (FR-030) — the tier that prices the line now; `null` when it may not be ordered. */
  currentPriceSource?: 'agreed' | 'base' | 'catalogue' | 'buyer' | 'sale' | null;
}

/**
 * Container name: `cartWritePort`. Owner: `carts`.
 *
 * (It said `cartService` until feature 075's `quick_order` cut resolved it and
 * found the name taken: `carts/backend.ts` registers `cartService` for the
 * `CartService` **class**, which still hands `Cart` and `CartItem` entities
 * across, and `cartWritePort` for this adapter. A consumer copying the wrong
 * name out of this comment gets the class, and only `tsc` stops it.)
 *
 * The write surface `orders`, `quick_order` and `shopping_lists` reach today.
 * `replaceItemsForCustomer` is the one addition: `orders`' reorder and
 * `quote_requests`' quote-to-cart conversion both create a cart with
 * `em.create(Cart, …)` and then hand-build `CartItem` rows — two modules
 * writing another module's two tables, with the clear-then-seed rule spelled
 * out twice and the `lastActivityAt` bookkeeping in neither.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `carts` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
/**
 * Feature 155 (research R8) — one line of a batch add (`CartWritePort.addItems`).
 * The fields of `addItem`'s line.
 */
export interface CartBatchLineInput {
  productId: string;
  variantId?: string;
  /** Pieces, or units when `packagingUnitId` is set — as `addItem`. */
  quantity: number;
  packagingUnitId?: string;
  /** As `addItem`'s: set only by an operator surface that names the channel itself. */
  salesChannelId?: string;
}

/**
 * Feature 155 (research R8) — what became of one batch line, at its input `index`.
 *
 * A `failed` line carries the refusal it met and nothing about the product: a
 * product the caller may not see fails with the unknown id's `404`, never with a
 * name or a minimum (FR-035, threat F1).
 */
export type CartBatchLineOutcome =
  | { index: number; status: 'added' }
  | {
      index: number;
      status: 'below_minimum';
      productId: string;
      /** In `options.language`, the language the response is answered in. */
      productName: string;
      kind: 'pieces' | 'packaging_unit';
      minimum: number;
      packagingUnitName?: string;
    }
  | {
      index: number;
      status: 'failed';
      /** The refusal as `addItem` threw it; `details` only when it carried any. */
      error: { status: number; code: string; message: string; details?: unknown };
    };

/**
 * The cart writes `carts` publishes to other modules.
 *
 * There is deliberately no operation that empties a buyer's basket and closes
 * it without an order. `clearForCustomer` did exactly that — every line
 * deleted, the basket marked `completed` with no `completed_order_id` — and was
 * removed in issue #601: once #169 moved its callers off it, it was only the
 * next module's way back to a finished basket that produced nothing. A module
 * that places an order for a customer writes the lines into a working basket
 * (`addItems` with `workingBasket`) and leaves the active one alone; one that
 * means to re-seed the active basket calls `replaceItemsForCustomer`, which
 * keeps it active.
 *
 * **Who may call it** (issue #2389). The port refuses no caller: it cannot
 * tell whether an administrator's lines were checked, so the caller is the gate.
 *
 * | The caller acts for | What it owes before it writes lines |
 * | --- | --- |
 * | a customer, or an administrator impersonating one | nothing: a buyer's lines are not narrowed by an administrator's category |
 * | an API key, a worker or another system context | nothing: the system scope |
 * | an administrator without an impersonation | the line check, `AdminProductVisibilityPort.assertLinesInCategory`, with that administrator's scope |
 *
 * One exception: the lines of an approved quote (`sourceQuoteRequestId`) were
 * checked when they were added to the quote and are not checked again. The
 * callers in this repository, and who checks each, are listed in
 * `backend/test/unit/orders/placement-port-callers.test.ts`, which fails on a
 * caller it does not know.
 */
export interface CartWritePort {
  getOrCreateForCustomer(ctx: CartCustomerContext): Promise<CartRecord>;
  addItem(
    actor: { customer?: CartCustomerContext; anonymousToken?: string },
    input: {
      productId: string;
      variantId?: string;
      quantity: number;
      packagingUnitId?: string;
      /**
       * The channel whose assortment decides whether the product may be added.
       * Absent: the request's resolved channel. Set by an operator surface that
       * places an order on a channel it names itself (admin order creation),
       * never by a buyer-facing route.
       */
      salesChannelId?: string;
    },
    /** The language a minimum refusal names the product in (feature 155, D3/D4). */
    options?: { language?: string },
  ): Promise<CartWithItems>;
  /**
   * Feature 155 (R8) — add several lines. (1) Every line is resolved with exactly
   * `addItem`'s preconditions (quantity, visibility, channel, packaging unit in
   * product); a line that fails gets the unknown-id answer and takes no part in
   * the evaluation. (2) The resolved lines are judged with the cart in two passes
   * — unit minimums, then pieces minimums over the survivors; lines below a
   * minimum are not added and are reported. Lines already in the cart are never
   * rejected. (3) The accepted lines are added.
   *
   * `onLineError: 'throw'` — the first resolution failure is thrown before
   * anything is written; a later add failure is thrown as `addItem` would (lines
   * before it stay added). `'report'` — every failure is returned as `failed`.
   *
   * `onBelowMinimum: 'report'` (the default) — a line below a minimum is a
   * `below_minimum` outcome. `'throw'` — any such line refuses the whole batch
   * after step (2) and before anything is written: `422
   * PRODUCT_BELOW_MINIMUM_QUANTITY` / `PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`,
   * every offending line in `details.lines` keyed by its `index`. When an order
   * closes the active cart while the batch is written, the lines not yet written
   * are judged again with the buyer's next cart; once a line was written, one
   * below a minimum there is a `below_minimum` outcome with `'throw'` too.
   *
   * `workingBasket` (a customer actor only; issue #169) — the batch is written
   * into a fresh **working** basket of the customer's on the actor's channel,
   * never into the active one, which stays exactly as it was: step (2) judges
   * the batch alone, and the working basket is created only after steps (1) and
   * (2) pass and removed again when step (3) refuses a line, so a refused
   * request writes nothing. The returned cart is that working basket; its id is
   * what `OrderCommandPort.place`'s `workingBasketId` places from. It
   * requires `onLineError: 'throw'`; with `'report'` the call is refused before
   * anything is read or written.
   *
   * `keepRepeatedLines` (with `workingBasket` only) — every line stays a line
   * of its own: a repeated `(product, variant, unit)` is not merged into the
   * first, each line is priced at its own quantity, and the basket reads back in
   * the batch's order. Minimums are still judged on a product's total. Feature
   * 159 (research N-31): the admin order creation's one product on lines of
   * several groups.
   *
   * `ModuleDisabledError` is always thrown. At most `CART_MAX_LINES` (200) lines.
   *
   * `language` names a refused product — the language the response is answered
   * in (`request.responseLanguage()`); absent, the record's own fallback chain.
   * A message language only: it never decides which (channel, language) a line
   * is asked about.
   *
   * `languageTag` (issue #1293) — the buyer request's scope language: the
   * channel language its `Accept-Language` asks for (`requestScopeLanguage`).
   * Every line is judged for availability, and a below-minimum line named, at
   * the basket's (channel, `languageTag` resolved against the channel's own
   * languages), exactly as `POST /cart/items` judges a line of the same
   * request. Absent: the channel's default language, as before — the answer
   * for a caller with no storefront request (an API-key order, an operator
   * naming a customer's channel). Honoured only while the basket's channel is
   * the request's resolved one; any other basket is asked about at its
   * channel's default language.
   */
  addItems(
    actor: { customer?: CartCustomerContext; anonymousToken?: string },
    lines: readonly CartBatchLineInput[],
    options: {
      onLineError: 'throw' | 'report';
      onBelowMinimum?: 'report' | 'throw';
      workingBasket?: boolean;
      keepRepeatedLines?: boolean;
      language?: string;
      languageTag?: string;
      /**
       * `specs/202-product-visibility-rules/` FR-091 — accept a line whose product (or variant) is
       * absent from the basket's channel only because the channel's website rule leaves it out,
       * judged as if it were on the channel (`ProductAvailabilityScope.admitRuleExcluded`): its
       * publication window, its audience and its channel status still apply. Set by `orders`'
       * admin order create only; a buyer's add never sets it.
       */
      admitRuleExcluded?: true;
    },
  ): Promise<CartWithItems & { outcomes: CartBatchLineOutcome[] }>;
  /**
   * Issue #3892 — the working basket {@link addItems} would write for this one line, with nothing
   * written: the same preconditions, minimums and price, and the same refusals. Neither the basket
   * nor its line exists; their ids name nothing.
   */
  previewItem(
    customer: CartCustomerContext,
    line: CartBatchLineInput,
    options?: { language?: string; languageTag?: string },
  ): Promise<CartWithItems>;
  /**
   * Clear the customer's active cart and seed it with these lines, creating
   * the cart when there is none. The single-active-cart model admin
   * order-create, reorder and RFQ conversion all assume.
   *
   * `options.sourceQuoteRequestId` names the accepted Quote Request the lines
   * are the agreed lines of. It is **replaced on every call, absent included**:
   * a basket re-seeded from a reorder or an admin-created order is no longer
   * the quote's, so an omitted option clears what an earlier conversion left.
   * The id travels the road the agreed unit prices travel — on the basket, to
   * placement — and is dropped again when the buyer removes the last line.
   */
  replaceItemsForCustomer(
    ctx: CartCustomerContext,
    lines: readonly CartSeedLine[],
    options?: CartSeedOptions,
  ): Promise<CartWithItems & { unorderable?: CartSeedUnorderableLine[] }>;
}

export interface CartItemView {
  productId: string;
  variantId: string | null;
  quantity: number;
  unitPrice: string;
  currency: string;
}

export interface CartView {
  id: string;
  status: string;
  lastActivityAt: string | null;
  items: CartItemView[];
}

export interface CustomerCartsView {
  current: CartView | null;
  abandoned: CartView[];
}

/**
 * Container name: `cartQueryPort`. Owner: `carts`.
 *
 * The customer-detail panels in `customers` (feature 040, US5 / FR-030,
 * FR-031): the account's current cart and its abandoned ones. A reporting
 * read, deliberately separate from {@link CartReadPort}, which is the
 * transactional one.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `carts` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CartQueryPort {
  listForCustomer(customerAccountId: string): Promise<CustomerCartsView>;
}

/**
 * Container name: `cartAnonymizationPort`. Owner: `carts`.
 *
 * `carts`' step in the customer-account anonymisation sweep (issue #920),
 * which `customers` runs before it writes the account's `anonymizedAt`. Every
 * cart of the account loses the free text operators and approvers wrote about
 * it: `Cart.rejectedReason` and the `reason` of its `cart_audit_entries` rows
 * are set to `null`. The status, the rejection's time and actor, and every
 * other column stay. Each cart it changed gets one `cart.anonymized` audit
 * entry, with a null actor and `hadRejectedReason` as its only payload. No
 * event is published.
 *
 * Answers how many carts it changed. Idempotent: a repeat call finds nothing
 * left to erase, writes nothing and records nothing. Carts the account only
 * acted on (a colleague's basket it approved or rejected) are not its carts
 * and are left alone. Run under the system scope the sweep's tick enters.
 *
 * **Owner off:** the seam fails closed, as {@link CartQueryPort}'s does; `carts`
 * declares `nonDeactivatable`, so it never enters that state.
 */
export interface CartAnonymizationPort {
  anonymizeForCustomerAccount(customerAccountId: string): Promise<number>;
}
