import type { ReactNode } from 'react';
import { format } from '../lib/i18n/format';
import { tForLocale } from '../lib/i18n/messages';
import { orderCurrencyDifference } from '../lib/order-currency';

/** Says that the order is in the channel's currency, to a buyer who chose another one (issue #3348). */
export function OrderCurrencyNotice(props: {
  /** `product` before adding to the cart, `cart` in the cart. */
  place: 'product' | 'cart';
  chosen: string | undefined;
  channelDefault: string | undefined;
  locale: string;
  className?: string;
}): ReactNode {
  const difference = orderCurrencyDifference(props.chosen, props.channelDefault);
  if (difference === null) return null;
  return (
    <p className={`b2b-auth__notice ${props.className ?? ''}`.trim()} role="note" data-testid="order-currency-notice">
      {format(tForLocale(props.locale)(props.place === 'cart' ? 'cart.orderCurrency' : 'product.orderCurrency'), difference)}
    </p>
  );
}
