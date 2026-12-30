import type { ReactNode } from 'react';
import { tForLocale } from '../../lib/i18n/messages';
import { LocalizedLink } from '../../lib/i18n/localized-link';

/**
 * Checkout Failure Page panel (feature 036, US4). Presentational + pure so it
 * can be unit-tested with `renderToString`. Shown when order **placement**
 * fails: the transaction rolled back, so the cart is preserved and the buyer can
 * adjust and retry. Some refusals change the cart itself (`cartChanged`).
 *
 * Issue #287 — that is the whole population for this panel. A buyer whose
 * order exists and whose payment did not settle reaches the same route and
 * gets `PaymentFailurePanel`, because both sentences below are false for them:
 * the placement completed their cart, and "Try again" here leads to
 * `/checkout`, which would place a second order for the same goods.
 */
export interface FailurePanelProps {
  reason?: string | null;
  /**
   * Issue #3526 — the order was refused because one was already placed from the
   * same cart. The cart is closed, and ordering again would buy the goods twice,
   * so the buyer is sent to their orders instead of back to `/checkout`.
   */
  alreadyOrdered?: boolean;
  /** The cart is no longer as the buyer left it: a coupon came off it or its prices were brought up to date. */
  cartChanged?: boolean;
  /**
   * The cart lines the shop has too few of, named with their variant and why: the cart holds the
   * way on, so its button takes the place of "Try again", which would be refused the same way.
   */
  stockLines?: ReadonlyArray<{ id: string; name: string; reason: string }>;
  /** Active storefront locale; resolves the PL/EN copy. */
  locale: string;
}

export function FailurePanel({ reason, alreadyOrdered = false, cartChanged = false, stockLines = [], locale }: FailurePanelProps): ReactNode {
  const t = tForLocale(locale);
  if (alreadyOrdered) {
    return (
      <div className="b2b-auth" style={{ maxWidth: 720 }}>
        <h1>{t('checkout.failure.alreadyOrderedTitle')}</h1>
        <p>{reason}</p>
        <div className="b2b-auth__actions">
          <LocalizedLink href="/orders">
            <button type="button">{t('checkout.failure.viewOrders')}</button>
          </LocalizedLink>
        </div>
      </div>
    );
  }
  return (
    <div className="b2b-auth" style={{ maxWidth: 720 }}>
      <h1>{t('checkout.failure.title')}</h1>
      <p className="b2b-auth__error">
        {reason && reason.trim().length > 0 ? reason : t('checkout.failure.generic')}
      </p>
      {stockLines.length > 0 ? (
        <ul className="m-0 mb-3 list-none p-0">
          {stockLines.map((line) => (
            <li key={line.id} className="py-[4px]">
              <strong className="font-semibold">{line.name}</strong>
              {' — '}
              <span>{line.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p>{t(cartChanged ? 'checkout.failure.nothingOrdered' : 'checkout.failure.cartKept')}</p>
      <div className="b2b-auth__actions">
        <LocalizedLink href={stockLines.length > 0 ? '/cart' : '/checkout'}>
          <button type="button">{t(stockLines.length > 0 ? 'checkout.failure.changeCart' : 'checkout.failure.tryAgain')}</button>
        </LocalizedLink>
      </div>
      {stockLines.length > 0 ? null : (
        <p className="b2b-auth__hint">
          <LocalizedLink href="/cart">{t('checkout.failure.backToCart')}</LocalizedLink>
        </p>
      )}
    </div>
  );
}
