import {
  compareDecimals,
  grossPartsAtRowTarget,
  lineAmountHalfUp,
  moneyDifference,
  moneySum,
  roundHalfUp,
  type OrderPriceReduction,
  type OrderReturnedQuantity,
} from '@endora-commerce/contracts';

/**
 * The order lines an invoice issued after a return lists, each with the
 * quantity the buyer kept (issue #435, product-owner ruling of 2026-11-07):
 * the ordered quantity less what settled returns took back, in the order's
 * order. A line returned in full drops out. There is no invoice to correct
 * before the first one is issued (#135), so the invoice itself documents the
 * sale that is left.
 */
export function keptOrderLines<T extends { id: string; quantity: number }>(
  items: readonly T[],
  returned: readonly OrderReturnedQuantity[],
): Array<{ item: T; quantity: number }> {
  const back = new Map<string, number>();
  for (const r of returned) back.set(r.orderItemId, (back.get(r.orderItemId) ?? 0) + r.quantity);
  const kept: Array<{ item: T; quantity: number }> = [];
  for (const item of items) {
    const quantity = item.quantity - (back.get(item.id) ?? 0);
    if (quantity > 0) kept.push({ item, quantity });
  }
  return kept;
}

/**
 * The order-level discount an invoice issued after a return lists (issue #435,
 * product-owner ruling Q3 of 2026-11-07): the order's discount less what the
 * settled returns carried back, as they recorded it — the kept goods' share —
 * at two places, and never below zero. `'0.00'` means the line is left off.
 */
export function keptDiscount(orderDiscount: string | number, returned: readonly OrderReturnedQuantity[]): string {
  const kept = moneyDifference(roundHalfUp(orderDiscount), moneySum(['0', ...returned.map((r) => r.discount)]));
  return compareDecimals(kept, 0) > 0 ? kept : '0.00';
}

/**
 * The adjustments of the goods' price an invoice issued after a return or a
 * complaint lists, one per order line with any, in the order's order. Both are
 * gross amounts at the VAT rate of the line they belong to:
 *
 * - what a settled return withheld (issue #854, owner ruling of 2026-11-07:
 *   the amount withheld on a return is part of the goods' price);
 * - what a complaint settled with money refunded or credited (issue #1364: a
 *   price reduction of the goods the buyer keeps, `kept-state.ts` in
 *   `returns`). It carries no discount, as a correction's reduction carries
 *   none (#885).
 *
 * Per order line the two are netted: what was withheld less the complaint
 * money. Positive, it is a `retained` line; negative, a `price_reduction`;
 * zero, no line — which cancels the difference the line ceiling leaves when a
 * complaint already paid part of a line (#1356). `kept` is the quantity of the
 * line the buyer kept. Each net is found by the row-target rule over the kept
 * goods (`grossPartsAtRowTarget`), so the rate's row gross on the invoice is
 * the kept goods' gross plus the adjustments there, wherever a net carries it.
 * The branch is on stored data only — each line's own rate — never on the
 * order's VAT method.
 */
export function priceAdjustmentLines<T extends { id: string; quantity: number; unitPrice: string | number; taxRate: string | number }>(
  items: readonly T[],
  returned: readonly OrderReturnedQuantity[],
  reductions: readonly OrderPriceReduction[],
): Array<{ item: T; kind: 'retained' | 'price_reduction'; kept: number; rate: string; gross: string; net: string; exact: boolean }> {
  const withheld = new Map<string, string[]>();
  for (const r of returned) {
    if (r.retained === undefined || compareDecimals(r.retained, 0) <= 0) continue;
    withheld.set(r.orderItemId, [...(withheld.get(r.orderItemId) ?? []), r.retained]);
  }
  const refunded = new Map<string, string[]>();
  for (const r of reductions) refunded.set(r.orderItemId, [...(refunded.get(r.orderItemId) ?? []), r.gross]);
  const keptLines = keptOrderLines(items, returned);
  const keptOf = new Map(keptLines.map(({ item, quantity }) => [item.id, quantity]));
  const from = items.flatMap((item) => {
    const gross = moneyDifference(moneySum(['0', ...(withheld.get(item.id) ?? [])]), moneySum(['0', ...(refunded.get(item.id) ?? [])]));
    return compareDecimals(gross, 0) === 0 ? [] : [{ item, gross }];
  });
  if (from.length === 0) return [];
  const goods = keptLines.map(({ item, quantity }) => ({
    net: lineAmountHalfUp(item.unitPrice, quantity),
    rate: item.taxRate,
  }));
  const parts = grossPartsAtRowTarget({
    goods,
    parts: from.map((f) => ({ gross: f.gross, rate: f.item.taxRate })),
    unit: 'fraction',
  });
  return from.map((f, i) => ({
    item: f.item,
    kind: compareDecimals(f.gross, 0) > 0 ? ('retained' as const) : ('price_reduction' as const),
    kept: keptOf.get(f.item.id) ?? 0,
    ...parts[i]!,
  }));
}
