import type { ReactNode } from 'react';
import { format } from '../../lib/i18n/format';
import { tForLocale } from '../../lib/i18n/messages';
import { formatMoney } from '../../lib/i18n/money';

interface LoweredOrder {
  paymentStatus: string;
  currency: string;
  amountDue?: { lowered: number; due: number } | undefined;
}

/** Issue #3757 — returns of an unpaid order pay nothing out: they lower what is left to pay. */
export function amountStillDue(order: LoweredOrder): LoweredOrder['amountDue'] {
  return order.paymentStatus === 'awaiting_payment' || order.paymentStatus === 'failed' ? order.amountDue : undefined;
}

/** What is left to pay for such an order, on the buyer's page of it and on the paying organization's. */
export function AmountDueNotice({ order, locale, online = false }: {
  order: LoweredOrder;
  locale: string;
  /** Paid online, so the rest is agreed with the shop: a new payment would take the full total. */
  online?: boolean;
}): ReactNode {
  const amountDue = amountStillDue(order);
  if (!amountDue) return null;
  const t = tForLocale(locale);
  const nothingLeft = amountDue.due <= 0;
  return (
    <p className="b2b-auth__hint">
      {format(t(nothingLeft ? 'account.order.amountDue.nothing' : 'account.order.amountDue.rest'), {
        lowered: formatMoney(amountDue.lowered, order.currency, locale),
        due: formatMoney(amountDue.due, order.currency, locale),
      })}
      {!nothingLeft && online ? ` ${t('account.order.amountDue.contactShop')}` : null}
    </p>
  );
}
