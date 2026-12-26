import { compareDecimals } from '@endora-commerce/contracts';
import type { OrderTotalPreview } from '../api/orders';
import { format } from '../i18n/format';
import type { MessageKey } from '../i18n/messages';

/** The amounts a checkout preview and a placed order both answer. */
export type OrderAmounts = Pick<OrderTotalPreview, 'subtotal' | 'taxTotal' | 'discountTotal' | 'deliveryTotal' | 'total'> & {
  [K in 'paymentSurcharge' | 'subtotalGross' | 'discountNet' | 'deliveryNet' | 'paymentSurchargeNet' | 'vatRows']?: OrderTotalPreview[K] | undefined;
};

export interface OrderTotalRow {
  key: string;
  label: string;
  amount: number;
  kind: 'amount' | 'discount' | 'total' | 'included';
}

/** Which side a buyer reads an order's amounts on: gross only where the shop shows them prices gross only. */
export function amountSide(displayMode: string | null | undefined): 'net' | 'gross' {
  return displayMode === 'gross_only' ? 'gross' : 'net';
}

/**
 * Issue #904 — the summary of an order or of a checkout, on the side the buyer
 * sees prices on. In net: goods, discount, delivery and surcharge net, the VAT per
 * rate, the total gross. In gross: the same rows gross, and under the
 * total the VAT it includes. Either way the rows make the total, and every
 * figure is the backend's; nothing here computes one.
 *
 * A backend older than this answers no gross of the goods: the summary is then
 * the net one, with the charges as they were charged.
 */
export function orderTotalRows(
  order: OrderAmounts,
  options: {
    side: 'net' | 'gross';
    t: (key: MessageKey) => string;
    percent: (rate: number) => string;
    /** The coupon the discount came with, and its gross amount as text: what the buyer was promised off. */
    coupon?: { code: string; amount: string } | undefined;
    totalLabel?: string;
  },
): OrderTotalRow[] {
  const { t } = options;
  const gross = options.side === 'gross' && order.subtotalGross !== undefined;
  const word = t(gross ? 'commerce.common.gross' : 'commerce.common.net');
  const sided = (key: MessageKey, known: boolean): string => (known ? `${t(key)} ${word}` : t(key));
  const vat = (key: MessageKey, kind: OrderTotalRow['kind']): OrderTotalRow[] =>
    order.vatRows
      ? order.vatRows.map((row) => ({
          key: `vat-${row.taxRate}`,
          label: format(t(key), { rate: ` ${options.percent(row.taxRate)}` }),
          amount: row.vatAmount,
          kind,
        }))
      : [{ key: 'vat', label: format(t(key), { rate: '' }), amount: order.taxTotal, kind }];
  const surcharge = order.paymentSurcharge ?? 0;
  const sidesKnown = order.deliveryNet !== undefined;
  // A coupon is worth its gross amount; a buyer who reads net rows is told both.
  const discountLabel = (): string => {
    const { coupon } = options;
    if (!coupon) return sided('commerce.common.discount', gross || order.discountNet !== undefined);
    if (!gross && order.discountNet !== undefined) return format(t('order.totals.discountNetWithCode'), coupon);
    return format(t('commerce.common.discountWithCode'), { code: coupon.code });
  };
  return [
    {
      key: 'subtotal',
      label: sided('order.totals.products', true),
      amount: gross ? order.subtotalGross! : order.subtotal,
      kind: 'amount',
    },
    ...(order.discountTotal > 0
      ? [
          {
            key: 'discount',
            label: discountLabel(),
            amount: gross ? order.discountTotal : order.discountNet ?? order.discountTotal,
            kind: 'discount' as const,
          },
        ]
      : []),
    {
      key: 'delivery',
      label: sided('order.totals.delivery', sidesKnown),
      amount: gross ? order.deliveryTotal : order.deliveryNet ?? order.deliveryTotal,
      kind: 'amount',
    },
    ...(compareDecimals(surcharge, 0) > 0
      ? [
          {
            key: 'surcharge',
            label: sided('order.totals.surcharge', sidesKnown),
            amount: gross ? surcharge : order.paymentSurchargeNet ?? surcharge,
            kind: 'amount' as const,
          },
        ]
      : []),
    ...(gross ? [] : vat('order.totals.vat', 'amount')),
    {
      key: 'total',
      label: options.totalLabel ?? `${t('commerce.common.total')} ${t('commerce.common.gross')}`,
      amount: order.total,
      kind: 'total',
    },
    ...(gross ? vat('order.totals.includingVat', 'included') : []),
  ];
}

/** A VAT rate as the shop writes one: "23%", "5.5%", in Polish "5,5%". */
export function percentIn(locale: string): (rate: number) => string {
  const number = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  return (rate) => number.format(rate);
}
