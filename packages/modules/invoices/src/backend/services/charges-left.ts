import {
  allocateHalfUp,
  compareDecimals,
  decimalProduct,
  decimalSum,
  grossPartsAtRowTarget,
  moneyDifference,
  moneySum,
  quotientHalfUp,
  roundHalfUp,
  type OrderChargeLine,
} from '@endora-commerce/contracts';
import { paidGoodsAt } from './kept-quantities.js';

/**
 * `amount` taken out of the parts of one charge, in proportion to what is left
 * of each and never more than that: what a refund of the charge takes at each
 * rate it was charged at (issue #904). A refund of the whole charge takes every
 * part whole.
 */
export function chargeRefundByPart(amount: string | number, left: readonly string[]): string[] {
  const all = moneySum(left);
  if (compareDecimals(all, 0) <= 0) return left.map(() => '0.00');
  const asked = roundHalfUp(amount);
  const refund = compareDecimals(asked, all) > 0 ? all : asked;
  return allocateHalfUp(
    refund,
    left.map((part) => quotientHalfUp(decimalProduct(refund, part), all, 6)),
  );
}

/**
 * The net of each amount with the VAT taken out of the gross, per rate: the VAT of
 * a rate's sum is `gross × rate ÷ (1 + rate)`, rounded once, and the parts share
 * the net left in their order, so they add up to it.
 */
function netsFromGross(parts: ReadonlyArray<{ gross: string; rate: string | number }>): string[] {
  const placed = new Map<string, { gross: string; net: string }>();
  return parts.map(({ gross, rate }) => {
    const key = roundHalfUp(rate, 4);
    const before = placed.get(key) ?? { gross: '0.00', net: '0.00' };
    const sum = moneySum([before.gross, gross]);
    const net = moneyDifference(sum, quotientHalfUp(decimalProduct(sum, key), decimalSum(1, key)));
    placed.set(key, { gross: sum, net });
    return moneyDifference(net, before.net);
  });
}

/**
 * What a document charges of the order's delivery and payment surcharge, one
 * part per kind and rate (issue #904): the parts the order stored, less what
 * was refunded of each charge.
 *
 * A part nothing was refunded of is charged at the rate and the gross it was
 * stored with, whatever goods came back: the delivery was supplied with all of
 * them (ruling E-904-2), and nothing recomputes the split. Its net is the stored
 * one while paid goods are left at the rate. That net was chosen to make goods
 * and charges come to the rate's gross together, so once the charges stand there
 * alone it is counted from their own gross (issue #3406). The net of a part refunded in part is what makes
 * its rate's gross on this document fall by the amount refunded
 * (`grossPartsAtRowTarget`). A part refunded whole is left out.
 *
 * An order with no stored parts was placed before the charges carried VAT: they
 * stay at 0 % on every document it has.
 */
export function chargesLeft(input: {
  deliveryTotal: string | number;
  paymentSurcharge: string | number;
  chargeLines: readonly OrderChargeLine[] | null;
  refunded: { delivery: string; surcharge: string };
  /** The document's goods, after the discount on them; what was withheld or refunded on them is placed after the charges. */
  goods: ReadonlyArray<{ net: string | number; rate: string | number }>;
}): OrderChargeLine[] {
  const refundOf = { delivery: input.refunded.delivery, payment_surcharge: input.refunded.surcharge };
  if (!input.chargeLines) {
    return (
      [
        ['delivery', input.deliveryTotal],
        ['payment_surcharge', input.paymentSurcharge],
      ] as const
    ).flatMap(([kind, amount]) => {
      const left = moneyDifference(roundHalfUp(amount), refundOf[kind]);
      return compareDecimals(left, 0) > 0 ? [{ kind, rate: '0', gross: left, net: left }] : [];
    });
  }

  const parts = input.chargeLines.map((line) => ({ line, left: line.gross }));
  for (const kind of ['delivery', 'payment_surcharge'] as const) {
    const own = parts.filter((p) => p.line.kind === kind);
    const taken = chargeRefundByPart(refundOf[kind], own.map((p) => p.left));
    own.forEach((p, i) => {
      p.left = moneyDifference(p.left, taken[i]!);
    });
  }
  const charged = parts.filter((p) => compareDecimals(p.left, 0) > 0);
  // The charges alone at their rate, together: the VAT is taken out of the sum of their grosses.
  const alone = charged.filter((p) => !paidGoodsAt(input.goods, p.line.rate));
  const aloneNets = netsFromGross(alone.map((p) => ({ gross: p.left, rate: p.line.rate })));
  const answer: OrderChargeLine[] = [];
  for (const part of charged) {
    const { line, left } = part;
    const index = alone.indexOf(part);
    if (index >= 0) {
      answer.push({ kind: line.kind, rate: line.rate, gross: left, net: aloneNets[index]! });
      continue;
    }
    if (compareDecimals(left, line.gross) === 0) {
      answer.push(line);
      continue;
    }
    const [placed] = grossPartsAtRowTarget({
      goods: [...input.goods, ...answer],
      parts: [{ gross: left, rate: line.rate }],
      unit: 'fraction',
    });
    answer.push({ kind: line.kind, rate: line.rate, gross: left, net: placed!.net });
  }
  return answer;
}
