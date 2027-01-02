import {
  compareDecimals,
  discountNetsByLine,
  discountPerLine,
  lineAmountHalfUp,
  moneyDifference,
  moneySum,
  vatByRate,
  type CartAppliedPromotion,
  type CartFullPayload,
  type PromotionApplication,
} from '@endora-commerce/contracts';

/**
 * A cart's amounts, in the contracts' exact decimal arithmetic (issue #417).
 * A cart's stored prices are net; its VAT is derived on read
 * ({@link cartVatMoney}). Its amounts are published as numbers
 * (`Money.amount`); each is a two-place decimal, which a number holds
 * losslessly. On doubles, 3 × 9.05 was published as 27.150000000000002.
 */

/** A line's amount, `unitPrice × quantity`, at two places. */
export function cartLineAmount(unitPrice: string | number, quantity: number): number {
  return Number(lineAmountHalfUp(unitPrice, quantity));
}

/** The sum of the lines' amounts, as a two-place decimal string. */
export function cartSubtotal(lines: ReadonlyArray<{ unitPrice: string | number; quantity: number }>): string {
  return moneySum(lines.map((l) => lineAmountHalfUp(l.unitPrice, l.quantity)));
}

/**
 * What the buyer pays for the lines, VAT included, as a two-place decimal
 * string: `vatByRate` over the line nets — per rate, on the sum of the nets,
 * rounded once — at each line's rate by its id (issue #1396). A line with no
 * rate carries no VAT, as the promotion engine reads it.
 */
export function cartGoodsGross(
  lines: ReadonlyArray<{ id: string; unitPrice: string | number; quantity: number }>,
  taxRates?: ReadonlyMap<string, number> | null,
): string {
  return vatByRate(
    lines.map((l) => ({ net: lineAmountHalfUp(l.unitPrice, l.quantity), rate: taxRates?.get(l.id) ?? 0 })),
    'fraction',
  ).gross;
}

/** What is missing to a minimum spend, or `null` when the subtotal meets it. */
export function cartShortfall(subtotal: string | number, minimum: string | number): number | null {
  return compareDecimals(minimum, subtotal) > 0 ? Number(moneyDifference(minimum, subtotal)) : null;
}

/**
 * Each cart's line count and total, from its lines: grouped by cart and summed
 * once, exactly. The currency is the first line's, as the list views show it.
 */
export function cartTotalsByCart(
  items: ReadonlyArray<{ cartId: string; unitPrice: string | number; quantity: number; currency: string }>,
): Map<string, { count: number; total: number; currency: string }> {
  const byCart = new Map<string, Array<(typeof items)[number]>>();
  for (const item of items) {
    const lines = byCart.get(item.cartId);
    if (lines) lines.push(item);
    else byCart.set(item.cartId, [item]);
  }
  return new Map(
    [...byCart].map(([cartId, lines]) => [
      cartId,
      { count: lines.length, total: Number(cartSubtotal(lines)), currency: lines[0]!.currency },
    ]),
  );
}

/** A line as the cart's VAT reads it: its unit price, its quantity and its rate as a fraction. */
export interface CartVatLine {
  unitPrice: string | number;
  quantity: number;
  taxRate: string | number;
}

/** {@link cartVatMoney}'s answer: two-place amounts, published as numbers. */
export interface CartVatMoney {
  /** One row per rate, ascending. */
  rows: Array<{ taxRate: number; net: number; vat: number; gross: number }>;
  /** Per input line, in input order: its own gross, `round(net × (1 + rate))` — informational. */
  lines: Array<{ gross: number }>;
  vatTotal: number;
  /**
   * What the goods come to before the discount: the nets' sum plus the VAT. It
   * takes the grosz where no net gives a rate's gross after the discount, as the
   * order's `subtotalGross` does, so `subtotalGross − discount = grandTotalGross`.
   */
  subtotalGross: number;
  /** What the discount takes off the goods' net (issue #926). */
  discountNet: number;
  /** The goods' net after the discount. */
  grandTotalNet: number;
  /** What the buyer pays for the goods after the discount. */
  grandTotalGross: number;
}

/**
 * The cart's VAT under **the one VAT method** (owner ruling of 2026-10-24,
 * issue #436): the contracts' `vatByRate` over the lines' nets — per rate, on
 * the sum of the nets at that rate, rounded half-up once; gross = net + VAT.
 * The order computes its totals with the same function at placement, so for
 * the same lines and rates the two agree to the cent
 * (`backend/test/unit/carts/cart-vat-equals-order.test.ts`). The rows are the
 * goods' before the discount. The discount, a gross amount, comes off the lines
 * the promotion engine answered it for and lowers their VAT (issue #926), by
 * the order's own rule (`discountPerLine`, `discountNetsByLine`); the checkout's
 * delivery and payment charges are not the cart's and are not here.
 */
export function cartVatMoney(
  lines: readonly CartVatLine[],
  discount: string | number,
  lineDiscounts?: ReadonlyArray<string | number>,
): CartVatMoney {
  const goods = lines.map((l) => ({ net: lineAmountHalfUp(l.unitPrice, l.quantity), rate: l.taxRate }));
  const vat = vatByRate(goods, 'fraction');
  const discounts = discountPerLine({ lines: goods, discount, answered: lineDiscounts, unit: 'fraction' });
  const discountNets = discountNetsByLine(
    goods.map((g, i) => ({ ...g, discount: discounts[i]! })),
    'fraction',
  );
  const after = vatByRate(
    goods.map((g, i) => ({ net: moneyDifference(g.net, discountNets[i]!), rate: g.rate })),
    'fraction',
  );
  return {
    rows: vat.rows.map((r) => ({
      taxRate: Number(r.rate),
      net: Number(r.net),
      vat: Number(r.vat),
      gross: Number(r.gross),
    })),
    lines: vat.lines.map((l) => ({ gross: Number(l.gross) })),
    vatTotal: Number(vat.vat),
    subtotalGross: Number(moneySum([after.gross, ...discounts])),
    discountNet: Number(moneySum(['0', ...discountNets])),
    grandTotalNet: Number(after.net),
    grandTotalGross: Number(after.gross),
  };
}

/**
 * A cart's discount and what it comes to, as the buyer's cart read and the
 * approver's view of the same cart (issue #3634) both publish them. `money` is
 * {@link cartVatMoney}'s answer for the lines; `vat` is `null` when no rate was
 * read or there is no line. A coupon that takes nothing off is still named.
 */
export function cartAmountsView(input: {
  readonly money: CartVatMoney;
  readonly currency: string;
  readonly code: string | null;
  readonly discountTotal: number;
  readonly vatKnown: boolean;
}): Pick<CartFullPayload, 'discount' | 'grandTotal' | 'vat'> {
  const { money, currency, code, discountTotal } = input;
  return {
    discount: discountTotal > 0 || code ? { code, amount: Math.max(0, discountTotal), currency } : null,
    grandTotal: { amount: money.grandTotalNet, currency },
    vat: input.vatKnown
      ? {
          currency,
          rows: money.rows,
          vatTotal: money.vatTotal,
          subtotalGross: money.subtotalGross,
          discountNet: money.discountNet,
          grandTotalGross: money.grandTotalGross,
        }
      : null,
  };
}

/**
 * What the discount is made of, for the same two reads. It names no promotion: an operator writes the
 * name for the team, in one language (issue #4015).
 */
export function appliedPromotionsView(
  application: Pick<PromotionApplication, 'appliedPromotions'> | null,
  currency: string,
): CartAppliedPromotion[] {
  return (application?.appliedPromotions ?? []).map((applied) => ({
    promotionId: applied.promotionId,
    couponId: applied.couponId ?? null,
    ...(applied.code !== undefined ? { code: applied.code } : {}),
    amount: applied.amount,
    currency,
  }));
}

/**
 * The admin cart detail's totals after the discount, never below zero: `net` as
 * the cart read's `grandTotal`, `gross` as its `vat.grandTotalGross` (issues
 * #1396, #926). `gross` is `null` when any line's rate is unresolved, and the
 * net is then the subtotal less the discount.
 */
export function cartTotals(
  lines: ReadonlyArray<{ unitPrice: string | number; quantity: number; taxRate: number | undefined }>,
  discount: string | number,
  lineDiscounts?: ReadonlyArray<string | number>,
): { net: number; gross: number | null } {
  const known = lines.every((l) => l.taxRate !== undefined);
  const vat = cartVatMoney(
    lines.map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity, taxRate: known ? l.taxRate! : 0 })),
    discount,
    lineDiscounts,
  );
  return { net: vat.grandTotalNet, gross: known ? vat.grandTotalGross : null };
}
