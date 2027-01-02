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

/** The figure a promotion takes off, where it has one — the kind column says what it is. */
export function effectValue(p: Promotion, language: string): string {
  const a = p.action;
  if (a) {
    if (a.type === 'percentage_off_cart') return formatPercent(a.percent / 100, language);
    if (a.type === 'amount_off_cart') return formatMoney(a.amount, a.currency, language);
    return '—';
  }
  if (p.kind === 'percentage_off' && p.value !== null) return formatPercent(p.value / 100, language);
  if (p.kind === 'amount_off' && p.value !== null) return p.currency ? formatMoney(p.value, p.currency, language) : formatNumber(p.value, language);
  return '—';
}
