import type { ProductSummary } from '@endora-commerce/contracts';
import { tForLocale } from '../i18n/messages';
import { grossUnitPriceFromNet } from '../i18n/money';

/** The price a product block shows in place of `price`, and the word that says which kind it is. */
export interface BlockDisplayPrice {
  amount: number;
  currency: string;
  label: string;
}

/**
 * On a store that shows gross prices, a product block's price as the listing cards and the product page
 * show it: through the same derivation, and the net, labelled net, for a product without a VAT rate. The
 * block package knows neither the display mode nor the rate, so the answer is made here. On a store that
 * shows both, the block has room for one price: the net, labelled net (issue #3164). In every other mode
 * the product is returned as it is.
 */
export function withDisplayPrice<T extends Pick<ProductSummary, 'price' | 'resolvedPrice' | 'vatRate'>>(
  product: T,
  locale: string | undefined,
): T & { displayPrice?: BlockDisplayPrice } {
  const { price } = product;
  const mode = product.resolvedPrice?.displayMode;
  if ((mode !== 'gross_only' && mode !== 'both') || !price) return product;
  const gross = mode === 'gross_only' ? grossUnitPriceFromNet(price.amount, product.vatRate ?? null) : null;
  return {
    ...product,
    displayPrice: {
      amount: gross ?? price.amount,
      currency: price.currency,
      label: tForLocale(locale ?? 'en-US')(gross === null ? 'commerce.common.net' : 'commerce.common.gross'),
    },
  };
}
