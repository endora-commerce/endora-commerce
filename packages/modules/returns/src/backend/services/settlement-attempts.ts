import type {
  CreditTopupReadPort,
  IssuedCorrectionReadPort,
  PaymentRefundRecordReadPort,
  RefundUnconfirmed,
  SettlementMoneyState,
  SettlementWitness,
} from '@endora-commerce/contracts';
import { compareDecimals, moneyDifference, moneySum, settlementWitnessSchema } from '@endora-commerce/contracts';
import type { EarlierAttempt } from '../domain/earlier-attempt.js';
import type { SettlementDecision } from '../domain/settlement-decision.js';

export interface SettlementAttemptsDeps {
  /** Each owner is asked only while it is present: a switched-off one refuses the resolution it serves, and no other. */
  isPresent: (moduleId: SettlementWitness) => boolean;
  /** Installed and switched off: it may know something, and cannot be asked. One never installed knows nothing. */
  isOff: (moduleId: SettlementWitness) => boolean;
  refundRecords: PaymentRefundRecordReadPort;
  creditTopups: CreditTopupReadPort;
  issuedCorrections: IssuedCorrectionReadPort;
}

/** How a decided settlement moves its money; `lowersDebt`: it lowers what is owed on a credit limit first (issue #3377). */
export type DecidedMoney = Pick<SettlementDecision, 'resolutionType' | 'lowersDebt'> & {
  /** Issue #3757 — no module is asked for any money: the settlement's own write is all there is. */
  readonly lowersAmountDue?: boolean;
};

/** Two-place decimal strings: what lowers the debt of the order, and what the customer has paid of the rest. */
export interface DebtSplit {
  readonly lowered: string;
  readonly rest: string;
}

/**
 * Issue #3859 — how the case's own unfinished attempt is read before the operator's statement that its
 * refund was not made is recorded: as it will stand once it is.
 */
export interface AttemptAsStated {
  /** Its refund counts as not made. */
  readonly refundNotMade?: boolean;
  /** Its decision is taken back, and with it the debt that it lowered is owed again. */
  readonly takenBack?: boolean;
}

const lower = (a: string, b: string): string => (compareDecimals(a, b) < 0 ? a : b);

/** What an unfinished settlement left behind in the modules that move money and issue documents (issue #2903). */
export class SettlementAttempts {
  constructor(private readonly deps: SettlementAttemptsDeps) {}

  /**
   * What an attempt that stored no decision made, or `null` when nothing
   * recorded one. A refund confirmed as not made is none.
   */
  async withoutDecision(returnCaseId: string, stated: AttemptAsStated = {}): Promise<EarlierAttempt | null> {
    const { isPresent, refundRecords, creditTopups, issuedCorrections } = this.deps;
    const refund = isPresent('payments') && !stated.refundNotMade ? await refundRecords.findByIdempotencyKey(returnCaseId) : null;
    const credit = isPresent('credit_limits') && !stated.takenBack ? await creditTopups.findForReturnCase(returnCaseId) : null;
    const correction = isPresent('invoices') ? await issuedCorrections.findByIdempotencyKey(returnCaseId) : null;
    const moved =
      refund && refund.state !== 'failed'
        ? { resolutionType: 'refund' as const, amount: refund.amount }
        : credit
          ? { resolutionType: credit.resolution, amount: credit.amount }
          : null;
    return moved || correction ? { moved, correction } : null;
  }

  /** The modules that would know of an attempt that stored no decision, and are switched off. */
  unanswered(): SettlementWitness[] {
    return settlementWitnessSchema.options.filter((moduleId) => this.deps.isOff(moduleId));
  }

  /**
   * Whether the platform holds that no money of a decided settlement moved: its
   * owner answers, and has no record of asking for it. Of a refund this says
   * something only for an order the gateway refunds; a refund by hand is never
   * recorded.
   */
  async noMoneyAsked(returnCaseId: string, { resolutionType, lowersDebt, lowersAmountDue }: DecidedMoney): Promise<boolean> {
    if (lowersAmountDue) return true;
    if (resolutionType === 'credit') {
      return this.deps.isPresent('credit_limits') && (await this.deps.creditTopups.findForReturnCase(returnCaseId)) === null;
    }
    if (!this.deps.isPresent('payments')) return false;
    // A debt it lowered is given back with the decision (issue #3395), which only `credit_limits` can do.
    if (lowersDebt && !this.deps.isPresent('credit_limits')) return false;
    const record = await this.deps.refundRecords.findByIdempotencyKey(returnCaseId);
    return !record || record.state === 'failed';
  }

  /**
   * The case's refund while nothing confirms what became of it, and whether the
   * operator may state that it was not made; `null` when it is known, or none
   * was asked of a gateway.
   *
   * A corrective invoice says that it was made, because it is issued only after
   * the money step. A switched-off `invoices` may know of one, unless the stored
   * decision issues none. `decision`: a refund confirmed as not made, whose
   * decision could not be taken back, is the operator's to release too.
   */
  async refundUnconfirmed(
    returnCaseId: string,
    decision: { readonly createCorrection: boolean } | null,
  ): Promise<RefundUnconfirmed | null> {
    const { isPresent, isOff, refundRecords, issuedCorrections } = this.deps;
    if (!isPresent('payments')) return null;
    const record = await refundRecords.findByIdempotencyKey(returnCaseId);
    if (!record || (record.state !== 'pending' && !(decision && record.state === 'failed'))) return null;
    const notMade = async (): Promise<RefundUnconfirmed['notMade']> => {
      if (compareDecimals(record.reported, 0) > 0) return 'partly_reported';
      if (isPresent('invoices')) return (await issuedCorrections.findByIdempotencyKey(returnCaseId)) ? 'corrected' : 'allowed';
      return isOff('invoices') && decision?.createCorrection !== false ? 'invoices_off' : 'allowed';
    };
    return {
      amount: Number(record.amount),
      reported: Number(record.reported),
      notMade: await notMade(),
      ...(record.otherStatedMade ? { otherStatedMade: true as const } : {}),
      ...(record.reportedOnOtherPayments ? { reportedOnOtherPayments: record.reportedOnOtherPayments } : {}),
    };
  }

  /** The case's refund when the provider reported one after it was stated that this one was not made (issue #3342). */
  async reportedAfterStatement(returnCaseId: string): Promise<{ amount: number; reported: number } | null> {
    if (!this.deps.isPresent('payments')) return null;
    const record = await this.deps.refundRecords.findByIdempotencyKey(returnCaseId);
    return record?.reportedAfterStatement ? { amount: Number(record.amount), reported: Number(record.reported) } : null;
  }

  /**
   * Whether the module a decision asks first for its money can be asked now: a
   * refund that lowers a debt asks `credit_limits` before `payments`.
   */
  canAsk({ resolutionType, lowersDebt, lowersAmountDue }: DecidedMoney): boolean {
    if (lowersAmountDue) return true;
    return this.deps.isPresent(resolutionType === 'refund' && !lowersDebt ? 'payments' : 'credit_limits');
  }

  /**
   * Issue #3395 — what the case lowers the debt of its order by, of `amount`,
   * and what is left. What it lowered already is taken as recorded; before that,
   * it is what is owed now. `null` while `credit_limits` cannot say.
   */
  async debtSplit(
    returnCaseId: string,
    order: { id: string; owed: boolean },
    amount: string,
    currency: string,
    stated: AttemptAsStated = {},
  ): Promise<DebtSplit | null> {
    if (!this.deps.isPresent('credit_limits')) return null;
    const done = await this.deps.creditTopups.findForReturnCase(returnCaseId);
    const owed = async () => moneySum([await this.#owedNow(order, currency), done?.reservationLowered ?? '0.00']);
    const lowered = done && !stated.takenBack ? done.reservationLowered : lower(await owed(), amount);
    return { lowered, rest: moneyDifference(amount, lowered) };
  }

  /**
   * Issue #3395 — what is owed for the order on a credit limit before this case
   * is settled: what an unfinished attempt of its own lowered is given back when
   * the case is settled anew.
   */
  async owed(returnCaseId: string, order: { id: string; owed: boolean }, currency: string): Promise<string | null> {
    if (!this.deps.isPresent('credit_limits')) return null;
    const done = await this.deps.creditTopups.findForReturnCase(returnCaseId);
    return moneySum([await this.#owedNow(order, currency), done?.reservationLowered ?? '0.00']);
  }

  async #owedNow(order: { id: string; owed: boolean }, currency: string): Promise<string> {
    const owed = order.owed ? await this.deps.creditTopups.owedForOrder(order.id) : null;
    return owed?.currency === currency ? owed.amount : '0.00';
  }

  /** What is known of the money of a decided settlement. */
  async moneyState(returnCaseId: string, { resolutionType, lowersDebt, lowersAmountDue }: DecidedMoney): Promise<SettlementMoneyState> {
    // None is to move, so nothing stands between the case and its end.
    if (lowersAmountDue) return 'moved';
    if (resolutionType === 'credit') {
      if (!this.deps.isPresent('credit_limits')) return 'unknown';
      return (await this.deps.creditTopups.findForReturnCase(returnCaseId)) ? 'moved' : 'not_recorded';
    }
    if (lowersDebt) {
      if (!this.deps.isPresent('credit_limits')) return 'unknown';
      const done = await this.deps.creditTopups.findForReturnCase(returnCaseId);
      // Nothing was left to pay out.
      if (done && compareDecimals(done.reservationLowered, done.amount) === 0) return 'moved';
    }
    if (!this.deps.isPresent('payments')) return 'unknown';
    const record = await this.deps.refundRecords.findByIdempotencyKey(returnCaseId);
    if (!record || record.state === 'failed') return 'not_recorded';
    if (record.state === 'pending') return 'unknown';
    // On the platform's books for a person to pay: nothing went out by itself.
    return record.state === 'issued' ? 'moved' : 'not_recorded';
  }
}
