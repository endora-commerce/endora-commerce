import type { CheckoutDraft } from '@endora-commerce/contracts';
import { methodName } from './method-name';

/**
 * Issue #3642 — the two halves of the checkout draft: what the checkout action keeps from the
 * submitted form when placement refuses the order, and what the page restores from it.
 *
 * The labels are resolved here, from the method lists the server reads, never from a form field:
 * they are the names checkout shows the buyer when a kept method is no longer offered.
 */

interface NamedMethod {
  id: string;
  name: Readonly<Record<string, string>>;
}

/** The draft the checkout form describes, for the cart it was submitted against. */
export function checkoutDraftFromForm(
  formData: FormData,
  { cartId, deliveryMethods, paymentMethods, locale }: {
    cartId: string;
    deliveryMethods: readonly NamedMethod[];
    paymentMethods: readonly NamedMethod[];
    locale: string;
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
  const provider = field('deliveryPointProvider');
  const pointId = field('deliveryPointId');
  const pointMethodId = field('deliveryPointMethodId');
  const pointLabel = field('deliveryPointLabel');
  const pointAddress = field('deliveryPointAddress');
  // A point is kept only with the delivery method it was chosen for, as placement sends it.
  const keepsPoint = Boolean(provider && pointId && pointMethodId && pointMethodId === deliveryMethodId);
  return {
    cartId,
    ...(customerNote ? { customerNote } : {}),
    ...(deliveryMethodId ? { deliveryMethodId } : {}),
    ...(paymentMethodId ? { paymentMethodId } : {}),
    ...(keepsPoint
      ? {
          deliveryPoint: {
            methodId: pointMethodId,
            provider,
            pointId,
            ...(pointLabel ? { label: pointLabel } : {}),
            ...(pointAddress ? { address: pointAddress } : {}),
          },
        }
      : {}),
    labels: {
      ...(delivery ? { deliveryMethod: methodName(delivery.name, locale) } : {}),
      ...(payment ? { paymentMethod: methodName(payment.name, locale) } : {}),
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
  /** The names of what was kept but is no longer available. */
  unavailable: {
    deliveryMethod: string | null;
    paymentMethod: string | null;
    deliveryPoint: string | null;
  };
}

/**
 * The draft as checkout restores it, checked against the methods the page lists. `null` when
 * there is no draft or it was kept for another cart.
 */
export function restoreCheckoutDraft(
  draft: CheckoutDraft | null,
  { cartId, deliveryMethods, paymentMethods }: {
    /** The current cart; `null` when the buyer has none yet. */
    cartId: string | null;
    deliveryMethods: readonly { id: string }[];
    paymentMethods: readonly { id: string }[];
  },
): RestoredCheckout | null {
  if (!draft || cartId === null || draft.cartId !== cartId) return null;
  const offered = (methods: readonly { id: string }[], id: string | undefined): string | null =>
    id && methods.some((method) => method.id === id) ? id : null;
  const deliveryMethodId = offered(deliveryMethods, draft.deliveryMethodId);
  const paymentMethodId = offered(paymentMethods, draft.paymentMethodId);
  const point = draft.deliveryPoint ?? null;
  const pointKept = point !== null && deliveryMethodId !== null && point.methodId === deliveryMethodId;
  return {
    customerNote: draft.customerNote ?? '',
    deliveryMethodId,
    paymentMethodId,
    deliveryPoint: pointKept ? point : null,
    unavailable: {
      deliveryMethod: draft.deliveryMethodId && !deliveryMethodId
        ? draft.labels.deliveryMethod ?? null : null,
      paymentMethod: draft.paymentMethodId && !paymentMethodId
        ? draft.labels.paymentMethod ?? null : null,
      deliveryPoint: point && !pointKept ? point.label ?? point.pointId : null,
    },
  };
}
