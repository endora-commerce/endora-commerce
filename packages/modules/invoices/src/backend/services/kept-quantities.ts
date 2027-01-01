import {
  compareDecimals,
  discountNetsByLine,
  grossPartsAtRowTarget,
  lineAmountHalfUp,
  netForGrossAtRate,
  moneyDifference,
  moneySum,
  roundHalfUp,
  vatByRate,
  type OrderChargeLine,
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

/** An order line as the documents read it: its price, its rate and what the discount took off it. */
export interface DiscountedOrderLine {
  id: string;
  quantity: number;
  unitPrice: string | number;
  taxRate: string | number;
  discountAmount?: string | undefined;
  discountNet?: string | undefined;
}

/**
 * Whether the order's discount is on its lines (issue #926). It is not on an
 * order placed before: its documents keep taking it off the gross, on a 0 %
 * line of its own.
 */
export function discountOnLines(items: readonly DiscountedOrderLine[]): boolean {
  return items.some((it) => compareDecimals(it.discountAmount ?? '0', 0) > 0);
}

/**
 * The goods a document lists ({@link keptOrderLines}) with the discount each
 * carries, net, and the net left of it (issue #926).
 *
 * While nothing of the order came back, the nets are the ones it stored. Once a
 * settled return took goods and their part of the discount back, each line keeps
 * its discount less what was carried back for it, and the nets are found by the
 * same rule over the goods kept (`discountNetsByLine`).
 *
 * A return never raises what is paid. A free line that comes back for 0.00 can
 * move the rounding of its rate, and what is kept would then come to 0.01 more
 * than was paid for it: a discounted line there gives that net up (issue #3406).
 * `charges` are the order's own, which stand in the rate's row beside the goods.
 */
export function keptGoods<T extends DiscountedOrderLine>(
  items: readonly T[],
  returned: readonly OrderReturnedQuantity[],
  charges: readonly OrderChargeLine[] = [],
): Array<{ item: T; quantity: number; discountNet: string; net: string }> {
  const kept = keptOrderLines(items, returned).map(({ item, quantity }) => ({
    item,
    quantity,
    full: lineAmountHalfUp(item.unitPrice, quantity),
  }));
  const discountNets =
    returned.length === 0 || !discountOnLines(items)
      ? kept.map(({ item }) => roundHalfUp(item.discountNet ?? '0'))
      : discountNetsByLine(
          kept.map(({ item, full }) => ({
            net: full,
            rate: item.taxRate,
            discount: keptDiscount(item.discountAmount ?? '0', returned.filter((r) => r.orderItemId === item.id)),
          })),
          'fraction',
        );
  const goods = kept.map(({ item, quantity, full }, i) => ({
    item,
    quantity,
    discountNet: discountNets[i]!,
    net: moneyDifference(full, discountNets[i]!),
  }));
  if (discountOnLines(items) && returned.some((r) => r.refund !== undefined)) keepToWhatWasPaid(items, returned, charges, goods);
  return goods;
}

/** Lowers a discounted line where a rate's goods come to more than was paid there less what was refunded ({@link keptGoods}). */
function keepToWhatWasPaid<T extends DiscountedOrderLine>(
  items: readonly T[],
  returned: readonly OrderReturnedQuantity[],
  charges: readonly OrderChargeLine[],
  goods: Array<{ item: T; discountNet: string; net: string }>,
): void {
  const ordered = items.map((it) => ({
    net: moneyDifference(lineAmountHalfUp(it.unitPrice, it.quantity), it.discountNet ?? '0'),
    rate: it.taxRate,
  }));
  for (const { rate, gross: paid } of vatByRate([...ordered, ...charges], 'fraction').rows) {
    const here = goods.filter((g) => compareDecimals(g.item.taxRate, rate) === 0);
    if (here.every((g) => compareDecimals(g.net, 0) === 0)) continue;
    const ids = new Set(items.filter((it) => compareDecimals(it.taxRate, rate) === 0).map((it) => it.id));
    const left = moneyDifference(paid, moneySum(['0', ...returned.filter((r) => ids.has(r.orderItemId)).map((r) => r.refund ?? '0')]));
    const row = vatByRate([...here.map((g) => ({ net: g.net, rate })), ...charges.filter((c) => compareDecimals(c.rate, rate) === 0)], 'fraction');
    const target = netForGrossAtRate(left, rate, 'fraction');
    if (compareDecimals(row.gross, left) <= 0 || !target.exact) continue;
    const over = moneyDifference(row.net, target.net);
    const line = here.find((g) => compareDecimals(g.discountNet, 0) > 0 && compareDecimals(g.net, over) >= 0);
    if (!line) continue;
    line.discountNet = moneySum([line.discountNet, over]);
    line.net = moneyDifference(line.net, over);
  }
}

/** Whether any of the goods at `rate` cost something: a free line leaves the rate's charges on their own. */
export function paidGoodsAt(goods: ReadonlyArray<{ net: string | number; rate: string | number }>, rate: string | number): boolean {
  return goods.some((g) => compareDecimals(g.rate, rate) === 0 && compareDecimals(g.net, 0) !== 0);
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
 * goods and the document's charges (`grossPartsAtRowTarget`), so the rate's row
 * gross on the invoice is theirs plus the adjustments there, wherever a net
 * carries it (issue #3406: beside the goods alone it could be a grosz off).
 * The branch is on stored data only — each line's own rate — never on the
 * order's VAT method.
 */
export function priceAdjustmentLines<T extends DiscountedOrderLine>(
  items: readonly T[],
  returned: readonly OrderReturnedQuantity[],
  reductions: readonly OrderPriceReduction[],
  charges: readonly OrderChargeLine[] = [],
  keptLines: ReturnType<typeof keptGoods<T>> = keptGoods(items, returned),
): Array<{ item: T; kind: 'retained' | 'price_reduction'; kept: number; rate: string; gross: string; net: string; exact: boolean }> {
  const withheld = new Map<string, string[]>();
  for (const r of returned) {
    if (r.retained === undefined || compareDecimals(r.retained, 0) <= 0) continue;
    withheld.set(r.orderItemId, [...(withheld.get(r.orderItemId) ?? []), r.retained]);
  }
  const refunded = new Map<string, string[]>();
  for (const r of reductions) refunded.set(r.orderItemId, [...(refunded.get(r.orderItemId) ?? []), r.gross]);
  const keptOf = new Map(keptLines.map(({ item, quantity }) => [item.id, quantity]));
  const from = items.flatMap((item) => {
    const gross = moneyDifference(moneySum(['0', ...(withheld.get(item.id) ?? [])]), moneySum(['0', ...(refunded.get(item.id) ?? [])]));
    return compareDecimals(gross, 0) === 0 ? [] : [{ item, gross }];
  });
  if (from.length === 0) return [];
  const goods = keptLines.map(({ item, net }) => ({ net, rate: item.taxRate }));
  // Charges alone at their rate count from their own gross (`chargesLeft`), so they are placed by it here.
  const beside = charges.filter((c) => paidGoodsAt(goods, c.rate));
  const alone = charges.filter((c) => !paidGoodsAt(goods, c.rate));
  const parts = grossPartsAtRowTarget({
    goods: [...goods, ...beside],
    parts: [...alone, ...from.map((f) => ({ gross: f.gross, rate: f.item.taxRate }))],
    unit: 'fraction',
  });
  const adjustments = parts.slice(alone.length);
  // An amount beside such charges puts the whole rate on its net, so it takes up what theirs differ by.
  alone.forEach((charge, i) => {
    const first = adjustments.find((a) => compareDecimals(a.rate, charge.rate) === 0);
    if (first) first.net = moneySum([first.net, moneyDifference(parts[i]!.net, charge.net)]);
  });
  return from.map((f, i) => ({
    item: f.item,
    kind: compareDecimals(f.gross, 0) > 0 ? ('retained' as const) : ('price_reduction' as const),
    kept: keptOf.get(f.item.id) ?? 0,
    ...adjustments[i]!,
  }));
}
