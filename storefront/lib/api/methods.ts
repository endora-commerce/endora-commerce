import { apiGetForViewer, type RequestContext } from './client';
import { apiGetAuthed } from './mutations';
import { withModuleAbsence } from './module-absence';

/**
 * Public method-listing bindings used by the checkout step (T157).
 * Both catalogues carry the viewer's session when available for organization
 * and payer eligibility. The backend filters paid methods and delivery against
 * the resolved sales channel's order currency, not stored basket prices.
 *
 * ## Both take the request context, and it is required
 *
 * A method is offered per sales channel: the backend lists only the methods
 * offered in the channel **the request resolves**. These reads are made
 * server-side, to the backend's own host, so the `X-Sales-Channel` header `ctx`
 * carries is the only thing that tells the backend which storefront the buyer
 * is on. Both functions used to call the backend with no context at all, which
 * was harmless while the backend ignored the channel and would now answer every
 * storefront with the **default** channel's methods — a checkout offering
 * methods the order placed from it would then be refused for. The parameter is
 * required so that the header can be passed and cannot be forgotten, and the
 * context is handed to the transport whole, the way the placement calls in
 * `./orders` hand it to `apiMutate`: the listing and the order it leads to are
 * asked about the same request.
 */

export interface DeliveryMethodSummary {
  id: string;
  code: string;
  name: Record<string, string>;
  cost: { amount: number; currency: string };
  status: 'active' | 'inactive';
  // Feature 035 — shipping adapter framework fields.
  adapter: string;
  rendererKey: string | null;
}

export interface PaymentMethodSummary {
  id: string;
  code: string;
  name: Record<string, string>;
  kind: 'bank_transfer' | 'pickup' | 'credit_limit' | 'gateway';
  status: 'active' | 'inactive';
  // Feature 034 — adapter framework fields.
  adapter: string;
  additionalPrice: number;
  currency?: string | null;
  rendererKey: string | null;
}

/**
 * The delivery catalogue, or **no methods** when `delivery_methods` is switched
 * off (Constitution XVII: a module that is off behaves as if never installed).
 *
 * The route is owned by `delivery_methods` and its registration seam is gated,
 * so an operator who deactivates that module makes this endpoint answer
 * `503 MODULE_DISABLED` rather than `200 {"data": []}`. Every caller of this
 * function renders a catalogue. Before the checkout error boundary landed, that
 * refusal reached the buyer as Next's 500 page; after it, as *"we could not load
 * checkout"* — an improvement, and still not "as if never installed", which is
 * the shop rendering the section's ordinary empty state.
 *
 * The absence value is the **empty list** and not a distinct sentinel, for the
 * reason its payment twin gives: a shop that configured no method and a platform
 * whose delivery capability is off both answer "you cannot have this shipped",
 * and a buyer cannot act on the difference. The operator-facing difference
 * belongs to the deactivation-consequence dialog.
 *
 * `withModuleAbsence` is what keeps this from becoming a blanket catch: only the
 * `MODULE_DISABLED` envelope degrades. A 500, a 503 that is a draining load
 * balancer rather than a module refusal, a timeout or an unparseable body all
 * still throw, and the checkout error boundary — not this empty state — is what
 * the buyer sees for those.
 */
export async function listDeliveryMethods(ctx: RequestContext): Promise<DeliveryMethodSummary[]> {
  return withModuleAbsence(() => fetchDeliveryMethods(ctx), []);
}

async function fetchDeliveryMethods(ctx: RequestContext): Promise<DeliveryMethodSummary[]> {
  const payload = await apiGetForViewer<{ data: DeliveryMethodSummary[] }>(
    '/api/v1/delivery-methods',
    ctx,
  );
  return payload.data;
}

/**
 * The payment catalogue, or **no methods** when `payment_methods` is switched
 * off (Constitution XVII: a module that is off behaves as if never installed).
 *
 * The route is owned by `payment_methods` and its registration seam is gated,
 * so an operator who deactivates that module makes this endpoint answer
 * `503 MODULE_DISABLED` rather than `200 {"data": []}`. Every caller of this
 * function renders a catalogue, and a Server Component that throws on the
 * refusal gives the buyer Next's 500 page — which is the one thing "as if never
 * installed" cannot mean.
 *
 * The absence value is the **empty list** and not a distinct sentinel, because
 * the two causes are indistinguishable to a buyer: a shop that configured no
 * method and a platform whose payment capability is off both answer "you cannot
 * pay here". The operator-facing difference belongs to the
 * deactivation-consequence dialog.
 *
 * `withModuleAbsence` is what keeps this from becoming a blanket catch: only the
 * `MODULE_DISABLED` envelope degrades. A 500, a timeout or an unparseable body
 * still throws, and the checkout error boundary — not this empty state — is what
 * the buyer sees for those.
 */
export async function listPaymentMethods(
  ctx: RequestContext,
  purpose: 'checkout' | 'preferences' = 'checkout',
): Promise<PaymentMethodSummary[]> {
  // Configuring a default uses the channel currency, not the current basket.
  // Keep the viewer in both reads so the organization restriction still applies.
  const path = purpose === 'preferences' ? '/api/v1/payment-methods?purpose=preferences' : '/api/v1/payment-methods';
  return withModuleAbsence(async () => (await apiGetForViewer<{ data: PaymentMethodSummary[] }>(path, ctx)).data, []);
}

/**
 * `specs/182-related-payers/` (FR-066, RP-9) — the payment methods a related payer allows
 * (`GET /api/v1/payment-methods?payerOrganizationId=`), which the buyer's own list does not
 * narrow. Signed in: the catalogue vouches for the payer against the buyer's session.
 */
export async function listPaymentMethodsForPayer(
  sessionCookie: string,
  ctx: RequestContext,
  payerOrganizationId: string,
): Promise<PaymentMethodSummary[]> {
  return withModuleAbsence(
    () =>
      apiGetAuthed<PaymentMethodSummary[]>({
        path: `/api/v1/payment-methods?payerOrganizationId=${encodeURIComponent(payerOrganizationId)}`,
        sessionCookie,
        ctx,
      }),
    [],
  );
}
