import { z } from 'zod';
import {
  ERROR_CODES,
  compareDecimals,
  deductionKindSchema,
  moneyDifference,
  roundHalfUp,
  settlementWitnessSchema,
  type RefundUnconfirmed,
  type SettlementRequest,
  type SettlementWitness,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { caseReference } from './case-reference.js';

/**
 * What a settlement decided (issue #2903), stored on the case before its money
 * moves (`return_cases.settlement_decision`).
 *
 * A settlement moves money and issues documents before it can write its
 * outcome, so an attempt whose commit failed leaves them behind. Recomputed, a
 * retry could reach other amounts than the first attempt paid, or pay a second
 * time by another way. The decision holds everything the settlement worked out,
 * so a retry repeats it and works out nothing.
 *
 * Amounts are two-place decimal strings.
 */
const money = z.string().regex(/^\d+\.\d{2}$/);

const chargeSchema = z.strictObject({
  /** The default recomputed when it was decided, stored on the case at the end. */
  default: money,
  approved: money,
  /** Whether the request named the amount: a retry that leaves it out then asks for `default`. */
  stated: z.boolean(),
});

export const settlementDecisionSchema = z.strictObject({
  version: z.literal(1),
  resolutionType: z.enum(['refund', 'credit']),
  refundPaymentMethodId: z.string().nullable(),
  createCorrection: z.boolean(),
  /**
   * Issues #3377, #3395 — a refund of an order still owed on a credit limit: it
   * lowers that debt before it pays anything out. Stored, because the order may
   * be marked as paid before the settlement is finished.
   */
  lowersDebt: z.boolean().default(false),
  /**
   * Issue #3757 — a refund of an order with no recorded payment that pays nothing out: what the
   * customer has to pay for the order goes down by all of it.
   */
  lowersAmountDue: z.boolean().default(false),
  /** With `lowersDebt`: what is left to pay out, as the operator confirmed it (issue #3395). */
  payout: money.optional(),
  /** The settlement's moment, which its documents name and the case is resolved at. */
  decidedAt: z.iso.datetime(),
  /** The shop's zone then: the calendar day on the documents is the first attempt's whatever the setting says now. */
  timeZone: z.string().min(1),
  lines: z.array(
    z.strictObject({
      returnCaseItemId: z.string(),
      /** What the request asked for the line: an amount equal to a default settles at another one. */
      requested: money,
      approved: money,
      defaultRefund: money,
      defaultDiscount: money,
      deduction: z
        .strictObject({ kind: deductionKindSchema, amount: money, reason: z.string().nullable() })
        .nullable(),
    }),
  ),
  delivery: chargeSchema,
  surcharge: chargeSchema,
  total: money,
  /** What `return.settled` records of how the amounts were reached: line ids and codes, never an amount. */
  audit: z.strictObject({
    recomputedDefaultItemIds: z.array(z.string()),
    ceilingBoundItemIds: z.array(z.string()),
    earlierAttempt: z.boolean(),
    resolutionStatedByOperator: z.boolean(),
    /** The switched-off modules the operator answered for: nothing was paid or issued earlier. Empty when none was asked. */
    nothingEarlierStatedFor: z.array(settlementWitnessSchema),
    /** The operator stated that this case's unconfirmed refund was not made. */
    refundStatedNotMade: z.literal(true).optional(),
    /** Issue #3757 — no payment was recorded, and the operator stated that the money did arrive. */
    paymentStatedReceived: z.literal(true).optional(),
  }),
});
export type SettlementDecision = z.infer<typeof settlementDecisionSchema>;

/** What a settlement carries out. Only one that moves money is stored: a replacement and a repair leave nothing behind. */
export type SettlementPlan = Omit<SettlementDecision, 'resolutionType'> & { resolutionType: SettlementRequest['resolutionType'] };

/** Whether a plan moves money, and so is a decision to store. */
export function isDecision(plan: SettlementPlan): plan is SettlementDecision {
  return plan.resolutionType === 'refund' || plan.resolutionType === 'credit';
}

/** The facts of a case a decision is read by. */
export interface DecidedCase {
  readonly id: string;
  readonly rmaNumber?: string | null;
  readonly settlementDecision?: unknown;
  readonly settlementDecidedAt?: Date | null;
}

/**
 * The open decision of a case, or `null` when it has none. One that cannot be
 * read — another version, another shape, a half-written pair — is refused:
 * working it out again is what the decision exists to prevent.
 */
export function readSettlementDecision(rc: DecidedCase): SettlementDecision | null {
  if (rc.settlementDecision == null && rc.settlementDecidedAt == null) return null;
  const parsed = settlementDecisionSchema.safeParse(rc.settlementDecision);
  if (parsed.success) return parsed.data;
  const reference = caseReference(rc);
  throw new HttpError(
    409,
    ERROR_CODES.RETURN_SETTLEMENT_DECISION_UNREADABLE,
    `The settlement of return ${reference} was started, but what it decided cannot be read, so it was not settled.`,
    { reference, returnCaseId: rc.id },
  );
}

/** Whether a settlement of the case was started and not finished. Asks nothing of the decision itself. */
export function hasUnfinishedSettlement(rc: DecidedCase): boolean {
  return rc.settlementDecision != null || rc.settlementDecidedAt != null;
}

/** What an unfinished settlement blocks until it is finished. */
export function settlementUnfinished(rc: DecidedCase): HttpError {
  const reference = caseReference(rc);
  return new HttpError(
    409,
    ERROR_CODES.RETURN_SETTLEMENT_UNFINISHED,
    `The settlement of return ${reference} was started and not finished. Finish it first.`,
    { reference, returnCaseId: rc.id },
  );
}

/** The refusal of a case an earlier attempt may have paid or issued for, while nobody can say. */
export function earlierAttemptUnknown(rc: DecidedCase, modules: readonly SettlementWitness[]): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.RETURN_EARLIER_ATTEMPT_UNKNOWN,
    `An earlier attempt may have settled a return of this order, and ${modules.join(', ')} cannot say: it is switched off. Switch it on, or confirm that nothing was paid or issued.`,
    { code: modules[0]!, modules: [...modules], returnCaseId: rc.id },
  );
}

/** The refusal of a refund that expects to pay out another amount than the customer has paid of it (issue #3395). */
export function payoutMismatch(currency: string, requested: number, split: { lowered: string; rest: string }): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.RETURN_PAYOUT_MISMATCH,
    `This refund pays out ${split.rest} ${currency}, not ${roundHalfUp(requested)} ${currency}: ${split.lowered} ${currency} lowers what is owed for the order.`,
    { requested: roundHalfUp(requested), payable: split.rest, lowered: split.lowered, currency },
  );
}

/** The refusal of a refund or a credit of an order with no recorded payment that does not say what became of the money (issue #3757). */
export function paymentNotRecorded(resolutionType: 'refund' | 'credit'): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.RETURN_PAYMENT_NOT_RECORDED,
    resolutionType === 'refund'
      ? 'No payment is recorded for this order. Say whether the refund lowers what is left to pay (`amount_due_lowered`) or the money did arrive (`payment_received`).'
      : 'No payment is recorded for this order. A credit can be given only when the money did arrive (`payment_received`).',
    { code: resolutionType },
  );
}

/** The refusal of a settlement that pays nothing out, of an order that has been paid since (issue #3757). */
export function paymentRecordedSince(rc: DecidedCase): HttpError {
  return new HttpError(409, ERROR_CODES.RETURN_PAYMENT_RECORDED, 'The order has been paid since. Reload the return and settle it again.', {
    returnCaseId: rc.id,
  });
}

/** The refusal of a settlement that pays nothing out, once another return of the order stated that the money did arrive (issue #3765). */
export function paymentStatedReceived(by: { id: string; reference: string }): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.RETURN_PAYMENT_STATED_RECEIVED,
    `Return ${by.reference} of this order was settled as one whose money did arrive, so this one is paid out too (\`payment_received\`).`,
    { returnCaseId: by.id, reference: by.reference },
  );
}

/** Issue #3757 — a debit note says that its damages were deducted from the refund, and nothing is paid out here. */
export function damagesWithoutPayout(): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.RETURN_DAMAGES_WITHOUT_PAYOUT,
    'Damages cannot be withheld from a refund that pays nothing out. Withhold a fee if that is correct, or record the payment of the order first.',
  );
}

/** Why a case is not closed without its correction, or keeps the one it waits for (issue #3412). */
export type CorrectionWaiverRefusal = 'not_started' | 'correction_possible' | 'money_not_moved' | 'future_date' | 'not_to_issue';

export function correctionWaiverRefused(rc: DecidedCase, code: CorrectionWaiverRefusal): HttpError {
  return new HttpError(409, ERROR_CODES.RETURN_CORRECTION_WAIVER_REFUSED, 'This return cannot go without its corrective invoice now.', {
    code,
    returnCaseId: rc.id,
  });
}

/** The refusal of what the operator states about the case's refund (issue #2903). */
export function refundStatementRefused(
  rc: DecidedCase & { readonly currency: string },
  code:
    | Exclude<RefundUnconfirmed['notMade'], 'allowed'>
    | 'none_unconfirmed'
    | 'future_date'
    | 'case_open'
    | 'before_request'
    | 'already_stated'
    | 'no_payout_due'
    | 'gateway_asked'
    | 'reported_after_statement',
  refund: Pick<RefundUnconfirmed, 'amount' | 'reported'> | null = null,
  more: Record<string, string> = {},
): HttpError {
  return new HttpError(409, ERROR_CODES.RETURN_REFUND_STATEMENT_REFUSED, 'What is known about the refund of this return does not allow that statement.', {
    code,
    returnCaseId: rc.id,
    ...((code === 'partly_reported' || code === 'reported_after_statement') && refund
      ? { amount: roundHalfUp(refund.amount), reported: roundHalfUp(refund.reported), currency: rc.currency }
      : {}),
    ...more,
  });
}

const same = (a: string | number, b: string | number): boolean => compareDecimals(a, b) === 0;

/**
 * Whether `input` asks for the settlement already decided. Compared are the
 * choices that move money or shape a document, as they take effect: a line the
 * request leaves out asks for its stored amount (`storedAmountOf`), as it did
 * the first time. The reason for a deduction is not compared: the stored one
 * is used, and it may have been erased since.
 */
export function isSameSettlement(
  decision: SettlementDecision,
  input: SettlementRequest,
  context: {
    /** The correction this request asks for, after the rule that may require one. */
    readonly createCorrection: boolean;
    readonly storedAmountOf: (returnCaseItemId: string) => string | number | undefined;
  },
): boolean {
  if (input.resolutionType !== decision.resolutionType) return false;
  // Issue #3757 — a repeat may leave the choice out: it is on record.
  if (input.paymentNotRecorded !== undefined && (input.paymentNotRecorded === 'amount_due_lowered') !== decision.lowersAmountDue) return false;
  // One that names a method and no choice asks for a payout, as the form does once the order is paid.
  if (decision.lowersAmountDue && input.paymentNotRecorded === undefined && input.refundPaymentMethodId) return false;
  if (input.resolutionType === 'refund' && !decision.lowersAmountDue && (input.refundPaymentMethodId ?? null) !== decision.refundPaymentMethodId) return false;
  if (context.createCorrection !== decision.createCorrection) return false;

  const asked = new Map(input.lines.map((l) => [l.returnCaseItemId, l]));
  for (const line of decision.lines) {
    const said = asked.get(line.returnCaseItemId);
    asked.delete(line.returnCaseItemId);
    const amount = said?.approvedRefundAmount ?? context.storedAmountOf(line.returnCaseItemId);
    if (amount === undefined) return false;
    const requested = roundHalfUp(amount);
    if (!same(requested, line.requested) && !same(requested, line.approved)) return false;
    if (line.deduction ? (said?.deductionKind ?? 'fee') !== line.deduction.kind : said?.deductionKind !== undefined) return false;
  }
  // A line the case does not have.
  if (asked.size > 0) return false;

  return (
    sameCharge(decision.delivery, input.deliveryRefundAmount) && sameCharge(decision.surcharge, input.surchargeRefundAmount)
  );
}

function sameCharge(decided: SettlementDecision['delivery'], requested: number | undefined): boolean {
  if (requested === undefined) return !decided.stated || same(decided.default, decided.approved);
  return same(roundHalfUp(requested), decided.approved);
}

/** The refusal of a request that is not the settlement already decided, showing it. */
export function settlementAlreadyDecided(currency: string, decision: SettlementDecision): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.RETURN_SETTLEMENT_DECIDED,
    `This case is already being settled as a ${decision.resolutionType} of ${decision.total} ${currency}. Finish it with the same choices.`,
    {
      code: decision.resolutionType,
      resolutionType: decision.resolutionType,
      refundPaymentMethodId: decision.refundPaymentMethodId,
      createCorrectiveInvoice: decision.createCorrection,
      total: decision.total,
      currency,
      deliveryRefundAmount: decision.delivery.approved,
      surchargeRefundAmount: decision.surcharge.approved,
      lines: decision.lines.map((l) => ({
        returnCaseItemId: l.returnCaseItemId,
        approvedRefundAmount: l.approved,
        deductionKind: l.deduction?.kind ?? null,
      })),
    },
  );
}

/**
 * A stored decision without the operator's reasons, for an erasure of the
 * customer's personal data. Works on the raw value: a decision that cannot be
 * read is still erased.
 */
export function withoutDeductionReasons(stored: unknown): unknown {
  if (Array.isArray(stored)) return stored.map(withoutDeductionReasons);
  if (stored === null || typeof stored !== 'object') return stored;
  return Object.fromEntries(
    Object.entries(stored).map(([key, value]) => [key, key === 'reason' ? null : withoutDeductionReasons(value)]),
  );
}

/** How far a retyped amount may be from the document's: a cent of rounding. */
const TOLERANCE = '0.01';

/** Whether two amounts are the same to a cent of rounding. */
export function withinACent(a: string | number, b: string | number): boolean {
  const d = moneyDifference(a, b);
  return compareDecimals(d, TOLERANCE) <= 0 && compareDecimals(d, `-${TOLERANCE}`) >= 0;
}
