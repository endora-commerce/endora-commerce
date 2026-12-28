import { checkoutDraftSchema, type CheckoutDraft } from '@endora-commerce/contracts';
import { methodName } from './method-name';
import { deliveryChoicesFromFormData } from './shipping-adapter-data';

/**
 * Issue #3642 — the two halves of the checkout draft: what the checkout action keeps from the
 * submitted form when placement refuses the order, and what the page restores from it.
 *
 * The labels are resolved here, from the method and payer lists the server reads, never from a
 * form field: they are the names checkout shows the buyer when a kept choice is no longer offered.
 */

interface NamedMethod {
  id: string;
  name: Readonly<Record<string, string>>;
}

interface PayerChoice {
  payerOrganizationId: string;
  name: string;
  billingAddresses: readonly { id: string }[];
}

/**
 * What placement had resolved before it was refused, filled in as it goes: a newly typed address
 * is in the address book once created, so the retry selects it instead of creating it again.
 */
export interface ResolvedCheckoutAddresses {
  deliveryAddressId?: string;
  billingAddressId?: string;
}

/** The draft the checkout form describes, for the cart it was submitted against. */
export function checkoutDraftFromForm(
  formData: FormData,
  { cartId, deliveryMethods, paymentMethods, payers = [], locale, resolved = {} }: {
    cartId: string;
    deliveryMethods: readonly NamedMethod[];
    /** The payment methods of whoever pays: the chosen payer's, else the buyer's. */
    paymentMethods: readonly NamedMethod[];
    payers?: readonly PayerChoice[];
    locale: string;
    resolved?: ResolvedCheckoutAddresses;
  },
): CheckoutDraft {
  const field = (name: string): string => {
    const value = formData.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  // The note as typed: only an all-blank note is dropped, as the placement drops it.
  const rawNote = formData.get('customerNote');
  const customerNote = typeof rawNote === 'string' && rawNote.trim() ? rawNote : '';
  const deliveryMethodId = field('deliveryMethodId');
  const paymentMethodId = field('paymentMethodId');
  const delivery = deliveryMethods.find((method) => method.id === deliveryMethodId);
  const payment = paymentMethods.find((method) => method.id === paymentMethodId);
  // The point and the adapter data as placement takes them: for the selected method only.
  const { deliveryPoint, shippingAdapterData: adapterValues } = deliveryChoicesFromFormData(formData, deliveryMethodId);
  // A carrier value or key over the draft's caps would make the whole draft invalid: leave out the
  // carrier data alone, so everything else is still kept.
  const shippingAdapterData = adapterValues && checkoutDraftSchema.shape.shippingAdapterData
    .safeParse({ methodId: deliveryMethodId, values: adapterValues }).success ? adapterValues : undefined;

  const payerOrganizationId = field('payerOrganizationId');
  const payer = payers.find((p) => p.payerOrganizationId === payerOrganizationId);
  const payerBillingAddressId = payerOrganizationId ? field('payerBillingAddressId') : '';
  const deliveryAddressId = resolved.deliveryAddressId ?? field('deliveryAddressId');
  // With a payer, billing is the payer's: no own billing address and no invoice override (FR-061).
  const billingSameAsShipping = payerOrganizationId ? undefined : formData.get('billingSameAsShipping') != null;
  const billingAddressId = payerOrganizationId ? '' : resolved.billingAddressId ?? field('billingAddressId');
  // A personal account's company invoice is opt-in; the field exists only on its checkout.
  const companyInvoice = payerOrganizationId ? undefined : formData.get('companyInvoice') != null;
  const billingCompanyName = payerOrganizationId ? '' : field('billingCompanyName');
  const billingTaxId = payerOrganizationId ? '' : field('billingTaxId');

  return {
    cartId,
    ...(customerNote ? { customerNote } : {}),
    ...(deliveryMethodId ? { deliveryMethodId } : {}),
    ...(paymentMethodId ? { paymentMethodId } : {}),
    ...(deliveryPoint ? { deliveryPoint: { methodId: deliveryMethodId, ...deliveryPoint } } : {}),
    ...(shippingAdapterData ? { shippingAdapterData: { methodId: deliveryMethodId, values: shippingAdapterData } } : {}),
    ...(deliveryAddressId ? { deliveryAddressId } : {}),
    ...(billingAddressId ? { billingAddressId } : {}),
    ...(billingSameAsShipping !== undefined ? { billingSameAsShipping } : {}),
    ...(companyInvoice !== undefined ? { companyInvoice } : {}),
    ...(billingCompanyName ? { billingCompanyName } : {}),
    ...(billingTaxId ? { billingTaxId } : {}),
    ...(payerOrganizationId ? { payerOrganizationId } : {}),
    ...(payerBillingAddressId ? { payerBillingAddressId } : {}),
    labels: {
      ...(delivery ? { deliveryMethod: methodName(delivery.name, locale) } : {}),
      ...(payment ? { paymentMethod: methodName(payment.name, locale) } : {}),
      ...(payer ? { payer: payer.name } : {}),
    },
  };
}

/** What checkout restores from a draft, and what it names because it could not. */
export interface RestoredCheckout {
  customerNote: string;
  /** A kept method still offered; `null` when none was kept or it is gone. */
  deliveryMethodId: string | null;
  paymentMethodId: string | null;
  deliveryPoint: NonNullable<CheckoutDraft['deliveryPoint']> | null;
  /** A carrier's adapter data, kept for the restored delivery method. */
  shippingAdapterData: Readonly<Record<string, string>> | null;
  /** The kept payer, still offered; never set while the cart fixes the payer. */
  payerOrganizationId: string | null;
  payerBillingAddressId: string | null;
  deliveryAddressId: string | null;
  billingAddressId: string | null;
  /** `null` when the draft did not say (a payer's billing, or an older draft). */
  billingSameAsShipping: boolean | null;
  /** A personal account's company-invoice choice; `null` when the draft did not say. */
  companyInvoice: boolean | null;
  billingCompanyName: string | null;
  billingTaxId: string | null;
  /** The names of what was kept but is no longer available, or whether it was, for addresses. */
  unavailable: {
    deliveryMethod: string | null;
    paymentMethod: string | null;
    deliveryPoint: string | null;
    payer: string | null;
    deliveryAddress: boolean;
    billingAddress: boolean;
  };
}

/**
 * The draft as checkout restores it, checked against what the page offers. `null` when there is
 * no draft or it was kept for another cart.
 *
 * **Payer precedence.** A payer the page fixes (`fixedPayerId`: the cart's *Buying for*, or the
 * payer a quote names) wins over the kept one. When the kept payer is that payer, its billing
 * address comes back; when it is another, nothing of it is restored or named. A kept payer no
 * longer offered is named; its payment method is then not, because the method was the payer's.
 * The kept payment method is judged against the list of whoever pays.
 */
export function restoreCheckoutDraft(
  draft: CheckoutDraft | null,
  {
    cartId, deliveryMethods, paymentMethodsFor, payers = [], fixedPayerId = null,
    deliveryAddresses = [], billingAddresses = [],
  }: {
    /** The current cart; `null` when the buyer has none yet. */
    cartId: string | null;
    deliveryMethods: readonly { id: string }[];
    /** The payment methods offered when `payerOrganizationId` pays (`null`: the buyer). */
    paymentMethodsFor: (payerOrganizationId: string | null) => readonly { id: string }[];
    payers?: readonly Pick<PayerChoice, 'payerOrganizationId' | 'billingAddresses'>[];
    fixedPayerId?: string | null;
    deliveryAddresses?: readonly { id: string }[];
    billingAddresses?: readonly { id: string }[];
  },
): RestoredCheckout | null {
  if (!draft || cartId === null || draft.cartId !== cartId) return null;
  const has = (items: readonly { id: string }[], id: string | undefined): string | null =>
    id && items.some((item) => item.id === id) ? id : null;

  const keptPayer = draft.payerOrganizationId ?? null;
  const offeredPayer = keptPayer ? payers.find((p) => p.payerOrganizationId === keptPayer) ?? null : null;
  const payerGone = fixedPayerId === null && keptPayer !== null && offeredPayer === null;
  const restoredPayerId = fixedPayerId === null && offeredPayer ? keptPayer : null;
  const effectivePayerId = fixedPayerId ?? restoredPayerId;
  const effectivePayer = payers.find((p) => p.payerOrganizationId === effectivePayerId) ?? null;

  const deliveryMethodId = has(deliveryMethods, draft.deliveryMethodId);
  const paymentMethodId = has(paymentMethodsFor(effectivePayerId), draft.paymentMethodId);
  const point = draft.deliveryPoint ?? null;
  const pointKept = point !== null && deliveryMethodId !== null && point.methodId === deliveryMethodId;
  const adapter = draft.shippingAdapterData ?? null;
  const adapterKept = adapter !== null && deliveryMethodId !== null && adapter.methodId === deliveryMethodId;

  // The kept payer's billing address comes back whenever that payer pays again, fixed or chosen.
  const keptPayerPays = keptPayer !== null && effectivePayerId === keptPayer && effectivePayer !== null;
  const payerBillingAddressId = keptPayerPays
    ? has(effectivePayer.billingAddresses, draft.payerBillingAddressId) : null;
  const deliveryAddressId = has(deliveryAddresses, draft.deliveryAddressId);
  const billingSameAsShipping = effectivePayerId ? null : draft.billingSameAsShipping ?? null;
  const ownBilling = effectivePayerId === null && billingSameAsShipping !== true;
  const billingAddressId = ownBilling ? has(billingAddresses, draft.billingAddressId) : null;

  return {
    customerNote: draft.customerNote ?? '',
    deliveryMethodId,
    paymentMethodId,
    deliveryPoint: pointKept ? point : null,
    shippingAdapterData: adapterKept ? adapter.values : null,
    payerOrganizationId: restoredPayerId,
    payerBillingAddressId,
    deliveryAddressId,
    billingAddressId,
    billingSameAsShipping,
    companyInvoice: effectivePayerId ? null : draft.companyInvoice ?? null,
    billingCompanyName: effectivePayerId ? null : draft.billingCompanyName ?? null,
    billingTaxId: effectivePayerId ? null : draft.billingTaxId ?? null,
    unavailable: {
      deliveryMethod: draft.deliveryMethodId && !deliveryMethodId ? draft.labels.deliveryMethod ?? null : null,
      paymentMethod: !payerGone && draft.paymentMethodId && !paymentMethodId ? draft.labels.paymentMethod ?? null : null,
      deliveryPoint: point && !pointKept ? point.label ?? point.pointId : null,
      payer: payerGone ? draft.labels.payer ?? null : null,
      deliveryAddress: Boolean(draft.deliveryAddressId) && deliveryAddressId === null,
      billingAddress: keptPayerPays
        ? Boolean(draft.payerBillingAddressId) && payerBillingAddressId === null
        : ownBilling && Boolean(draft.billingAddressId) && billingAddressId === null,
    },
  };
}
