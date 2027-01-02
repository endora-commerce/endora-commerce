import { z } from 'zod';
import {
  addressSnapshotSchema,
  calendarDateSchema,
  isoDateTimeSchema,
  multilingualStringSchema,
  OriginReferenceSchema,
  paymentStatusSchema,
  uuidSchema,
  type OriginReference,
  type PaymentStatus,
} from './common.js';
import {
  lineGroupKeySchema,
  lineGroupSchema,
  newLineGroupInputSchema,
  refineLineGrouping,
} from './line-groups.js';
import {
  customFieldCarrySkipSchema,
  customFieldFiltersQueryParamSchema,
  customFieldValuesSchema,
} from './custom-fields.js';
import { vatStatusSchema } from './organizations.js';
import type { CartWithItems } from './carts.js';
import type { ProductAudience } from './catalog.js';
import {
  savedListViewColumnsSchema,
  savedListViewFiltersSchema,
  savedListViewNameSchema,
  savedListViewSchema,
  savedListViewSortSchema,
} from './saved-list-views.js';
import { twoDecimalAmountString, twoDecimalAmount } from './money-input.js';
import { lineQuantitySchema, REQUEST_LINE_ITEMS_MAX } from './line-bounds.js';
import { invoiceKindSchema, vatSummaryRowSchema } from './invoices.js';
import { unmatchedPaymentSchema } from './payments.js';
import { utf8ByteLength } from './utf8-length.js';
import { payerCommercialTermsSchema } from './related-payers.js';
import type { AggregateCommandOptions, CustomFieldMerge } from './aggregate-ports.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';

/**
 * Orders module contracts — Source of truth per Principle V.
 * See specs/001-b2b-platform-foundation/contracts/orders.contract.md.
 */

/**
 * Configurable order status code (feature 038). Was a fixed enum
 * (`orderStatusSchema`); with the data-driven lifecycle the authoritative
 * status is a code validated in-service against the configured `order_statuses`
 * set.
 */
export const orderStatusCodeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'status code must be snake_case')
  .max(64);

// --- Resource types --------------------------------------------------------

export const orderItemSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  productSnapshot: z.object({
    sku: z.string(),
    name: z.string(),
    primaryAssetUrl: z.string().url().nullable(),
  }),
  variantId: uuidSchema.nullable(),
  /**
   * Issue #3558 — the variant's own SKU and its label ("Colour: Red · Size: M") in the language the
   * order was placed in, as they were at placement. `productSnapshot.sku` stays the product's. `null`
   * on a line without a variant, and on a line placed before the two were recorded.
   */
  variantSnapshot: z
    .object({
      sku: z.string(),
      label: z.string(),
    })
    .nullable(),
  /**
   * The variant's SKU and label as they are now, for a line that names a variant and recorded none:
   * a reader says that they are the present ones. `null` when that variant was deleted. Answered by
   * an order's detail and the paid order's detail only; absent on every other line and reply.
   */
  variantCurrent: z.object({ sku: z.string(), label: z.string() }).nullable().optional(),
  quantity: z.number().int().positive(),
  unitPrice: z.number().finite().nonnegative(),
  taxRate: z.number().finite().nonnegative(),
  /** The line's gross, before `discountAmount`. */
  lineTotal: z.number().finite().nonnegative(),
  /**
   * What the order's discount takes off this line, gross and net (issue #926).
   * 0 on a line that carries none, and on an order placed before the discount
   * lowered the VAT; optional so that an older reply still parses.
   */
  discountAmount: z.number().finite().nonnegative().optional(),
  discountNet: z.number().finite().nonnegative().optional(),
  /** Feature 159 — the line's group (`itemGroups[].id`), `null` = ungrouped. */
  groupId: uuidSchema.nullable().default(null),
  /** Feature 159 — 0-based order within the line's section. */
  position: z.number().int().nonnegative().default(0),
  /**
   * The product's URL key now, on the sales channel and in the language of the
   * request: `/p/<key>` opens it. `null` when the product cannot be opened
   * there (deleted, switched off, not in the channel or not for this customer);
   * a reader then prints the name without a link. Answered by the customer's
   * order detail and paid-order detail only; absent on every other reply.
   */
  productSlug: z.string().nullable().optional(),
});
export type OrderItem = z.infer<typeof orderItemSchema>;

export const nextActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('redirect_to_gateway'),
    url: z.string().url(),
    expiresAt: isoDateTimeSchema,
  }),
  z.object({
    kind: z.literal('awaiting_transfer'),
    accountDetails: z.object({
      accountNumber: z.string(),
      accountHolder: z.string(),
      bankName: z.string(),
      amount: z.number().finite(),
      currency: z.string().length(3),
      reference: z.string(),
    }),
  }),
  z.object({
    kind: z.literal('none'),
  }),
]);
export type NextAction = z.infer<typeof nextActionSchema>;

/**
 * The follow-ups an order transition can owe (`specs/142-order-transition-atomicity/`).
 *
 * A closed set: cancelling an order owes the release of its stock allocations
 * and, for an order placed against a credit limit, of its credit reservation;
 * marking such an order paid owes the credit release alone; an order's first
 * entry into a sent status owes taking its sold pieces off the stock
 * (`stock.consume`, issue #3841).
 */
export const ORDER_TRANSITION_EFFECTS = ['stock.release', 'credit.release', 'stock.consume'] as const;
export type OrderTransitionEffectKind = (typeof ORDER_TRANSITION_EFFECTS)[number];

/**
 * One follow-up of an order that has **not happened yet** — the status that
 * owes it is already committed, and the platform retries it until it completes.
 */
export const orderPendingEffectSchema = z.object({
  effect: z.enum(ORDER_TRANSITION_EFFECTS),
  /**
   * The id of the module the follow-up is waiting for, when that module is
   * switched off; `null` when nothing blocks it and it is simply being retried.
   */
  blockedOn: z.string().nullable(),
  /** Failed attempts so far. Waiting on a switched-off module is not one. */
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: isoDateTimeSchema.nullable(),
});
export type OrderPendingEffect = z.infer<typeof orderPendingEffectSchema>;

/**
 * Issue #3841 — what an administrator adds back to the stock by hand when the parcel of a sent order
 * returns: cancelling a sent order gives nothing back, because its pieces have left the warehouse.
 * One entry per order line, with the pieces that line took off the stock.
 *
 * `unlisted: true`, with no lines, when the order was sent but which of its pieces left this stock
 * is not known here — an order a system confirmed whose consume has not run, or whose consume left
 * everything to that system's stock run. The dialog then says in one sentence that the pieces do
 * not come back by themselves, and lists nothing.
 */
export const orderStockOnCancelSchema = z.object({
  lines: z.array(
    z.object({
      orderItemId: uuidSchema,
      units: z.number().int().positive(),
    }),
  ),
  unlisted: z.boolean().optional(),
});
export type OrderStockOnCancel = z.infer<typeof orderStockOnCancelSchema>;

// --- External references (issue #1030) ----------------------------------------

/**
 * Where an external system — an ERP, a WMS, a fulfilment connector — stands
 * with an order, as that system's integration last reported it: handed over
 * and not answered yet, accepted, or refused.
 */
export const ORDER_EXTERNAL_REFERENCE_STATES = ['pending', 'synced', 'error'] as const;
export type OrderExternalReferenceState = (typeof ORDER_EXTERNAL_REFERENCE_STATES)[number];

/** The longest message an integration may record, in characters. */
export const ORDER_EXTERNAL_REFERENCE_MESSAGE_MAX = 1000;

/** The longest external reference (the other system's number), in characters. */
export const ORDER_EXTERNAL_REFERENCE_MAX = 255;

/**
 * The stable key a writer records its references under — normally its own
 * module id. Lower-case, starting with a letter, then letters, digits, `_`,
 * `-` or `.`, at most 64 characters: it is shown to the operator as written
 * and it is half of the row's identity, so it is a key and not a label.
 */
export const orderExternalReferenceSystemSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9_.-]*$/, 'A system key is lower-case letters, digits, "_", "-" or "." and starts with a letter.');

/**
 * Plain text: any character but a control character other than tab, line feed
 * and carriage return. The admin renders it as text, never as markup.
 */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/**
 * What a writer records through {@link OrderCommandPort.setExternalReference}.
 *
 * - `reference` — the other system's number for the order. **Omitted keeps
 *   the stored one** (a writer that only reports a new state need not repeat
 *   it); `null` clears it.
 * - `message` — the other system's own words, normally on `error`. **Omitted
 *   means none**: the message describes the state being recorded, so a writer
 *   reporting `synced` after an `error` does not leave the refusal standing.
 */
export const orderExternalReferenceWriteSchema = z.object({
  reference: z
    .string()
    .max(ORDER_EXTERNAL_REFERENCE_MAX)
    .refine((value) => value.trim().length > 0, 'An external reference is not empty.')
    .refine((value) => !CONTROL_CHARACTER.test(value), 'An external reference is plain text.')
    .nullable()
    .optional(),
  state: z.enum(ORDER_EXTERNAL_REFERENCE_STATES),
  message: z
    .string()
    .max(ORDER_EXTERNAL_REFERENCE_MESSAGE_MAX)
    .refine((value) => !CONTROL_CHARACTER.test(value), 'A message is plain text.')
    .nullable()
    .optional(),
});
export type OrderExternalReferenceWrite = z.infer<typeof orderExternalReferenceWriteSchema>;

/**
 * One external system's reference on an order, as the admin order detail
 * carries it (`GET /api/v1/admin/orders/:id`, `externalReferences`).
 */
export const adminOrderExternalReferenceSchema = z.object({
  system: z.string(),
  reference: z.string().nullable(),
  state: z.enum(ORDER_EXTERNAL_REFERENCE_STATES),
  message: z.string().nullable(),
  updatedAt: isoDateTimeSchema,
});
export type AdminOrderExternalReference = z.infer<typeof adminOrderExternalReferenceSchema>;

/**
 * Issue #904 — the VAT method an order was placed under, as `orders.vat_method`
 * stores it (`null`: placed before 0.108.0). `per_rate`: VAT per rate on the
 * sum of the goods nets, with delivery and the payment surcharge at 0 %.
 * `per_rate_charges`: the same method, with delivery and the surcharge taxed
 * at the goods' rates as {@link orderChargeLineSchema} parts.
 * `per_rate_discount` (issue #926): that method, with the discount taken off the
 * goods' nets line by line, so it lowers their VAT. Every order is placed under
 * it; an order placed before keeps its own, with its discount taken off the
 * gross and no VAT in it.
 */
export const orderVatMethodSchema = z.enum(['per_rate', 'per_rate_charges', 'per_rate_discount']);
export type OrderVatMethod = z.infer<typeof orderVatMethodSchema>;

/**
 * Issue #904 — one part of an order-level charge at one VAT rate, as
 * `chargesByRate` answered it at placement and `orders.charge_lines` stores
 * it: two-place decimal strings, the rate a fraction. A charge spread over
 * two rates is two parts. Read, never recomputed, by every document the order
 * produces.
 */
export const orderChargeLineSchema = z.object({
  kind: z.enum(['delivery', 'payment_surcharge']),
  rate: z.string(),
  gross: z.string(),
  net: z.string(),
});
export type OrderChargeLine = z.infer<typeof orderChargeLineSchema>;

/**
 * Issue #904 — both sides of every row of an order summary, so that a consumer
 * computes neither. Net rows: `subtotal`, less `discountNet`, `deliveryNet`,
 * `paymentSurchargeNet` and `taxTotal` make `total` exactly. Gross rows:
 * `subtotalGross`, `deliveryTotal`, `paymentSurcharge`, less `discountTotal`,
 * make it too. Every reply of this version carries them; optional so that an
 * older reply still parses.
 */
const orderAmountRowFields = {
  /**
   * The goods' gross. `total` decides it: where VAT rounded once per rate leaves
   * the total a grosz off the goods' gross plus the charges, the goods take that
   * grosz, and the delivery and the surcharge stay the prices the buyer chose.
   */
  subtotalGross: z.number().finite().optional(),
  /**
   * The discount's net, what it takes off `subtotal` (issue #926); the VAT it
   * lowers is already out of `taxTotal`. Equal to `discountTotal` on an order
   * whose discount carries no VAT.
   */
  discountNet: z.number().finite().nonnegative().optional(),
  /** The delivery's net: the sum of its parts' nets. Equal to its gross on an order whose charges carry no VAT. */
  deliveryNet: z.number().finite().optional(),
  /** The payment surcharge's net, as {@link orderAmountRowFields.deliveryNet}. */
  paymentSurchargeNet: z.number().finite().optional(),
  /**
   * The VAT per rate, goods and charges together; the rows' VAT makes `taxTotal`.
   * `null` on an order whose stored lines do not reproduce its VAT (one placed
   * before 0.108.0): show `taxTotal` alone.
   */
  vatRows: z.array(vatSummaryRowSchema).nullable().optional(),
};

/**
 * `specs/182-related-payers/` (FR-067, research R-2) — the Organization that pays
 * for and is invoiced for an order, when it is not the buyer. The order's
 * `organizationId` stays the buyer's; its `billingAddress` is the payer's.
 * `terms` records whose commercial terms priced it (FR-117). Owned by `orders`
 * as order data, so it reads the same with `related_payers` switched off.
 */
export const orderPayerSchema = z.object({
  organizationId: uuidSchema,
  name: z.string(),
  taxId: z.string(),
  terms: payerCommercialTermsSchema,
});
export type OrderPayer = z.infer<typeof orderPayerSchema>;

/**
 * Issue #3757 — what the customer has to pay for an order whose settled returns paid nothing out,
 * because no payment was recorded for it: `due` is `total` less `lowered`.
 */
export const orderAmountDueSchema = z.object({
  lowered: z.number().finite().positive(),
  due: z.number().finite().nonnegative(),
  /**
   * What the customer paid above `due`, from the payments' own amounts and less what was given back
   * since. Admin replies only; absent when there is none, or when no payment of the order was
   * captured (an operator marked it as paid).
   */
  overpaid: z.object({ paid: z.number().finite(), owed: z.number().finite().positive() }).optional(),
  /**
   * Issue #3765 — how much of that difference was given back outside the payments, as the records in
   * `overpaymentReturns` say. Never more than the difference: once a payment's own refund covers it,
   * this goes down, so the money is counted once. Admin replies only; absent when it is nothing.
   */
  overpaymentReturned: z.number().finite().positive().optional(),
  /** What an operator recorded as given back, oldest first; a withdrawn record is left out. Admin replies only. */
  overpaymentReturns: z
    .array(z.object({ id: uuidSchema, amount: z.number().finite().positive(), returnedOn: calendarDateSchema }))
    .optional(),
});
export type OrderAmountDue = z.infer<typeof orderAmountDueSchema>;

/**
 * Issue #3807 — an order that more than one payment paid, or that was paid after its refund or its
 * cancellation (`receivedAfter`: then `paid` is what came in since, and nothing of it is due): `paid` is what those payments came to, `due`
 * what the order comes to after its returns, and `owed` what is still to be given back of the rest.
 * What a return lowered is `OrderAmountDue.overpaid`, never counted here as well.
 */
export const orderSecondPaymentSchema = z.object({
  paid: z.number().finite().positive(),
  due: z.number().finite().nonnegative(),
  /** Absent once everything was given back, through a payment or by hand. */
  owed: z.number().finite().positive().optional(),
  /** How much of the rest an operator recorded as given back by hand; absent when it is nothing. */
  returnedOutside: z.number().finite().positive().optional(),
  receivedAfter: z.enum(['refund', 'cancellation']).optional(),
  /** The records of the order, as `OrderAmountDue.overpaymentReturns` lists them. */
  returns: z
    .array(z.object({ id: uuidSchema, amount: z.number().finite().positive(), returnedOn: calendarDateSchema }))
    .optional(),
});
export type OrderSecondPayment = z.infer<typeof orderSecondPaymentSchema>;

export const orderSchema = z.object({
  id: uuidSchema,
  /**
   * Customer-facing business Order ID (feature 036). Distinct from the
   * database `id` (UUID): `${prefix}${sequence}${suffix}`, where prefix/suffix
   * come from the `orders.business_id.*` settings. This is the identifier
   * shown to the Customer; `id` stays internal.
   */
  businessId: z.string(),
  organizationId: uuidSchema,
  placedByCustomerAccountId: uuidSchema,
  /**
   * Whether a member of staff placed this order on the customer's behalf.
   * Carried by every order response.
   */
  placedOnBehalf: z.boolean(),
  /**
   * The administrator who placed the order on the customer's behalf, or `null`.
   *
   * **Admin replies only.** The buyer-facing and the external
   * (`/api/v1/external/orders`) replies do not carry the key at all — an
   * administrator's identifier is not theirs to read; they carry
   * {@link placedOnBehalf} instead.
   */
  placedOnBehalfByAdminUserId: uuidSchema.nullable().optional(),
  salesChannelId: uuidSchema,
  status: orderStatusCodeSchema,
  /**
   * The order's runtime custom-field values (feature 055), keyed by field key;
   * `{}` when there are none to answer.
   *
   * Carried by **every** order response, and its content depends on the
   * reader. The admin replies carry every stored value. The buyer-facing and
   * the external (`/api/v1/external/orders`) replies carry only the values
   * whose custom-field definition has the `customer` audience: a value of an
   * `internal` field, or of a field whose definition no longer exists, is not
   * answered to them.
   */
  customFieldValues: customFieldValuesSchema.default({}),
  /** Localized status labels; resolve statusName[language] → statusDefaultName → status. */
  statusName: multilingualStringSchema.optional(),
  statusDefaultName: z.string().optional(),
  paymentStatus: paymentStatusSchema,
  deliveryAddress: addressSnapshotSchema,
  billingAddress: addressSnapshotSchema,
  deliveryPoint: z
    .object({
      provider: z.string(),
      pointId: z.string(),
      label: z.string().nullable().optional(),
      address: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  deliveryMethod: z.object({
    id: uuidSchema,
    code: z.string(),
    name: z.string(),
    cost: z.number().finite().nonnegative(),
  }),
  paymentMethod: z.object({
    id: uuidSchema,
    code: z.string(),
    name: z.string(),
    kind: z.enum(['bank_transfer', 'pickup', 'credit_limit', 'gateway']),
  }),
  sourceQuoteRequestId: uuidSchema.nullable(),
  /**
   * Feature 159 — the order's line groups in display order (every one holds a
   * line: an order never stores an empty group). Fixed at placement.
   */
  itemGroups: z.array(lineGroupSchema).default([]),
  /** In display order: each group's lines, then the ungrouped lines. */
  items: z.array(orderItemSchema),
  subtotal: z.number().finite().nonnegative(),
  /** The order's whole VAT, that of the delivery and the payment surcharge included (issue #904). */
  taxTotal: z.number().finite().nonnegative(),
  discountTotal: z.number().finite().nonnegative(),
  /** Feature 045 (US2) — per-promotion discount breakdown. */
  appliedPromotions: z
    .array(
      z.object({
        promotionId: uuidSchema,
        couponId: uuidSchema.nullable(),
        amount: z.number().finite().nonnegative(),
        currency: z.string().length(3),
      }),
    )
    .default([]),
  deliveryTotal: z.number().finite().nonnegative(),
  /**
   * The payment method's surcharge, gross, part of `total` (issue #3253). Its VAT
   * is in `taxTotal`, so add up the net rows or the gross rows (issue #904), never
   * a mix. 0 when the reply does not carry it.
   */
  paymentSurcharge: z.number().finite().nonnegative().default(0),
  /**
   * Issue #904 — the charges' parts per VAT rate, as the order stored them.
   * Absent or `null` on an order whose charges carry no VAT.
   */
  chargeLines: z.array(orderChargeLineSchema).nullable().optional(),
  ...orderAmountRowFields,
  total: z.number().finite().nonnegative(),
  /**
   * Issue #3757 — present when settled returns lowered what is left to pay; on the reads of one
   * order, for its buyer and for the admin. `total` stays what the order came to.
   */
  amountDue: orderAmountDueSchema.optional(),
  /** Issue #3807 — present when more than one payment paid the order and there is something to say of it. Admin replies only. */
  secondPayment: orderSecondPaymentSchema.optional(),
  /** Issue #3765 — on an order with no recorded payment: money a provider reported that matched no amount due, oldest first. Admin replies only. */
  unmatchedPayments: z.array(unmatchedPaymentSchema).optional(),
  currency: z.string().length(3),
  placedAt: isoDateTimeSchema,
  customerNote: z.string().nullable(),
  nextAction: nextActionSchema.nullable(),
  /**
   * Whether the buyer reading this order may cancel it (feature 085, FR-018).
   *
   * A **capability computed by the platform**, not a fact about the order: it
   * combines the money axis, the configured status graph and the payment
   * method's configured failure status, and it is scoped to the account asking
   * — an Organization colleague may read a peer's order and never cancel it.
   * The storefront renders its control on this value alone and re-derives
   * nothing, because two of the three inputs are configuration the storefront
   * does not have and must not be given.
   *
   * Present on the buyer-facing order reads (`GET /api/v1/orders`,
   * `GET /api/v1/orders/:id` and the placement reply). Absent on the admin
   * reads, where an administrator's power to cancel carries no payment-state
   * condition at all (FR-017), so a per-order capability there would describe a
   * narrowing that does not exist.
   */
  customerCancellable: z.boolean().optional(),
  /**
   * The follow-ups this order still owes — a stock or credit release that has
   * not completed yet (`specs/142-order-transition-atomicity/`, FR-019).
   *
   * Present on the **admin** order reads, and only when something is
   * outstanding: an order with nothing pending carries no field at all. Absent
   * on the buyer-facing reads — a release the platform is still retrying is an
   * operator's concern and changes nothing a buyer can do.
   */
  pendingEffects: z.array(orderPendingEffectSchema).optional(),
  /**
   * Issue #3841 — present on the **admin** order reads of a sent order whose cancellation gives
   * nothing back to the stock, with the pieces to add by hand when the parcel returns. Absent on
   * every other order and on the buyer-facing reads.
   */
  stockOnCancel: orderStockOnCancelSchema.optional(),
  /**
   * `specs/182-related-payers/` — the payer, or `null` when the buyer pays. On the
   * buyer-facing and admin order reads. Additive: a reply without the key parses
   * as `null`.
   */
  payer: orderPayerSchema.nullable().default(null),
});
export type Order = z.infer<typeof orderSchema>;

/**
 * What `GET /api/v1/admin/orders/:id` answers: the order, plus the basics of
 * the Organization it belongs to and of the customer account that placed it,
 * so an operator can handle the order without leaving the page.
 *
 * Both are `null` when the record can no longer be read. They are carried by
 * this one route only — not by the other admin order replies (create, status,
 * payment status, custom fields), which answer the plain {@link Order}, and
 * never by a buyer-facing or external reply.
 */
export const adminOrderDetailSchema = orderSchema.extend({
  organization: z
    .object({
      id: uuidSchema,
      name: z.string(),
      legalName: z.string().nullable(),
      /** `null` for a personal (B2C) Organization, whose tax id is an internal placeholder (#767). */
      taxId: z.string().nullable(),
      /** A personal (B2C) Organization: the panel labels it an individual customer (#767). */
      isPersonal: z.boolean(),
      vatStatus: vatStatusSchema,
    })
    .nullable(),
  customer: z
    .object({
      id: uuidSchema,
      firstName: z.string(),
      lastName: z.string(),
      email: z.string(),
    })
    .nullable(),
  /**
   * Issue #1030 — what each external system has reported about this order,
   * one entry per system, ordered by system key. Empty when none has; a reply
   * from a server older than the field parses as empty.
   */
  externalReferences: z.array(adminOrderExternalReferenceSchema).default([]),
});
export type AdminOrderDetail = z.infer<typeof adminOrderDetailSchema>;

/**
 * What a status-changing order route answers when the change **committed** but
 * the full order could not be read back for the response
 * (`specs/142-order-transition-atomicity/`, FR-002).
 *
 * `POST /api/v1/admin/orders/:id/status`, `POST /api/v1/admin/orders/:id/payment-status`
 * and `POST /api/v1/orders/:id/cancel` normally answer `{ data: <order> }`. The
 * reads behind that body are the last thing that can fail after the commit, and
 * a failure there is not reported as a failure of the change: the route answers
 * `200` with these four fields — which need no read — and `meta.partial`.
 */
export const orderCommittedWritePartialSchema = z.object({
  id: uuidSchema,
  businessId: z.string(),
  status: orderStatusCodeSchema,
  paymentStatus: paymentStatusSchema,
});
export type OrderCommittedWritePartial = z.infer<typeof orderCommittedWritePartialSchema>;

/**
 * The whole partial response, marker included. A client checks
 * `meta?.partial` first — or parses with this schema: when it matches, `data`
 * is **not** an {@link Order} and parsing it with {@link orderSchema} fails;
 * the order is read again when the rest is needed. A response with no
 * `meta.partial` carries the order exactly as these routes always answered it.
 */
export const orderCommittedWritePartialResponseSchema = z.object({
  data: orderCommittedWritePartialSchema,
  meta: z.object({ partial: z.literal(true) }),
});
export type OrderCommittedWritePartialResponse = z.infer<
  typeof orderCommittedWritePartialResponseSchema
>;

// --- Requests --------------------------------------------------------------

/**
 * `specs/182-related-payers/` FR-062 — a placement naming a payer together with a
 * non-empty billing company name or tax-ID override: the issue's message and the
 * `details.code` of the route's 422 `VALIDATION_FAILED`. With a payer the billing
 * company and tax ID are the payer's, read-only (FR-061).
 */
export const PAYER_BILLING_OVERRIDE_CONFLICT = 'payer_billing_override_conflict';

export const placeOrderRequestSchema = z.object({
  deliveryAddressId: uuidSchema,
  billingAddressId: uuidSchema,
  deliveryMethodId: uuidSchema,
  paymentMethodId: uuidSchema,
  /**
   * Optional, and on the storefront route it does **not** choose the channel:
   * `POST /api/v1/orders` places the order on the channel the request resolved
   * (`X-Sales-Channel`, `?salesChannel=`, the host map, else the system
   * default). Omit it. A value equal to the resolved channel's id is accepted;
   * a different one is refused with `422 VALIDATION_FAILED`,
   * `details.code = "order_sales_channel_mismatch"`.
   *
   * It stays in the shape because `OrderCommandPort.place` (and the deprecated
   * `OrderPlacementPort.placeOrder`) takes this type too, and there the caller —
   * one-click buy, admin order creation, the API-key intake — states the channel
   * it has already established.
   */
  salesChannelId: uuidSchema.optional(),
  promotionCode: z.string().optional(),
  customerNote: z.string().max(4000).optional(),
  idempotencyKey: z.string().optional(),
  /**
   * Optional billing-company override. When provided (non-empty), it
   * replaces the Organization name on the order's billing snapshot; otherwise
   * the snapshot defaults to the Organization's legal/display name.
   */
  billingCompanyName: z.string().max(255).optional(),
  /**
   * Optional billing tax-id (NIP) override. When provided (non-empty), it
   * replaces the Organization tax-id on the order's billing snapshot;
   * otherwise the snapshot defaults to the Organization's tax-id.
   */
  billingTaxId: z.string().max(32).optional(),
  /**
   * Optional pickup-point metadata selected at checkout. Provider-agnostic,
   * so any carrier adapter can read one normalized snapshot from the order.
   */
  deliveryPoint: z
    .object({
      provider: z.string().min(1),
      pointId: z.string().min(1),
      label: z.string().max(255).optional(),
      address: z.string().max(500).optional(),
    })
    .optional(),
  /**
   * Optional adapter-specific shipping payload persisted on the order
   * (feature 068). Shape is interpreted by the selected delivery method's
   * ShippingAdapter. InPost locker: `{ targetPoint: string }`.
   */
  shippingAdapterData: z
    .record(z.string(), z.unknown())
    .describe('What the chosen delivery method asks for; for an InPost locker, `{ targetPoint }`.')
    .optional(),
  /**
   * `specs/182-related-payers/` — the Organization that pays for and is invoiced
   * for this order (FR-060). Validated at placement against the buyer's usable
   * payer links; `billingAddressId` must then be one of the payer's allowed
   * billing addresses (FR-063). With a cart in a payer's-terms context it must
   * equal the cart's `buyingFor`. Refused with a billing override (FR-062).
   * An order placed from a quote that names a payer must name the same one, and
   * none when the quote names the buyer itself (`422 QUOTE_PAYER_NOT_USABLE`,
   * issue #3309).
   */
  payerOrganizationId: uuidSchema.optional(),
  /**
   * Issue #3654 — the total the buyer was shown, to pay with VAT, delivery and
   * the payment surcharge. An order that costs more, or is in another currency,
   * is refused with `409 ORDER_TOTAL_INCREASED` and the total it costs now; one
   * that costs less goes through. Absent: nothing is compared.
   */
  expectedTotal: z
    .object({
      amount: twoDecimalAmountString(z.string(), { pattern: /^\d+(?:\.\d+)?$/ }),
      currency: z.string().length(3),
    })
    .optional(),
}).superRefine((val, ctx) => {
  if (val.payerOrganizationId === undefined) return;
  for (const field of ['billingCompanyName', 'billingTaxId'] as const) {
    if (val[field] !== undefined && val[field].trim() !== '') {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: PAYER_BILLING_OVERRIDE_CONFLICT,
        params: { code: PAYER_BILLING_OVERRIDE_CONFLICT },
      });
    }
  }
});
export type PlaceOrderRequest = z.infer<typeof placeOrderRequestSchema>;

/**
 * Issue #2681 — the most a checkout's `extensions` may weigh: 16 KiB, measured in bytes on its
 * JSON text.
 */
export const CHECKOUT_EXTENSIONS_MAX_BYTES = 16 * 1024;

/** A module id as an `extensions` key names it: the manifest id grammar without a leading underscore. */
const checkoutExtensionModuleIdSchema = z.string().regex(/^[a-z][a-z0-9_]*$/);
/** A section's local name for one value it hands its module. */
const checkoutExtensionLocalNameSchema = z.string().max(64).regex(/^[a-z][a-zA-Z0-9_]*$/);

/**
 * Issue #2681 — what the storefront checkout's sections hand the `order.place` command hooks: per
 * module id, an object of the section's local names to values, at most
 * {@link CHECKOUT_EXTENSIONS_MAX_BYTES} as JSON.
 *
 * **The buyer writes it.** Each hook receives its own module's slice, unvalidated: it parses the
 * slice with its own schema and trusts nothing in it — no price, no permission, no id of another
 * Organization. A missing slice is never a refusal: one-click, reorder, the admin create and the
 * API key send none. A key no present hook module on `order.place` claims is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
 */
export const checkoutExtensionsSchema = z
  .record(checkoutExtensionModuleIdSchema, z.record(checkoutExtensionLocalNameSchema, z.unknown()))
  .refine((extensions) => utf8ByteLength(JSON.stringify(extensions)) <= CHECKOUT_EXTENSIONS_MAX_BYTES, {
    message: `At most ${CHECKOUT_EXTENSIONS_MAX_BYTES} bytes as JSON.`,
  })
  .describe(
    'Values of the checkout sections other modules add: module id to an object of the section’s local names to values, at most 16 KiB as JSON. Each module parses its own.',
  );
export type CheckoutExtensions = z.infer<typeof checkoutExtensionsSchema>;

/**
 * Issue #2681 — the body of `POST /api/v1/orders`: {@link placeOrderRequestSchema} and an optional
 * `extensions`, forwarded to the `order.place` Command's extension input. Additive: a body without
 * it is placed exactly as before. {@link PlaceOrderRequest} does not change — `extensions` is never
 * a field of the placement itself.
 */
export const placeOrderRouteRequestSchema = placeOrderRequestSchema.safeExtend({
  extensions: checkoutExtensionsSchema.optional(),
});
export type PlaceOrderRouteRequest = z.infer<typeof placeOrderRouteRequestSchema>;

/**
 * Issue #3642 — what the buyer chose at checkout, kept after a refused placement so that
 * "Try again" reopens checkout as they left it. `orders` keeps one per buyer session, scoped to
 * the buyer's Organization (`GET` / `PUT` / `DELETE /api/v1/checkout/draft`), for
 * {@link CHECKOUT_DRAFT_TTL_SECONDS} after it was written. It never travels in a URL.
 *
 * `cartId` names the cart it was written for: checkout ignores a draft for another cart. The
 * labels are the chosen methods' and payer's names in the page language at write time, so
 * checkout can name one that is no longer offered.
 */
export const checkoutDraftSchema = z.object({
  cartId: uuidSchema,
  /** The same cap as {@link placeOrderRequestSchema}'s `customerNote`. */
  customerNote: z.string().max(4000).optional(),
  deliveryMethodId: uuidSchema.optional(),
  paymentMethodId: uuidSchema.optional(),
  /** The pickup point and the delivery method it was chosen for. */
  deliveryPoint: z
    .object({
      methodId: uuidSchema,
      provider: z.string().min(1).max(100),
      pointId: z.string().min(1).max(255),
      label: z.string().max(255).optional(),
      address: z.string().max(500).optional(),
    })
    .optional(),
  /**
   * A carrier's `shippingAdapterData` and the delivery method it was given for; checkout sends it
   * again only while that method is the selected one.
   */
  shippingAdapterData: z
    .object({
      methodId: uuidSchema,
      values: z.record(z.string().min(1).max(100), z.string().max(1000)),
    })
    .optional(),
  /** The addresses as placement resolved them: a newly typed one is in the address book by then. */
  deliveryAddressId: uuidSchema.optional(),
  billingAddressId: uuidSchema.optional(),
  billingSameAsShipping: z.boolean().optional(),
  /** A personal account's choice of a company invoice, with which it types the two fields below. */
  companyInvoice: z.boolean().optional(),
  /** The same caps as {@link placeOrderRequestSchema}'s billing overrides. */
  billingCompanyName: z.string().max(255).optional(),
  billingTaxId: z.string().max(32).optional(),
  payerOrganizationId: uuidSchema.optional(),
  payerBillingAddressId: uuidSchema.optional(),
  labels: z.object({
    deliveryMethod: z.string().max(255).optional(),
    paymentMethod: z.string().max(255).optional(),
    payer: z.string().max(255).optional(),
  }),
});
export type CheckoutDraft = z.infer<typeof checkoutDraftSchema>;

/** How long a checkout draft is kept after it was written, in seconds. A read does not extend it. */
export const CHECKOUT_DRAFT_TTL_SECONDS = 60 * 60;

/** The largest checkout-draft body the route reads, in bytes; a larger one is refused with 413. */
export const CHECKOUT_DRAFT_MAX_BYTES = 32 * 1024;

/**
 * Read-only order-total preview for the active cart with a chosen delivery +
 * payment method (feature 049). Computes the exact total server-side — including
 * per-product VAT, delivery cost, payment surcharge, and promotion discount —
 * so the storefront never re-derives pricing on the client. `billingAddressId`
 * refines the tax country to match placement; omit ⇒ the organization's country.
 */
export const orderPreviewTotalRequestSchema = z.object({
  deliveryMethodId: uuidSchema,
  paymentMethodId: uuidSchema,
  billingAddressId: uuidSchema.optional(),
  /**
   * `specs/182-related-payers/` FR-064 — preview as placement with this payer:
   * tax from the payer's VAT status and the chosen payer billing address.
   */
  payerOrganizationId: uuidSchema.optional(),
});
export type OrderPreviewTotalRequest = z.infer<typeof orderPreviewTotalRequestSchema>;

/**
 * Issue #167 — why a basket priced at a quote's agreed prices cannot be ordered at them now.
 * `lapsed`: the quote's validity date has passed; `withdrawn`: the quote is gone or no longer in
 * a state whose prices bind (re-opened, cancelled, expired); `unavailable`: the quote desk is
 * switched off, so nothing can confirm the prices. Placement refuses with
 * `410 QUOTE_VALIDITY_ENDED` and this value in `details.code`.
 * `superseded` (`specs/219-quote-base-document/`, FR-054, research R-07): the quote was replaced
 * by a newer one, derived from it.
 */
export const quoteCommitmentRefusalSchema = z.enum(['lapsed', 'withdrawn', 'unavailable', 'superseded']);
export type QuoteCommitmentRefusal = z.infer<typeof quoteCommitmentRefusalSchema>;

/**
 * Issue #3309 — why an order placed from a quote cannot be paid by the payer the quote names.
 * `not_usable`: that payer can no longer be used for the buyer (its link is gone or paused, a head
 * office was named without a link, or `related_payers` is switched off) — the seller has to help;
 * `not_permitted`: the person may not order with a payer; `choose_in_cart`: the cart has to be
 * bought for that payer first, or for nobody else (a link on the payer's commercial terms).
 */
export const quotePayerRefusalSchema = z.enum(['not_usable', 'not_permitted', 'choose_in_cart']);
export type QuotePayerRefusal = z.infer<typeof quotePayerRefusalSchema>;

export const orderPreviewTotalResponseSchema = z.object({
  subtotal: z.number(),
  taxTotal: z.number(),
  deliveryTotal: z.number(),
  paymentSurcharge: z.number(),
  discountTotal: z.number(),
  total: z.number(),
  currency: z.string(),
  ...orderAmountRowFields,
  /**
   * Feature 155 — basket lines placement will refuse. Exemptions apply only when the basket's quote
   * source is confirmed valid now (FR-036); `product_unavailable` is a line whose product record is
   * gone (FR-037), with no name or minimum.
   */
  belowMinimumLines: z
    .array(
      z.object({
        cartItemId: uuidSchema,
        productId: uuidSchema,
        productName: z.string().optional(),
        kind: z.enum(['pieces', 'packaging_unit', 'product_unavailable']),
        minimum: z.number().int().positive().optional(),
        packagingUnitName: z.string().optional(),
      }),
    )
    .default([]),
  /**
   * Issue #167 — set when the basket holds lines priced at a quote's agreed prices and placement
   * will refuse them (`410 QUOTE_VALIDITY_ENDED`); `null` otherwise. Advisory, like
   * `belowMinimumLines`: placement re-checks.
   */
  quoteCommitmentRefusal: quoteCommitmentRefusalSchema.nullable().default(null),
  /**
   * Issue #3309 — the payer of an order placed from a quote, which the checkout keeps and does not
   * offer another for: `payerOrganizationId` as the quote names it, `null` for the buyer itself.
   * `refusal` says placement will stop the order (`422 QUOTE_PAYER_NOT_USABLE`). `null` when the
   * basket is no quote's order, or the quote names no payer: the buyer chooses as on any order.
   */
  quotePayer: z
    .object({ payerOrganizationId: uuidSchema.nullable(), refusal: quotePayerRefusalSchema.nullable() })
    .nullable()
    .default(null),
});
export type OrderPreviewTotalResponse = z.infer<typeof orderPreviewTotalResponseSchema>;

export const adminOrderStatusTransitionSchema = z.object({
  to: orderStatusCodeSchema,
  reason: z.string().optional(),
});

export const adminOrderPaymentStatusTransitionSchema = z.object({
  to: z.enum(['paid', 'refunded']),
  reason: z.string().optional(),
  invoiceId: uuidSchema.optional(),
});

/**
 * Who moves an order's payment status (issue #1574): an **operator** through
 * `POST /api/v1/admin/orders/:id/payment-status`, or **settlement** — the
 * `payments` module recording what a gateway or the `/payments/receive` ingress
 * reported, through `orderPaymentStatusApplyPort`.
 */
export const paymentStatusTransitionActorSchema = z.enum(['operator', 'settlement']);
export type PaymentStatusTransitionActor = z.infer<typeof paymentStatusTransitionActorSchema>;

export interface PaymentStatusTransition {
  readonly from: PaymentStatus;
  readonly to: PaymentStatus;
  readonly actors: readonly PaymentStatusTransitionActor[];
}

/**
 * The money axis's transition graph (issue #1574). Not configurable: the
 * vocabulary is a fixed enum and so is what may follow what.
 *
 * - `awaiting_payment` and `deferred` are **initial** — assigned at placement,
 *   never reached by an edge.
 * - `refunded` is **terminal** — no edge leaves it, so nobody marks a refunded
 *   order paid again. An operator's own mark, set by mistake, is withdrawn
 *   (`DELETE /api/v1/admin/orders/:id/refund-mark`, issue #2904), which is an
 *   act of its own and not a move of this graph.
 * - `refunded` is reached only from `paid`: nothing else was paid.
 * - `failed` is reached only by settlement: a payment fails at the gateway or
 *   it does not (feature 085, FR-024).
 *
 * Moving to the status an order already has is no edge: it is a no-op for
 * either actor. Every operator edge's `to` is one `adminOrderPaymentStatusTransitionSchema`
 * parses, and the admin's "Change…" dialog offers exactly {@link paymentStatusTargets}.
 */
export const PAYMENT_STATUS_TRANSITIONS: readonly PaymentStatusTransition[] = [
  { from: 'awaiting_payment', to: 'paid', actors: ['operator', 'settlement'] },
  { from: 'failed', to: 'paid', actors: ['operator', 'settlement'] },
  { from: 'deferred', to: 'paid', actors: ['operator', 'settlement'] },
  { from: 'paid', to: 'refunded', actors: ['operator', 'settlement'] },
  { from: 'awaiting_payment', to: 'failed', actors: ['settlement'] },
];

/** The statuses `actor` may move an order at `from` to — never `from` itself. */
export function paymentStatusTargets(
  from: PaymentStatus | string,
  actor: PaymentStatusTransitionActor,
): PaymentStatus[] {
  return PAYMENT_STATUS_TRANSITIONS.filter(
    (edge) => edge.from === from && edge.to !== from && edge.actors.includes(actor),
  ).map((edge) => edge.to);
}

/**
 * `details` of `409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED` (issue #1574).
 * `code` is the refusal token the error envelope picks the sentence by:
 * `payment_refunded` — the order is refunded, so nothing may follow;
 * `payment_not_paid` — `refunded` was asked for an order that was never paid.
 * Issue #2904, for the withdrawal of a mark: `payment_not_refunded` — the order
 * has none; `payment_refund_recorded` — a payment record says the money went
 * back, so it is no mark of an operator's to withdraw.
 */
export const orderPaymentStatusRefusalDetailsSchema = z.object({
  code: z.enum(['payment_refunded', 'payment_not_paid', 'payment_not_refunded', 'payment_refund_recorded']),
  from: paymentStatusSchema,
  to: paymentStatusSchema,
});
export type OrderPaymentStatusRefusalDetails = z.infer<typeof orderPaymentStatusRefusalDetailsSchema>;

/**
 * `POST /api/v1/admin/orders/:id/overpayment-returns` (issue #3765) — an operator records that the
 * difference a customer paid above the lowered amount was given back to them, outside the platform.
 */
export const recordOverpaymentReturnRequestSchema = z
  .object({ amount: twoDecimalAmount(z.number().finite().positive()), returnedOn: calendarDateSchema })
  .strict();
export type RecordOverpaymentReturnRequest = z.infer<typeof recordOverpaymentReturnRequestSchema>;

/** `error.details` of a 409 `ORDER_OVERPAYMENT_RETURN_REFUSED`. */
export const overpaymentReturnRefusalDetailsSchema = z.object({
  code: z.enum(['nothing_owed', 'more_than_owed', 'future_date']),
  /** With `more_than_owed`: what is owed, a two-place decimal string in `currency`. */
  owed: z.string().optional(),
  currency: z.string().optional(),
});
export type OverpaymentReturnRefusalDetails = z.infer<typeof overpaymentReturnRefusalDetailsSchema>;

/**
 * `GET /api/v1/admin/orders/:id/refund-mark` (issue #2904) — the figures an
 * operator sees before marking an order refunded, or before withdrawing the
 * mark. The mark says that the whole amount received was given back. Money is a
 * two-place decimal string in `currency`.
 */
export const orderRefundMarkSchema = z.object({
  currency: z.string(),
  /** What the buyer paid: the captured payments, or the order's total when a person recorded it as paid. */
  received: z.string(),
  /** What the payments and the settled returns record as given back. */
  refunded: z.string(),
  /** What settled returns withheld: damages, outside VAT, and fees. */
  keptDamages: z.string(),
  keptFees: z.string(),
  /** What the mark says was given back beyond `refunded`; never below 0. */
  markAdds: z.string(),
  /** Goods were sent and not all of them came back. */
  goodsKept: z.boolean(),
  /** The order is marked refunded and no payment record says so: an operator may take the mark back. */
  withdrawable: z.boolean(),
});
export type OrderRefundMark = z.infer<typeof orderRefundMarkSchema>;

export const adminOrderRefundRequestSchema = z.object({
  amount: twoDecimalAmount(z.number().finite().positive()).optional(),
});

export const adminOrderShippedRequestSchema = z.object({
  trackingNumber: z.string(),
  carrierCode: z.string(),
  shippedAt: isoDateTimeSchema,
});

// ===========================================================================
// Feature 038 — Orders module (configurable lifecycle + admin operations)
// ===========================================================================

// --- Status configuration --------------------------------------------------

/**
 * Status badge colour — an arbitrary `#rrggbb` hex value. The admin colour
 * picker offers a curated preset palette plus a free custom colour. The default
 * is a neutral slate, matching the legacy uncoloured look.
 */
export const ORDER_STATUS_DEFAULT_COLOR = '#64748b';
/** Curated preset palette surfaced by the admin colour picker. */
export const ORDER_STATUS_COLOR_PRESETS = [
  '#64748b', // slate (neutral)
  '#3b82f6', // blue
  '#10b981', // emerald
  '#f59e0b', // amber
  '#ef4444', // red
  '#8b5cf6', // purple
] as const;
export const orderStatusColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a #rrggbb hex value');
export type OrderStatusColor = z.infer<typeof orderStatusColorSchema>;

export const orderStatusDefSchema = z.object({
  code: orderStatusCodeSchema,
  name: multilingualStringSchema,
  /** Language-independent fallback used when the active language is missing from `name`. */
  defaultName: z.string(),
  isInitial: z.boolean(),
  isTerminal: z.boolean(),
  isSystem: z.boolean(),
  weight: z.number().int(),
  /** Badge colour for this status (defaults to `neutral`). */
  color: orderStatusColorSchema,
  /** # of orders currently in this status — drives the delete-guard UI. */
  inUseCount: z.number().int().nonnegative(),
});
export type OrderStatusDefDto = z.infer<typeof orderStatusDefSchema>;

export const orderStatusTransitionDtoSchema = z.object({
  fromStatusCode: orderStatusCodeSchema,
  toStatusCode: orderStatusCodeSchema,
  isSystem: z.boolean(),
});
export type OrderStatusTransitionDto = z.infer<typeof orderStatusTransitionDtoSchema>;

export const orderStatusGraphResponseSchema = z.object({
  statuses: z.array(orderStatusDefSchema),
  transitions: z.array(orderStatusTransitionDtoSchema),
});
export type OrderStatusGraphResponse = z.infer<typeof orderStatusGraphResponseSchema>;

export const createOrderStatusRequestSchema = z.object({
  code: orderStatusCodeSchema,
  name: multilingualStringSchema,
  defaultName: z.string().min(1),
  isTerminal: z.boolean().optional(),
  weight: z.number().int().optional(),
  color: orderStatusColorSchema.optional(),
});
export type CreateOrderStatusRequest = z.infer<typeof createOrderStatusRequestSchema>;

export const updateOrderStatusRequestSchema = z.object({
  name: multilingualStringSchema.optional(),
  defaultName: z.string().min(1).optional(),
  isTerminal: z.boolean().optional(),
  weight: z.number().int().optional(),
  color: orderStatusColorSchema.optional(),
});
export type UpdateOrderStatusRequest = z.infer<typeof updateOrderStatusRequestSchema>;

export const setOrderTransitionsRequestSchema = z.object({
  add: z.array(z.object({ fromStatusCode: orderStatusCodeSchema, toStatusCode: orderStatusCodeSchema })).optional(),
  remove: z.array(z.object({ fromStatusCode: orderStatusCodeSchema, toStatusCode: orderStatusCodeSchema })).optional(),
});
export type SetOrderTransitionsRequest = z.infer<typeof setOrderTransitionsRequestSchema>;

// --- Admin orders list / search / bulk / export ----------------------------

/**
 * Query-string list params arrive as a single value (`?k=a`) or repeated
 * (`?k=a&k=b`). Normalise both to a `T[]` so the multiselect filters always
 * see an array. Empty / absent ⇒ `undefined`.
 */
function multiQueryParam<T extends z.ZodTypeAny>(schema: T) {
  return z
    .union([schema, z.array(schema)])
    .optional()
    .transform((v): z.output<T>[] | undefined =>
      v === undefined ? undefined : Array.isArray(v) ? v : [v],
    );
}

export const adminOrdersListQuerySchema = z.object({
  // Multi-select filters (accept repeated query params).
  status: multiQueryParam(orderStatusCodeSchema),
  /**
   * The money axis (feature 085, FR-021).
   *
   * The list could filter on eight things and none of them was payment status,
   * so "which orders have a failed payment?" was a question the orders screen
   * could not answer — and after this feature a platform administrator is the
   * only actor who can rescue a held order whose buyer cannot.
   *
   * Validated against `paymentStatusSchema` rather than a free string: unlike
   * the lifecycle status, the money axis is a fixed vocabulary and not an
   * operator-configurable table.
   */
  paymentStatus: multiQueryParam(paymentStatusSchema),
  salesChannelId: multiQueryParam(uuidSchema),
  paymentMethodId: multiQueryParam(uuidSchema),
  deliveryMethodId: multiQueryParam(uuidSchema),
  /** `specs/182-related-payers/` FR-073 — orders a related payer pays for. */
  payerOrganizationId: uuidSchema.optional(),
  organizationId: uuidSchema.optional(),
  q: z.string().max(200).optional(),
  // Dedicated org / customer name filters (free-text, AND-combined with `q`).
  orgName: z.string().max(200).optional(),
  customerName: z.string().max(200).optional(),
  placedFrom: isoDateTimeSchema.optional(),
  placedTo: isoDateTimeSchema.optional(),
  // Order-total range (inclusive).
  totalMin: z.coerce.number().nonnegative().optional(),
  totalMax: z.coerce.number().nonnegative().optional(),
  /**
   * Filters on the Order custom fields marked as list filters, as JSON
   * (`specs/157-custom-fields-list-filters/`). A key the list does not offer
   * is refused with 400 `CUSTOM_FIELD_FILTER_UNAVAILABLE`.
   */
  customFieldFilters: customFieldFiltersQueryParamSchema,
  sort: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(25),
});
export type AdminOrdersListQuery = z.infer<typeof adminOrdersListQuerySchema>;

export const adminOrderRowSchema = z.object({
  id: uuidSchema,
  businessId: z.string(),
  customerName: z.string().nullable(),
  organizationId: uuidSchema,
  organizationName: z.string().nullable(),
  status: orderStatusCodeSchema,
  statusName: multilingualStringSchema,
  paymentStatus: paymentStatusSchema,
  total: z.number().finite().nonnegative(),
  currency: z.string().length(3),
  placedAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
  salesChannelId: uuidSchema,
  salesChannelName: z.string().nullable(),
  deliveryMethodName: z.string().nullable(),
  paymentMethodName: z.string().nullable(),
  shipToName: z.string().nullable(),
  billToName: z.string().nullable(),
});
export type AdminOrderRow = z.infer<typeof adminOrderRowSchema>;

export const adminOrdersListResponseSchema = z.object({
  data: z.array(adminOrderRowSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
  /** Per **lifecycle status** counts, keyed by status code. */
  counts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  /**
   * Per **payment status** counts, keyed by payment status (feature 085,
   * FR-021).
   *
   * A second map rather than more keys in `counts`, because one map cannot
   * carry both axes: `paid` is a shipped *order* status code **and** a payment
   * status, so a merged map would silently add two different populations
   * together under one key — and an operator may name a custom order status
   * anything, including `failed` or `refunded`.
   *
   * Each axis's counts are computed over every other filter but its own, which
   * is what makes an option's number mean "this is what selecting it would
   * yield". That is the semantics `counts` already had for the status
   * multi-select; this map extends it symmetrically, and with no payment-status
   * filter applied `counts` is exactly what it was before.
   */
  paymentStatusCounts: z.record(z.string(), z.number().int().nonnegative()).optional(),
});
export type AdminOrdersListResponse = z.infer<typeof adminOrdersListResponseSchema>;

export const bulkOrderStatusRequestSchema = z.object({
  orderIds: z.array(uuidSchema).min(1),
  toStatusCode: orderStatusCodeSchema,
  reason: z.string().max(2000).optional(),
});
export type BulkOrderStatusRequest = z.infer<typeof bulkOrderStatusRequestSchema>;

export const bulkOrderStatusResponseSchema = z.object({
  changed: z.array(uuidSchema),
  skipped: z.array(
    z.object({
      orderId: uuidSchema,
      reason: z.enum(['invalid_transition', 'terminal', 'not_found']),
    }),
  ),
});
export type BulkOrderStatusResponse = z.infer<typeof bulkOrderStatusResponseSchema>;

export const bulkPrintInvoicesRequestSchema = z.object({
  orderIds: z.array(uuidSchema).min(1),
});
export type BulkPrintInvoicesRequest = z.infer<typeof bulkPrintInvoicesRequestSchema>;

// --- Saved list views ------------------------------------------------------
// Built on the shared saved-list-view schemas (`saved-list-views.ts`); the
// orders list stores all three state fields and its views always carry a sort.

export const orderSavedViewSortSchema = savedListViewSortSchema;

export const orderSavedViewSchema = savedListViewSchema.extend({
  sort: savedListViewSortSchema,
});
export type OrderSavedView = z.infer<typeof orderSavedViewSchema>;

export const createOrderSavedViewRequestSchema = z.object({
  name: savedListViewNameSchema,
  shared: z.boolean(),
  filters: savedListViewFiltersSchema,
  sort: savedListViewSortSchema,
  /** Column-picker selection. `null` ⇒ fall back to the default-visible set. */
  visibleColumns: savedListViewColumnsSchema.nullable().optional(),
});
export type CreateOrderSavedViewRequest = z.infer<typeof createOrderSavedViewRequestSchema>;

export const updateOrderSavedViewRequestSchema = createOrderSavedViewRequestSchema.partial();
export type UpdateOrderSavedViewRequest = z.infer<typeof updateOrderSavedViewRequestSchema>;

// --- Admin create order on behalf of a customer ----------------------------

export const adminCreateOrderItemSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.optional(),
  quantity: lineQuantitySchema,
});

/**
 * A brand-new address typed inline on the admin create-order form, instead of
 * picking an existing one from the customer's organization address book. The
 * address is always snapshotted onto the order; `saveToAddressBook` controls
 * whether it is also persisted to the org book for reuse (false = one-time).
 */
export const adminCreateOrderInlineAddressSchema = z.object({
  recipientName: z.string().min(1).max(160),
  street: z.string().min(1).max(255),
  city: z.string().min(1).max(120),
  postalCode: z.string().min(1).max(20),
  country: z.string().length(2),
  phone: z.string().max(32).optional(),
  saveToAddressBook: z.boolean(),
});
export type AdminCreateOrderInlineAddress = z.infer<typeof adminCreateOrderInlineAddressSchema>;

/**
 * Feature 155 (FR-038, research R20) — the most items admin create-order and the admin
 * preview accept. Enforced by the service / handler as its first step (`422
 * VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum }`), deliberately not by
 * a schema `.max()`, which would answer 400.
 */
export const ADMIN_ORDER_MAX_ITEMS = REQUEST_LINE_ITEMS_MAX;

/**
 * Feature 159 — a line of the admin create request: the preview's item plus the
 * `groups[].key` it belongs to (absent or `null` = ungrouped). The preview keeps
 * `adminCreateOrderItemSchema`, so a `groupKey` sent there is stripped.
 */
export const adminCreateOrderLineSchema = adminCreateOrderItemSchema.extend({
  groupKey: lineGroupKeySchema.nullable().optional(),
});
export type AdminCreateOrderLine = z.infer<typeof adminCreateOrderLineSchema>;

export const adminCreateOrderRequestSchema = z
  .object({
    customerAccountId: uuidSchema,
    salesChannelId: uuidSchema,
    /** Feature 159 — the new order's groups in display order; a group no line names is not created. */
    groups: z.array(newLineGroupInputSchema).optional(),
    /** In display order: each group's lines, then the ungrouped lines. */
    items: z.array(adminCreateOrderLineSchema).min(1),
    deliveryMethodId: uuidSchema,
    paymentMethodId: uuidSchema,
    /**
     * Per address side, supply EITHER an existing org address id OR an inline
     * new address — exactly one of each pair (enforced below). The id path is
     * the original US3 behavior; the inline path is the create-new-address flow.
     */
    deliveryAddressId: uuidSchema.optional(),
    billingAddressId: uuidSchema.optional(),
    deliveryAddress: adminCreateOrderInlineAddressSchema.optional(),
    billingAddress: adminCreateOrderInlineAddressSchema.optional(),
    customerNote: z.string().max(4000).optional(),
    comment: z
      .object({
        body: z.string().min(1).max(8000),
        isCustomerVisible: z.boolean(),
        notifyCustomer: z.boolean(),
      })
      .optional(),
    /**
     * Where the order is being created from — opaque to `orders`, which
     * validates its shape and echoes it on `order.created.v1`. Not stored and
     * not returned. Only this admin request may carry it.
     */
    origin: OriginReferenceSchema.optional(),
    /**
     * Feature 175 (FR-017) — the order's custom-field values, validated with
     * the administrator's rules inside the creating Command.
     */
    customFieldValues: customFieldValuesSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if ((val.deliveryAddressId == null) === (val.deliveryAddress == null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['deliveryAddressId'],
        message: 'Provide exactly one of deliveryAddressId or deliveryAddress.',
      });
    }
    if ((val.billingAddressId == null) === (val.billingAddress == null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['billingAddressId'],
        message: 'Provide exactly one of billingAddressId or billingAddress.',
      });
    }
    refineLineGrouping(ctx, val);
  });
export type AdminCreateOrderRequest = z.infer<typeof adminCreateOrderRequestSchema>;

/**
 * Payload of `order.created.v1`, beyond the event envelope (`eventId`,
 * `occurredAt`). `origin` is present only for an order an administrator
 * created with one; the key is absent otherwise.
 */
export interface OrderCreatedEventPayload {
  orderId: string;
  organizationId: string;
  origin?: OriginReference;
}

/**
 * Emitted by `orders` once an operator's whole-order payment-status change (the
 * `order.payment_status_transition` Command, `refunded` included) has committed, and only when the
 * status moved: a request for the status the order already has announces nothing, and a refused or
 * rolled-back change announces nothing either. In-process only, not offered to outbound webhooks.
 *
 * The settlement path — a gateway or the `/payments/receive` ingress, through
 * `orderPaymentStatusApplyPort` — is not announced here: `payments`' own events
 * (`payment.received.v1`, `payment.failed.v1`, `payment.refunded.v1`) already say it.
 *
 * Added by `specs/215-product-reviews/` (contracts/ports-and-events.md §1d), additive.
 */
export const ORDER_PAYMENT_STATUS_CHANGED_EVENT = 'order.payment_status_changed.v1';

export const OrderPaymentStatusChangedEventV1Schema = z.strictObject({
  eventId: uuidSchema,
  occurredAt: isoDateTimeSchema,
  orderId: uuidSchema,
  organizationId: uuidSchema,
  salesChannelId: uuidSchema,
  from: paymentStatusSchema,
  to: paymentStatusSchema,
  /**
   * The kind of the ambient actor the Command ran under: `admin` for an administrator on
   * the payment-status route, `system` for anything else: an API key, or a call made under a system
   * scope. No actor id.
   */
  actor: z.enum(['admin', 'system']),
});
export type OrderPaymentStatusChangedEventV1 = z.infer<typeof OrderPaymentStatusChangedEventV1Schema>;

// --- External order intake (feature 062, contracts/orders-api-key-intake.md) ---

/**
 * Inline address for the external order-intake body — the admin-create
 * pattern: per side, the caller supplies EITHER an existing org address id OR
 * an inline address. `saveToAddressBook` defaults to a one-time address (the
 * org book stays clean; the order keeps its own snapshot).
 */
export const apiInlineAddressSchema = z.object({
  recipientName: z.string().min(1).max(160),
  street: z.string().min(1).max(255),
  city: z.string().min(1).max(120),
  postalCode: z.string().min(1).max(20),
  country: z.string().length(2),
  phone: z.string().max(32).optional(),
  saveToAddressBook: z.boolean().default(false),
});
export type ApiInlineAddress = z.infer<typeof apiInlineAddressSchema>;

/**
 * `POST /api/v1/external/orders` body (bound API keys only). Line items are
 * addressed by SKU + quantity — the SKU of a product, or of the variant for a
 * product sold in variants (issue #3558); the response reuses the existing serialized
 * order envelope — no bespoke partner DTO.
 */
export const apiPlaceOrderRequestSchema = z
  .object({
    lines: z
      .array(
        z.object({
          sku: z.string().min(1),
          quantity: lineQuantitySchema,
        }),
      )
      .min(1),
    deliveryMethodId: uuidSchema,
    paymentMethodId: uuidSchema,
    deliveryAddressId: uuidSchema.optional(),
    billingAddressId: uuidSchema.optional(),
    deliveryAddress: apiInlineAddressSchema.optional(),
    billingAddress: apiInlineAddressSchema.optional(),
    /** Partner's own order number → persisted as the order `customerNote`. */
    customerReference: z.string().max(160).optional(),
  })
  .superRefine((val, ctx) => {
    if ((val.deliveryAddressId == null) === (val.deliveryAddress == null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['deliveryAddressId'],
        message: 'Provide exactly one of deliveryAddressId or deliveryAddress.',
      });
    }
    if ((val.billingAddressId == null) === (val.billingAddress == null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['billingAddressId'],
        message: 'Provide exactly one of billingAddressId or billingAddress.',
      });
    }
  });
export type ApiPlaceOrderRequest = z.infer<typeof apiPlaceOrderRequestSchema>;

// --- Admin order pricing preview (live summary on the create form) ---------

export const adminOrderPreviewRequestSchema = z.object({
  customerAccountId: uuidSchema,
  salesChannelId: uuidSchema,
  items: z.array(adminCreateOrderItemSchema).min(1),
  deliveryMethodId: uuidSchema.optional(),
  paymentMethodId: uuidSchema.optional(),
});
export type AdminOrderPreviewRequest = z.infer<typeof adminOrderPreviewRequestSchema>;

export const adminOrderPreviewLineSchema = z.object({
  productId: uuidSchema,
  variantId: z.string().nullable().optional(),
  quantity: z.number().int().positive(),
  unitPrice: z.string(),
  currency: z.string(),
  lineTotal: z.number(),
  /**
   * Feature 159 — the rate the line is taxed at (a fraction, `0.23`), from the
   * same authority as `summary.taxTotal`; absent on an unavailable line. The
   * create screen sums a group's VAT from it.
   */
  taxRate: z.number().optional(),
  unavailable: z.boolean().optional(),
});

/**
 * Why a preview line is unavailable. Exactly one per unavailable line, the first of
 * ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE that applies. Admin-only diagnostics: see
 * `isProductVisibleTo` (catalog.ts) for why the two visibility/assortment codes are distinct here
 * and one answer on every buyer-facing seam.
 */
export const ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE = [
  'PRODUCT_NOT_FOUND',
  /**
   * Issue #829 — the product is archived (feature 163, FR-019). It equals
   * `ERROR_CODES.PRODUCT_ARCHIVED`, the `409` admin order create answers for the same line
   * and the reason an operator's quote request gives (FR-115). Archiving is product-wide,
   * so it outranks the customer's visibility and the channel's assortment.
   */
  'PRODUCT_ARCHIVED',
  'PRODUCT_NOT_VISIBLE_TO_CUSTOMER',
  'PRODUCT_NOT_IN_SALES_CHANNEL',
  'QUOTE_ONLY',
  /** Feature 160 (FR-018) — no price book prices the line; the cart would refuse it as unpriced. */
  'UNPRICED',
  /** Feature 155 — the line is below its product's pieces or packaging-unit minimum. */
  'BELOW_MINIMUM_QUANTITY',
] as const;
export const adminOrderPreviewMessageCodeSchema = z.enum(ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE);
export type AdminOrderPreviewMessageCode = z.infer<typeof adminOrderPreviewMessageCodeSchema>;

export const adminOrderPreviewResponseSchema = z.object({
  lines: z.array(adminOrderPreviewLineSchema),
  summary: z.object({
    subtotal: z.number(),
    taxTotal: z.number(),
    deliveryTotal: z.number(),
    paymentSurcharge: z.number(),
    discountTotal: z.number(),
    total: z.number(),
    currency: z.string(),
    ...orderAmountRowFields,
  }),
  /**
   * One entry per unavailable line, never more: its `code` is the first of
   * {@link ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE} that applies —
   * `PRODUCT_NOT_FOUND`, `PRODUCT_ARCHIVED` (issue #829),
   * `PRODUCT_NOT_VISIBLE_TO_CUSTOMER`, `PRODUCT_NOT_IN_SALES_CHANNEL`, `QUOTE_ONLY`,
   * `UNPRICED`, `BELOW_MINIMUM_QUANTITY` (feature 155, which alone carries `minimum`). `code` is deliberately a plain
   * string, not {@link adminOrderPreviewMessageCodeSchema}: a newer server may
   * add a code, and an older client must still parse the answer (treat an
   * unknown code as unavailable).
   */
  messages: z.array(
    z.object({
      productId: uuidSchema,
      code: z.string(),
      /** Feature 155 — the missed minimum, on a `BELOW_MINIMUM_QUANTITY` message only. */
      minimum: z.number().int().positive().optional(),
    }),
  ),
});
export type AdminOrderPreviewResponse = z.infer<typeof adminOrderPreviewResponseSchema>;

// --- Comments --------------------------------------------------------------

/**
 * Feature 162 — the system note naming custom-field values that could not be
 * carried into the Order from the record it was created from.
 */
export const orderCommentCarrySkipNoteSchema = z.object({
  kind: z.literal('custom_field_carry_skipped'),
  source: z.object({
    entityType: z.enum(['quote_request', 'opportunity']),
    recordId: uuidSchema,
    /** The source's business number. */
    reference: z.string(),
  }),
  skipped: z.array(customFieldCarrySkipSchema).min(1),
});
export type OrderCommentCarrySkipNote = z.infer<typeof orderCommentCarrySkipNoteSchema>;

/**
 * Issue #3976 — the system note `orders` writes when a payment or a shipment
 * asked for the status its method names ({@link OrderCommandPort.applyStatus}
 * with `source: 'payment' | 'shipment'`) and the order could not be moved there:
 * the status does not exist (`unknown_status`), or the configured lifecycle
 * does not lead there from where the order is (`not_permitted`). Written once
 * per order, source, target and current status, and never for an order already
 * further on. `method` is the method as the order recorded it at placement.
 */
export const orderCommentAutomaticStatusNoteSchema = z.object({
  kind: z.literal('automatic_status_not_applied'),
  source: z.enum(['payment', 'shipment']),
  refusal: z.enum(['unknown_status', 'not_permitted']),
  /** The status the method names. */
  to: z.string(),
  /** The status the order stays in. */
  from: z.string(),
  method: z
    .object({
      code: z.string(),
      /** The name in the order's language. */
      name: z.string(),
      /** Its name in every language of the order's channel, where the order recorded them. */
      names: z.record(z.string(), z.string()).optional(),
    })
    .nullable(),
});
export type OrderCommentAutomaticStatusNote = z.infer<typeof orderCommentAutomaticStatusNoteSchema>;

/**
 * Feature 162 — an author-less **system note** the platform writes into an
 * Order's comments. Internal, never notifying, and never listed to the buyer.
 * The comment's `body` is an English fallback; a reader renders the note in its
 * own language from this shape, and falls back to `body` for a `kind` it has no
 * sentence for.
 */
export const orderCommentSystemNoteSchema = z.discriminatedUnion('kind', [
  orderCommentCarrySkipNoteSchema,
  orderCommentAutomaticStatusNoteSchema,
]);
export type OrderCommentSystemNote = z.infer<typeof orderCommentSystemNoteSchema>;

export const orderCommentSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema,
  /** Admin replies only; a customer reply does not carry the key (staff wrote it when `authorCustomerAccountId` is `null`). */
  authorAdminUserId: uuidSchema.nullable().optional(),
  authorCustomerAccountId: uuidSchema.nullable(),
  body: z.string(),
  isCustomerVisible: z.boolean(),
  notifyCustomer: z.boolean(),
  /** Feature 162 — admin replies only; present ⇒ a system note (both authors `null`). */
  systemNote: orderCommentSystemNoteSchema.nullable().optional(),
  createdAt: isoDateTimeSchema,
});
export type OrderComment = z.infer<typeof orderCommentSchema>;

export const adminAddOrderCommentRequestSchema = z.object({
  body: z.string().min(1).max(8000),
  isCustomerVisible: z.boolean(),
  notifyCustomer: z.boolean(),
});
export type AdminAddOrderCommentRequest = z.infer<typeof adminAddOrderCommentRequestSchema>;

export const customerAddOrderCommentRequestSchema = z.object({
  body: z.string().min(1).max(8000),
});
export type CustomerAddOrderCommentRequest = z.infer<typeof customerAddOrderCommentRequestSchema>;

// --- Reorder & clone-to-quote ----------------------------------------------

export const reorderUnavailableItemSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.nullable().optional(),
  reason: z.enum([
    'discontinued',
    'out_of_catalog_scope',
    'out_of_stock',
    'no_price',
    'composite_product',
    /** Issue #3558 — the earlier order names no variant, or one that is gone. */
    'variant_required',
    'variant_unavailable',
  ]),
});
export type ReorderUnavailableReason = z.infer<typeof reorderUnavailableItemSchema>['reason'];

export const customerReorderResponseSchema = z.object({
  cartId: uuidSchema,
  checkoutUrl: z.string(),
  /** How many of the order's lines are in the basket now. */
  addedCount: z.number().int().nonnegative(),
  unavailableItems: z.array(reorderUnavailableItemSchema),
});
export type CustomerReorderResponse = z.infer<typeof customerReorderResponseSchema>;

export const adminReorderResponseSchema = z.object({
  newOrderId: uuidSchema.optional(),
  cartId: uuidSchema.optional(),
  unavailableItems: z.array(reorderUnavailableItemSchema),
});
export type AdminReorderResponse = z.infer<typeof adminReorderResponseSchema>;

export const cloneOrderToQuoteResponseSchema = z.object({
  quoteRequestId: uuidSchema,
  /** Issue #3558 — a buyer's copy leaves out a line whose variant they have to choose; an operator's keeps it. */
  unavailableItems: z.array(reorderUnavailableItemSchema),
});
export type CloneOrderToQuoteResponse = z.infer<typeof cloneOrderToQuoteResponseSchema>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `orders` publishes to the eleven modules that read it
// (feature 075, Phase P). Plain TypeScript, not Zod: these describe in-process
// calls, not an API boundary.
// ---------------------------------------------------------------------------

/**
 * The two lifecycle statuses that are **not** admin-configurable, materialised
 * with universal edges at seed time (feature 038, data-model.md §2), plus the
 * initial one.
 *
 * Published as **constants, not a port** (FR-013): switching `orders` off does
 * not change the spelling of `'on_hold'`, and a gated port answering 503 to
 * "what is the on-hold status code" would be a bug. `payments` compares against
 * the first of them when a gateway reports a partial capture.
 */
export const ORDER_STATUS_ON_HOLD = 'on_hold';
export const ORDER_STATUS_CANCELLED = 'cancelled';
export const ORDER_STATUS_INITIAL = 'new';

/**
 * The money axis of an order.
 *
 * `failed` is set by the settlement ingress when a gateway declines a payment
 * (feature 085, FR-001). The wire vocabulary — `paymentStatusSchema` in
 * `common.ts` — has carried the value since feature 034, so nothing on the wire
 * changes here; what changed is that the platform can now produce it. It is
 * **system-written only**: `adminOrderPaymentStatusTransitionSchema` accepts
 * `paid` and `refunded` and nothing else, so an operator can see a failed
 * payment but never set one.
 */
export type OrderPaymentStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'failed'
  | 'deferred'
  | 'refunded';

export interface OrderAddressSnapshot {
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone?: string | null;
  /** Billing only — company name and tax id captured at placement. */
  companyName?: string | null;
  taxId?: string | null;
}

export interface OrderDeliveryMethodSnapshot {
  code: string;
  name: string;
  cost: number;
}

export interface OrderDeliveryPointSnapshot {
  provider: string;
  pointId: string;
  label?: string | null;
  address?: string | null;
}

export interface OrderPaymentMethodSnapshot {
  code: string;
  name: string;
  /** Issue #2556 — its name in every language of the order's channel; absent on older orders. */
  names?: Record<string, string>;
  kind: 'bank_transfer' | 'pickup' | 'credit_limit' | 'gateway';
  /** Feature 034 — adapter registry key the order was placed with. */
  adapter?: string;
  /** Feature 034 — flat payment surcharge captured at placement. */
  additionalPrice?: number;
}

/**
 * An order as it crosses a module boundary — a plain shape, never the ORM
 * entity (FR-011).
 *
 * The money columns keep their `string` form. They are `decimal(14,2)` and the
 * entity carries them as strings for exactly one reason: a `number` cannot
 * round-trip a monetary value, and the four payment gateways that read this
 * record all forward the figure to a provider.
 *
 * `status` is a `string` rather than a union because the lifecycle is
 * admin-configurable (feature 038 FR-001/FR-006) — the set of statuses is a
 * table, not an enum, and a consumer that narrowed it would break the first
 * time an operator added one.
 */
export interface OrderRecord {
  id: string;
  businessId: string;
  organizationId: string;
  /**
   * `specs/182-related-payers/` — the Organization billed when it is not the buyer, `null`
   * otherwise. Optional on the type so a record built before it still compiles; read it as
   * `payerOrganizationId ?? organizationId` for "who is invoiced".
   */
  payerOrganizationId?: string | null;
  placedByCustomerAccountId: string;
  placedOnBehalfByAdminUserId: string | null;
  salesChannelId: string;
  /**
   * Issue #3346 — the channel language (a BCP-47 tag) the order was placed in, in which its
   * products' and methods' names are stored. `null` on an order placed before the column
   * existed; ask `orderEmailLanguagePort` for the language to write to the buyer in. Always
   * filled by `orders`; optional on the type only so a record built before it still compiles.
   */
  language?: string | null;
  status: string;
  paymentStatus: OrderPaymentStatus;
  deliveryAddress: OrderAddressSnapshot;
  billingAddress: OrderAddressSnapshot;
  deliveryPointSnapshot?: OrderDeliveryPointSnapshot | null;
  /**
   * The adapter-specific shipping envelope captured at placement (feature 068).
   * Opaque here on purpose: only the delivery method's own `ShippingAdapter`
   * knows its shape, and it is published on the record so a carrier module can
   * read the order it is shipping over `OrderReadPort` rather than reaching for
   * this module's entity.
   */
  shippingAdapterData?: Record<string, unknown> | null;
  deliveryMethodId: string;
  deliveryMethodSnapshot: OrderDeliveryMethodSnapshot;
  paymentMethodId: string;
  paymentMethodSnapshot: OrderPaymentMethodSnapshot;
  sourceQuoteRequestId: string | null;
  subtotal: string;
  taxTotal: string;
  discountTotal: string;
  deliveryTotal: string;
  /**
   * Issue #904 — the charges' parts per VAT rate, as the order stored them
   * (`orders.charge_lines`). `null` or absent: the order charged them without
   * VAT, as every order did before the charges took the goods' rates.
   */
  chargeLines?: OrderChargeLine[] | null;
  /**
   * Issue #904 — the VAT rule the order was placed under. `per_rate_charges`:
   * `taxTotal` holds the VAT of the delivery and the surcharge too, and a
   * delivery discount is in `deliveryTotal`. `per_rate_discount` (issue #926):
   * the same, and the discount on the goods lowers their VAT, so `taxTotal` is
   * after it; under the other rules it carries no VAT. `per_rate`, `null` or absent: both
   * were charged without VAT.
   */
  vatMethod?: string | null;
  total: string;
  currency: string;
  promotionCode: string | null;
  customerNote: string | null;
  placedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  customFieldValues: Record<string, unknown>;
  /**
   * `specs/186-aggregate-ports/` (`data-model.md`, R-8) — the payer as the
   * order stores it (`specs/182-related-payers/`, {@link orderPayerSchema}),
   * `null` when the buyer pays. Always filled by `orders`; optional on the type
   * only so a record built before it still compiles, as
   * {@link OrderRecord.payerOrganizationId} is.
   */
  payer?: OrderPayer | null;
}

/** Whether the shop waits for a bank transfer for the order (issue #3291). */
export function orderAwaitsTransfer(
  order: Pick<OrderRecord, 'status' | 'paymentStatus'> & { paymentMethodSnapshot: Pick<OrderPaymentMethodSnapshot, 'kind'> },
): boolean {
  return (
    order.paymentMethodSnapshot.kind === 'bank_transfer' &&
    order.paymentStatus === 'awaiting_payment' &&
    order.status !== 'cancelled'
  );
}

/** One line of an order, as `invoices` reads it. */
export interface OrderItemRecord {
  id: string;
  orderId: string;
  productId: string;
  productSnapshot: { sku: string; name: string; slug?: string | null };
  /**
   * Issue #2556 — the product's name in every language of the order's channel, by language tag, as
   * it stood at placement, without a packaging unit's name. `null` on a line placed before it was
   * recorded, whose only name is the snapshot's. Always present on a record of `orders` itself.
   */
  productNames?: Record<string, string> | null;
  variantId: string | null;
  /**
   * Issue #3558 — the variant's SKU and label as they stood at placement. `label` is in the language
   * the order was placed in, `labels` holds it in every language of the order's channel, by language
   * tag. `null` without a variant, and on a line placed before the two were recorded.
   */
  variantSnapshot: { sku: string; label: string; labels?: Record<string, string> } | null;
  /** `names`: as `productNames`, for the packaging unit; absent on a line placed before it. */
  packagingUnitSnapshot: { name: string; names?: Record<string, string>; baseQuantity: number } | null;
  quantity: number;
  unitPrice: string;
  taxRate: string;
  lineTotal: string;
  /**
   * Issue #926 — what the order's discount took off this line, gross and net,
   * as placement stored it. `'0.00'` or absent: nothing, or an order placed
   * before the discount carried VAT, whose documents take it off the gross.
   */
  discountAmount?: string;
  discountNet?: string;
  createdAt: Date;
}

/**
 * Container name: `orderEmailLanguagePort`. Owner: `orders`.
 *
 * The language (a BCP-47 tag) of the messages about an order: the one the order
 * was placed in ({@link OrderRecord.language}). An order that records none gets
 * the buyer's `preferredLanguage` when its channel offers it, else the channel's
 * default (`accountMessageLanguage`, issue #3346). The order confirmation asks the
 * same rule, so a message another module sends about the order — a payment, a
 * shipment, an invoice — comes in the language of its confirmation.
 */
export interface OrderEmailLanguagePort {
  languageOf(order: OrderRecord): Promise<string>;
}

/**
 * Container name: `orderReadPort`. Owner: `orders`.
 *
 * Thirty-three of the 42 inbound sites are `em.findOne(Order, { id })` — four
 * payment gateways, `invoices`, `shipments`, `quote_requests` and the export
 * adapter each spelling the same lookup. That is what this port is.
 *
 * When `orders` is off every method fails closed, and that is the answer a
 * gateway callback should get: acknowledging a payment against an order the
 * platform will not read is worse than making the provider retry.
 *
 * Whether `orders` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface OrderReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`, loaded for the
   * orders the caller's scope returned and no other; absent or empty, the
   * answer is exactly what it was without it. The same holds for
   * {@link findByIdForCustomer}, {@link findByIds} and {@link listAll}.
   */
  findById(id: string, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OrderRecord> | null>;
  /**
   * The order with this id **if this customer may read it**, else `null` — the
   * rule `GET /api/v1/orders/:id` applies (`specs/170-organization-roles/`
   * FR-049): a member whose organization role holds `orders.view_organization`
   * (*Administrator* included) reaches every order of their Organization (or
   * of its roll-up subtree, through the tenant filter); anyone else only the
   * orders they placed.
   *
   * Published for `invoices`' buyer routes (issue #669), which used to accept
   * any order of the caller's Organization; `returns` judges the order a
   * return or complaint is started from with it too (FR-054). A consumer
   * serving a customer an order-scoped resource asks this rather than
   * restating the rule. `null` is the caller's 404, never a 403, so an order
   * the customer may not see is indistinguishable from one that does not exist.
   */
  findByIdForCustomer(
    id: string,
    customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OrderRecord> | null>;
  findByIds(ids: readonly string[], options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OrderRecord>[]>;
  /** Every order, newest first — for the bulk export adapter. */
  listAll(options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OrderRecord>[]>;
  /** The order's lines, in insertion order. */
  listItems(orderId: string): Promise<OrderItemRecord[]>;
  /**
   * The lines of many orders in one read, each order's in insertion order. An
   * order with no line, or that does not exist, has none in the answer. For a
   * list that shows a figure per order, where {@link listItems} would be a read
   * per row (issue #3166).
   */
  listItemsForOrders(orderIds: readonly string[]): Promise<OrderItemRecord[]>;
  /**
   * Ids of orders whose business id contains `fragment`, case-insensitively,
   * capped at `limit`. An empty `fragment` returns no ids.
   *
   * Published after Phase P, for `invoices`' `filter[orderNumber]`. It is not
   * {@link OrderListPort.list}'s `q`, which also matches the buying
   * organisation and the placing customer — an invoice list filtered by "order
   * number" that quietly matched a company name would be a different filter
   * wearing the same label. It is not `findByIds` either: the caller has a
   * fragment, not ids.
   *
   * `limit` is the caller's, applied by the owner, so the narrowing happens
   * once. `invoices` used to `em.find(Order, { businessId: { $ilike } }, {
   * limit: 500 })` and then narrow again against its own page size, which
   * silently dropped matches beyond the 500th.
   */
  findIdsByBusinessIdLike(fragment: string, limit: number): Promise<string[]>;
  /**
   * Ids of the orders whose business id is `businessId`, whatever its case. For a caller that needs one
   * order's number and not those that contain it, which {@link findIdsByBusinessIdLike} may cap away
   * (issue #3020).
   */
  findIdsByBusinessId(businessId: string): Promise<string[]>;
  /**
   * The distinct sales channels one customer has ordered on, most recently
   * ordered-on first. A customer with no orders answers `[]`.
   *
   * Published for feature 080's T048 (D-169), for the `customers` detail
   * header. It is a **read**, so it is a method here and not an
   * `EntityManager`-taking apply port: handing a read a transaction handle
   * re-opens a write seam to serve it.
   *
   * It is deliberately not {@link OrderListPort.list} with a
   * `placedByCustomerAccountId`. That read is paginated, so the channels it
   * yields are the channels on one page, and a detail header that silently
   * narrowed with the page size would be a different fact under the same
   * label. `customers` used to answer it with `em.find(Order, {
   * placedByCustomerAccountId }, { fields: ['salesChannelId'] })` inside its
   * own module, which was unpaginated and correct and read this module's table
   * whether this module was there or not.
   *
   * The ids come back **already distinct**: the deduplication is the owner's,
   * because it is what makes the ordering meaningful — the answer is one entry
   * per channel keyed on that customer's latest order there.
   */
  salesChannelIdsForCustomer(customerAccountId: string): Promise<string[]>;
  /**
   * The configured status with this code, or `null` when no such status
   * exists. Published for `pwa`'s status push (`specs/149-pwa-order-status-push/`),
   * which names the status a change moved **to** the way the shop labels it.
   * Keyed by code rather than read off the order, because by the time a
   * subscriber runs the order may already have moved on.
   */
  findStatusDefinition(code: string): Promise<OrderStatusDefinitionRecord | null>;
  /**
   * Every configured status, in lifecycle order (the operator's `weight`, as
   * the admin status screen lists them). Issue #3976: published for
   * `payment_methods` and `delivery_methods`, which offer and check their
   * `statusOn…` settings against the shop's own statuses — a status the shop
   * added included, a seeded status the shop deleted not. `order_statuses` is
   * global configuration, so the answer is the same in every tenant context.
   */
  listStatusDefinitions(): Promise<OrderStatusDefinitionRecord[]>;
  /**
   * Whether an order's current status is terminal, per the configured graph
   * (`specs/186-aggregate-ports/`: moved here from the removed
   * `orderTransitionPort`, a read on a write port).
   *
   * A caller that has to refuse acting on a finished order asks this rather
   * than comparing against the string `'cancelled'`: the status set is
   * operator-configurable and a deployment may add terminal statuses of its
   * own. `null` when there is no such order, so the caller answers 404 in its
   * own words instead of guessing.
   */
  isTerminal(orderId: string): Promise<boolean | null>;
  /**
   * The orders this customer may read — the rule {@link findByIdForCustomer} applies — that were
   * placed no later than `options.placedAtOrBefore`, hold a line of `productId` (the product itself
   * or any of its variants), are not cancelled (this module's own status definition), and whose
   * `paymentStatus` is `paid` or `deferred` — so an order awaiting payment, with a failed payment,
   * or refunded as a whole is not answered, unless `options.includeRefunded` asks for the refunded
   * ones too, each marked `refunded` (money given back says nothing about the goods).
   * `options.orderId` asks about that one order by the same terms, however many newer ones there are.
   * `deferred` is `orders`' own classification of an order
   * placed on deferred payment terms (assigned at placement from the payment method, e.g.
   * `credit_limit`). Newest first, at most `options.limit` (1–20); a `limit` outside that range is
   * refused with a `RangeError`, a programming error rather than an answer.
   *
   * Answers `orders`' own facts only: whether goods came back is `returns`' to say
   * (`ReturnRefundReadPort.listReturnedQuantities`), and a caller that needs it composes the two.
   *
   * Published for `product_reviews`' verified-purchase badge (`specs/215-product-reviews/` research
   * R-5).
   */
  listPurchasesOfProductForCustomer(
    customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
    productId: string,
    options: { placedAtOrBefore: Date; limit: number; includeRefunded?: boolean; orderId?: string },
  ): Promise<OrderProductPurchase[]>;
  /**
   * Issue #3841 — the lines of these products (a variant line carries its parent product's id, so
   * "the product or any of its variants") whose order is in a status in which the goods have left
   * the seller: `shipment_sent` and `completed` as the lifecycle is seeded. `inventory` reads the
   * open stock allocations of these lines, to tell the reserved pieces still on the shelf from
   * those already sent.
   *
   * **The line ids are for the caller's own read inside the server**, never for an answer it
   * gives over HTTP: `inventory` turns them into sums before anything leaves it.
   *
   * One statement, set-based and unordered; a malformed product id is left out. Confined to the
   * caller's tenant context, and a customer's context reaches no line: a caller whose figure is
   * about stock, which every organization's orders share, asks it in the system scope.
   */
  listSentLines(productIds: readonly string[]): Promise<OrderSentLine[]>;
}

/** A line {@link OrderReadPort.listSentLines} answers. */
export interface OrderSentLine {
  orderItemId: string;
  productId: string;
  variantId: string | null;
}

/** One candidate order of {@link OrderReadPort.listPurchasesOfProductForCustomer}. */
export interface OrderProductPurchase {
  orderId: string;
  placedAt: Date;
  /** Refunded as a whole (`paymentStatus` `refunded`): answered only with `options.includeRefunded`. */
  refunded: boolean;
  /** The order's lines of the product (itself or any of its variants); at least one. */
  lines: Array<{ orderItemId: string; quantity: number }>;
}

/** One configured order status, as a consumer labels it. */
export interface OrderStatusDefinitionRecord {
  code: string;
  /** Operator-supplied names keyed by language (`en`, `pl`, …). */
  name: Record<string, string>;
  defaultName: string;
  /** No transition leaves it (issue #3976) — `completed`, `cancelled` and any the shop marks so. */
  isTerminal: boolean;
}

/**
 * Issue #3976 — one field of one record that names an order status as the one
 * an order is moved to: a payment method's `statusOnSuccess`, a delivery
 * method's `statusOnFailure`. What an {@link OrderStatusReferenceSource}
 * answers.
 */
export interface OrderStatusReferenceHit {
  /** The kind of record, in the contributor's words: `payment_method`, `delivery_method`. */
  recordType: string;
  id: string;
  code: string;
  /** The record's own names keyed by language, as stored (`en`, `pl`, `default`, …). */
  name: Record<string, string>;
  /** The record's field that names the status, e.g. `statusOnSuccess`. */
  field: string;
}

/** A contributor's answer: the records it owns that name a status. */
export interface OrderStatusReferenceSource {
  /** Every field of every record naming `statusCode`, one hit each; `[]` for none. */
  findReferences(statusCode: string): Promise<OrderStatusReferenceHit[]>;
}

/**
 * A hit as `orders` answers it — attributed to the module that contributed its
 * source. The items of `details.references` on a `409 ORDER_STATUS_IN_USE`
 * whose `details.code` is `methods`.
 */
export interface OrderStatusInUseReference extends OrderStatusReferenceHit {
  moduleId: string;
}

/**
 * Container name: `orderStatusReferenceRegistry`. Owner: `orders`.
 *
 * Issue #3976 — who still names an order status as the one an order is moved
 * to. A contribution registry: `payment_methods` and `delivery_methods` push a
 * source from a contribution-only boot hook and declare `contributes-to`;
 * `orders` walks it before deleting a status and refuses the delete
 * (`409 ORDER_STATUS_IN_USE`, token `methods`) while any source answers a hit.
 *
 * It enumerates only sources whose contributing module is effectively present:
 * a module that is off behaves as if never installed, so its records hold no
 * status. A record that comes back naming a status deleted meanwhile is refused
 * on its next save and never moves an order there (an internal order note says
 * why), so skipping it loses nothing that cannot be repaired.
 */
export interface OrderStatusReferenceRegistryPort {
  register(source: OrderStatusReferenceSource, contributorModuleId: string): void;
}

/** The admin order list's filter set. Page and page size are required. */
export interface OrderListQuery {
  status?: string[] | undefined;
  /** The money axis (feature 085, FR-021). */
  paymentStatus?: string[] | undefined;
  salesChannelId?: string[] | undefined;
  paymentMethodId?: string[] | undefined;
  deliveryMethodId?: string[] | undefined;
  organizationId?: string | undefined;
  /**
   * Feature 040 — restrict to a single customer's own orders. Used by the
   * customer self-service history and the admin customer-detail orders panel.
   * Aggregates across sales channels when `salesChannelId` is omitted.
   */
  placedByCustomerAccountId?: string | undefined;
  q?: string | undefined;
  /** Dedicated org / customer name filters, AND-combined with the global `q`. */
  orgName?: string | undefined;
  customerName?: string | undefined;
  placedFrom?: string | undefined;
  placedTo?: string | undefined;
  totalMin?: number | undefined;
  totalMax?: number | undefined;
  sort?: string | undefined;
  page: number;
  pageSize: number;
}

/** Restricts a list to the organisations the caller may see. */
export interface OrderListScope {
  allowedOrganizationIds: string[];
}

/**
 * One row of the admin order list.
 *
 * Deliberately **not** `AdminOrderRow` from this file's HTTP section, though
 * the fields line up: that shape narrows `paymentStatus` and `status` to the
 * unions the API documents, and the list is served straight off a
 * configurable-status table (feature 038 FR-001/FR-006). Reusing the narrowed
 * type would be a lie a consumer could act on the first time an operator adds
 * a status.
 */
export interface OrderListRow {
  id: string;
  businessId: string;
  customerName: string | null;
  organizationId: string;
  organizationName: string | null;
  status: string;
  statusName: Record<string, string>;
  paymentStatus: string;
  total: number;
  currency: string;
  placedAt: string;
  createdAt: string;
  salesChannelId: string;
  salesChannelName: string | null;
  deliveryMethodName: string | null;
  paymentMethodName: string | null;
  shipToName: string | null;
  billToName: string | null;
}

export interface OrderListResult {
  rows: OrderListRow[];
  total: number;
  /** Per lifecycle status, over every filter except the status filter. */
  counts: Record<string, number>;
  /**
   * Per payment status, over every filter except the payment-status filter
   * (feature 085). Two maps and not one: `paid` is both a shipped order status
   * code and a payment status, so a single map would merge two populations.
   */
  paymentStatusCounts: Record<string, number>;
}

/**
 * Container name: `orderListPort`. Owner: `orders`.
 *
 * `customers` serves both the self-service order history and the admin
 * customer-detail orders panel from this one list. It reaches it today as
 * `Pick<OrderListService, 'list'>` — a type operator in front of a
 * cross-module import of the class, which is the violation with punctuation on
 * (FR-011). This is the shape that replaces it.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `orders` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrderListPort {
  list(query: OrderListQuery, scope?: OrderListScope): Promise<OrderListResult>;
}

/** Who the buyer is, for a placement made on their behalf or by them. */
export interface OrderCustomerContext {
  customerAccountId: string;
  organizationId: string;
  /**
   * When the request is from an admin user impersonating this customer, carry
   * the admin's id so the order is stamped with it (FR-042 / R-12).
   */
  impersonatorAdminUserId?: string | null;
}

/**
 * What a placement answers with: the order row **plus** the payment
 * next-action computed during that placement.
 *
 * `nextAction` is not on {@link OrderRecord} and must not be: it is a virtual
 * column (`persist: false`, `order.entity.ts`) that exists only in the reply to
 * the call that created the order, so a *read* of an order can never carry a
 * meaningful one. It is on this record because the one thing a caller does with
 * a freshly placed order is route the buyer — to the gateway, to the transfer
 * details, or to the success page.
 *
 * Corrected in feature 075's `quick_order` cut: the port below published
 * `OrderRecord`, and `quick_order`'s one-click response renders `nextAction`.
 * Cutting onto the port as published would have dropped the redirect from the
 * one-click reply — a product change wearing a refactor, on the path
 * MR !582 / issue #64 had just brought under test.
 */
export interface PlacedOrderRecord extends OrderRecord {
  nextAction: NextAction | null;
}

/**
 * Container name: `orderPlacementPort`. Owner: `orders`.
 *
 * **Deprecated** (`specs/186-aggregate-ports/` US11): its one method is
 * superseded by {@link OrderCommandPort.place}, which runs the same
 * `order.place` Command and adds `source` and `extensions`; this port delegates
 * to it, its caller rules included (issue #2389), and the whole port may be
 * removed from 0.115.0.
 *
 * `quick_order`'s one-click buy is the only consumer: it seeds the cart and
 * then places. It already reaches the service through a lazy accessor that can
 * answer `null`, which is how it expresses "ordering is unavailable"; the port
 * expresses the same thing as a 503 at the seam, which is stronger — a `null`
 * accessor is indistinguishable from a wiring mistake.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `orders` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrderPlacementPort {
  /**
   * `options.language` (feature 155, D3/D4) — the language the caller's response
   * is answered in, which a minimum refusal names the product in. Absent, the
   * record's own fallback chain.
   *
   * `options.workingBasketId` (issue #169) — place from this **working**
   * basket of the customer's (`CartWritePort.addItems` with `workingBasket`)
   * instead of their active basket, which the placement then never touches. The
   * working basket ends `completed` against the order, or is removed when the
   * placement is refused.
   *
   * `options.languageTag` (issue #1308) — the buyer request's scope language:
   * the channel language its `Accept-Language` asks for
   * (`requestScopeLanguage`). The basket's lines are judged for availability,
   * and the order's lines named, at (the order's channel, `languageTag`
   * resolved against that channel's own languages) — the language the same
   * request's `CartWritePort.addItems` judged them in, so a line it admitted
   * is not refused here for being off in the channel's default language.
   * Absent: the lines are judged at the language `options.language` names on
   * the channel, else the channel's default, as before — the answer for a caller
   * with no storefront request — and the order is recorded and named in the
   * buyer's account language when the channel offers it, else the channel's
   * default (issue #3346). The
   * field is additive: an implementation outside this repository may ignore it
   * and keep that behaviour.
   *
   * @deprecated since 0.114.0; use {@link OrderCommandPort.place} instead.
   */
  placeOrder(
    ctx: OrderCustomerContext,
    req: PlaceOrderRequest,
    options?: { language?: string; languageTag?: string; workingBasketId?: string },
  ): Promise<PlacedOrderRecord>;
}

/** One basket line, as the quote-source confirmation reads it. */
export interface QuoteSourceBasketLine {
  productId: string;
  variantId: string | null;
  /** The line's stored unit price — compared with the quote's agreed price. */
  unitPrice: string;
}

/**
 * Container name: `orderQuoteSourcePort`. Owner: `orders`.
 *
 * Feature 155 (FR-036, FR-039; `contracts/cart-and-checkout-api.md` §12) —
 * whether a basket's quote-seeded lines keep their exemption from the
 * catalogue's order minimums, answered by the **checkout preview's** check: the
 * Quote Request belongs to `organizationId`, is `Approved`, its validity has not
 * ended, no Order already carries it, and `basketLines` still hold a line agreed
 * in it. Lock-free and advisory — placement confirms the source again under its
 * own lock, so nothing a caller grants on this answer is relied on by placement.
 *
 * Published for `carts`' submit-for-approval, which must judge a basket as
 * placement does rather than take the cart's quote mark at face value. The rule
 * stays in one place: `orders` already owns it and is the only module that can
 * answer "no Order carries it yet".
 *
 * Fail-closed: `false` whenever the source cannot be confirmed, including while
 * `quote_requests` is off. **Owner off:** resolving the port throws
 * `ModuleDisabledError` (503), as for every `orders` port.
 */
export interface OrderQuoteSourcePort {
  quoteSourceHonoursExemptions(input: {
    organizationId: string;
    quoteRequestId: string;
    basketLines: readonly QuoteSourceBasketLine[];
  }): Promise<boolean>;
  /**
   * `specs/219-quote-base-document/` (FR-056, research R-06) — takes, on the caller's transaction,
   * the lock placement takes before it relies on a quote, and answers whether an Order names the
   * quote. Held until that transaction ends: no Order can be placed from the quote, or at its
   * prices, meanwhile. Call it before locking any quote row.
   *
   * `tx` is the caller's entity manager, opaque here as in `RelatedPayerPolicyPort.assertUsable`.
   * A call outside a transaction throws, since the lock would be released at once.
   */
  lockForSupersession(input: { quoteRequestId: string; tx: unknown }): Promise<{ orderExists: boolean }>;
}

export interface OrderStatusActor {
  kind: 'admin' | 'customer' | 'system';
  adminUserId?: string;
  customerAccountId?: string;
  source?: 'payment' | 'shipment' | 'reorder' | 'checkout';
}

/** What a caller announcing a committed status change has to say. */
export interface OrderStatusChange {
  orderId: string;
  organizationId: string;
  salesChannelId: string;
  from: string;
  to: string;
  actor: OrderStatusActor;
  reason?: string | null;
  /**
   * Feature 062 — human-readable order number for webhook receivers
   * (contracts/order-webhooks.md §5). Optional: system-driven callers
   * (payments, shipments) may not have it in scope.
   */
  businessId?: string | null;
}

/**
 * Container name: `orderStatusAnnouncePort`. Owner: `orders`.
 *
 * `payments` and `shipments` move an order's status inside their own
 * transaction and then have to announce it, which they do today by importing
 * `orders`' event builder and handing it their own `EventBus`. The templated
 * event names (`order.status.from_x_to_y.after`, `order.status.to_y.after`)
 * are `orders`' vocabulary and must be built in one place — they are not known
 * at compile time, because the status set is admin-configurable.
 *
 * A no-op when `from === to`, as the builder already is.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `orders` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrderStatusAnnouncePort {
  announceStatusChanged(change: OrderStatusChange): void;
}

/** Why a requested transition did not happen. */
export type OrderTransitionRefusal =
  /** No order with that id. */
  | 'not_found'
  /** `to` is not a configured status code. */
  | 'unknown_status'
  /** The configured lifecycle has no edge, or the source status is terminal. */
  | 'not_permitted'
  /** A registered before-guard vetoed it. */
  | 'vetoed';

/**
 * What became of a requested transition.
 *
 * `already_there` is separated from the refusals because it is not one: the
 * order is where the caller wanted it, nothing moved, and nothing was
 * recorded. It is the normal outcome of a second declined payment attempt on
 * an order already held.
 */
export type OrderTransitionOutcome =
  | { applied: true; from: string; to: string }
  | { applied: false; reason: 'already_there'; from: string }
  | { applied: false; reason: OrderTransitionRefusal; from: string | null; detail: string };

/** The container name {@link OrderExternalReferencePort} is registered under. */
export const ORDER_EXTERNAL_REFERENCE_PORT = 'orderExternalReferencePort' as const;

/**
 * One external system's reference on an order, as
 * {@link OrderExternalReferencePort} answers it (issue #1030).
 */
export interface OrderExternalReference {
  orderId: string;
  /** The writer's stable key, e.g. its module id ({@link orderExternalReferenceSystemSchema}). */
  system: string;
  /** The external system's number for the order, once known. */
  reference: string | null;
  state: OrderExternalReferenceState;
  /** The external system's own words, plain text, at most 1000 characters. */
  message: string | null;
  /** When this system's entry last changed. A write that changed nothing does not move it. */
  updatedAt: Date;
}

/**
 * Container name: `orderExternalReferencePort`. Owner: `orders`
 * ({@link ORDER_EXTERNAL_REFERENCE_PORT}; issue #1030).
 *
 * The reads of what an integration that hands orders to another system — an
 * ERP, a WMS, a fulfilment connector — records **on the order**: that system's
 * number for it, where the hand-over stands, and the other system's words when
 * it refused. One entry per order and system. The operator reads them on the
 * admin order page, and the admin order list's search finds an order by its
 * reference. Buyer-facing reads never carry them.
 *
 * **The write is {@link OrderCommandPort.setExternalReference}**
 * (`order.external_reference.set`); the `set` this port carried was removed in
 * 0.114.0 (`specs/186-aggregate-ports/` US12).
 *
 * The reads answer an unknown order with `null` / `[]`.
 *
 * An entry outlives its writer: a system whose module is uninstalled leaves
 * its entries in place, as history. Every read is confined to the orders the
 * caller's tenant context can see.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Resolve it per use with `lazyPort`, and do not wrap the call
 * in a bare `catch`. Whether `orders` has an off state at all is its
 * manifest's `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface OrderExternalReferencePort {
  /** This system's entry for the order, or `null`. */
  get(orderId: string, system: string): Promise<OrderExternalReference | null>;
  /** Every system's entry for the order, ordered by system key. */
  listForOrder(orderId: string): Promise<OrderExternalReference[]>;
  /** The orders whose reference in `system` equals `reference` exactly (normally 0 or 1). */
  findOrderIds(system: string, reference: string): Promise<string[]>;
  /**
   * The order lines among `orderItemIds` whose order holds an entry from
   * `system` in state `synced` that last changed at or before `notAfter`, with
   * the product and variant each line is for (`specs/219-erp-stock-sync/`
   * FR-016). An ERP pushing its full stock reads it at `notAfter`; an order it
   * had accepted by then is already in its figure, so `inventory` releases that
   * line's stock allocation instead of deducting it a second time.
   *
   * Set-based: one answer for the whole list, in no particular order. An
   * unknown or malformed id, and a line whose order has no such entry, is left
   * out; a malformed system key answers `[]`.
   */
  listItemsSyncedBy(
    system: string,
    orderItemIds: readonly string[],
    notAfter: Date,
  ): Promise<OrderItemSyncedReference[]>;
}

/**
 * An order line whose order an external system reports as `synced` — what
 * {@link OrderExternalReferencePort.listItemsSyncedBy} answers per line.
 */
export interface OrderItemSyncedReference {
  orderItemId: string;
  orderId: string;
  productId: string;
  variantId: string | null;
}

/** What {@link OrderCommandPort.applyStatus} moves an order to. */
export interface OrderStatusTransitionInput {
  /** A configured status code (the lifecycle is a table, not an enum). */
  readonly to: string;
  /**
   * Why, in the caller's words. Carried on the `order.status.*` events, never
   * into the audit entry (`specs/conventions/audit-state.md`).
   */
  readonly reason?: string | null;
}

/**
 * What {@link OrderCommandPort.applyPaymentStatus} moves an order's money axis
 * to: the operator's targets (`adminOrderPaymentStatusTransitionSchema`), judged
 * against `PAYMENT_STATUS_TRANSITIONS`' operator edges.
 */
export interface OrderPaymentStatusTransitionInput {
  readonly to: 'paid' | 'refunded';
}

/** A comment {@link OrderCommandPort.addComment} adds, as the admin route's body. */
export interface OrderCommentInput {
  /** Plain text, 1–8000 characters. Never recorded in the audit entry. */
  readonly body: string;
  /** Whether the buyer sees it. */
  readonly isCustomerVisible: boolean;
  /** Whether the buyer is e-mailed about it — only a customer-visible comment ever notifies. */
  readonly notifyCustomer: boolean;
}

/**
 * The options of {@link OrderCommandPort.place}: the aggregate ports' own
 * (`source`, `extensions`; `expectedVersion` is ignored — a placement creates
 * the order) and the placement's, as `OrderPlacementPort.placeOrder` took them.
 */
export interface OrderPlaceOptions extends AggregateCommandOptions {
  /**
   * The language the caller's response is answered in, which a minimum
   * refusal names the product in (feature 155). Absent, the record's own
   * fallback chain.
   */
  readonly language?: string;
  /**
   * The buyer request's scope language (issue #1308): the basket's lines are
   * judged for availability, and the order's lines named, at the order's
   * channel with this tag resolved against that channel's languages. It is the
   * language the order records ({@link OrderRecord.language}). Absent — a caller
   * with no storefront request — the lines are judged at the language `language`
   * names on the channel, else the channel's default, and the order is recorded
   * and named in the buyer's account language when the channel offers it, else
   * the channel's default (issue #3346).
   */
  readonly languageTag?: string;
  /**
   * Place from this **working** basket of the customer's
   * (`CartWritePort.addItems` with `workingBasket`, issue #169) instead of
   * their active basket, which the placement then never touches. The working
   * basket ends `completed` against the order, or is removed when the
   * placement is refused.
   */
  readonly workingBasketId?: string;
}

/**
 * Container name: `orderCommandPort`. Owner: `orders` (`specs/186-aggregate-ports/`, D-293).
 *
 * The Order aggregate's write port: each method runs one audited Command, the
 * one the admin route for the same operation runs, with the ambient actor —
 * under `withSystemScope(reason)` the `system` actor, and the caller's
 * `options.source` code names the integration in the entry (D-293.6).
 * **No permission is checked** — the caller is the gate; never resolve it for
 * a customer-facing route (a buyer's own cancellation and comment are not this
 * port's). Call it after your own commit, never inside your transaction: each
 * call opens its own (issue #200).
 *
 * `options.expectedVersion` is ignored by every method: an order has no
 * `version` column. `options.extensions` reach the command hooks on the
 * method's action. The one hookable action is `order.place`
 * (`ORDER_HOOKABLE_ACTIONS`, issue #1887), which only
 * {@link OrderCommandPort.place} runs; on any other method, and on `place` for
 * a key no present hook module claims, a key is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
 *
 * Not offered (`specs/186-aggregate-ports/contracts/order-command-port.md`):
 * reorder (a basket — carts'
 * aggregate), clone to quote (`quoteRequestCommandPort`), bulk status (loop
 * {@link OrderCommandPort.applyStatus}), the status and transition
 * configuration, and the buyer's own cancellation.
 *
 * **Owner off:** `orders` declares `activation.nonDeactivatable`, so it never
 * enters an absent state; the port is registered with `providePort` like
 * every other name this module publishes, so the answer stays the manifest's.
 * Do not wrap a call in a bare `catch`.
 */
export interface OrderCommandPort {
  /**
   * `order.status_transition` — move an order to a configured status,
   * applying the lifecycle: graph validation, the before-guards, the audit
   * entry, what the status owes (the stock and credit release of a
   * cancellation) and the `order.status.*` announcements after the commit.
   *
   * **Refusals are outcomes, not exceptions** — `not_found`, `unknown_status`,
   * `not_permitted`, `vetoed` — and `already_there` records nothing, because
   * callers answer payment and shipment providers, which retry a non-2xx
   * forever. A refusal moves and audits nothing. `to` is any non-empty code
   * — a method's configured status may not match the admin route's pattern —
   * and one no status has is `unknown_status`, never a thrown 422.
   *
   * One refusal leaves a trace (issue #3976): with `options.source` `payment`
   * or `shipment`, an `unknown_status` or `not_permitted` that leaves the order
   * behind writes an internal system note on the order
   * ({@link orderCommentAutomaticStatusNoteSchema}) — once per order, source,
   * target and current status, and not for an order whose status is terminal
   * or that the configured lifecycle reaches from `to`. A note that cannot be
   * written is logged and the outcome answered all the same.
   */
  applyStatus(
    id: string,
    input: OrderStatusTransitionInput,
    options?: AggregateCommandOptions,
  ): Promise<OrderTransitionOutcome>;
  /**
   * `order.payment_status_transition` — the operator's change of the money
   * axis, as `POST /api/v1/admin/orders/:id/payment-status`. A move that is
   * not an operator edge is refused `409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`
   * with nothing written; an unknown order `404 ORDER_NOT_FOUND`; an order
   * already there answers the record unchanged and records nothing. The credit
   * release a payment owes commits with it and is attempted after the commit.
   *
   * Not the settlement's write: a payment provider's callback moves the money
   * axis on the settlement's own transaction through `orderPaymentStatusApplyPort`
   * (`@endora-commerce/mod-orders/ports`), which stays.
   */
  applyPaymentStatus(
    id: string,
    input: OrderPaymentStatusTransitionInput,
    options?: AggregateCommandOptions,
  ): Promise<OrderRecord>;
  /**
   * `order.custom_fields.update` — the caller's read-modify-write of the
   * order's custom-field values, made over the bag read under the order's row
   * lock (issue #399). The caller validates inside `merge`
   * (`CustomFieldValuePort.validateAndMerge`); a refusal it throws propagates
   * and writes nothing. `404 NOT_FOUND` for an unknown order.
   */
  setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options?: AggregateCommandOptions,
  ): Promise<OrderRecord>;
  /**
   * `order.comment.add` — an operator comment on an order, as
   * `POST /api/v1/admin/orders/:id/comments`. Refused `409 ORDER_COMMENTS_CLOSED`
   * on a terminal order, `404 ORDER_NOT_FOUND` on an unknown one, and
   * `422 VALIDATION_FAILED` for a body outside 1–8000 characters. A
   * customer-visible comment with `notifyCustomer` e-mails the buyer after the
   * commit, best effort. The entry records the comment's id and its two flags,
   * never its body. The comment has no author (the system actor wrote it)
   * unless the ambient actor is an administrator.
   */
  addComment(id: string, input: OrderCommentInput, options?: AggregateCommandOptions): Promise<OrderComment>;
  /**
   * `order.external_reference.set` — upsert one external system's entry on the
   * order: a write that changes
   * nothing records nothing and does not move `updatedAt`; an unknown order is
   * `404 ORDER_NOT_FOUND`, a value or system key outside the published schemas
   * `400 VALIDATION_FAILED`.
   */
  setExternalReference(
    id: string,
    system: string,
    value: OrderExternalReferenceWrite,
    options?: AggregateCommandOptions,
  ): Promise<OrderExternalReference>;
  /**
   * `order.place` — place an order for the customer `ctx` names from their
   * basket (`options.workingBasketId`, else their active basket of the order's
   * channel), as the buyer checkout `POST /api/v1/orders` does: one Command,
   * one transaction, with the same stock allocation, credit reservation,
   * promotion usage, payment row, `order.place` command hooks,
   * announcements and confirmation e-mail (`specs/186-aggregate-ports/` US11,
   * issue #1887). Supersedes `OrderPlacementPort.placeOrder`.
   *
   * The entry is written with the ambient actor — the `system` actor under
   * `withSystemScope(reason)` — and `options.source` beside it. The audit
   * action and the hook data's `origin` follow who is acting, never this entry
   * point or `source`: when `ctx.impersonatorAdminUserId` names an
   * administrator the order is stamped with them, and the entry is
   * `order.place_on_behalf` with origin `on_behalf`; else, under a `customer`
   * actor, `order.place` with origin `storefront`; else, under a
   * `system` actor, `order.place` with origin `integration`.
   *
   * **Who may call it** (issue #2389). The caller is decided from the ambient
   * actor as the first step, before the input is parsed:
   *
   * | Ambient actor | Acts as |
   * | --- | --- |
   * | customer | the buyer |
   * | administrator impersonating a customer | that customer |
   * | API key, worker, other system context | the system |
   * | administrator without an impersonation, `withSystemScopeActingFor` included | — `403 FORBIDDEN`, no `details`, no order |
   *
   * The port places whatever the basket holds and checks no line against an
   * administrator's product visibility category, so an administrator orders
   * through `POST /api/v1/admin/orders`, which does. The refusal is the port's
   * own authorisation: it holds whatever the state of `product_visibility_rules`,
   * and `ctx.impersonatorAdminUserId` does not lift it.
   *
   * **The payer** is `request.payerOrganizationId`, validated by
   * `related_payers` inside the placement exactly as at checkout, never
   * bypassed: a payer the buyer may not use is refused
   * `422 RELATED_PAYER_NOT_USABLE` (an address outside the payer's allowed
   * billing addresses `403 ADDRESS_NOT_OWNED`) with nothing written, and with
   * `related_payers` off a request naming a payer is refused
   * `503 MODULE_DISABLED`. The record answers the payer in `payer`.
   *
   * `request.salesChannelId` is the channel the caller has established; absent,
   * the system default. A request outside `placeOrderRequestSchema` (a payer
   * together with a billing override among it) is refused
   * `422 VALIDATION_FAILED`; every other refusal is the checkout's, with its
   * status and code, and writes nothing. Every refusal, a `422
   * VALIDATION_FAILED` and the `403` above included, removes the working basket
   * `options.workingBasketId` named. No permission is checked, and `ctx`
   * is taken as the caller states it: the caller vouches that the customer
   * account belongs to the Organization and may order for it.
   */
  place(ctx: OrderCustomerContext, request: PlaceOrderRequest, options?: OrderPlaceOptions): Promise<PlacedOrderRecord>;
  /**
   * Issue #3892 — what {@link place} would charge for an order from `basket`, gross, computed by the
   * code that places it. `basket` need not be stored (`CartWritePort.previewItem`), and its lines are
   * priced again. Nothing is written or reserved. Refused as the checkout's own preview is; stock,
   * the credit limit and the minimum order value are judged by the placement alone. Who may call it
   * is as for {@link place}.
   */
  previewTotal(
    ctx: OrderCustomerContext,
    basket: CartWithItems,
    request: OrderTotalPreviewRequest,
    options?: Pick<OrderPlaceOptions, 'language' | 'languageTag'>,
  ): Promise<OrderTotalPreview>;
}

/** The methods and the billing address {@link OrderCommandPort.previewTotal} is computed for. */
export interface OrderTotalPreviewRequest {
  readonly deliveryMethodId: string;
  readonly paymentMethodId: string;
  /** Decides the tax country. */
  readonly billingAddressId: string;
  readonly salesChannelId: string;
}

/** `subtotalGross − discountTotal + deliveryTotal + paymentSurcharge = total`, all gross. */
export interface OrderTotalPreview {
  readonly subtotalGross: number;
  readonly discountTotal: number;
  readonly deliveryTotal: number;
  readonly paymentSurcharge: number;
  readonly total: number;
  readonly currency: string;
}

/**
 * The answer to a buyer-side claim on an order's GA4 `purchase` conversion
 * (issue #277).
 *
 * `counted: true` means this caller is the one that may report the conversion;
 * every later caller, on any device, gets `false`. The storefront asks before
 * it fires, so the tag runs once per order and never again — which is what
 * stops a buyer who reopens their order from being counted twice, and what
 * lets the two surfaces that may count an order (`/checkout/success` and
 * `/orders/:id`) share one answer instead of guessing about each other.
 */
export const purchaseConversionClaimResponseSchema = z.object({
  counted: z.boolean(),
});

export type PurchaseConversionClaimResponse = z.infer<
  typeof purchaseConversionClaimResponseSchema
>;

// --- Orders a related payer pays for (`specs/182-related-payers/`, ports.md §3) ---

/**
 * `GET /api/v1/account/paid-orders` — the orders whose payer is the reader's
 * Organization (FR-070). Cursor pagination, as every list.
 */
export const paidOrderListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(200).default(20),
  cursor: z.string().optional(),
});
export type PaidOrderListQuery = z.infer<typeof paidOrderListQuerySchema>;

/** One row of the payer's list: what identifies the order, who bought, what it costs. */
export const paidOrderSummarySchema = z.object({
  id: uuidSchema,
  businessId: z.string(),
  placedAt: isoDateTimeSchema,
  status: orderStatusCodeSchema,
  /** The status label in the request's language. */
  statusLabel: z.string(),
  paymentStatus: paymentStatusSchema,
  buyerOrganizationId: uuidSchema,
  buyerName: z.string(),
  total: z.number().finite().nonnegative(),
  currency: z.string().length(3),
});
export type PaidOrderSummary = z.infer<typeof paidOrderSummarySchema>;

export const paidOrderListPageSchema = z.object({
  items: z.array(paidOrderSummarySchema),
  cursor: z.string().nullable(),
  hasMore: z.boolean(),
});
export type PaidOrderListPage = z.infer<typeof paidOrderListPageSchema>;

/**
 * The payer's read-only projection of an order (FR-071). It carries what the payer
 * pays and is invoiced for, and deliberately **not** the delivery address, the
 * customer note, the comment thread or the custom-field values: those are the
 * buyer's. A parse drops them if a serialiser hands them over.
 */
export const paidOrderDetailSchema = paidOrderSummarySchema.extend({
  items: z.array(orderItemSchema),
  subtotal: z.number().finite().nonnegative(),
  /** The order's whole VAT, that of the delivery and the payment surcharge included (issue #904). */
  taxTotal: z.number().finite().nonnegative(),
  discountTotal: z.number().finite().nonnegative(),
  deliveryTotal: z.number().finite().nonnegative(),
  /**
   * The payment method's surcharge, gross, part of `total` (issue #3253). Its VAT
   * is in `taxTotal`, so add up the net rows or the gross rows (issue #904), never
   * a mix. 0 when the reply does not carry it.
   */
  paymentSurcharge: z.number().finite().nonnegative().default(0),
  ...orderAmountRowFields,
  /** Issue #3765 — as on the buyer's own order: what returns lowered the amount to pay to. */
  amountDue: orderAmountDueSchema.pick({ lowered: true, due: true }).optional(),
  /** The order's billing snapshot — the payer's address, company name and tax ID. */
  billingAddress: addressSnapshotSchema,
  payer: orderPayerSchema,
  deliveryMethodName: z.string(),
  /** The order's invoice documents, downloadable through the paid-order route. */
  /** `kind` names a correction as one (issue #3284). Optional on the wire, so an older producer still parses. */
  invoices: z.array(z.object({ id: uuidSchema, number: z.string(), kind: invoiceKindSchema.optional() })),
});
export type PaidOrderDetail = z.infer<typeof paidOrderDetailSchema>;

/**
 * Who opens an order's product links, and where: the request's sales channel,
 * its language resolved against that channel, and the reader's audience.
 */
export interface OrderLineReader {
  channelId: string;
  languageCode: string;
  audience: ProductAudience;
}

/**
 * Container name: `orderAmountDueReadPort`. Owner: `orders`. Consumers: `payments`, `returns`, `invoices`.
 *
 * Issue #3757 — what is left to pay for an order whose settled returns paid nothing out. `null` when
 * none did, when `returns` is off, or when there is no such order.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError`.
 */
export interface OrderAmountDueReadPort {
  findByOrderId(orderId: string): Promise<OrderAmountDue | null>;
  /** Issue #3807 — what is said of an order that more than one payment paid; `null` for any other. */
  findSecondPayment(orderId: string): Promise<OrderSecondPayment | null>;
}

/**
 * Container name: `paidOrderReadPort`. Owner: `orders`. Consumers: `related_payers`, and
 * `credit_limits` for `numbersByIds` (issue #3383).
 * Implemented under `withSystemScope('orders: orders billed to a related payer', …)` with the predicate `payer_organization_id = payerOrganizationId`. The
 * caller has already checked the reader's `related_payers.view_paid_orders`; the
 * port does not know about that permission.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` and the call
 * answers 503 `MODULE_DISABLED`. Whether `orders` has an off state at all is its
 * manifest's `activation` to say.
 */
export interface PaidOrderReadPort {
  list(payerOrganizationId: string, query: PaidOrderListQuery): Promise<PaidOrderListPage>;
  /**
   * `null` when the order does not name this payer — the caller answers 404.
   * With `reader` the lines carry `productSlug`, for a page that links them.
   */
  find(payerOrganizationId: string, orderId: string, reader?: OrderLineReader): Promise<PaidOrderDetail | null>;
  /**
   * Issue #3383 — the number and the buyer of each of `orderIds` that names this payer, for the
   * payer's credit-limit table; an id naming another payer, or none, is absent. One batched read;
   * none for no ids.
   */
  numbersByIds(
    payerOrganizationId: string,
    orderIds: readonly string[],
  ): Promise<ReadonlyArray<{ id: string; businessId: string; buyerName: string }>>;
}
