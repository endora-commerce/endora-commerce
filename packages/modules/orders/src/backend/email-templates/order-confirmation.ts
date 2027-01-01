import { compareDecimals, decimalProduct, lineNameWithVariant, formatEmailMoney, type VatSummaryRow } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';
import type {
  EmailMailerSendInput,
  OrderTransferDetails,
  PaymentEmailRendererPort,
  ShippingEmailRendererPort,
} from '@endora-commerce/contracts';
import {
  ORDER_LABEL_KEYS,
  orderTotalsLabels,
  type OrderTotalsLabels,
} from '@endora-commerce/email-components/render/order-labels';
import {
  fillPlaceholders,
  ORDERS_PROSE_EN,
  ordersProseTable,
  type OrdersProseKey,
  type OrdersTranslate,
} from '../orders-prose.js';
import { paymentSurchargeOf } from '../payment-surcharge.js';
import { ORDER_EMAIL_LINES_SHOWN, type OrderMoreLines } from './order-more-lines.js';

/**
 * Order-confirmation e-mail (feature 034). Sent after a successful checkout.
 * Contains: the ordered products with amounts, the delivery method + cost, the
 * payment method with any additional payment cost, the applied discounts, the
 * order total summary, and the billing + shipping addresses.
 *
 * Pure builder → `EmailMailerSendInput`.
 *
 * **Feature 075 — the two adapter renderers arrive as ports.** This builder used
 * to import `payments`' and `shipments`' renderer resolvers and call the
 * functions they returned, which is two modules' internals named inside an
 * e-mail template. It now takes the two published renderer contracts; the caller
 * supplies `paymentEmailRendererPort` / `shippingEmailRendererPort` when those
 * modules are effectively present, so a gateway's own wording still reaches the
 * message and this file knows nothing about either module.
 */
export interface OrderConfirmationRenderers {
  /** `payments`' `paymentEmailRendererPort`, or the no-gateway baseline. */
  readonly payment: PaymentEmailRendererPort;
  /** `shipments`' `shippingEmailRendererPort`, or the no-carrier baseline. */
  readonly shipping: ShippingEmailRendererPort;
}

export interface OrderConfirmationAddress {
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone?: string | null;
  /** Billing snapshot only — company name + tax-id captured at placement. */
  companyName?: string | null;
  taxId?: string | null;
}

export interface BuildOrderConfirmationEmailInput {
  to: string;
  /** Content language (channel default); drives built-in totals/address labels. */
  language?: string;
  order: {
    id: string;
    /** Feature 036 — customer-facing business Order ID used in the e-mail. */
    businessId: string;
    deliveryMethodSnapshot: { code: string; name: string; cost: number };
    paymentMethodSnapshot: {
      code: string;
      name: string;
      kind: string;
      adapter?: string;
      additionalPrice?: number;
    };
    /** Issue #905 — where a consumer withdraws from the order; empty for anybody else. */
    withdrawalUrl?: string;
    /** Adapter's e-mail renderer key (adapter.renderers.email), resolved by the caller. */
    paymentRendererKey: string | null;
    /** How to pay an order that awaits a bank transfer (issue #3302); absent for any other. */
    transfer?: OrderTransferDetails | null;
    /** Shipping adapter's e-mail renderer key (feature 035), resolved by the caller. */
    shippingRendererKey?: string | null;
    subtotal: string;
    taxTotal: string;
    discountTotal: string;
    deliveryTotal: string;
    total: string;
    /**
     * Issue #904 — the side the buyer sees prices on, and the other side of each
     * amount (`orderAmountRows`): net rows with the VAT per rate, or gross rows
     * with the VAT they include under the total.
     */
    side: 'net' | 'gross';
    subtotalGross: number;
    discountNet: number;
    deliveryNet: number;
    paymentSurchargeNet: number;
    /** `null`: the order's lines do not reproduce its VAT, so `taxTotal` stands alone. */
    vatRows: readonly VatSummaryRow[] | null;
    currency: string;
    promotionCode?: string | null;
    deliveryAddress: OrderConfirmationAddress;
    billingAddress: OrderConfirmationAddress;
  };
  /** Set when the e-mail shows only the first lines (issue #3670); absent, it shows them all. */
  moreLines?: OrderMoreLines | null;
  /** Every line of the order, also when the e-mail shows only the first. */
  items: Array<{
    productSnapshot: { sku: string; name: string };
    /** Issue #3558 — the variant ordered: its label follows the product's name, and its SKU stands for the product's. */
    variantSnapshot?: { sku: string; label: string } | null;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
  }>;
}

function formatAddress(a: OrderConfirmationAddress, labels: OrderTotalsLabels): string {
  const lines: string[] = [];
  if (a.companyName) lines.push(a.companyName);
  if (a.taxId) lines.push(`${labels.taxId}: ${a.taxId}`);
  lines.push(a.recipientName, a.street, `${a.postalCode} ${a.city}`, a.country);
  if (a.phone) lines.push(`tel. ${a.phone}`);
  return lines.map((l) => `  ${l}`).join('\n');
}

/**
 * The payment method and, under it, how to pay by transfer (issue #3302). They share one variable
 * so that a shop which has edited its template gets the details without editing it again.
 */
function paymentText(
  order: BuildOrderConfirmationEmailInput['order'],
  renderers: OrderConfirmationRenderers,
  prose: OrderConfirmationProse,
  language: string | undefined,
): string {
  const line = renderers.payment.render(order.paymentRendererKey, {
    name: order.paymentMethodSnapshot.name,
    kind: order.paymentMethodSnapshot.kind,
    additionalPrice: paymentSurchargeOf(order),
    currency: order.currency,
    ...(language ? { language } : {}),
  });
  const { transfer } = order;
  if (!transfer) return line;
  if (transfer.kind === 'sent_by_shop') return `${line}\n${prose['email.orderConfirmation.transfer.sentByShop']}`;
  if (transfer.kind === 'proforma') {
    return `${line}\n${fillPlaceholders(prose['email.orderConfirmation.transfer.proforma'], { number: transfer.number })}`;
  }
  const rows: ReadonlyArray<readonly [string, string]> = [
    [prose['email.orderConfirmation.transfer.bankAccount'], transfer.bankAccount],
    [prose['email.orderConfirmation.transfer.bankName'], transfer.bankName],
    [prose['email.orderConfirmation.transfer.swift'], transfer.swift],
    [prose['email.orderConfirmation.transfer.title'], transfer.title],
    [prose['email.orderConfirmation.transfer.amount'], formatEmailMoney(order.total, order.currency, language)],
  ];
  return [
    line,
    prose['email.orderConfirmation.transfer.account'],
    ...rows.filter(([, value]) => value).map(([label, value]) => `  ${label}: ${value}`),
  ].join('\n');
}

function buildSummaryLines(
  order: BuildOrderConfirmationEmailInput['order'],
  labels: OrderTotalsLabels,
  language: string | undefined,
): string[] {
  const currency = order.currency;
  const discountTotal = Number(order.discountTotal);
  const gross = order.side === 'gross';
  const side = gross ? labels.gross : labels.net;
  const vatLines = (label: string): string[] =>
    order.vatRows
      ? order.vatRows.map((row) => `  ${label} ${percent(row.taxRate)}: ${formatEmailMoney(row.vatAmount, currency, language)}`)
      : [`  ${label}: ${formatEmailMoney(order.taxTotal, currency, language)}`];
  const summaryLines = [
    gross
      ? `  ${labels.subtotalGross}: ${formatEmailMoney(order.subtotalGross, currency, language)}`
      : `  ${labels.subtotal}: ${formatEmailMoney(order.subtotal, currency, language)}`,
    ...(discountTotal > 0
      ? [`  ${labels.discount} ${side}: -${formatEmailMoney(gross ? discountTotal : order.discountNet, currency, language)}`]
      : []),
    `  ${labels.delivery} ${side}: ${formatEmailMoney(gross ? order.deliveryTotal : order.deliveryNet, currency, language)}`,
  ];
  const paymentSurcharge = paymentSurchargeOf(order);
  if (paymentSurcharge > 0) {
    summaryLines.push(
      `  ${labels.paymentSurcharge} ${side}: ${formatEmailMoney(gross ? paymentSurcharge : order.paymentSurchargeNet, currency, language)}`,
    );
  }
  if (!gross) summaryLines.push(...vatLines(labels.tax));
  summaryLines.push(`  ${labels.total}: ${formatEmailMoney(order.total, currency, language)}`);
  if (gross) summaryLines.push(...vatLines(labels.taxIncluded));
  return summaryLines;
}

/** A VAT rate, a fraction, in per cent: `23%`, `5.5%`. */
function percent(rate: number): string {
  return `${Number(decimalProduct(rate, 100))}%`;
}

/**
 * The applied discounts, `null` when there is none. A promotion that made the
 * delivery free took nothing off the goods — the delivery line shows it — so its
 * code stands without an amount (issue #904). The amount is what the promotion
 * takes off the price paid, gross, and says so to a buyer whose summary states
 * the discount net (issue #926).
 */
function discountLine(
  order: BuildOrderConfirmationEmailInput['order'],
  labels: OrderTotalsLabels,
  language: string | undefined,
): string | null {
  const word = order.side === 'net' ? ` ${labels.gross}` : '';
  const amount =
    compareDecimals(order.discountTotal, 0) > 0 ? `-${formatEmailMoney(order.discountTotal, order.currency, language)}${word}` : null;
  const parts = [order.promotionCode, amount].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? `  ${parts.join(': ')}` : null;
}

/**
 * Feature 047 — builds the variable bundle for the admin-editable
 * `order_confirmation` template. Reuses the exact same formatting (money,
 * addresses, payment/shipping renderers) as the legacy builder so the default
 * template renders output equivalent to today's email (SC-003).
 */
export function buildOrderConfirmationVariables(
  input: BuildOrderConfirmationEmailInput & { customerFirstName?: string },
  renderers: OrderConfirmationRenderers,
  /** The totals and address labels in the e-mail's language ({@link resolveOrderTotalsLabels}). */
  labels: OrderTotalsLabels = orderTotalsLabels(input.language),
  /** The sentences in the e-mail's language; read only for an order that awaits a transfer. */
  prose: OrderConfirmationProse = ORDER_CONFIRMATION_PROSE_EN,
): Record<string, unknown> {
  const { order, items } = input;
  const currency = order.currency;

  const paymentLine = paymentText(order, renderers, prose, input.language);
  const shippingLine = renderers.shipping.render(order.shippingRendererKey ?? null, {
    name: order.deliveryMethodSnapshot.name,
    cost: Number(order.deliveryTotal),
    currency,
    ...(input.language ? { language: input.language } : {}),
  });

  const { moreLines } = input;
  const withdrawalUrl = order.withdrawalUrl ?? '';
  const manyLines = items.length > ORDER_EMAIL_LINES_SHOWN;
  const lines = items.map((it) => ({
    name: lineNameWithVariant(it.productSnapshot.name, it.variantSnapshot?.label),
    sku: it.variantSnapshot?.sku ?? it.productSnapshot.sku,
    // The same, each on its own, for a template that prints them apart (issue #3558).
    productName: it.productSnapshot.name,
    productSku: it.productSnapshot.sku,
    variantLabel: it.variantSnapshot?.label ?? '',
    quantity: it.quantity,
    unitPrice: formatEmailMoney(it.unitPrice, currency, input.language, { unitPrice: true }),
    lineTotal: formatEmailMoney(it.lineTotal, currency, input.language),
    /** Alias used by EmailOrderSummary price column. */
    price: formatEmailMoney(it.lineTotal, currency, input.language),
  }));

  const discountsText = discountLine(order, labels, input.language) ?? `  ${labels.none}`;

  return {
    order: {
      businessId: order.businessId,
      // Always the address, for a text that places the button itself.
      withdrawalUrl,
      // Where the shipped text has it: above the lines when they are too many for a mail program to
      // show what stands below them (issue #3670), else at the end. Never both.
      withdrawalUrlAboveItems: manyLines ? withdrawalUrl : '',
      withdrawalUrlBelowItems: manyLines ? '' : withdrawalUrl,
      currency,
      shippingLine,
      paymentLine,
      discountsText,
      summaryText: buildSummaryLines(order, labels, input.language).join('\n'),
      shippingAddressText: formatAddress(order.deliveryAddress, labels),
      billingAddressText: formatAddress(order.billingAddress, labels),
      // Always every line: a template may loop over it by hand.
      items: lines,
      // What the *Order summary* block shows instead on a long order (issue #3670).
      firstItems: moreLines ? lines.slice(0, ORDER_EMAIL_LINES_SHOWN) : [],
      moreItemsCount: moreLines ? lines.length - ORDER_EMAIL_LINES_SHOWN : 0,
      moreItemsText: moreLines?.text ?? '',
      moreItemsLinkText: moreLines?.linkText ?? '',
      moreItemsUrl: moreLines?.url ?? '',
    },
    customer: { firstName: input.customerFirstName ?? '' },
  };
}

const ORDER_CONFIRMATION_KEYS = (Object.keys(ORDERS_PROSE_EN) as OrdersProseKey[]).filter(
  (key): key is Extract<OrdersProseKey, `email.orderConfirmation.${string}`> =>
    key.startsWith('email.orderConfirmation.'),
);

/** The sentences of the in-code order confirmation, as templates in one language. */
export type OrderConfirmationProse = Readonly<
  Record<(typeof ORDER_CONFIRMATION_KEYS)[number], string>
>;

/** The sentences in English — what the builder writes when it is handed none. */
export const ORDER_CONFIRMATION_PROSE_EN: OrderConfirmationProse = Object.fromEntries(
  ORDER_CONFIRMATION_KEYS.map((key) => [key, ORDERS_PROSE_EN[key]]),
) as OrderConfirmationProse;

/**
 * The sentences in `language` — the order's content language, a BCP-47 tag —
 * from this module's bundle, English where it cannot answer (issue #95). The
 * tag is read as its primary language when that is an enabled translation
 * language, else as English (issue #2457).
 */
export function resolveOrderConfirmationProse(
  translate: OrdersTranslate | undefined,
  language: string | undefined,
  /** The order's sales channel: the buyer's wording (spec 206, FR-008 c). */
  salesChannelId?: string | null,
): Promise<OrderConfirmationProse> {
  return ordersProseTable(
    translate,
    ORDER_CONFIRMATION_KEYS,
    messageLanguageOf(language),
    salesChannelId === undefined ? undefined : { channel: salesChannelId },
  );
}

/**
 * The totals and address labels in `language` — the order's content language,
 * a BCP-47 tag — from the `core` bundle on the order's sales channel, read as
 * {@link resolveOrderConfirmationProse} reads the sentences (issue #2457). A key
 * the bundle cannot answer, a translate that throws and no translate at all
 * leave `email-components`' built-in label standing for that key.
 */
export async function resolveOrderTotalsLabels(
  /** `_i18n`'s `adminI18nService.translate`, bound to the `core` bundle. */
  translateCore: OrdersTranslate | undefined,
  language: string | undefined,
  /** The order's sales channel: the buyer's wording (spec 206, FR-008 c). */
  salesChannelId?: string | null,
): Promise<OrderTotalsLabels> {
  const labels = orderTotalsLabels(language);
  if (!translateCore) return labels;
  const bundleLanguage = messageLanguageOf(language);
  const options = salesChannelId === undefined ? undefined : { channel: salesChannelId };
  // One at a time, for `ordersProseTable`'s reason: each lookup is a read of
  // `_i18n`'s bundle table.
  for (const field of Object.keys(ORDER_LABEL_KEYS.totals) as Array<keyof OrderTotalsLabels>) {
    const key = ORDER_LABEL_KEYS.totals[field];
    try {
      const text = await translateCore(key, bundleLanguage, undefined, options);
      if (text !== `core.${key}` && text !== '') labels[field] = text;
    } catch {
      // The built-in label is the answer to an unreachable bundle.
    }
  }
  return labels;
}

/**
 * `prose` carries the sentences in the e-mail's language
 * ({@link resolveOrderConfirmationProse}); `labels` the totals and address
 * labels ({@link resolveOrderTotalsLabels}), `email-components`' built-in ones
 * for `input.language` when absent.
 */
export function buildOrderConfirmationEmail(
  input: BuildOrderConfirmationEmailInput,
  renderers: OrderConfirmationRenderers,
  prose: OrderConfirmationProse = ORDER_CONFIRMATION_PROSE_EN,
  labels: OrderTotalsLabels = orderTotalsLabels(input.language),
): EmailMailerSendInput {
  const { order, items, moreLines } = input;
  const currency = order.currency;

  const productLines = (moreLines ? items.slice(0, ORDER_EMAIL_LINES_SHOWN) : items).map(
    (it) =>
      `  ${it.quantity} × ${lineNameWithVariant(it.productSnapshot.name, it.variantSnapshot?.label)} (${it.variantSnapshot?.sku ?? it.productSnapshot.sku}) — ${formatEmailMoney(it.lineTotal, currency, input.language)}`,
  );
  if (moreLines) {
    productLines.push(`  ${moreLines.text}${moreLines.url ? ` ${moreLines.linkText}: ${moreLines.url}` : ''}`);
  }

  const paymentLine = paymentText(order, renderers, prose, input.language);

  // Feature 035 — render the shipping line through the shipping-email renderer
  // registry (adapter renderer or platform default), mirroring the payment line.
  const shippingLine = renderers.shipping.render(order.shippingRendererKey ?? null, {
    name: order.deliveryMethodSnapshot.name,
    cost: Number(order.deliveryTotal),
    currency,
    ...(input.language ? { language: input.language } : {}),
  });

  const summary = buildSummaryLines(order, labels, input.language);

  const discountSection = [``, prose['email.orderConfirmation.discounts'], discountLine(order, labels, input.language) ?? `  ${labels.none}`];

  const text = [
    prose['email.orderConfirmation.thanks'],
    ``,
    fillPlaceholders(prose['email.orderConfirmation.order'], { businessId: order.businessId }),
    ``,
    prose['email.orderConfirmation.products'],
    ...productLines,
    ``,
    fillPlaceholders(prose['email.orderConfirmation.deliveryMethod'], { line: shippingLine }),
    fillPlaceholders(prose['email.orderConfirmation.paymentMethod'], { line: paymentLine }),
    ...discountSection,
    ``,
    prose['email.orderConfirmation.summary'],
    ...summary,
    ``,
    prose['email.orderConfirmation.shippingAddress'],
    formatAddress(order.deliveryAddress, labels),
    ``,
    prose['email.orderConfirmation.billingAddress'],
    formatAddress(order.billingAddress, labels),
  ].join('\n');

  return {
    messageId: `order_confirmation:${order.id}`,
    to: input.to,
    subject: fillPlaceholders(prose['email.orderConfirmation.subject'], {
      businessId: order.businessId,
    }),
    text,
    meta: {
      kind: 'order_confirmation',
      orderId: order.id,
      total: Number(order.total),
      currency,
      paymentMethod: order.paymentMethodSnapshot.code,
      deliveryMethod: order.deliveryMethodSnapshot.code,
    },
  };
}
