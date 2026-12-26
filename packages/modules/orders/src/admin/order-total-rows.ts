import type { VatSummaryRow } from '@endora-commerce/contracts';

/** The amounts of an order, or of the preview of one being placed, as the API answers them. */
export interface OrderAmounts {
  subtotal: number;
  taxTotal: number;
  discountTotal: number;
  deliveryTotal: number;
  paymentSurcharge?: number;
  /** Issue #904 — the charges' nets and the VAT per rate; `vatRows` is `null` where the order's lines do not reproduce its VAT. */
  deliveryNet?: number;
  paymentSurchargeNet?: number;
  vatRows?: VatSummaryRow[] | null;
  total: number;
}

export interface OrderTotalRow {
  key: string;
  label: string;
  /** Signed: a discount is negative. */
  amount: number;
}

/**
 * The totals of an order in the admin panel (issue #904): the net rows, the VAT
 * per rate, the discount and the gross total, which they make.
 */
export function orderTotalRows(
  order: OrderAmounts,
  t: (key: string, params?: Record<string, string>) => string,
  options: { discountSuffix?: string } = {},
): OrderTotalRow[] {
  const surcharge = order.paymentSurcharge ?? 0;
  return [
    { key: 'subtotal', label: t('orderDetail.totals.subtotal'), amount: order.subtotal },
    { key: 'delivery', label: t('orderDetail.totals.delivery'), amount: order.deliveryNet ?? order.deliveryTotal },
    ...(surcharge > 0
      ? [{ key: 'surcharge', label: t('orderDetail.totals.paymentSurcharge'), amount: order.paymentSurchargeNet ?? surcharge }]
      : []),
    ...(order.vatRows
      ? order.vatRows.map((row) => ({
          key: `vat-${row.taxRate}`,
          label: t('orderDetail.totals.vatAtRate', { rate: `${Number((row.taxRate * 100).toFixed(2))}%` }),
          amount: row.vatAmount,
        }))
      : [{ key: 'vat', label: t('orderDetail.totals.tax'), amount: order.taxTotal }]),
    ...(order.discountTotal > 0
      ? [
          {
            key: 'discount',
            label: `${t('orderDetail.totals.discount')}${options.discountSuffix ?? ''}`,
            amount: -order.discountTotal,
          },
        ]
      : []),
    { key: 'total', label: t('orderDetail.totals.total'), amount: order.total },
  ];
}
