import type { DisplayMode } from '@endora-commerce/contracts';
import { grossFromNet, grossUnitPriceFromNet } from './i18n/money';

/** The words beside the price of a product shown inside another product's page (issue #3164). */
export interface LinkedPriceLabels {
  /** Said beside a net amount; absent on a store that shows net prices only. */
  netLabel?: string | undefined;
  /** Set on a store that shows gross prices only: the amount becomes the gross where a rate is known. */
  grossLabel?: string | undefined;
}

/** The labels for the price display mode of a place that has room for one price: beside gross prices, the net says so. */
export function linkedPriceLabels(
  mode: DisplayMode | null | undefined,
  words: { net: string; gross: string },
): LinkedPriceLabels {
  return {
    netLabel: mode === 'gross_only' || mode === 'both' ? words.net : undefined,
    grossLabel: mode === 'gross_only' ? words.gross : undefined,
  };
}

/**
 * What a linked product's tile or a set's line shows: the gross on a store that
 * shows gross prices, at the product's own rate; else the net. A product without
 * a rate shows its net, labelled net — never a gross at an assumed rate.
 */
export function linkedPrice(
  net: number,
  vatRate: number | null | undefined,
  labels: LinkedPriceLabels,
  options: { unitPrice?: boolean } = {},
): { amount: number; label: string | undefined } {
  const gross = labels.grossLabel
    ? (options.unitPrice ? grossUnitPriceFromNet : grossFromNet)(net, vatRate ?? null)
    : null;
  return gross === null ? { amount: net, label: labels.netLabel } : { amount: gross, label: labels.grossLabel };
}
