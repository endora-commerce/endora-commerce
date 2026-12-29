import type { ReactNode } from 'react';
import type { DeliveryMethodSummary } from '../api/methods';
import { tForLocale } from '../i18n/messages';
import { formatMoney } from '../i18n/money';
import { methodName } from '../checkout/method-name';

/**
 * Storefront shipping-method renderer registry (feature 035, FR-016/FR-017).
 *
 * Each delivery method may declare a `rendererKey`; an adapter registers a
 * custom renderer under that key. When a method has no renderer (or the key is
 * unknown), the platform default renderer is used — so every eligible method
 * always renders (the radio-row picker matching
 * `specs/b2b-platform-storefront-ui/examples/checkout/one-step-checkout.png`).
 *
 * **This file registers no carrier, deliberately.** A carrier's picker is the
 * carrier's own storefront code: for a module distributed separately it arrives
 * as a fragment the shop copies into its scaffolded storefront, which then calls
 * `registerShippingMethodRenderer` here (`specs/134-paid-module-extraction/`,
 * ruling O-1(b); D-195 makes the storefront the client's). Until a shop does
 * that, its carrier methods render through the default row — which is FR-017's
 * fallback doing exactly the job it was written for, not a degradation.
 */
export interface ShippingMethodRenderProps {
  method: DeliveryMethodSummary;
  defaultChecked: boolean;
  /** The page's locale, for a renderer's copy and the amounts it shows (`formatMoney`). */
  locale?: string;
  /**
   * The buyer sees net prices. A method's price is gross, so a renderer that
   * shows it should then say so (issue #904).
   */
  pricesNet?: boolean;
}

export type ShippingMethodRenderer = (props: ShippingMethodRenderProps) => ReactNode;

export const DefaultShippingMethodRenderer: ShippingMethodRenderer = ({
  method,
  defaultChecked,
  locale = 'en-US',
  pricesNet = false,
}) => {
  const t = tForLocale(locale);
  return (
    <label style={{ display: 'block' }}>
      <input
        type="radio"
        name="deliveryMethodId"
        value={method.id}
        defaultChecked={defaultChecked}
      />{' '}
      {methodName(method.name, locale)}
      {method.cost.amount > 0 ? (
        <span className="muted">{` — ${formatMoney(method.cost.amount, method.cost.currency, locale)}${pricesNet ? ` ${t('commerce.common.gross')}` : ''}`}</span>
      ) : (
        <span className="muted">{` — ${t('checkout.shipping.free')}`}</span>
      )}
    </label>
  );
};

/** Alias used when an adapter's renderer is missing — renders the default row. */
export const MissingShippingMethodRenderer = DefaultShippingMethodRenderer;

const registry = new Map<string, ShippingMethodRenderer>();

export function registerShippingMethodRenderer(key: string, renderer: ShippingMethodRenderer): void {
  registry.set(key, renderer);
}

export function resolveShippingMethodRenderer(rendererKey: string | null): ShippingMethodRenderer {
  if (rendererKey) {
    const found = registry.get(rendererKey);
    if (found) return found;
  }
  return DefaultShippingMethodRenderer;
}
