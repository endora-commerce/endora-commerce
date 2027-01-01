import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type { NextAction, OrderChargeLine, OrderVatMethod } from '@endora-commerce/contracts';
import { ORDER_STATUS_COMPLETED } from '../domain/order-status-graph.js';

/** `specs/182-related-payers/` — the payer frozen at placement (data-model §3). */
export interface OrderPayerSnapshot {
  organizationId: string;
  name: string;
  taxId: string;
  vatStatus: string;
  billingAddress: {
    recipientName: string;
    street: string;
    city: string;
    postalCode: string;
    country: string;
    phone: string | null;
  };
}

/**
 * Whose text an order's `customerNote` is (issue #3938). `unknown` is the upgrade's alone: an older order that
 * may have come through the external API, with no record left to tell. Its note stays where it is.
 */
export type OrderCustomerNoteSource = 'customer' | 'partner' | 'unknown';

/**
 * Order — data-model.md § Domain 4.
 *
 * Addresses, delivery method, and payment method are captured as embedded
 * snapshots (JSONB) so later edits to the source rows don't rewrite history.
 *
 * FK targets held as plain uuid columns:
 *   organizationId, placedByCustomerAccountId, placedOnBehalfByAdminUserId,
 *   salesChannelId, deliveryAddressId, billingAddressId,
 *   deliveryMethodId, paymentMethodId, sourceQuoteRequestId.
 */
@OrgScoped()
@Entity({ tableName: 'orders' })
export class Order {
  [OptionalProps]?:
    | 'customFieldValues'
    | 'id'
    | 'businessId'
    | 'createdAt'
    | 'updatedAt'
    | 'completedAt'
    | 'sentAt'
    | 'language'
    | 'placedByPersonalAccount'
    | 'placedWithTaxId'
    | 'status'
    | 'paymentStatus'
    | 'placedOnBehalfByAdminUserId'
    | 'sourceQuoteRequestId'
    | 'customerNote'
    | 'customerNoteSource'
    | 'promotionCode'
    | 'discountTotal'
    | 'deliveryPointSnapshot'
    | 'purchaseConversionOwed'
    | 'purchaseConversionReportedAt'
    | 'shippingAdapterData'
    | 'payerOrganizationId'
    | 'payerLinkId'
    | 'payerTerms'
    | 'payerSnapshot';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /**
   * Feature 036 — customer-facing business Order ID, distinct from `id`.
   * Real orders are stamped by `OrderService.placeOrder` via the
   * business-ID sequence + prefix/suffix settings. The placeholder default
   * (mirroring `id`) keeps direct `em.create(Order, …)` fixtures unique
   * without forcing every caller to pass it.
   */
  @Property({ type: 'string', length: 128 })
  @Unique()
  businessId: string = `ORD-${randomUUID()}`;

  /**
   * Virtual (not persisted): the payment next-action computed at placement
   * (transfer details / gateway redirect / none). Set by `placeOrder` and
   * surfaced in the place-order response so the Success Page can route the
   * buyer. Order reads load it as `undefined` → serialized as `null`.
   */
  @Property({ type: 'json', persist: false })
  nextAction?: NextAction | null;

  @Property({ type: 'uuid' })
  @Index()
  organizationId!: string;

  @Property({ type: 'uuid' })
  @Index()
  placedByCustomerAccountId!: string;

  @Property({ type: 'uuid', nullable: true })
  placedOnBehalfByAdminUserId?: string | null;

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  /**
   * Issue #3346 — the channel language the order was placed in; its products' and
   * methods' names are stored in it, and every message about the order is written in
   * it. `null` on an order placed before the column (`orderEmailLanguage` answers then).
   */
  @Property({ type: 'string', length: 35, nullable: true })
  language?: string | null;

  /**
   * Issue #905 — whether the Organization was a personal one when the order was placed, and whether
   * the billing data held a tax ID. Whether the buyer was a consumer is decided by that moment.
   * `null` on an order placed before the columns.
   */
  @Property({ type: 'boolean', nullable: true })
  placedByPersonalAccount?: boolean | null;

  @Property({ type: 'boolean', nullable: true })
  placedWithTaxId?: boolean | null;

  /**
   * Configurable lifecycle status code (feature 038). Was a fixed enum union;
   * the authoritative status is now a code validated in-service against the
   * admin-configurable `order_statuses` set. Defaults to the initial status
   * `new`.
   */
  @Property({ type: 'string', length: 64 })
  @Index()
  status: string = 'new';

  /**
   * The money axis, widened with `failed` by feature 085 (FR-001). A declined
   * gateway payment used to be recorded on the lifecycle axis alone — the
   * method's `status_on_failure` — which said nothing about the money and, with
   * the seeded default of the day, made the order terminal. The column is a
   * plain `varchar(32)` with no check constraint and the wire schema has
   * allowed the value since feature 034, so this widening needs no DDL.
   */
  @Property({ type: 'string', length: 32 })
  @Index()
  paymentStatus: 'awaiting_payment' | 'paid' | 'failed' | 'deferred' | 'refunded' =
    'awaiting_payment';

  @Property({ type: 'json' })
  deliveryAddress!: {
    recipientName: string;
    street: string;
    city: string;
    postalCode: string;
    country: string;
    phone?: string | null;
  };

  @Property({ type: 'json' })
  billingAddress!: {
    recipientName: string;
    street: string;
    city: string;
    postalCode: string;
    country: string;
    phone?: string | null;
    /**
     * Billing company name + tax-id (NIP) captured at placement. Default from
     * the Organization; overridable at checkout (feature: billing org override).
     *
     * A string or absent, never `null`: placement — the one writer — always
     * resolves both to the Organization's own value, and an order placed before
     * the two keys existed carries neither. That is what the published
     * `addressSnapshotSchema` says, and the serialiser is typed against it.
     */
    companyName?: string;
    taxId?: string;
  };

  /**
   * Optional pickup-point choice captured at checkout. Provider-agnostic on
   * purpose: future carrier adapters can reuse one snapshot shape.
   */
  @Property({ type: 'json', nullable: true })
  deliveryPointSnapshot?: {
    provider: string;
    pointId: string;
    label?: string | null;
    address?: string | null;
  } | null;

  @Property({ type: 'uuid' })
  deliveryMethodId!: string;

  @Property({ type: 'json' })
  deliveryMethodSnapshot!: {
    code: string;
    name: string;
    cost: number;
  };

  @Property({ type: 'uuid' })
  paymentMethodId!: string;

  @Property({ type: 'json' })
  paymentMethodSnapshot!: {
    code: string;
    name: string;
    /** Issue #2556 — its name in every language of the order's channel; absent on older orders. */
    names?: Record<string, string>;
    kind: 'bank_transfer' | 'pickup' | 'credit_limit' | 'gateway';
    /** Feature 034 — adapter registry key the order was placed with. */
    adapter?: string;
    /** Feature 034 — flat payment surcharge captured at placement. */
    additionalPrice?: number;
  };

  @Property({ type: 'uuid', nullable: true })
  sourceQuoteRequestId?: string | null;

  /**
   * `specs/182-related-payers/` (research R-2) — the Organization that pays for and is
   * invoiced for this order, when it is not the buyer. `organizationId` stays the buyer's.
   */
  @Property({ type: 'uuid', nullable: true })
  payerOrganizationId?: string | null;

  /** The payer link that vouched for the payer at placement (provenance). */
  @Property({ type: 'uuid', nullable: true })
  payerLinkId?: string | null;

  /** Whose commercial terms priced the order (FR-117). */
  @Property({ type: 'string', length: 8, nullable: true })
  payerTerms?: 'buyer' | 'payer' | null;

  /** The payer as it was at placement (FR-067). A value — never in audit state. */
  @Property({ type: 'json', nullable: true })
  payerSnapshot?: OrderPayerSnapshot | null;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  subtotal!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  taxTotal!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  discountTotal: string = '0';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  deliveryTotal!: string;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  total!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'string', length: 64, nullable: true })
  promotionCode?: string | null;

  /**
   * What the customer typed for the shop, or the reference a partner sent through the external API:
   * `customerNoteSource` says which. `null` once a customer's note was put away ({@link OrderKeptCustomerNote}).
   */
  @Property({ type: 'text', nullable: true })
  customerNote?: string | null;

  /**
   * Issue #3938 — whose text `customerNote` is. Only a customer's is put away when their account is
   * anonymized. Without a note it says nothing.
   */
  @Property({ type: 'string', length: 16, default: 'customer' })
  customerNoteSource: OrderCustomerNoteSource = 'customer';

  /**
   * Feature 068 — optional adapter-specific shipping envelope from place-order
   * (e.g. InPost locker `{ targetPoint }`). Null when unused.
   */
  @Property({ type: 'json', nullable: true })
  shippingAdapterData?: Record<string, unknown> | null;

  @Property({ type: 'datetime' })
  @Index()
  placedAt: Date = new Date();

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();

  /**
   * The moment the order entered `completed` (issue #905): stamped once, by
   * `OrderTransitionService` beside the status write, or here for an order
   * created directly in that status, and never rewritten. It is the anchor
   * `OrderReturnContextPort` reports as `completingStatusEnteredAt`, so a
   * consumer's withdrawal period does not move when the order is edited later,
   * which counting from `updatedAt` did. `null` = never completed: the period
   * has not started. Rows completed before the column existed were backfilled
   * from `updated_at`, the anchor of their day.
   */
  @Property({
    type: 'datetime',
    nullable: true,
    onCreate: (order: Order) => (order.status === ORDER_STATUS_COMPLETED ? new Date() : null),
  })
  completedAt?: Date | null;

  /**
   * Issue #3841 — the order's first entry into a sent status (`orders.stock.sent_status`, and
   * `completed`) from a status that is not sent: the entry that owes taking its pieces off the
   * stock. Stamped once by `order.status_transition` and never rewritten, so an order sent and then
   * moved back still counts as sent. `null` = never entered a sent status here: an order sent
   * before the column existed keeps `null` while it moves between sent statuses, which is how the
   * settling of #3898 finds it.
   */
  @Property({ type: 'datetime', nullable: true })
  sentAt?: Date | null;

  /**
   * Whether this order still owes a GA4 `purchase` conversion (issue #277).
   *
   * Inverted on purpose, and the default is the load-bearing half: `false`
   * means *owes nothing*, which is what every row predating the column should
   * say — those were all counted by the Success Page that counted
   * unconditionally. `placeOrder` sets it to `true`, so an order this platform
   * places from now on owes one until a storefront page reports it.
   *
   * Never read as a business fact: it decides whether a tag fires and nothing
   * else. No lifecycle rule, invoice or fulfilment step may consult it.
   */
  @Property({ type: 'boolean', default: false })
  purchaseConversionOwed: boolean = false;

  /**
   * Issue #417 — the VAT method the order was placed under: `per_rate` (VAT per
   * rate on the sum of the nets, `vatByRate`) for an order placed from 0.108.0;
   * `null` for one placed before, whose stored totals are the rule of their day.
   * Read wherever what the order charged matters (returns), never recomputed.
   * `per_rate_charges` (issue #904) is `per_rate` with delivery and the payment
   * surcharge taxed at the goods' rates as {@link chargeLines};
   * `per_rate_discount` (issue #926) is that one with the discount taken off the
   * goods' nets, line by line: every order placed since.
   */
  @Property({ type: 'string', length: 24, nullable: true })
  vatMethod?: OrderVatMethod | null = null;

  /**
   * Issue #904 — delivery and the payment surcharge split over the goods' VAT
   * rates, as `chargesByRate` answered it at placement: `[{ kind, rate, gross,
   * net }]`, two-place decimal strings. Read by every document the order
   * produces, never recomputed. `null` on an order whose charges carry no VAT,
   * one placed before `per_rate_charges`.
   */
  @Property({ type: 'json', nullable: true })
  chargeLines?: OrderChargeLine[] | null = null;

  /**
   * When the conversion was reported, if it ever was.
   *
   * This is what keeps the two falses apart: `owed = false` with no timestamp
   * is an order that never owed a conversion, and `owed = false` with one is
   * an order whose conversion was reported at that moment. Without it the flag
   * could say "do not report" and could not say why, which is exactly the
   * question someone reconciling GA4 against the orders table asks.
   */
  @Property({ type: 'datetime', nullable: true })
  purchaseConversionReportedAt?: Date | null;

  // Feature 055 — Custom Fields Layer value bag (inherits host tenant scope).
  @Property({ type: 'json' })
  customFieldValues: Record<string, unknown> = {};
}
