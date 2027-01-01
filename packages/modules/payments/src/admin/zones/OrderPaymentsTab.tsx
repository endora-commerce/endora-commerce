import { documentDayOf } from '@endora-commerce/contracts';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { FileDown } from 'lucide-react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { ApiError, apiBaseUrl, apiClient, formatDate, formatDateTime, formatMoney, useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  type BadgeProps,
  Button,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

type PaymentStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'failed'
  | 'deferred'
  | 'refunded'
  | 'partially_refunded';

interface PaymentRow {
  id: string;
  status: PaymentStatus;
  amount: number;
  refundedAmount: number;
  currency: string;
  paidAt: string | null;
  refundedAt: string | null;
  updatedAt: string | null;
  externalReference: string | null;
  refundReference: string | null;
  failureReason: string | null;
  attemptNo: number;
  /**
   * Settlements that were not applied because their amount or currency differs
   * from what the attempt was owed, oldest first; the attempt stays pending.
   */
  settlementMismatches: {
    expectedAmount: string;
    expectedCurrency: string;
    notifiedAmount: string | null;
    notifiedCurrency: string | null;
  }[];
  /** When an operator closed the attempt, which had no result then. */
  closedAt?: string | null;
  /** Whether an operator may close it: open, and at a payment provider. */
  closable?: boolean;
}

/** The order's own payment status, which an operator can change without any attempt. */
interface OrderPaymentState {
  paymentStatus: string;
  changedAt: string | null;
}

/**
 * Whether the order says paid (or refunded) and none of its attempts does
 * (issue #3838): an operator marked the order, or an integration did, and the
 * attempts below keep the status their own provider gave them.
 */
function settledOutsideAttempts(
  order: OrderPaymentState | null,
  payments: readonly PaymentRow[],
): 'paid' | 'refunded' | null {
  if (order?.paymentStatus === 'paid') return payments.some((p) => p.status === 'paid' || p.paidAt !== null) ? null : 'paid';
  if (order?.paymentStatus === 'refunded') return payments.some((p) => p.refundedAmount > 0 || p.status === 'refunded') ? null : 'refunded';
  return null;
}

/**
 * One money-movement entry in the payment ledger: a charge (the payment) or a
 * refund. A refunded payment expands into two entries — the original "paid"
 * charge and the "refunded" line — so the order keeps its full payment history.
 */
interface LedgerEntry {
  key: string;
  attemptNo: number;
  amount: number;
  currency: string;
  status: PaymentStatus;
  at: string | null;
  reference: string | null;
  failure: string | null;
  mismatches: PaymentRow['settlementMismatches'];
  closedAt: string | null;
  /** The attempt to close, when it may be. */
  closes: string | null;
}

function toLedger(payments: PaymentRow[]): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  for (const p of payments) {
    const wasPaid = p.paidAt != null || p.status === 'refunded' || p.status === 'partially_refunded';
    entries.push({
      key: `${p.id}-charge`,
      attemptNo: p.attemptNo,
      amount: p.amount,
      currency: p.currency,
      // Keep the charge shown as "paid" even after a later refund.
      status: wasPaid ? 'paid' : p.status,
      at: p.paidAt,
      reference: p.externalReference,
      failure: p.failureReason,
      // Shown only while the attempt is unsettled: a later matching settlement
      // supersedes it.
      mismatches: wasPaid ? [] : p.settlementMismatches,
      closedAt: p.closedAt ?? null,
      closes: p.closable ? p.id : null,
    });
    if (p.refundedAmount > 0) {
      entries.push({
        key: `${p.id}-refund`,
        attemptNo: p.attemptNo,
        amount: -p.refundedAmount,
        currency: p.currency,
        status: p.refundedAmount >= p.amount ? 'refunded' : 'partially_refunded',
        // Exact refund time when recorded; else the payment's last-updated time
        // (when the refund was reflected) so pre-existing refunds still show a date.
        at: p.refundedAt ?? p.updatedAt,
        reference: p.refundReference ?? p.externalReference,
        failure: null,
        mismatches: [],
        closedAt: null,
        closes: null,
      });
    }
  }
  return entries;
}

/** `GET /api/v1/admin/orders/:id/payments`; `secondPayment` while money of a second payment is owed (issue #3807). */
interface PaymentsReply {
  data: PaymentRow[];
  order?: OrderPaymentState;
  secondPayment?: { paid: number; due: number; owed: number; receivedAfter?: 'refund' | 'cancellation' };
  /** The order was also marked as paid by hand (issue #3952); nothing is known to be owed. */
  paidByHandToo?: { paid: number; state: 'open' | 'returned' | 'refunded' };
}

interface InvoiceRow {
  id: string;
  kind: 'proforma' | 'invoice' | 'correction';
  number: string;
  issuedAt: string;
  issuedOn?: string;
  currency: string;
  total: number;
  status: 'pending' | 'ready' | 'cancelled';
  pdfReady: boolean;
}

const PAYMENT_STATUS_VARIANT: Record<PaymentStatus, BadgeProps['variant']> = {
  awaiting_payment: 'warning',
  paid: 'success',
  failed: 'destructive',
  deferred: 'secondary',
  refunded: 'outline',
  partially_refunded: 'outline',
};

const INVOICE_STATUS_VARIANT: Record<InvoiceRow['status'], BadgeProps['variant']> = {
  pending: 'warning',
  ready: 'success',
  cancelled: 'outline',
};

/** The admin PDF of one document — rendered from its invoice template. */
function invoicePdfHref(invoiceId: string): string {
  return `${apiBaseUrl}/api/v1/admin/invoices/${invoiceId}/pdf`;
}

/**
 * An amount and currency of a settlement difference, as their exact decimal
 * text: currency formatting rounds to two places, and a reported 100.004 shown
 * as 100.00 would hide the very difference it is there to show. Either half
 * may be missing when the provider did not report it.
 */
function exactAmount(amount: string | null, currency: string | null, fallbackCurrency: string): string {
  if (amount === null) return currency ?? '—';
  return `${amount} ${currency ?? fallbackCurrency}`;
}

/**
 * Payment tab — the order's payment attempts
 * (`GET /api/v1/admin/orders/:id/payments`) plus the invoices generated for it
 * (`GET /api/v1/admin/invoices?filter[orderId]=…`). Each ready row links to
 * its own document's admin PDF, `GET /api/v1/admin/invoices/:id/pdf`. The
 * buyer's `GET /api/v1/orders/:id/invoice` is customer-only and serves one
 * document per order, so it answered an operator with an auth failure and could
 * not name the row (issue #1341).
 *
 * ## It is this module's surface on `orders`' screen now (feature 091, P7d)
 *
 * It stood at `admin/src/modules/orders/OrderPaymentsTab.tsx` and was rendered
 * by `OrderDetail.tsx` behind
 * `isVisible({ module: 'payments', requiredPermission: 'payments:read' })` —
 * `orders` naming this module in its own file, which is the `visibility-gate`
 * key of `backend/scripts/ledgers/foreign-module-ids.ts` that this
 * contribution retires. The host renders `order.detail.payment` instead and
 * shows the tab button by counting the zone (Z15); the presence axis, the
 * permission and the ordering are the zone renderer's.
 *
 * **`useTranslation('core')` is kept, deliberately.** Twenty-three of the keys
 * below are `orderDetail.*` in `_i18n`'s bundle and one family —
 * `orderDetail.paymentStatus.*` — is read by `orders`' own list screen through
 * `admin/src/modules/orders/paymentStatus.ts` as well. That is R-1 §9.2's
 * *second* population, module code rendering out of `core`, which that ruling
 * names and deliberately does **not** rule on; P7a and P7b left their moved
 * panels on `core` for the same reason. Moving a family the host still reads
 * would be the failure §9.2's own correction records: no throw, no 404, the
 * raw key on the operator's screen.
 *
 * `apiBaseUrl` and not `import.meta.env`: this file compiles under `tsc` inside
 * a module package, which carries no `vite/client` types, and the kit publishes
 * the one place that expression is read.
 */
export type OrderPaymentsTabProps = AdminZoneProps<'order.detail.payment'>;

export function OrderPaymentsTab(props: OrderPaymentsTabProps): ReactNode {
  const t = useTranslation('core');
  const tp = useTranslation('payments');
  const { language } = useTranslationContext();
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [second, setSecond] = useState<PaymentsReply['secondPayment'] | null>(null);
  const [byHandToo, setByHandToo] = useState<PaymentsReply['paidByHandToo'] | null>(null);
  const [order, setOrder] = useState<OrderPaymentState | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [closed, setClosed] = useState<number | null>(null);
  const isVisible = useSurfaceVisibility();
  const { confirm, confirmDialog } = useConfirmDialog();
  const status = useRef<HTMLParagraphElement>(null);

  const readPayments = useCallback(async (): Promise<void> => {
    const p = await apiClient.get<PaymentsReply>(`/api/v1/admin/orders/${props.orderId}/payments`);
    setPayments(p.data);
    setOrder(p.order ?? null);
    setSecond(p.secondPayment ?? null);
    setByHandToo(p.paidByHandToo ?? null);
  }, [props.orderId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(false);
    void Promise.all([
      apiClient.get<PaymentsReply>(`/api/v1/admin/orders/${props.orderId}/payments`),
      apiClient.get<{ data: InvoiceRow[] }>(
        `/api/v1/admin/invoices?filter[orderId]=${props.orderId}`,
      ),
    ])
      .then(([p, inv]) => {
        if (!alive) return;
        setPayments(p.data);
        setOrder(p.order ?? null);
        setSecond(p.secondPayment ?? null);
        setByHandToo(p.paidByHandToo ?? null);
        setInvoices(inv.data);
      })
      .catch(() => {
        if (!alive) return;
        setError(true);
        setPayments([]);
        setInvoices([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return (): void => {
      alive = false;
    };
  }, [props.orderId]);

  if (loading) {
    return <p className="text-sm text-muted-foreground">{t('common.state.loading')}</p>;
  }
  if (error) {
    return <p className="text-sm text-destructive">{t('common.state.error')}</p>;
  }

  const close = async (paymentId: string, attempt: number): Promise<void> => {
    setClosed(null);
    const done = await confirm({
      title: tp('orderPayments.close.title', { attempt }),
      message: tp('orderPayments.close.message'),
      confirmLabel: tp('orderPayments.close.action'),
      action: () => apiClient.post(`/api/v1/admin/orders/${props.orderId}/payments/${paymentId}/close`, {}),
      describeError: (err) => (err instanceof ApiError ? err.envelope.error.message : tp('orderPayments.close.error')),
    });
    if (!done) return;
    await readPayments().catch(() => setError(true));
    setClosed(attempt);
    status.current?.focus();
  };

  const outside = settledOutsideAttempts(order, payments);
  const mayClose = isVisible({ requiredPermission: 'payments:write' }) && payments.some((p) => p.closable);
  return (
    <>
      <Section title={t('orderDetail.payments.title')}>
        {outside !== null ? (
          <Alert className="mb-4">
            <AlertDescription>
              <p>
                {order?.changedAt
                  ? tp(`orderPayments.outside.${outside}On`, { date: formatDateTime(order.changedAt, language) })
                  : tp(`orderPayments.outside.${outside}`)}
              </p>
              {payments.length > 0 ? <p>{tp('orderPayments.outside.attempts')}</p> : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {second && payments[0] ? (
          <Alert variant="warning" className="mb-4">
            <AlertDescription>
              {tp(second.receivedAfter ? `orderPayments.paidAfter_${second.receivedAfter}` : 'orderPayments.paidMoreThanOnce', {
                paid: formatMoney(second.paid, payments[0].currency, language),
                due: formatMoney(second.due, payments[0].currency, language),
                owed: formatMoney(second.owed, payments[0].currency, language),
              })}
            </AlertDescription>
          </Alert>
        ) : null}
        {byHandToo && byHandToo.state !== 'returned' && payments[0] ? (
          <Alert variant="warning" className="mb-4">
            <AlertDescription>
              {tp(`orderPayments.paidByHandToo_${byHandToo.state}`, { paid: formatMoney(byHandToo.paid, payments[0].currency, language) })}
            </AlertDescription>
          </Alert>
        ) : null}
        <p ref={status} role="status" tabIndex={-1} className={closed === null ? 'sr-only' : 'mb-3 text-sm outline-none'}>
          {closed === null ? '' : tp('orderPayments.close.done', { attempt: closed })}
        </p>
        {confirmDialog}
        {payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('orderDetail.payments.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('orderDetail.payments.columns.attempt')}</TableHead>
                <TableHead>{t('orderDetail.payments.columns.amount')}</TableHead>
                <TableHead>{t('orderDetail.payments.columns.status')}</TableHead>
                <TableHead>{t('orderDetail.payments.columns.actionDate')}</TableHead>
                <TableHead>{t('orderDetail.payments.columns.reference')}</TableHead>
                <TableHead>{t('orderDetail.payments.columns.failure')}</TableHead>
                {mayClose ? <TableHead /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {toLedger(payments).map((e) => (
                <TableRow key={e.key}>
                  <TableCell>#{e.attemptNo}</TableCell>
                  <TableCell className="tabular-nums">{formatMoney(e.amount, e.currency, language)}</TableCell>
                  <TableCell>
                    <Badge variant={PAYMENT_STATUS_VARIANT[e.status]}>
                      {t(`orderDetail.paymentStatus.${e.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>{e.at ? formatDateTime(e.at, language) : '—'}</TableCell>
                  <TableCell className="font-mono text-xs">{e.reference ?? '—'}</TableCell>
                  <TableCell className="text-destructive">
                    {e.closedAt ? (
                      <span className="block text-muted-foreground">{tp('orderPayments.closed', { date: formatDateTime(e.closedAt, language) })}</span>
                    ) : null}
                    {e.failure ?? ''}
                    {e.mismatches.map((mismatch, i) => (
                      <span key={i} className="block">
                        {tp('orderPayments.settlementMismatch', {
                          notified: exactAmount(
                            mismatch.notifiedAmount,
                            mismatch.notifiedCurrency,
                            mismatch.expectedCurrency,
                          ),
                          expected: exactAmount(
                            mismatch.expectedAmount,
                            mismatch.expectedCurrency,
                            mismatch.expectedCurrency,
                          ),
                        })}
                      </span>
                    ))}
                  </TableCell>
                  {mayClose ? (
                    <TableCell className="text-right">
                      {e.closes ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={tp('orderPayments.close.actionLabel', { attempt: e.attemptNo })}
                          onClick={() => void close(e.closes!, e.attemptNo)}
                        >
                          {tp('orderPayments.close.action')}
                        </Button>
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      <Section title={t('orderDetail.invoices.title')}>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('orderDetail.invoices.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('orderDetail.invoices.columns.number')}</TableHead>
                <TableHead>{t('orderDetail.invoices.columns.kind')}</TableHead>
                <TableHead>{t('orderDetail.invoices.columns.issuedAt')}</TableHead>
                <TableHead>{t('orderDetail.invoices.columns.total')}</TableHead>
                <TableHead>{t('orderDetail.invoices.columns.status')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((inv) => (
                <TableRow key={inv.id}>
                  <TableCell className="font-medium">{inv.number}</TableCell>
                  <TableCell>{t(`orderDetail.invoices.kind.${inv.kind}`)}</TableCell>
                  <TableCell>{formatDate(documentDayOf(inv), language)}</TableCell>
                  <TableCell className="tabular-nums">{formatMoney(inv.total, inv.currency, language)}</TableCell>
                  <TableCell>
                    <Badge variant={INVOICE_STATUS_VARIANT[inv.status]}>
                      {t(`orderDetail.invoices.status.${inv.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {inv.pdfReady ? (
                      <Button asChild variant="outline" size="sm" className="bg-card">
                        <a href={invoicePdfHref(inv.id)} target="_blank" rel="noreferrer">
                          <FileDown />
                          {t('orderDetail.invoices.download')}
                        </a>
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </>
  );
}

/**
 * The zone renderer loads a contribution through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default OrderPaymentsTab;
