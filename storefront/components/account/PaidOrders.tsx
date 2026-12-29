import { downloadLabelKey } from '../../lib/api/invoices';
import type { ReactNode } from 'react';
import type { OrderPayer, PaidOrderDetail, PaidOrderSummary } from '@endora-commerce/contracts';
import { OrderItemsTable } from '../orders/OrderItemsTable';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';
import { amountLabel } from '../../lib/i18n/amount-label';
import { formatMoney } from '../../lib/i18n/money';
import { codeLabel } from '../../lib/account/labels';
import { can, isAdministrator, type OrganizationPermissionSession } from '../../lib/organization-permissions';
import { publicApiBaseUrl } from '../../lib/env.mjs';
import { TableScroll } from '../TableScroll';
import { AmountDueNotice } from './AmountDueNotice';
import { formatDay, formatDayAndTime } from '../../lib/i18n/moment';

/**
 * `specs/182-related-payers/` US3 — *Orders we pay for*, the payer's read-only view of the
 * orders billed to its Organization (FR-070, FR-071), and the *Paid by* line on the buyer's
 * own order (FR-073). The invoices are reached from each order's detail, never from a
 * storefront invoice list (RP-13).
 */

const VIEW_PAID_ORDERS = 'related_payers.view_paid_orders';

/**
 * Whether the account offers *Orders we pay for*: the module present (FR-101) and the member
 * holding *View orders we pay for*, which the Organization's Administrator always does. The
 * API is the gate; this only keeps a link from leading to a not-found page.
 */
export function showsPaidOrders(
  me: { customerAccount: OrganizationPermissionSession; organization: unknown } | null,
  modules: { isPresent(id: string): boolean },
): boolean {
  if (!me?.organization || !modules.isPresent('related_payers')) return false;
  return isAdministrator(me.customerAccount) || can(me.customerAccount, VIEW_PAID_ORDERS);
}

/** The invoice PDF of an order the caller pays for, through the payer's own route (RP-13). */
export function paidOrderInvoiceDownloadUrl(orderId: string, invoiceId: string): string {
  return `${publicApiBaseUrl()}/api/v1/account/paid-orders/${orderId}/invoices/${invoiceId}/pdf`;
}

export function PaidOrdersTable({ orders, locale, timeZone }: { orders: readonly PaidOrderSummary[]; locale: string; timeZone: string }): ReactNode {
  const t = tForLocale(locale);
  if (orders.length === 0) return <p>{t('account.paidOrders.empty')}</p>;
  return (
    <TableScroll label={t('account.paidOrders.heading')}>
      <table className="b2b-account__table">
        <thead>
          <tr>
            <th>{t('account.orders.col.order')}</th>
            <th>{t('account.paidOrders.col.buyer')}</th>
            <th>{t('account.orders.col.placed')}</th>
            <th>{t('account.common.status')}</th>
            <th>{t('account.orders.col.payment')}</th>
            <th className="text-right">{amountLabel(t, 'account.common.total', 'gross')}</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td>
                <LocalizedLink href={`/paid-orders/${o.id}`} className="b2b-account__link">
                  {o.businessId}
                </LocalizedLink>
              </td>
              <td>{o.buyerName}</td>
              <td>{formatDay(o.placedAt, locale, timeZone)}</td>
              <td>{o.statusLabel}</td>
              <td>{codeLabel(t, 'account.paymentStatus', o.paymentStatus)}</td>
              <td className="text-right">{formatMoney(o.total, o.currency, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

/** FR-071 — read-only: what the payer pays and is invoiced for, and no buyer action. */
export function PaidOrderDetailView({ order, locale, timeZone, side = 'net' }: {
  order: PaidOrderDetail;
  locale: string;
  timeZone: string;
  /** The side the shop shows this buyer prices on. */
  side?: 'net' | 'gross';
}): ReactNode {
  const t = tForLocale(locale);
  const billing = order.billingAddress;
  return (
    <>
      <div className="mb-6 flex flex-wrap gap-2">
        {order.invoices.map((inv) => (
          <a
            key={inv.id}
            href={paidOrderInvoiceDownloadUrl(order.id, inv.id)}
            target="_blank"
            rel="noreferrer"
            className="btn btn--outline btn--sm"
          >
            {format(t(downloadLabelKey(inv.kind)), { number: inv.number })}
          </a>
        ))}
        <LocalizedLink href="/paid-orders" className="btn btn--ghost btn--sm">
          {t('account.paidOrders.all')}
        </LocalizedLink>
      </div>

      <AmountDueNotice order={order} locale={locale} />

      <TableScroll label={t('account.common.status')}>
        <table className="b2b-account__table">
          <tbody>
            <tr>
              <th scope="row">{t('account.paidOrders.col.buyer')}</th>
              <td>{order.buyerName}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.order.status.order')}</th>
              <td>{order.statusLabel}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.order.status.payment')}</th>
              <td>{codeLabel(t, 'account.paymentStatus', order.paymentStatus)}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.order.status.placed')}</th>
              <td>{formatDayAndTime(order.placedAt, locale, timeZone)}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.paidOrders.deliveryMethod')}</th>
              <td>{order.deliveryMethodName}</td>
            </tr>
          </tbody>
        </table>
      </TableScroll>

      <h2 className="mt-10">{t('account.paidOrders.billedTo')}</h2>
      <address className="not-italic">
        {[billing.companyName, billing.recipientName, billing.street, `${billing.postalCode} ${billing.city}`, billing.country]
          .filter((line): line is string => typeof line === 'string' && line.trim() !== '')
          .filter((line, i, all) => all.indexOf(line) === i)
          .map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        {billing.taxId ? <span className="block">{format(t('account.paidOrders.taxId'), { taxId: billing.taxId })}</span> : null}
      </address>

      <h2 className="mt-10">{t('account.common.items')}</h2>
      <OrderItemsTable order={{ ...order, itemGroups: [] }} locale={locale} side={side} />
    </>
  );
}

/** FR-073 — *Paid by* on the buyer's order; nothing for an order the buyer pays. */
export function OrderPayerLine({ payer, locale }: { payer: OrderPayer | null | undefined; locale: string }): ReactNode {
  if (!payer) return null;
  const t = tForLocale(locale);
  return (
    <p className="b2b-order-payer">
      {format(t('account.order.paidBy'), { name: payer.name })}
    </p>
  );
}
