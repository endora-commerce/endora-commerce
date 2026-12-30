'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { compareDecimals, decimalDifference, decimalSum, lineAmountHalfUp } from '@endora-commerce/contracts';
import type { CartItem, CartSummary } from '../../lib/api/cart';
import type { CreditLimitView } from '../../lib/api/credit-limit';
import type { OrderTotalPreview } from '../../lib/api/orders';
import { canPlaceOrder, checkoutBelowMinimumRows, type CheckoutBelowMinimumLine } from '../../lib/cartMinimum';
import { currencyMismatchText, type CheckoutCurrencyMismatch } from '../../lib/checkout/currency-mismatch';
import { blockTitle, placeOrderBlock } from '../../lib/checkout/place-order-gate';
import { commerceApiErrorKey } from '../../lib/commerce-errors';
import { format } from '../../lib/i18n/format';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import type { MessageKey } from '../../lib/i18n/messages';
import { formatMoney } from '../../lib/i18n/money';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { orderTotalRows, percentIn } from '../../lib/orders/total-rows';
import { formatCount } from '../../lib/orderMinimum';
import { BelowMinimumSummary } from './BelowMinimumSummary';
import { useCheckoutSubmitGuard } from './CheckoutForm';
import { useCheckoutCoupon } from './CouponField';
import { PlaceOrderButton } from './PlaceOrderButton';
import { PAYMENT_OPTIONS_CHANGED } from './PaymentMethods';
import { QuotePayerNotice } from './QuotePayerNotice';
import { QuoteValidityNotice } from './QuoteValidityNotice';
import { TableScroll } from '../TableScroll';

export interface PreviewSelection {
  deliveryMethodId: string;
  paymentMethodId: string;
  payerOrganizationId: string;
  billingAddressId: string;
}

export type CheckoutPreview =
  | { kind: 'ready'; totals: OrderTotalPreview }
  | { kind: 'currency-mismatch'; detail: CheckoutCurrencyMismatch | null }
  | { kind: 'product-refusal'; code: 'CART_PRODUCT_UNPRICED' | 'PRODUCT_NOT_FOUND' }
  | { kind: 'idle' | 'checking' | 'unavailable' };

/** Issue #3654 — the last order was refused, because it costs more than this review showed. */
export interface RefusedTotal {
  /** The sentence with what the order cost then, and the one without a figure. */
  text: string;
  bare: string;
  /** What the order cost then; `null` when the address did not hold an amount and a currency. */
  now: { amount: number; currency: string } | null;
}

export type CheckoutPreviewAction = (selection: PreviewSelection) => Promise<CheckoutPreview>;
export interface InitialCheckoutPreview { selection: PreviewSelection; result: CheckoutPreview }
type ReviewItem = Pick<CartItem, 'id' | 'productId' | 'quantity' | 'unitPrice' | 'displayName' | 'productName' | 'productSku' | 'variantSku' | 'variantLabel' | 'unavailable' | 'unavailableReason' | 'orderableQuantity' | 'belowMinimum' | 'lineGross'>;
type ReviewCart = Pick<CartSummary, 'subtotal' | 'discount' | 'grandTotal'> & {
  items: readonly ReviewItem[];
  /** What the discount takes off the net subtotal; absent on an older backend. */
  discountNet?: number;
};

const PREVIEW_FIELDS = new Set([
  'deliveryMethodId', 'paymentMethodId', 'payerOrganizationId', 'payerBillingAddressId',
  'billingSameAsShipping', 'billingMode', 'billingAddressId', 'shippingMode', 'deliveryAddressId',
]);

function readSelection(data: FormData): PreviewSelection {
  const read = (name: string) => {
    const value = data.get(name);
    return typeof value === 'string' ? value : '';
  };
  const payerOrganizationId = read('payerOrganizationId').trim();
  return {
    payerOrganizationId,
    deliveryMethodId: read('deliveryMethodId'),
    paymentMethodId: read('paymentMethodId'),
    billingAddressId: (payerOrganizationId ? read('payerBillingAddressId')
      : data.has('billingSameAsShipping') ? read('deliveryAddressId') : read('billingAddressId')).trim(),
  };
}

function sameSelection(left: PreviewSelection, right: PreviewSelection): boolean {
  return left.deliveryMethodId === right.deliveryMethodId && left.paymentMethodId === right.paymentMethodId &&
    left.payerOrganizationId === right.payerOrganizationId && left.billingAddressId === right.billingAddressId;
}

function cartMinimums(cart: ReviewCart): CheckoutBelowMinimumLine[] {
  const lines: CheckoutBelowMinimumLine[] = [];
  for (const item of cart.items) {
    if (item.unavailable === true) {
      lines.push({ cartItemId: item.id, productId: item.productId, kind: 'product_unavailable' });
    } else if (item.belowMinimum) {
      lines.push({ cartItemId: item.id, productId: item.productId, ...item.belowMinimum });
    }
  }
  return lines;
}

/** The preview's lines and the cart's own refusals: a line the cart will not order is not offered here either. */
function withCartRefusals(lines: readonly CheckoutBelowMinimumLine[], cart: ReviewCart): CheckoutBelowMinimumLine[] {
  const named = new Set(lines.map((line) => line.cartItemId));
  return [...lines, ...cartMinimums(cart).filter((line) => line.kind === 'product_unavailable' && !named.has(line.cartItemId))];
}

const absDecimal = (value: string): string => value.replace(/^-/, '');

/** One preview for the review, payer totals and placement gate, read from the existing checkout form. */
export function CheckoutReview({
  action, initial, cart, locale, deliveryMethodCount, canTransact, placeOrderKey, moderationMessage,
  quoteRequestsPresent, creditLimit, creditSummary, buyerCreditMethodIds = [], payerCredits = {}, side = 'net',
  initialPaymentNotice = null, refusedTotal = null,
}: {
  action: CheckoutPreviewAction;
  initial: InitialCheckoutPreview;
  cart: ReviewCart;
  locale: string;
  deliveryMethodCount: number;
  canTransact: boolean;
  /** The order button's message key, by who buys (`placeOrderLabelKey`). */
  placeOrderKey: MessageKey;
  moderationMessage: string | null;
  quoteRequestsPresent: boolean;
  creditLimit: Pick<CreditLimitView, 'availableAmount' | 'currency'> | null;
  creditSummary?: ReactNode;
  buyerCreditMethodIds?: readonly string[];
  /** Issue #3380 — by payer: its available credit and the payment methods that draw on it. */
  payerCredits?: Readonly<Record<string, { availableAmount: number; currency: string; methodIds: readonly string[] }>>;
  /** The side the shop shows this buyer prices on: gross where it shows them gross only. */
  side?: 'net' | 'gross';
  initialPaymentNotice?: string | null;
  refusedTotal?: RefusedTotal | null;
}): ReactNode {
  const t = useTranslator(locale);
  const anchor = useRef<HTMLDivElement>(null);
  const { pending: couponPending, state: coupon } = useCheckoutCoupon();
  const cartRevision = coupon?.cartRevision ?? 0;
  const previous = useRef({ initial, cartRevision });
  const invalidatedInitial = useRef<InitialCheckoutPreview | null>(null);
  const [updated, setUpdated] = useState<{
    initial: InitialCheckoutPreview; cartRevision: number; selection: PreviewSelection; result: CheckoutPreview;
  } | null>(null);
  const { selection, result } = updated?.initial === initial && updated.cartRevision === cartRevision ? updated : initial;

  useLayoutEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return undefined;
    // A coupon action can settle before the refreshed page is committed. In that
    // case the old initial preview is no longer evidence for any selection.
    if (previous.current.initial === initial && previous.current.cartRevision !== cartRevision) {
      invalidatedInitial.current = initial;
    }
    previous.current = { initial, cartRevision };
    let lastSelection = invalidatedInitial.current === initial ? null : initial.selection;
    let request = 0;
    let active = true;
    let queued = false;
    const show = (selection: PreviewSelection, result: CheckoutPreview) => setUpdated({ initial, cartRevision, selection, result });
    const check = () => {
      queued = false;
      if (!active) return;
      const choices = readSelection(new FormData(form));
      if (lastSelection && sameSelection(choices, lastSelection)) return;
      lastSelection = choices;
      const ticket = ++request;
      if (!choices.deliveryMethodId || !choices.paymentMethodId) {
        show(choices, { kind: 'idle' });
        return;
      }
      show(choices, { kind: 'checking' });
      const settle = (reply: CheckoutPreview) => {
        if (!active || ticket !== request) return;
        if (sameSelection(choices, readSelection(new FormData(form)))) show(choices, reply);
        else check();
      };
      void action(choices).then(
        settle,
        () => settle({ kind: 'unavailable' }),
      );
    };
    const recheck = () => {
      // Let the payer/address controls commit before reading their dependent fields.
      if (!queued) {
        queued = true;
        queueMicrotask(check);
      }
    };
    const onChange = (event: Event) => {
      const target = event.target;
      if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) && PREVIEW_FIELDS.has(target.name)) recheck();
    };
    form.addEventListener('change', onChange);
    form.addEventListener(PAYMENT_OPTIONS_CHANGED, recheck);
    check();
    return () => {
      active = false;
      form.removeEventListener('change', onChange);
      form.removeEventListener(PAYMENT_OPTIONS_CHANGED, recheck);
    };
  }, [action, initial, cartRevision]);

  const totals = result.kind === 'ready' ? result.totals : null;
  const lines = totals ? withCartRefusals(totals.belowMinimumLines ?? [], cart) : cartMinimums(cart);
  const quote = totals?.quoteCommitmentRefusal ?? null;
  // Issue #3309 — the payer the quote names: refused, or not the one this page shows any more.
  const namedPayer = totals?.quotePayer ?? null;
  const quotePayer = namedPayer === null ? null
    : namedPayer.refusal ?? ((namedPayer.payerOrganizationId ?? '') === selection.payerOrganizationId ? null : 'mismatch');
  const isPayer = Boolean(selection.payerOrganizationId);
  const estimate = !isPayer && !selection.billingAddressId;
  const usesBuyerCredit = !isPayer && buyerCreditMethodIds.includes(selection.paymentMethodId);
  const payerCredit = isPayer ? payerCredits[selection.payerOrganizationId] : undefined;
  const usesPayerCredit = payerCredit?.methodIds.includes(selection.paymentMethodId) ?? false;
  // Without a selected saved billing address, the preview uses the registered
  // country and its gross is only an estimate; placement uses the submitted country.
  const overLimit = !estimate && totals && creditLimit && totals.currency === creditLimit.currency &&
    compareDecimals(totals.total, creditLimit.availableAmount) > 0;
  const buyerCreditRefusal = totals && usesBuyerCredit && (
    !creditLimit ? t('commerce.error.CREDIT_LIMIT_NOT_GRANTED')
      : totals.currency !== creditLimit.currency ? t('commerce.error.CURRENCY_MISMATCH')
        : overLimit ? t('commerce.error.LIMIT_INSUFFICIENT') : null
  );
  const payerCreditRefusal = totals && payerCredit && usesPayerCredit && (
    totals.currency !== payerCredit.currency ? t('checkout.payer.creditCurrency')
      : compareDecimals(totals.total, payerCredit.availableAmount) > 0 ? t('checkout.payer.creditInsufficient') : null
  );
  const creditRefusal = buyerCreditRefusal || payerCreditRefusal;
  const unavailableKey = isPayer ? 'checkout.payer.totalsUnavailable' : 'commerce.checkout.previewUnavailable';
  const checking = couponPending || result.kind === 'checking';
  const notice = checking ? t('commerce.checkout.previewChecking')
    : result.kind === 'currency-mismatch'
    ? result.detail ? currencyMismatchText(result.detail, t) : t('commerce.checkout.currencyPreviewMismatch')
    : result.kind === 'product-refusal' ? t(commerceApiErrorKey(result.code) ?? unavailableKey)
    : result.kind === 'unavailable' ? t(unavailableKey)
    : creditRefusal || (deliveryMethodCount === 0 ? t('commerce.checkout.currencyNoDelivery') : null);
  // The refusal is about the choices the page opened with. Its figure is told only while the summary
  // shows the same total, or can show none.
  const refused = refusedTotal !== null && sameSelection(selection, initial.selection) ? refusedTotal : null;
  const refusedNow = refused?.now ?? null;
  const tellsRefused = refusedNow !== null && (totals
    ? totals.currency === refusedNow.currency && compareDecimals(totals.total, refusedNow.amount) === 0
    : result.kind === 'unavailable');
  const told = checking ? null
    : totals ? { amount: totals.total, currency: totals.currency }
      : tellsRefused ? refusedNow : null;
  const block = placeOrderBlock({
    canTransact, deliveryMethodCount, paymentMethodCount: selection.paymentMethodId ? 1 : 0,
    belowMinimum: !canPlaceOrder({ belowMinimumLines: lines }), quoteEnded: quote !== null,
    quotePayerRefused: quotePayer !== null,
  });
  // A preview that could not be read stops nobody, a named payer included: placement checks the amounts.
  const previewBlocksPlacement = checking || result.kind === 'currency-mismatch' || result.kind === 'product-refusal' ||
    (result.kind !== 'unavailable' && (!totals || Boolean(creditRefusal)));
  const blocked = block ?? (previewBlocksPlacement ? 'preview' : null);
  useCheckoutSubmitGuard((data) => blocked === null && sameSelection(selection, readSelection(data)));
  const blockedBy = block === 'below-minimum' ? 'checkout-below-minimum'
    : block === 'quote-ended' ? 'checkout-quote-ended' : block === 'quote-payer' ? 'checkout-quote-payer' : blocked === 'preview' && notice ? 'checkout-preview-status' : undefined;

  // Keep the non-orderable, no-method review as a cart snapshot, never as a
  // fallback for a refused preview or a mixture of stored currencies.
  const snapshot = result.kind === 'idle' && !selection.payerOrganizationId &&
    cart.items.every((item) => item.unitPrice.currency === cart.subtotal.currency) &&
    (!cart.discount || cart.discount.currency === cart.subtotal.currency) &&
    (!cart.grandTotal || cart.grandTotal.currency === cart.subtotal.currency) ? cart : null;
  // Preview subtotal is the sum of rounded line nets, before order-level adjustments.
  const previewLineAmountsMatch = totals !== null && !checking && totals.currency === cart.subtotal.currency &&
    cart.items.every((item) => item.unitPrice.currency === totals.currency) &&
    compareDecimals(decimalSum(...cart.items.map((item) => lineAmountHalfUp(item.unitPrice.amount, item.quantity))), totals.subtotal) === 0;
  const currency = totals?.currency ?? snapshot?.subtotal.currency;
  const subtotal = !checking ? totals?.subtotal ?? snapshot?.subtotal.amount : undefined;
  const snapshotDiscount = snapshot?.discountNet ?? snapshot?.discount?.amount ?? 0;
  const creditTotal = totals?.total ?? snapshot?.subtotal.amount;
  const money = (amount: number, code: string) => formatMoney(amount, code, locale);
  const snapshotDiscountLabel = !cart.discount?.code ? t('commerce.common.discount')
    : cart.discountNet === undefined ? format(t('commerce.common.discountWithCode'), { code: cart.discount.code })
      : format(t('commerce.common.discountWithCodeGross'), { code: cart.discount.code, amount: money(cart.discount.amount, cart.discount.currency) });
  // The cart's own line grosses, for a buyer who sees gross prices, while they are
  // the grosses the preview prices: a delivery abroad can change the VAT rate.
  // Each is rounded alone and the VAT once per rate, so a grosz per line may differ.
  const lineGrosses = side === 'gross' && cart.items.every((item) => item.lineGross?.currency === currency) &&
    (!totals || (totals.subtotalGross !== undefined &&
      compareDecimals(
        absDecimal(decimalDifference(decimalSum(...cart.items.map((item) => item.lineGross!.amount)), totals.subtotalGross)),
        Number((cart.items.length * 0.01).toFixed(2)),
      ) <= 0));
  const lineMoney = (item: ReviewItem) => {
    // Where the shop shows gross prices only, each amount says which it is (issue #3291).
    if (lineGrosses && item.lineGross) {
      return format(t('commerce.checkout.lineAmountGross'), { amount: money(item.lineGross.amount, item.lineGross.currency) });
    }
    const amount = money(Number(lineAmountHalfUp(item.unitPrice.amount, item.quantity)), item.unitPrice.currency);
    return side === 'gross' ? format(t('commerce.checkout.lineAmountNet'), { amount }) : amount;
  };

  return (
    <div ref={anchor}>
      {initialPaymentNotice && selection.payerOrganizationId === initial.selection.payerOrganizationId
        ? <p role="alert" className="b2b-auth__hint">{initialPaymentNotice}</p> : null}
      <QuoteValidityNotice id="checkout-quote-ended" refusal={quote} locale={locale} quoteRequestsPresent={quoteRequestsPresent} t={t} />
      <QuotePayerNotice id="checkout-quote-payer" refusal={quote === null ? quotePayer : null} locale={locale} t={t} />
      <BelowMinimumSummary id="checkout-below-minimum" rows={checkoutBelowMinimumRows(lines, cart.items, locale)} locale={locale} t={t} />
      <div aria-live="polite">{checking ? <p id="checkout-preview-status" className="b2b-auth__hint">{notice}</p> : null}</div>
      {creditSummary && creditLimit && currency && !isPayer && !checking ? (
        <div className="mt-[16px]">
          {creditSummary}
          {!creditRefusal && currency === creditLimit.currency && creditTotal !== undefined && creditLimit.availableAmount < creditTotal ? (
            <p className="b2b-auth__hint">{format(t('commerce.checkout.creditExceeded'), { total: money(creditTotal, currency) })}</p>
          ) : null}
        </div>
      ) : null}

      <h3 className="mt-[16px]">{t('commerce.checkout.review')}</h3>
      <TableScroll label={t('commerce.checkout.review')}>
        <table className="b2b-account__table">
          <tbody>
            {cart.items.map((item) => (
              <tr key={item.id}>
                <td style={{ fontFamily: 'var(--font-sans)' }}>
                  <div>{item.displayName || item.productName || item.productId}</div>
                  {item.variantLabel ? <div className="text-[12px] text-fg-soft [overflow-wrap:anywhere]">{item.variantLabel}</div> : null}
                  {(item.variantSku ?? item.productSku) ? (
                    <div className="font-mono text-[11px] uppercase text-muted">{item.variantSku ?? item.productSku}</div>
                  ) : null}
                </td>
                <td className="text-right">{format(t('commerce.checkout.quantity'), { count: formatCount(item.quantity, locale) })}</td>
                {previewLineAmountsMatch || (snapshot && !checking) ? <td className="text-right">{lineMoney(item)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {currency && subtotal !== undefined ? (
        <section data-testid={isPayer ? 'payer-totals' : undefined} aria-live="polite">
          {isPayer ? <h3>{t('checkout.payer.totalsTitle')}</h3> : null}
          <TableScroll label={t(isPayer ? 'checkout.payer.totalsTitle' : 'commerce.checkout.review')}>
            <table className="b2b-account__table">
              <tbody>
                {totals ? orderTotalRows(totals, {
                  side, t, percent: percentIn(locale),
                  coupon: cart.discount?.code ? { code: cart.discount.code, amount: money(totals.discountTotal, currency) } : undefined,
                  totalLabel: t(estimate ? 'commerce.checkout.estimatedTotal' : 'checkout.payer.gross'),
                }).map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.kind === 'total' ? <strong>{row.label}</strong> : row.label}</th>
                    <td className="text-right">{row.kind === 'total' ? <strong>{money(row.amount, currency)}</strong>
                      : `${row.kind === 'discount' ? '−' : ''}${money(row.amount, currency)}`}</td>
                  </tr>
                )) : <>
                  <tr><th scope="row">{t(side === 'gross' ? 'commerce.checkout.subtotalNet' : 'commerce.common.subtotal')}</th><td className="text-right">{money(subtotal, currency)}</td></tr>
                  {snapshotDiscount > 0 ? <tr><th scope="row">{snapshotDiscountLabel}</th><td className="text-right">−{money(snapshotDiscount, currency)}</td></tr> : null}
                  {snapshot?.grandTotal ? <tr><th scope="row"><strong>{t('commerce.checkout.netTotal')}</strong></th><td className="text-right">{money(snapshot.grandTotal.amount, currency)}</td></tr> : null}
                </>}
              </tbody>
            </table>
          </TableScroll>
          {totals && estimate ? <p className="b2b-auth__hint">{t('commerce.checkout.estimatedTotalTax')}</p> : null}
        </section>
      ) : isPayer && !checking && result.kind === 'unavailable' ? (
        <section data-testid="payer-totals" role="alert" id="checkout-preview-status">
          <h3>{t('checkout.payer.totalsTitle')}</h3>
          <p className="b2b-auth__hint">{notice}</p>
        </section>
      ) : null}

      {/* Issue #3654 — the total the buyer is looking at: placement refuses an order that costs more. */}
      {told ? (
        <>
          <input type="hidden" name="expectedTotal" value={String(told.amount)} />
          <input type="hidden" name="expectedTotalCurrency" value={told.currency} />
        </>
      ) : null}
      {refused ? (
        <p role="alert" className="b2b-auth__error">{tellsRefused ? refused.text : refused.bare}</p>
      ) : null}

      {/* Right above the button it is the reason for. */}
      {notice && !checking && !(isPayer && result.kind === 'unavailable') ? (
        <p id="checkout-preview-status" role="alert" className="b2b-auth__hint">{notice}</p>
      ) : null}
      <div className="b2b-auth__actions items-center justify-between">
        <LocalizedLink href="/cart" className="inline-flex items-center gap-2 rounded-sm border border-line bg-surface px-[16px] py-[10px] text-sm font-medium text-fg-soft transition-[background-color,border-color,color] duration-150 hover:border-line-strong hover:bg-surface-alt hover:text-[color:var(--ink-900)]">
          ← {t('commerce.checkout.backToCart')}
        </LocalizedLink>
        <PlaceOrderButton blocked={blocked} label={t(placeOrderKey)} pendingLabel={t('commerce.checkout.placingOrder')}
          title={blocked === 'preview' ? notice ?? undefined : blockTitle(block, t, moderationMessage)} describedBy={blockedBy} />
      </div>
    </div>
  );
}
