import { formatMoney, formatNumber, formatPercent } from '@endora-commerce/admin-kit/lib';
import type { Promotion, PromotionActionType } from '@endora-commerce/contracts';

/** The action types this panel can show and edit. A module may register others. */
export const ACTION_TYPES: PromotionActionType[] = [
  'free_delivery',
  'percentage_off_cart',
  'amount_off_cart',
  'buy_x_get_y_free',
  'spend_x_percent_off',
  'spend_x_amount_off',
  'every_nth_product_percent_off',
  'buy_x_units_y_free',
  'buy_x_units_percent_off',
  'buy_x_units_amount_off',
];

/**
 * What a promotion gives: the figure it takes off, or a few words where it takes more than one to
 * say it. Free delivery has neither — the kind column says it. `tp` translates in `promotions`.
 */
export function effectValue(
  p: Promotion,
  language: string,
  tp: (key: string, params: Record<string, string>) => string,
): string {
  const a = p.action;
  if (a) {
    const percent = (value: number): string => formatPercent(value / 100, language);
    const count = (value: number): string => formatNumber(value, language);
    const say = (params: Record<string, string>): string => tp(`list.value.${a.type}`, params);
    switch (a.type) {
      case 'percentage_off_cart':
        return percent(a.percent);
      case 'amount_off_cart':
        return formatMoney(a.amount, a.currency, language);
      case 'buy_x_get_y_free':
        return say({ buy: count(a.buyQuantity), free: count(a.freeQuantity) });
      case 'spend_x_percent_off':
        return say({ discount: percent(a.percent), step: formatMoney(a.spendStep, a.currency, language) });
      case 'spend_x_amount_off':
        return say({ discount: formatMoney(a.amount, a.currency, language), step: formatMoney(a.spendStep, a.currency, language) });
      case 'every_nth_product_percent_off':
        return say({ discount: percent(a.percent), nth: count(a.nth) });
      case 'buy_x_units_y_free':
        return say({ buy: count(a.buyUnits), free: count(a.freeUnits) });
      case 'buy_x_units_percent_off':
        return say({ discount: percent(a.percent), buy: count(a.buyUnits) });
      case 'buy_x_units_amount_off':
        return say({ discount: formatMoney(a.amount, a.currency, language), buy: count(a.buyUnits) });
      // Free delivery, and a type another module registered, which this panel cannot word.
      default:
        return '—';
    }
  }
  if (p.kind === 'percentage_off' && p.value !== null) return formatPercent(p.value / 100, language);
  if (p.kind === 'amount_off' && p.value !== null) return p.currency ? formatMoney(p.value, p.currency, language) : formatNumber(p.value, language);
  return '—';
}
