import {
  priceBookSelectionKind,
  type PriceBookHistoryAudience,
  type PriceBookHistoryLine,
  type PriceBookRowPrice,
} from '@endora-commerce/contracts';
import { audienceLabel } from './book-labels.js';
import type { Translate } from './cell-labels.js';
import { kindLabel } from './grid-labels.js';
import { formatPriceCell, type PriceCellLanguage } from './price-cell.js';

/**
 * How a price book's price history (issue #470 stage 4) names a change, a
 * line, a price and an audience. The keys are this module's own bundle's.
 */

/**
 * The releases from which the store holds a book's changes (#470 stage 2),
 * which the API cannot say itself (ruling 6), so the panel says it: price
 * rows written by a batch (the grid, an import) from 0.111.0, every value
 * Command — creation, settings, base prices, a copy, product rows — from
 * 0.112.0. Nothing earlier is in the store.
 */
export const PRICE_HISTORY_SINCE_RELEASE = '0.111.0';
export const SETTINGS_HISTORY_SINCE_RELEASE = '0.112.0';

/** The release parameters every "recorded since" sentence takes. */
export const HISTORY_RELEASES = { release: PRICE_HISTORY_SINCE_RELEASE, settingsRelease: SETTINGS_HISTORY_SINCE_RELEASE } as const;

/** The Commands that write a value change, each with its own heading. */
const ACTIONS = new Set([
  'price_list.create',
  'price_list.update',
  'price_list.duplicate',
  'price_list.rows_replace',
  'price_list.base_prices_set',
  'price_list.book_rows_set',
  'price_list.book_rows_remove',
]);

/** A change's heading; an action this screen does not know reads as a price change. */
export function historyActionLabel(t: Translate, action: string): string {
  return ACTIONS.has(action) ? t(`history.action.${action.slice('price_list.'.length)}`) : t('history.action.other');
}

/** A line's selection kind, as the grid knows it. */
export function historyLineKind(line: Pick<PriceBookHistoryLine, 'selection'>): ReturnType<typeof priceBookSelectionKind> {
  const s = line.selection;
  return priceBookSelectionKind({
    variantId: s.variantId,
    productId: s.productId,
    categoryId: s.categoryId,
    attribute: s.attributeKey ? { key: s.attributeKey, value: s.attributeValue ?? '' } : null,
  });
}

/**
 * What a line priced and its second line, as the grid names a line (FR-006).
 * A product, variant or category gone from the catalogue keeps its line, under
 * a fallback name — never an id.
 */
export function historyLineLabel(t: Translate, line: Pick<PriceBookHistoryLine, 'selection' | 'labels'>): { readonly label: string; readonly detail: string } {
  const l = line.labels;
  const kind = historyLineKind(line);
  const product = l.productName ?? l.productSku ?? t('history.deleted.product');
  const attribute = line.selection.attributeKey
    ? `${l.attributeLabel ?? line.selection.attributeKey}: ${l.attributeValueLabel ?? line.selection.attributeValue ?? ''}`
    : '';
  const category = l.categoryPath ?? t('history.deleted.category');
  const detail = (...parts: Array<string | null>): string => [kindLabel(t, kind), ...parts].filter(Boolean).join(' · ');
  switch (kind) {
    case 'all':
      return { label: t('grid.line.all'), detail: detail() };
    case 'attribute':
      return { label: attribute, detail: detail() };
    case 'category':
      return { label: category, detail: detail() };
    case 'category_attribute':
      return { label: `${category} · ${attribute}`, detail: detail() };
    case 'product':
      return { label: product, detail: detail(l.productSku) };
    case 'variant':
      return { label: l.variantSku ?? l.variantLabel ?? t('history.deleted.variant'), detail: detail(l.variantLabel, product) };
  }
}

/** A line's quantity window: "From 10", or "10–49" when it ends. */
export function historyQuantityText(t: Translate, minQuantity: number, maxQuantity: number | null): string {
  return maxQuantity === null ? t('history.quantity.from', { min: minQuantity }) : t('history.quantity.range', { min: minQuantity, max: maxQuantity });
}

/**
 * A price as stored, in the admin's decimal separator: an amount keeps every
 * stored place beyond the cents (never rounded), with the book's currency; a
 * percentage is signed.
 */
export function historyPriceText(price: PriceBookRowPrice, currency: string, language: PriceCellLanguage): string {
  const text = formatPriceCell(price, language);
  return price.type === 'percent' ? text : `${text} ${currency}`;
}

/**
 * One side of an audience in words: its kind, the members the reader may see
 * by name, and how many more are outside their reach — counted, never named.
 */
export function historyAudienceText(
  t: Translate,
  audience: PriceBookHistoryAudience,
  memberName: (kind: PriceBookHistoryAudience['kind'], id: string) => string,
): string {
  const names = audience.memberIds.map((id) => memberName(audience.kind, id));
  const withheld = audience.withheldMemberCount ?? 0;
  if (withheld > 0) names.push(t('history.audience.withheld', { count: withheld }));
  const kind = audienceLabel(t, audience.kind);
  return names.length === 0 ? kind : `${kind}: ${names.join(', ')}`;
}
