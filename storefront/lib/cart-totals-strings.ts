import type { CartTotals } from '../components/CartTotals';
import { format } from './i18n/format';
import type { Translator } from './i18n/messages';

/** The words of {@link CartTotals}, on the buyer's cart and on the approver's page of it. */
export function cartTotalsStrings(t: Translator): Parameters<typeof CartTotals>[0]['strings'] {
  return {
    subtotalLabel: (n) => t.plural('commerce.cart.totals.subtotal', n),
    discountLabel: (code, gross) => {
      if (!code) return t('commerce.common.discount');
      return gross
        ? format(t('commerce.common.discountWithCodeGross'), { code, amount: gross })
        : format(t('commerce.common.discountWithCode'), { code });
    },
    grandTotalLabel: t('commerce.common.total'),
    deliveryLabel: t('commerce.cart.totals.delivery'),
    deliveryValue: t('commerce.cart.totals.deliveryValue'),
    netSuffix: t('commerce.common.net'),
    grossSuffix: t('commerce.common.gross'),
  };
}
