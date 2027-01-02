import { purchaseConversionClaimResponseSchema, type CheckoutExtensions, type OrderAddressSnapshot, type OrderPayer } from '@endora-commerce/contracts';
import { apiGetAuthed, apiMutate } from './mutations';
import type { RequestContext } from './client';
import type { CheckoutBelowMinimumLine } from '../cartMinimum';

/*
 * Which calls in this file carry the sales channel, and why the others do not.
 *
 * The backend resolves a channel for every request and, where a call *creates*
 * something or *asks a channel-dependent question*, the answer depends on it.
 * These requests are made server-side to the backend's own host, so the
 * `X-Sales-Channel` header — forwarded from the request context — is the only
 * thing that can say which storefront the buyer is on. Three calls here take
 * the context, as a required argument:
 *
 *   - `placeOrder`, `previewOrderTotal` — the order is recorded on the resolved
 *     channel;
 *   - `cloneOrderToQuote` — the quote request records the channel it was raised
 *     on, and its lines are checked against that channel's assortment.
 *
 * The rest — listing and reading the buyer's own orders, their comments,
 * cancelling one, reordering one, claiming a purchase conversion — address an
 * order that already exists and already carries its channel. The backend
 * answers them from the order, scoped to the buyer, and the channel of the
 * request asking does not change the answer; they send none. That includes
 * `reorderOrder`: whether an order may be reordered is read for the **order's**
 * channel, and the basket it rebuilds is deliberately not filtered by the
 * request's.
 */

/**
 * Order API bindings (T157, T158, T159). All endpoints require an
 * authenticated `b2b_session`. Anonymous order placement is not
 * supported: the buyer must be identified before checkout.
 */

/**
 * Payment next-action returned by the place-order response (feature 034/036).
 * Drives Success-Page routing: nothing, bank-transfer details, or a redirect.
 */
export type NextAction =
  | { kind: 'none' }
  | {
      kind: 'awaiting_transfer';
      accountDetails: {
        accountNumber: string;
        accountHolder: string;
        bankName: string;
        amount: number;
        currency: string;
        reference: string;
      };
    }
  | { kind: 'redirect_to_gateway'; url: string; expiresAt: string };

/**
 * Resolve an order's status label for the active locale (feature 039):
 * the page's language → its base language (`pl` for `pl-PL`, the way the seeded names are stored) →
 * statusDefaultName → raw status code. An empty name counts as none.
 */
export function resolveOrderStatusLabel(
  order: { status: string; statusName?: Record<string, string>; statusDefaultName?: string },
  locale: string,
): string {
  const names = order.statusName ?? {};
  return names[locale] || names[locale.split('-')[0] ?? ''] || order.statusDefaultName || order.status;
}

export interface OrderItem {
  id: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  lineTotal: number;
  productSnapshot: { sku: string; name: string; primaryAssetUrl: string | null };
  variantSnapshot: { sku: string; label: string } | null;
  /** Issue #3558 — the variant as it is now, on a line that recorded none; `null` when it was deleted. */
  variantCurrent?: { sku: string; label: string } | null | undefined;
  /** Feature 159 — the line's group (`itemGroups[].id`), `null` = ungrouped. */
  groupId?: string | null;
  /** Feature 159 — 0-based order within the line's section. */
  position?: number;
  /**
   * The product's URL key now; `null` when its page cannot be opened here.
   * Absent on the lists and on an older backend, which is read as `null`.
   */
  productSlug?: string | null | undefined;
}

/** Feature 159 — a named group of an order's lines, read-only after placement. */
export interface OrderItemGroup {
  id: string;
  name: string;
  position: number;
}

export interface OrderSummary {
  id: string;
  /** Feature 036 — customer-facing business Order ID (shown instead of `id`). */
  businessId: string;
  organizationId: string;
  status: string;
  /** Feature 039 — localized status labels; resolve via resolveOrderStatusLabel. */
  statusName?: Record<string, string>;
  statusDefaultName?: string;
  paymentStatus: string;
  /** As stored when the order was placed; the invoice address is the payer's when another company pays. */
  deliveryAddress: OrderAddressSnapshot;
  billingAddress: OrderAddressSnapshot;
  deliveryPoint?: {
    provider: string;
    pointId: string;
    label?: string | null;
    address?: string | null;
  } | null;
  /** The names the methods had when the order was placed, in the language it was placed in. */
  deliveryMethod: { id: string; code: string; name: string; cost: number };
  paymentMethod: { id: string; code: string; name: string; kind: string };
  /** Feature 159 — the order's groups, in order; absent on an older backend. */
  itemGroups?: OrderItemGroup[];
  /** In display order: each group's lines, then the ungrouped ones. */
  items: OrderItem[];
  /** The goods, net. */
  subtotal: number;
  /** The whole VAT of the order; delivery and the surcharge included since issue #904. */
  taxTotal: number;
  /** Taken off the goods' gross; what a promotion takes off the delivery is already off `deliveryTotal`. */
  discountTotal: number;
  deliveryTotal: number;
  /** The payment method's surcharge, part of `total`; absent on an older backend. */
  paymentSurcharge?: number;
  /** Issue #904 — the other side of each amount, and the VAT per rate; absent on an older backend. */
  subtotalGross?: number;
  /** Issue #926 — what the discount takes off the goods' net. */
  discountNet?: number;
  deliveryNet?: number;
  paymentSurchargeNet?: number;
  vatRows?: OrderVatRow[] | null;
  total: number;
  /** Issue #3757 — returns of an unpaid order lowered what is left to pay; `due` is `total` less `lowered`. */
  amountDue?: { lowered: number; due: number };
  currency: string;
  customerNote: string | null;
  /** `specs/182-related-payers/` FR-073 — the Organization billed, when not the buyer; absent on an older backend. */
  payer?: OrderPayer | null;
  placedAt: string;
  nextAction: NextAction | null;
  /**
   * Feature 085 — whether *this* buyer may cancel this order, decided by the
   * platform (FR-018). Optional on the type because only the buyer-facing reads
   * carry it; `lib/order-cancel.ts` says why nothing here re-derives it.
   */
  customerCancellable?: boolean;
  /** Issue #3886 — whether *this* buyer may pay `amountDue.due` online, decided by the platform. Beside `amountDue` only. */
  restPayableOnline?: boolean;
}

export interface PlaceOrderPayload {
  deliveryAddressId: string;
  billingAddressId: string;
  deliveryMethodId: string;
  paymentMethodId: string;
  promotionCode?: string;
  customerNote?: string;
  idempotencyKey?: string;
  /** Optional billing-company override; defaults from the Organization. */
  billingCompanyName?: string;
  /** Optional billing tax-id (NIP) override; defaults from the Organization. */
  billingTaxId?: string;
  deliveryPoint?: {
    provider: string;
    pointId: string;
    label?: string;
    address?: string;
  };
  /**
   * Feature 068 — adapter-specific shipping payload persisted on the order.
   * Collected from the checkout form's `shippingAdapterData.<key>` fields; what
   * the keys mean is the delivery adapter's business, not this client's.
   */
  shippingAdapterData?: Record<string, unknown>;
  /** Issue #3654 — the total the buyer was shown: an order that costs more is refused. */
  expectedTotal?: { amount: string; currency: string };
  /**
   * Issue #2681 — the checkout sections' input for their modules' `order.place` hooks, per module
   * id. Sent only when a section hands a value (`lib/checkout/sections/host.tsx`).
   */
  extensions?: CheckoutExtensions;
}

/** The VAT of an order at one rate, a fraction (`0.23`). */
export interface OrderVatRow {
  taxRate: number;
  netTotal: number;
  vatAmount: number;
  grossTotal: number;
}

/** Server-computed order-total preview (feature 049) — pricing stays server-side. */
export interface OrderTotalPreview {
  subtotal: number;
  taxTotal: number;
  deliveryTotal: number;
  paymentSurcharge: number;
  discountTotal: number;
  /** Issue #904 — as on {@link OrderSummary}: the other side of each amount, and the VAT per rate. */
  subtotalGross?: number;
  /** Issue #926 — what the discount takes off the goods' net. */
  discountNet?: number;
  deliveryNet?: number;
  paymentSurchargeNet?: number;
  vatRows?: OrderVatRow[] | null;
  total: number;
  currency: string;
  /**
   * Feature 155 — basket lines placement will refuse (contract §8): below a minimum, or
   * `product_unavailable` (the product record is gone, no name or minimum). A line breaking
   * two minima appears twice. Absent from an older backend; read as none.
   */
  belowMinimumLines?: CheckoutBelowMinimumLine[];
  /**
   * Issue #167 — set when the basket is priced at a quote placement will no longer honour
   * (`410 QUOTE_VALIDITY_ENDED`): `lapsed` (its validity date passed), `withdrawn` (it no longer
   * applies), `unavailable` (quote prices cannot be confirmed at all), `superseded` (a newer quote
   * replaced it, `specs/219-quote-base-document/` FR-054). Absent from an older backend; read as none.
   */
  quoteCommitmentRefusal?: QuoteCommitmentRefusal | null;
  /**
   * Issue #3309 — the payer the quote names for this order, which checkout keeps: an Organization, or
   * `null` inside for the buyer itself. `refusal` says placement will stop the order. `null` or absent
   * (also from an older backend): the buyer chooses who pays.
   */
  quotePayer?: { payerOrganizationId: string | null; refusal: QuotePayerRefusal | null } | null;
}

/** `quotePayerRefusalSchema` in `@endora-commerce/contracts`. */
export type QuotePayerRefusal = 'not_usable' | 'not_permitted' | 'choose_in_cart';

/** `quoteCommitmentRefusalSchema` in `@endora-commerce/contracts`. */
export type QuoteCommitmentRefusal = 'lapsed' | 'withdrawn' | 'unavailable' | 'superseded';

/**
 * `ctx` is required for the reason {@link placeOrder} gives: the preview is for
 * the order the buyer is about to place, on the channel they are shopping.
 */
export async function previewOrderTotal(
  sessionCookie: string,
  payload: {
    deliveryMethodId: string;
    paymentMethodId: string;
    billingAddressId?: string;
    /** `specs/182-related-payers/` FR-064 — preview as placement with this payer. */
    payerOrganizationId?: string;
  },
  ctx: RequestContext,
): Promise<OrderTotalPreview> {
  const result = await apiMutate<OrderTotalPreview>({
    method: 'POST',
    path: '/api/v1/orders/preview-total',
    body: payload,
    sessionCookie,
    ctx,
  });
  return result.data!;
}

/**
 * Places the order **on the sales channel the buyer is shopping**.
 *
 * `ctx` is not optional decoration. The backend records an order on the channel
 * the placement request resolves, and this request is made server-side, to the
 * backend's own host — so nothing but the `X-Sales-Channel` header `ctx`
 * carries can tell the backend which storefront the buyer is on. This function
 * used to send no `ctx` at all, which made every order placed here an order on
 * the system-default channel, whichever channel's storefront it came from. A
 * required parameter is what stops the next caller repeating that: the header
 * cannot be forgotten, only passed.
 *
 * The body deliberately carries no `salesChannelId`: the channel is the
 * request's, and the backend refuses a body that names a different one.
 */
export async function placeOrder(
  sessionCookie: string,
  payload: PlaceOrderPayload,
  ctx: RequestContext,
): Promise<OrderSummary> {
  const result = await apiMutate<OrderSummary>({
    method: 'POST',
    path: '/api/v1/orders',
    body: payload,
    sessionCookie,
    ctx,
  });
  return result.data!;
}

export async function listMyOrders(sessionCookie: string): Promise<OrderSummary[]> {
  return apiGetAuthed<OrderSummary[]>({ path: '/api/v1/orders', sessionCookie });
}

export async function getMyOrder(sessionCookie: string, id: string): Promise<OrderSummary> {
  return apiGetAuthed<OrderSummary>({ path: `/api/v1/orders/${id}`, sessionCookie });
}

// --- Feature 038 ----------------------------------------------------------

export interface OrderComment {
  id: string;
  body: string;
  isCustomerVisible: boolean;
  authorCustomerAccountId: string | null;
  createdAt: string;
}

/** Customer-visible comments on an order (US5). */
export async function listOrderComments(sessionCookie: string, id: string): Promise<OrderComment[]> {
  return apiGetAuthed<OrderComment[]>({ path: `/api/v1/orders/${id}/comments`, sessionCookie });
}

/** Add a customer comment to an order (US5). */
export async function addOrderComment(
  sessionCookie: string,
  id: string,
  body: string,
): Promise<OrderComment> {
  const result = await apiMutate<OrderComment>({
    method: 'POST',
    path: `/api/v1/orders/${id}/comments`,
    body: { body },
    sessionCookie,
  });
  return result.data!;
}

export interface ReorderResult {
  cartId: string;
  checkoutUrl: string;
  /** How many of the order's lines are in the basket now; absent from an older backend. */
  addedCount?: number;
  unavailableItems: UnavailableOrderLine[];
}

/** A line of the order that ordering again left out. */
export interface UnavailableOrderLine {
  productId: string;
  variantId?: string | null;
  reason: string;
}

/** Reorder a past order — rebuilds the cart and returns the checkout URL (US6). */
export async function reorderOrder(sessionCookie: string, id: string): Promise<ReorderResult> {
  const result = await apiMutate<ReorderResult>({
    method: 'POST',
    path: `/api/v1/orders/${id}/reorder`,
    body: {},
    sessionCookie,
  });
  return result.data!;
}

/**
 * Cancel an order the buyer placed (feature 085, US3).
 *
 * No body: the target status is not the buyer's to choose. The server decides
 * eligibility and answers 409 when the shop has started or the money is no
 * longer the buyer's to owe, and 404 for an order they did not place.
 */
export async function cancelMyOrder(sessionCookie: string, id: string): Promise<OrderSummary> {
  const result = await apiMutate<OrderSummary>({
    method: 'POST',
    path: `/api/v1/orders/${id}/cancel`,
    body: {},
    sessionCookie,
  });
  return result.data!;
}

/**
 * Order again as a Quote Request (feature 039 / US4). Reuses the existing
 * clone-to-quote path (feature 038 US7).
 */
export async function cloneOrderToQuote(
  sessionCookie: string,
  id: string,
  // Required: a quote request records the channel it was raised on — the one
  // this request resolves — and its lines are checked against that channel.
  ctx: RequestContext,
): Promise<{ quoteRequestId: string; unavailableItems?: UnavailableOrderLine[] }> {
  const result = await apiMutate<{ quoteRequestId: string; unavailableItems?: UnavailableOrderLine[] }>({
    method: 'POST',
    path: `/api/v1/orders/${id}/clone-to-quote`,
    body: {},
    sessionCookie,
    ctx,
  });
  return result.data!;
}

/**
 * Claim this order's GA4 `purchase` conversion (issue #277).
 *
 * `true` for the caller that may report it, `false` for every later one — so
 * an order is counted once, whichever storefront page the buyer sees it on
 * first and however many times they come back to it. The decision is the
 * platform's because a marker in the browser is gone with the cache and never
 * reaches the buyer's second device.
 */
export async function claimPurchaseConversion(
  sessionCookie: string,
  id: string,
): Promise<boolean> {
  const result = await apiMutate<unknown>({
    method: 'POST',
    path: `/api/v1/orders/${id}/purchase-conversion`,
    body: {},
    sessionCookie,
  });
  // Parsed rather than asserted: a body this does not recognise is a body that
  // grants nothing, and reporting a conversion the platform did not hand out
  // is the one outcome worth failing closed over.
  const parsed = purchaseConversionClaimResponseSchema.safeParse(result.data);
  return parsed.success && parsed.data.counted;
}
