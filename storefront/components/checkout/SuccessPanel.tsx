import type { ReactNode } from 'react';
import { tForLocale } from '../../lib/i18n/messages';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { format } from '../../lib/i18n/format';

/**
 * Checkout Success Page panel (feature 036, US1). Presentational + pure so it
 * can be unit-tested with `renderToString`. Shows the customer-facing
 * **business Order ID** (never the database UUID), a success confirmation, and
 * a payment-method-appropriate next-step hint.
 */
export interface SuccessPanelProps {
  /** Customer-facing business Order ID — the headline identifier. */
  businessId: string;
  /** Internal order id — used only to link to the full order view. */
  orderId: string;
  paymentKind: 'bank_transfer' | 'pickup' | 'credit_limit' | 'gateway' | string;
  /** `paid` leaves the payment hints out: nothing is left to pay (issue #3575). */
  paymentStatus?: string;
  /** Active storefront locale; resolves the PL/EN copy. */
  locale: string;
  /** How to pay by bank transfer (`TransferDetails`), for an order that awaits one. */
  transfer?: ReactNode;
  /**
   * The related payer's name when one pays for the order (`order.payer`): its credit limit is
   * the one drawn on, not the buyer's (issue #3382). `null` when the buyer pays.
   */
  payerName?: string | null;
}

export function SuccessPanel({
  businessId,
  orderId,
  paymentKind,
  paymentStatus,
  locale,
  transfer = null,
  payerName = null,
}: SuccessPanelProps): ReactNode {
  const t = tForLocale(locale);
  const owes = paymentStatus !== 'paid';
  return (
    <div className="b2b-auth max-w-[720px]">
      <h1>{t('checkout.success.title')}</h1>
      <p className="b2b-auth__success">
        {t('checkout.success.orderNumberPrefix')}
        <strong>{businessId}</strong>. {t('checkout.success.confirmationSent')}
      </p>

      {transfer}
      {owes && paymentKind === 'pickup' ? <p>{t('checkout.success.pickupHint')}</p> : null}
      {owes && paymentKind === 'credit_limit' ? (
        <p>
          {payerName
            ? format(t('checkout.success.payerCreditLimitHint'), { payer: payerName })
            : t('checkout.success.creditLimitHint')}
        </p>
      ) : null}

      <p className="b2b-auth__hint">
        <LocalizedLink href={`/orders/${orderId}`}>{t('checkout.success.viewOrder')}</LocalizedLink>
        {' · '}
        <LocalizedLink href="/account/orders">{t('checkout.success.allOrders')}</LocalizedLink>
        {' · '}
        <LocalizedLink href="/catalog">{t('checkout.success.continueShopping')}</LocalizedLink>
      </p>
    </div>
  );
}
