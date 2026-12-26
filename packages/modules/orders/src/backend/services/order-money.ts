import {
  chargesByRate,
  compareDecimals,
  decimalDifference,
  decimalSum,
  discountNetsByLine,
  discountPerLine,
  goodsGrossAfterDiscount,
  lineAmountHalfUp,
  moneyDifference,
  moneySum,
  roundHalfUp,
  vatByRate,
  type OrderChargeLine,
  type VatSummaryRow,
} from '@endora-commerce/contracts';
import { paymentSurchargeOf } from '../payment-surcharge.js';

/** A line as the order prices it: the cart's stored unit price, its quantity and its rate (a fraction). */
export interface OrderMoneyLine {
  unitPrice: string | number;
  quantity: number;
  taxRate: string | number;
}

/** One order line's amounts, as `order_items` stores them. */
export interface OrderLineMoney {
  /** `unitPrice × quantity`, two places. */
  net: string;
  /** `lineTotal`: the line's own rounding of its gross, `round(net × (1 + rate))` — informational. */
  gross: string;
  /** The rate at four places. */
  taxRate: string;
  /** Issue #926 — what the discount takes off the line, gross and net. `net` and `gross` above are before it. */
  discountAmount: string;
  discountNet: string;
}

/**
 * An order's totals, at two places, under **the one VAT method** (`vatByRate`,
 * owner ruling of 2026-10-24, issue #417; art. 106e ust. 1 pkt 13–14): per
 * rate, VAT on the sum of the nets at that rate, rounded half-up once. The one
 * computation placement, the checkout preview and the admin preview share, and
 * the invoice reads what it stored — so the paid amount, the proforma, the
 * order total and the invoice gross are one number.
 *
 * **Delivery and the payment surcharge take the VAT of the goods** (issue #904,
 * owner ruling of 2026-11-07). Each is a gross, what the buyer pays;
 * `chargesByRate` splits it over the goods' rates (`chargeLines`), and the VAT
 * total is the goods' and the charges' together:
 *
 *     subtotal − discountNet + deliveryNet + paymentSurchargeNet + taxTotal = total
 *
 * exactly. **The discount lowers the VAT** (issue #926): a gross amount, on the
 * lines the promotion engine answered it for, whose net comes off the goods'
 * nets (`discountNetsByLine`) before the VAT and before the charges' split.
 * Where the VAT method cannot produce a rate's gross the total is a grosz off
 * "goods gross − discount + charges" for each such rate (owner ruling E-904-6
 * of 2026-11-08); `subtotalGross`, what the goods come to beside the charges and
 * the discount the buyer was shown, takes it, so the gross figures add up as well:
 *
 *     subtotalGross + deliveryTotal + paymentSurcharge − discountTotal = total.
 *
 * Goods that cost nothing, or too little, cannot take it: the charge is then
 * lowered instead ({@link payableCharges}), and the answer's `deliveryTotal` and
 * `paymentSurcharge` are what the buyer is shown, pays and the order stores.
 *
 * `lines` is each line's stored amounts: a line's gross is its own rounding,
 * `round(net × (1 + rate))` — what the shop shows (owner ruling of
 * 2026-10-24) — so the line grosses may differ from the products' gross by a
 * cent; the VAT and the totals are the per-rate figures.
 *
 * With no line there is no rate to follow (the admin preview before the first
 * priced line): a charge is then shown as entered, with no VAT.
 */
export function orderTotalsMoney(input: {
  lines: readonly OrderMoneyLine[];
  /** What the buyer is charged for the delivery: its price less what a promotion takes off it. */
  deliveryTotal: string | number;
  paymentSurcharge: string | number;
  /** The discount on the goods. One on the delivery is already out of `deliveryTotal`. */
  discountTotal: string | number;
  /**
   * What of it comes off each line, in the lines' order. Absent, or not adding
   * up to `discountTotal`: it is spread by what the buyer pays for each line.
   */
  lineDiscounts?: ReadonlyArray<string | number> | undefined;
}): OrderTotalsMoney {
  const nets = input.lines.map((l) => lineAmountHalfUp(l.unitPrice, l.quantity));
  const priced = input.lines.map((l, i) => ({ net: nets[i]!, rate: l.taxRate }));
  const discounts = discountPerLine({ lines: priced, discount: input.discountTotal, answered: input.lineDiscounts, unit: 'fraction' });
  const discounted = priced.map((l, i) => ({ ...l, discount: discounts[i]! }));
  const discountNets = discountNetsByLine(discounted, 'fraction');
  const goodsShown = goodsGrossAfterDiscount(discounted, 'fraction');
  const goods = priced.map((l, i) => ({ net: moneyDifference(l.net, discountNets[i]!), rate: l.rate }));
  const discountTotal = moneySum(['0', ...discounts]);
  const { deliveryTotal, paymentSurcharge } = payableCharges(goods, goodsShown, {
    deliveryTotal: roundHalfUp(input.deliveryTotal),
    paymentSurcharge: roundHalfUp(input.paymentSurcharge),
  });
  const chargeLines: OrderChargeLine[] = chargeLinesFor(goods, goodsShown, { deliveryTotal, paymentSurcharge });
  const vat = vatByRate([...goods, ...chargeLines], 'fraction');
  const untaxed = goods.length === 0 ? moneySum([deliveryTotal, paymentSurcharge]) : '0.00';
  const total = moneySum([vat.gross, untaxed]);
  const rounded = vatByRate(priced, 'fraction').lines;
  return {
    subtotal: moneySum(nets),
    subtotalGross: goodsGross({ total, discountTotal, deliveryTotal, paymentSurcharge }),
    taxTotal: vat.vat,
    deliveryTotal,
    deliveryNet: goods.length === 0 ? deliveryTotal : chargeNet(chargeLines, 'delivery'),
    paymentSurcharge,
    paymentSurchargeNet: goods.length === 0 ? paymentSurcharge : chargeNet(chargeLines, 'payment_surcharge'),
    discountTotal,
    discountNet: moneySum(['0', ...discountNets]),
    total,
    chargeLines,
    vatRows: vatRowsOf(vat.rows),
    lines: input.lines.map((l, i) => ({
      net: nets[i]!,
      gross: rounded[i]!.gross,
      taxRate: roundHalfUp(l.taxRate, 4),
      discountAmount: discounts[i]!,
      discountNet: discountNets[i]!,
    })),
  };
}

interface OrderCharges {
  deliveryTotal: string;
  paymentSurcharge: string;
}

type GoodsNets = ReadonlyArray<{ net: string; rate: string | number }>;
/** What the goods of each rate come to for the buyer, after the discount. */
type GoodsShown = ReadonlyArray<{ rate: string; gross: string }>;

function chargeLinesFor(goods: GoodsNets, goodsShown: GoodsShown, charges: OrderCharges): OrderChargeLine[] {
  if (goods.length === 0) return [];
  return chargesByRate({
    goods,
    goodsGross: goodsShown,
    charges: [
      { kind: 'delivery', gross: charges.deliveryTotal },
      { kind: 'payment_surcharge', gross: charges.paymentSurcharge },
    ],
    unit: 'fraction',
  });
}

/**
 * The charges as they can be charged. Where the VAT method cannot produce a
 * rate's gross, the goods' gross takes the difference; it never goes below 0.00,
 * and goods that cost nothing stay at 0.00. What they cannot take comes off the
 * surcharge, then off the delivery, never below 0.00 and never up: free goods
 * with a surcharge of 5.27 at 23 % are charged 5.26 (4.28 net and 0.98 VAT; no
 * net gives 5.27).
 */
function payableCharges(goods: GoodsNets, goodsShown: GoodsShown, asked: OrderCharges): OrderCharges {
  const charges = { ...asked };
  const free = goods.every((g) => compareDecimals(g.net, 0) === 0);
  while (goods.length > 0) {
    const { gross } = vatByRate([...goods, ...chargeLinesFor(goods, goodsShown, charges)], 'fraction');
    const goodsPart = moneyDifference(gross, moneySum([charges.deliveryTotal, charges.paymentSurcharge]));
    const sign = compareDecimals(goodsPart, 0);
    if (sign === 0 || (sign > 0 && !free)) break;
    // A grosz at a time: a lower charge is split and rounded anew.
    const last = compareDecimals(charges.paymentSurcharge, 0) > 0 ? 'paymentSurcharge' : 'deliveryTotal';
    if (compareDecimals(charges[last], 0) <= 0) break;
    charges[last] = moneyDifference(charges[last], '0.01');
  }
  return charges;
}

/** {@link orderTotalsMoney}'s answer: two-place decimal strings. */
export interface OrderTotalsMoney {
  /** The goods' net. */
  subtotal: string;
  /** What the goods come to in gross, beside the charges and before the discount. */
  subtotalGross: string;
  /** The whole VAT: the goods' and the charges'. */
  taxTotal: string;
  /** What is charged for the delivery: the price asked, or less ({@link payableCharges}). */
  deliveryTotal: string;
  deliveryNet: string;
  /** What is charged for the payment method, as {@link deliveryTotal}. */
  paymentSurcharge: string;
  paymentSurchargeNet: string;
  discountTotal: string;
  /** What the discount takes off `subtotal`. */
  discountNet: string;
  total: string;
  /** The charges' parts per rate, as `orders.charge_lines` stores them. */
  chargeLines: OrderChargeLine[];
  /** The VAT per rate, goods and charges together. */
  vatRows: VatSummaryRow[];
  lines: OrderLineMoney[];
}

/** The totals as a reply's order summary carries them: two-place decimals read as numbers, losslessly. */
export function orderSummaryNumbers(money: OrderTotalsMoney) {
  return {
    subtotal: Number(money.subtotal),
    subtotalGross: Number(money.subtotalGross),
    taxTotal: Number(money.taxTotal),
    deliveryTotal: Number(money.deliveryTotal),
    deliveryNet: Number(money.deliveryNet),
    paymentSurcharge: Number(money.paymentSurcharge),
    paymentSurchargeNet: Number(money.paymentSurchargeNet),
    vatRows: money.vatRows,
    discountTotal: Number(money.discountTotal),
    discountNet: Number(money.discountNet),
    total: Number(money.total),
  };
}

/**
 * What a promotion engine's one discount is taken off: the delivery, or the
 * goods (issue #904, ruling D3 of #926). A free delivery is a delivery at 0.00
 * — nothing is charged for it, so nothing is taxed — and not a delivery at its
 * full price beside an equal discount on the goods.
 */
export function discountedDelivery(input: {
  deliveryCost: string | number;
  /** The whole discount, the delivery's included. */
  discountTotal: string | number;
  /** What the promotions leave of the delivery. */
  deliveryLeft: string | number;
}): { deliveryTotal: string; discountTotal: string } {
  const cost = roundHalfUp(input.deliveryCost);
  const left = roundHalfUp(input.deliveryLeft);
  const deliveryTotal = compareDecimals(left, cost) > 0 ? cost : left;
  return {
    deliveryTotal,
    discountTotal: moneyDifference(roundHalfUp(input.discountTotal), moneyDifference(cost, deliveryTotal)),
  };
}

/** An order as {@link orderAmountRows} reads it: what placement stored. */
export interface StoredOrderAmounts {
  vatMethod?: string | null | undefined;
  taxTotal: string;
  deliveryTotal: string;
  discountTotal?: string | null | undefined;
  total: string;
  chargeLines?: readonly OrderChargeLine[] | null | undefined;
  paymentMethodSnapshot?: { additionalPrice?: number | string | undefined } | null | undefined;
}

/**
 * The figures an order reply shows beside the stored totals, so that no
 * consumer computes them (issue #904): the goods' gross, the discount's net,
 * each charge's net, and the VAT per rate. Read from what the order stored. On
 * an order placed before its charges or its discount carried VAT, the net of
 * each is its gross.
 *
 * `vatRows` is `null` where the stored lines do not reproduce the stored VAT —
 * an order placed before 0.108.0, or an imported one: rows that do not add up to
 * the VAT beside them would be wrong, and the VAT total stands alone.
 */
export function orderAmountRows(
  order: StoredOrderAmounts,
  items: ReadonlyArray<DiscountedLine & { unitPrice: string; quantity: number; taxRate: string }>,
): { subtotalGross: number; discountNet: number; deliveryNet: number; paymentSurchargeNet: number; vatRows: VatSummaryRow[] | null } {
  const paymentSurcharge = roundHalfUp(paymentSurchargeOf(order));
  const deliveryTotal = roundHalfUp(order.deliveryTotal);
  const parts = order.chargeLines ?? null;
  const vat = vatByRate(
    [
      ...items.map((it) => ({
        net: moneyDifference(lineAmountHalfUp(it.unitPrice, it.quantity), it.discountNet ?? '0'),
        rate: it.taxRate,
      })),
      ...(parts ?? []),
    ],
    'fraction',
  );
  return {
    subtotalGross: Number(
      goodsGross({ total: order.total, discountTotal: order.discountTotal ?? '0', deliveryTotal, paymentSurcharge }),
    ),
    discountNet: Number(orderDiscountNet(order.discountTotal ?? '0', items)),
    deliveryNet: Number(parts ? chargeNet(parts, 'delivery') : deliveryTotal),
    paymentSurchargeNet: Number(parts ? chargeNet(parts, 'payment_surcharge') : paymentSurcharge),
    vatRows: order.vatMethod && compareDecimals(vat.vat, order.taxTotal) === 0 ? vatRowsOf(vat.rows) : null,
  };
}

/** What a stored line carries of the order's discount; absent or `0` on an order placed before issue #926. */
export interface DiscountedLine {
  discountAmount?: string | null | undefined;
  discountNet?: string | null | undefined;
}

/**
 * What an order's discount takes off its goods' net, from what was stored: the
 * lines' nets, or — on an order placed before its discount carried VAT, whose
 * lines name none of it — the whole amount.
 */
export function orderDiscountNet(discountTotal: string | number, items: readonly DiscountedLine[]): string {
  const onLines = items.some((it) => compareDecimals(it.discountAmount ?? '0', 0) > 0);
  return onLines ? moneySum(items.map((it) => it.discountNet ?? '0')) : roundHalfUp(discountTotal);
}

function goodsGross(o: { total: string; discountTotal: string; deliveryTotal: string; paymentSurcharge: string }): string {
  return roundHalfUp(decimalDifference(decimalSum(o.total, o.discountTotal), decimalSum(o.deliveryTotal, o.paymentSurcharge)));
}

function chargeNet(parts: readonly OrderChargeLine[], kind: OrderChargeLine['kind']): string {
  return moneySum(parts.filter((p) => p.kind === kind).map((p) => p.net));
}

function vatRowsOf(rows: ReadonlyArray<{ rate: string; net: string; vat: string; gross: string }>): VatSummaryRow[] {
  return rows.map((r) => ({
    taxRate: Number(r.rate),
    netTotal: Number(r.net),
    vatAmount: Number(r.vat),
    grossTotal: Number(r.gross),
  }));
}
