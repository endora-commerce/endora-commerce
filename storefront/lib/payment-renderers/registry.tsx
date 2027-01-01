import type { ReactNode } from 'react';
import type { PaymentMethodSummary } from '../api/methods';
import { PaymentMethodIcon } from './icons';
import { formatMoney } from '../i18n/money';
import { useTranslator } from '../i18n/translation-overrides';
import { methodName } from '../checkout/method-name';

/**
 * Storefront payment-method renderer registry (feature 034, FR-016/FR-017).
 *
 * Each payment method may declare a `rendererKey`; an adapter module can
 * register a custom renderer under that key. When a method has no renderer (or
 * the key is unknown), the platform default renderer is used — so every
 * eligible method always renders (the radio-row picker matching
 * `specs/b2b-platform-storefront-ui/examples/checkout/one-step-checkout.png`).
 *
 * **This file registers no gateway, deliberately.** A gateway's checkout UI is
 * the gateway's own storefront code: for a module distributed separately it
 * arrives as a fragment the shop copies into its scaffolded storefront, which
 * then calls `registerPaymentMethodRenderer` here
 * (`specs/134-paid-module-extraction/`, ruling O-1(b); D-195 makes the
 * storefront the client's). Until a shop does that, its gateway methods render
 * through the default row — which is FR-017's fallback doing exactly the job it
 * was written for, not a degradation.
 */
export interface PaymentMethodRenderProps {
  method: PaymentMethodSummary;
  defaultChecked: boolean;
  currency?: string | undefined;
  /** The page's locale, for a renderer's copy and the amounts it shows (`formatMoney`). */
  locale?: string | undefined;
  /** The buyer sees net prices. A surcharge is gross, so a renderer that shows it should then say so (issue #904). */
  pricesNet?: boolean;
}

export type PaymentMethodRenderer = (props: PaymentMethodRenderProps) => ReactNode;

export const DefaultPaymentMethodRenderer: PaymentMethodRenderer = ({
  method,
  defaultChecked,
  currency,
  locale = 'en-US',
  pricesNet = false,
}) => {
  const t = useTranslator(locale);
  const surcharge = currency
    ? formatMoney(method.additionalPrice, currency, locale)
    : new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(method.additionalPrice);
  return (
    <label style={{ display: 'flex', alignItems: 'center' }}>
      <input type="radio" name="paymentMethodId" value={method.id} defaultChecked={defaultChecked} />{' '}
      <PaymentMethodIcon method={method} />
      {methodName(method.name, locale)}
      {method.additionalPrice > 0 ? (
        <span className="muted">
          {` +${surcharge}${pricesNet ? ` ${t('commerce.common.gross')}` : ''}`}
        </span>
      ) : null}
    </label>
  );
};

const registry = new Map<string, PaymentMethodRenderer>();

export function registerPaymentMethodRenderer(key: string, renderer: PaymentMethodRenderer): void {
  registry.set(key, renderer);
}

export function resolvePaymentMethodRenderer(rendererKey: string | null): PaymentMethodRenderer {
  if (rendererKey) {
    const found = registry.get(rendererKey);
    if (found) return found;
  }
  return DefaultPaymentMethodRenderer;
}
