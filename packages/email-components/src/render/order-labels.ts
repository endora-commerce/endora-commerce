/**
 * Built-in order email UI strings (table headers + totals lines).
 *
 * The strings are the `core` bundle's (`packages/modules/_i18n/i18n/`), under
 * the keys {@link ORDER_LABEL_KEYS} names, so they follow every enabled
 * language and an operator's wording (issue #2457). A caller that can reach the
 * bundle resolves them and hands them in; the English and Polish below are the
 * last tier, for a caller that cannot, and `order-labels-overrides.test.ts`
 * holds them equal to the bundle.
 */

export function isPolishLocale(language: string | null | undefined): boolean {
  return (language ?? '').toLowerCase().startsWith('pl');
}

export interface OrderSummaryColumnLabels {
  sku: string;
  item: string;
  qty: string;
  price: string;
}

export function orderSummaryColumnLabels(
  language: string | null | undefined,
): OrderSummaryColumnLabels {
  if (isPolishLocale(language)) {
    return { sku: 'SKU', item: 'Produkt', qty: 'Ilość', price: 'Cena' };
  }
  return { sku: 'SKU', item: 'Item', qty: 'Qty', price: 'Price' };
}

/** An order's subtotal is net and its total gross, so their labels say so (issue #3253). */
export interface OrderTotalsLabels {
  subtotal: string;
  /** The subtotal's label for a buyer who sees gross prices (issue #904). */
  subtotalGross: string;
  /** The VAT's label; a rate is written after it. */
  tax: string;
  /** Under a gross total, the VAT it includes; a rate is written after it (issue #904). */
  taxIncluded: string;
  /** Written after the delivery's and the surcharge's label, which are net or gross by the buyer (issue #904). */
  net: string;
  gross: string;
  delivery: string;
  paymentSurcharge: string;
  discount: string;
  total: string;
  none: string;
  taxId: string;
}

/**
 * The `core` bundle key of every label field. Pure data: a caller translates
 * each key in the reader's language and hands the answers in.
 */
export const ORDER_LABEL_KEYS = {
  summaryColumns: {
    sku: 'emailComponents.orderSummary.column.sku',
    item: 'emailComponents.orderSummary.column.item',
    qty: 'emailComponents.orderSummary.column.qty',
    price: 'emailComponents.orderSummary.column.price',
  },
  totals: {
    subtotal: 'emailComponents.orderTotals.subtotal',
    subtotalGross: 'emailComponents.orderTotals.subtotalGross',
    tax: 'emailComponents.orderTotals.tax',
    taxIncluded: 'emailComponents.orderTotals.taxIncluded',
    net: 'emailComponents.orderTotals.net',
    gross: 'emailComponents.orderTotals.gross',
    delivery: 'emailComponents.orderTotals.delivery',
    paymentSurcharge: 'emailComponents.orderTotals.paymentSurcharge',
    discount: 'emailComponents.orderTotals.discount',
    total: 'emailComponents.orderTotals.total',
    none: 'emailComponents.orderTotals.none',
    taxId: 'emailComponents.orderTotals.taxId',
  },
} as const satisfies {
  summaryColumns: Record<keyof OrderSummaryColumnLabels, string>;
  totals: Record<keyof OrderTotalsLabels, string>;
};

/** Order labels a caller resolved itself; a field it supplies wins over the built-in one. */
export interface EmailOrderLabelOverrides {
  summaryColumns?: Partial<OrderSummaryColumnLabels>;
}

/** `base` with every field `overrides` supplies (a field supplied as `undefined` is not). */
function mergeOrderLabels<T extends object>(base: T, overrides: Partial<T> | undefined): T {
  if (!overrides) return base;
  const merged = { ...base };
  for (const [field, value] of Object.entries(overrides) as Array<[keyof T, T[keyof T] | undefined]>) {
    if (value !== undefined) merged[field] = value;
  }
  return merged;
}

export function orderTotalsLabels(
  language: string | null | undefined,
  overrides?: Partial<OrderTotalsLabels>,
): OrderTotalsLabels {
  const base: OrderTotalsLabels = isPolishLocale(language)
    ? {
        subtotal: 'Suma częściowa netto',
        subtotalGross: 'Suma częściowa brutto',
        tax: 'VAT',
        taxIncluded: 'w tym VAT',
        net: 'netto',
        gross: 'brutto',
        delivery: 'Dostawa',
        paymentSurcharge: 'Dopłata za płatność',
        discount: 'Rabat',
        total: 'Razem brutto',
        none: 'brak',
        taxId: 'NIP',
      }
    : {
        subtotal: 'Subtotal net',
        subtotalGross: 'Subtotal gross',
        tax: 'Tax',
        taxIncluded: 'including tax',
        net: 'net',
        gross: 'gross',
        delivery: 'Delivery',
        paymentSurcharge: 'Payment surcharge',
        discount: 'Discount',
        total: 'Total gross',
        none: 'none',
        taxId: 'Tax ID',
      };
  return mergeOrderLabels(base, overrides);
}

/** Sample `order.summaryText` for admin HTML preview. */
export function sampleOrderSummaryText(
  language: string | null | undefined,
  labels?: Partial<OrderTotalsLabels>,
): string {
  const L = orderTotalsLabels(language, labels);
  return [
    `  ${L.subtotal}: 100.00 PLN`,
    `  ${L.delivery} ${L.net}: 13.00 PLN`,
    `  ${L.paymentSurcharge} ${L.net}: 2.03 PLN`,
    `  ${L.tax} 23%: 26.46 PLN`,
    `  ${L.total}: 141.49 PLN`,
  ].join('\n');
}

export function sampleOrderDiscountsText(
  language: string | null | undefined,
  labels?: Partial<OrderTotalsLabels>,
): string {
  return `  ${orderTotalsLabels(language, labels).none}`;
}
