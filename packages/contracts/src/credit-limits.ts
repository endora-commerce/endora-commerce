import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { twoDecimalAmount } from './money-input.js';

/**
 * Credit Limit module contracts (US6) — see
 * specs/001-b2b-platform-foundation/contracts/credit_limits.contract.md.
 */

export const creditLimitReservationStatusSchema = z.enum(['active', 'released']);
export type CreditLimitReservationStatus = z.infer<typeof creditLimitReservationStatusSchema>;

export const creditLimitReservationReleaseReasonSchema = z.enum([
  'invoice_paid',
  'order_cancelled',
  'admin_revocation',
  /** Settled returns left nothing owed for the order (issue #3377). */
  'returned',
]);
export type CreditLimitReservationReleaseReason = z.infer<
  typeof creditLimitReservationReleaseReasonSchema
>;

export const creditLimitViewSchema = z.object({
  organizationId: uuidSchema,
  /**
   * The organization's name, for the admin roster and detail; `null` when the
   * organization cannot be read, and always `null` on the customer's own
   * `GET /api/v1/me/credit-limit`. Answered since the admin roster shipped and
   * declared here only by issue #599; optional for a client that predates it.
   */
  organizationName: z.string().nullable().optional(),
  grantedAmount: z.number().finite().nonnegative(),
  availableAmount: z.number().finite(),
  currency: z.string().length(3),
  /**
   * How many reservations the limit holds — **every** one of them, whoever
   * placed the order (issue #748). The limit is shared, so `availableAmount`
   * and this count are the Organization's figures; `activeReservations` is the
   * list the caller may read, which for the customer's `GET
   * /api/v1/me/credit-limit` is narrower when their organization role lacks
   * `orders.view_organization`. Never derive the count from the list's length.
   */
  activeReservationCount: z.number().int().nonnegative(),
  /**
   * The active reservations the caller may read. The admin views list every
   * one; the customer view lists the reservations of the orders the buyer may
   * read under `orders`' read scope (`specs/170-organization-roles/` FR-049).
   */
  activeReservations: z.array(
    z.object({
      orderId: uuidSchema,
      /**
       * The order's customer-facing number (`businessId`, the one the buyer's
       * order list shows), so neither the storefront (issue #661) nor the admin
       * credit-limit screen (issue #1178) shows the database id. Answered by
       * the customer's `GET /api/v1/me/credit-limit` and by the admin list,
       * detail and adjustment replies; omitted from a fresh grant's reply,
       * which holds no reservation. `null` when `orders` returned no such
       * order; optional for a server that predates it.
       */
      orderBusinessId: z.string().nullable().optional(),
      /**
       * Issue #3383 — the buyer Organization's name when a related buyer placed the order on
       * this Organization's limit (the order is the buyer's, and opens under *Orders we pay
       * for*); `null` for an order this Organization placed. Answered by the customer's
       * `GET /api/v1/me/credit-limit`; optional for a server that predates it.
       */
      placedByOrganizationName: z.string().nullable().optional(),
      amount: z.number().finite(),
      createdAt: isoDateTimeSchema,
    }),
  ),
  grantedAt: isoDateTimeSchema,
});
export type CreditLimitView = z.infer<typeof creditLimitViewSchema>;

/**
 * `GET /api/v1/admin/credit-limits?page=&pageSize=` — the paging the admin list
 * asks for (issue #1664). A caller that names no `pageSize` keeps the whole
 * list on one page, as the endpoint answered before.
 */
export const adminCreditLimitListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).optional(),
});
export type AdminCreditLimitListQuery = z.infer<typeof adminCreditLimitListQuerySchema>;

/**
 * `GET /api/v1/admin/credit-limits` — one page of granted credit limits, newest
 * grant first with the limit's id as the tie-break (issue #599). `meta` is the
 * offset page and the total across every page (issue #1664), in the shape the
 * Organizations list answers with; without a `pageSize` the page is the whole
 * list and `meta.pageSize` its length (at least 1).
 */
export const creditLimitListResponseSchema = z.object({
  data: z.array(creditLimitViewSchema),
  meta: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
});
export type CreditLimitListResponse = z.infer<typeof creditLimitListResponseSchema>;

export const grantCreditLimitRequestSchema = z.object({
  grantedAmount: twoDecimalAmount(z.number().finite().positive()),
  currency: z.string().length(3),
  reason: z.string().max(2000).optional(),
});
export type GrantCreditLimitRequest = z.infer<typeof grantCreditLimitRequestSchema>;

export const adjustCreditLimitRequestSchema = z.object({
  grantedAmount: twoDecimalAmount(z.number().finite().nonnegative()),
  reason: z.string().max(2000).optional(),
  allowOverAllocation: z.boolean().optional(),
});
export type AdjustCreditLimitRequest = z.infer<typeof adjustCreditLimitRequestSchema>;

/**
 * Container name: `creditLimitReadPort`. Owner: `credit_limits`.
 *
 * One question, asked by one consumer: `organizations` walks an ancestor chain
 * to decide whose credit limit applies to a descendant, and the only fact it
 * needs from this module is which links in that chain hold a row at all.
 *
 * It used to read the table itself — `select "organization_id" from
 * "credit_limits" where "organization_id" in (…)`, a statement naming no import
 * specifier, so the boundary it crossed compiled and was gated by nothing
 * (feature 077, D-87). The signature is ids in, ids out, which is what puts it
 * here rather than on the package's `./ports` subpath: nothing about it needs a
 * MikroORM `EntityManager`, and D-171's test for that subpath is whether the
 * signature stops the interface living in this package.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`. That is the
 * right answer and not a degradation to soften: an empty set here reads as
 * "nobody in this chain has a limit", which is a plausible answer, and on a
 * credit-check path the wrong one — it is the difference between refusing and
 * quoting unlimited credit. Whether `credit_limits` has an off state at all is
 * its manifest's `activation` to say, not this line's.
 */
export interface CreditLimitReadPort {
  /**
   * Which of `organizationIds` hold a credit-limit row, in no particular
   * order. The caller supplies the chain and decides which hit is nearest.
   *
   * The read crosses organisation scope deliberately: the holder is by
   * definition an ancestor outside the caller's tenant filter, so an
   * implementation that let `@OrgScoped` narrow it would answer the empty set
   * and inheritance would stop working with nothing to show for it.
   *
   * Plain ids, never the module's rows — a `CreditLimit` handed across this
   * seam would be a managed entity the consumer could mutate and flush outside
   * the transaction that loaded it.
   */
  organizationsWithLimit(organizationIds: readonly string[]): Promise<string[]>;
  /**
   * The reservations still **active** for the given orders — credit an order
   * drew and has not given back (`specs/142-order-transition-atomicity/`, D9).
   *
   * Asked by `orders`' repair command, which may not read this module's tables:
   * it knows which orders are cancelled or paid and has to learn which of them
   * still hold credit before it proposes to release anything. An order with no
   * active reservation is absent from the answer; an empty input answers the
   * empty list without a query.
   *
   * `amount` is the decimal string the reservation stores, never a float.
   * Read across organisations, for the reason `organizationsWithLimit` is.
   */
  activeReservationsForOrders(
    orderIds: readonly string[],
  ): Promise<Array<{ orderId: string; amount: string; currency: string }>>;
}

/**
 * Container name: `creditAvailabilityReadPort`. Owner: `credit_limits`.
 *
 * An Organization's available credit — its grant (resolved under the inheritance rule) less
 * its active reservations — computed exactly as `GET /api/v1/me/credit-limit` computes it for
 * the Organization itself. Published for `related_payers` (`specs/182-related-payers/`
 * RP-16 c), whose checkout offers the credit-limit method for a payer by the rule the buyer's
 * own credit follows. The caller establishes the scope: a read for an Organization other than
 * the ambient one runs under `withSystemScope`.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503 `MODULE_DISABLED`).
 */
export interface CreditAvailabilityReadPort {
  /** `null` when the Organization (and its chain) holds no grant. */
  availableFor(organizationId: string): Promise<{ availableAmount: number; currency: string } | null>;
}

/**
 * Container name: `creditLimitService`. Owner: `credit_limits`.
 *
 * The narrow grant/adjust seam over `credit_limits`' own registration, for a
 * module that imports contractor credit limits from an external system: grant
 * on first sight, adjust thereafter. `orders` resolves the same registration
 * under its own `CreditLimitPort` (D-94.5).
 *
 * It was filed in the Comarch XL vendor contract module, which was its first
 * consumer, until that module left `@endora-commerce/contracts` (feature 134,
 * E5). The name is `credit_limits`' to publish, not a vendor's, so it stays
 * here with the owner's other contract types.
 */
export interface ContractorCreditLimitPort {
  getForOrganization(organizationId: string): Promise<{ grantedAmount: string } | null>;
  grant(input: {
    organizationId: string;
    grantedAmount: number;
    currency: string;
  }): Promise<unknown>;
  adjust(input: {
    organizationId: string;
    grantedAmount: number;
    allowOverAllocation?: boolean;
  }): Promise<{ ok: boolean }>;
}

// ---------------------------------------------------------------------------
// Events offered to outbound webhooks
// ---------------------------------------------------------------------------
//
// The webhook delivery bridge serialises an event whole, so for this one **the
// event payload is the webhook payload** — a public, versioned contract. It has
// a strict schema and `credit_limits` pushes exactly this name into
// `webhookEventRegistry`. Adding a field is a reviewed change here; removing or
// renaming one is a new `.v2` event offered beside the old.
//
// A credit limit belongs to one Organization, and `organizationId` is what the
// bridge filters on: a subscription bound to an Organization receives only that
// Organization's events.

/** The fixed name of the credit-limit event offered to outbound webhooks. */
export const CREDIT_LIMIT_WEBHOOK_EVENTS = {
  ADJUSTED: 'credit_limit.adjusted.v1',
} as const;

/**
 * Payload of `credit_limit.adjusted.v1` — an Organization's granted limit
 * changed: an administrator adjusted it, or a settled return was credited to
 * it. The first grant is `credit_limit.granted.v1`, which is not offered.
 */
export const CreditLimitAdjustedEventV1Schema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    /** The Organization that holds the limit — the one it was granted to, not one that inherits it. */
    organizationId: uuidSchema,
    /**
     * The granted limit **after** the change, in the limit's own currency. It
     * is the new total, not the difference, and the currency is not carried.
     */
    amount: z.number().finite().nonnegative(),
  })
  .strict();
export type CreditLimitAdjustedEventV1 = z.infer<typeof CreditLimitAdjustedEventV1Schema>;

/** The event types `credit_limits` offers to outbound webhooks. */
export const CREDIT_LIMIT_WEBHOOK_EVENT_TYPES = [CREDIT_LIMIT_WEBHOOK_EVENTS.ADJUSTED] as const;

/** The strict schema of the offered event's payload, by event type. */
export const CREDIT_LIMIT_WEBHOOK_EVENT_SCHEMAS = {
  [CREDIT_LIMIT_WEBHOOK_EVENTS.ADJUSTED]: CreditLimitAdjustedEventV1Schema,
} as const;
