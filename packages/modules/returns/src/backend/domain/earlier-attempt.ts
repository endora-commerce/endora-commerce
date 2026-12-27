import {
  ERROR_CODES,
  allocateHalfUp,
  compareDecimals,
  moneyDifference,
  moneySum,
  roundHalfUp,
  type IssuedCorrection,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * What an attempt at a settlement made by a version that stored no decision
 * left behind (issue #2903): it moved the money or issued the correction, and
 * its commit failed. The case is finished with those figures, never with new
 * ones: the issued document does not change and the money is not paid twice.
 */
export interface EarlierAttempt {
  /** What the money moved as; `null` when nothing recorded it — an order paid offline, above all. */
  readonly moved: { readonly resolutionType: 'refund' | 'credit'; readonly amount: string } | null;
  readonly correction: IssuedCorrection | null;
}

/** What the correction credits for one line of the case, less the order discount it carried back. */
export interface CorrectedLine {
  /** The refund, plus the damages when any were withheld on it. */
  readonly credit: string;
  readonly discount: string;
}

/**
 * The issued correction read back per line of the case, in the case's order.
 * The document states its discount once, for every line together, so it is
 * shared over them as they carry it now (`discount`, the recomputed one): to
 * the cent when the two agree, in proportion when the order moved since.
 */
export function correctedLines(
  correction: IssuedCorrection,
  lines: ReadonlyArray<{ readonly orderItemId: string; readonly discount: string }>,
): CorrectedLine[] {
  const goods = correction.lines.filter((l) => l.kind === 'goods');
  const grosses = lines.map((line) => {
    const at = goods.findIndex((g) => g.orderItemId === line.orderItemId);
    return at < 0 ? '0.00' : goods.splice(at, 1)[0]!.gross;
  });
  const discount = moneyDifference('0', moneySum(correction.lines.filter((l) => l.kind === 'discount').map((l) => l.gross)));
  const discounts = shareDiscount(discount, lines.map((l, i) => (grosses[i] === '0.00' ? '0.00' : l.discount)), grosses);
  return grosses.map((gross, i) => ({ credit: moneyDifference(gross, discounts[i]!), discount: discounts[i]! }));
}

function shareDiscount(total: string, own: readonly string[], grosses: readonly string[]): string[] {
  if (compareDecimals(total, 0) <= 0) return own.map(() => '0.00');
  if (compareDecimals(moneySum([...own]), total) === 0) return [...own];
  const weights = compareDecimals(moneySum([...own]), 0) > 0 ? own : grosses;
  const sum = weights.reduce((a, w) => a + Number(w), 0);
  if (sum <= 0) return own.map(() => '0.00');
  return allocateHalfUp(total, weights.map((w) => ((Number(total) * Number(w)) / sum).toFixed(6)));
}

/** What the correction credits of a charge; `0.00` when it names none. */
export function correctedCharge(correction: IssuedCorrection, kind: 'delivery' | 'payment_surcharge'): string {
  return moneySum(['0.00', ...correction.lines.filter((l) => l.kind === kind).map((l) => l.gross)]);
}

/** The refusal of a request that disagrees with what the earlier attempt made, showing it. */
export function disagreesWithEarlierAttempt(
  attempt: EarlierAttempt,
  context: {
    readonly currency: string;
    readonly lines: ReadonlyArray<{ readonly returnCaseItemId: string; readonly productName: string; readonly credit: string }>;
  },
): HttpError {
  const { moved, correction } = attempt;
  const currency = context.currency;
  if (correction) {
    const charges = (['delivery', 'payment_surcharge'] as const)
      .map((kind) => ({ kind, gross: correctedCharge(correction, kind) }))
      .filter((c) => compareDecimals(c.gross, 0) > 0);
    return new HttpError(
      409,
      ERROR_CODES.RETURN_SETTLEMENT_DECIDED,
      `An earlier attempt to settle this case issued corrective invoice ${correction.number}. Settle the case with the amounts it credits.`,
      {
        code: 'correction',
        resolutionType: moved?.resolutionType ?? null,
        number: correction.number,
        correctionId: correction.invoiceId,
        total: roundHalfUp(correction.total),
        currency,
        lineAmounts: context.lines.map((l) => `${l.productName}: ${l.credit} ${currency}`).join(', '),
        lines: context.lines.map((l) => ({ returnCaseItemId: l.returnCaseItemId, amount: l.credit })),
        charges,
      },
    );
  }
  return new HttpError(
    409,
    ERROR_CODES.RETURN_SETTLEMENT_DECIDED,
    `An earlier attempt to settle this case already moved ${moved!.amount} ${currency}. Finish it with the same choices.`,
    { code: moved!.resolutionType, resolutionType: moved!.resolutionType, total: moved!.amount, currency },
  );
}
