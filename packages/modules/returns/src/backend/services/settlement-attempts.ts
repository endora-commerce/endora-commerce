import type {
  CreditTopupReadPort,
  IssuedCorrectionReadPort,
  PaymentRefundRecordReadPort,
  SettlementMoneyState,
  SettlementWitness,
} from '@endora-commerce/contracts';
import { compareDecimals, settlementWitnessSchema } from '@endora-commerce/contracts';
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
export type DecidedMoney = Pick<SettlementDecision, 'resolutionType' | 'lowersDebt'>;

/** What an unfinished settlement left behind in the modules that move money and issue documents (issue #2903). */
export class SettlementAttempts {
  constructor(private readonly deps: SettlementAttemptsDeps) {}

  /**
   * What an attempt that stored no decision made, or `null` when nothing
   * recorded one. A refund confirmed as not made is none.
   */
  async withoutDecision(returnCaseId: string): Promise<EarlierAttempt | null> {
    const { isPresent, refundRecords, creditTopups, issuedCorrections } = this.deps;
    const refund = isPresent('payments') ? await refundRecords.findByIdempotencyKey(returnCaseId) : null;
    const credit = isPresent('credit_limits') ? await creditTopups.findForReturnCase(returnCaseId) : null;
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
  async noMoneyAsked(returnCaseId: string, { resolutionType, lowersDebt }: DecidedMoney): Promise<boolean> {
    if (resolutionType === 'credit') {
      return this.deps.isPresent('credit_limits') && (await this.deps.creditTopups.findForReturnCase(returnCaseId)) === null;
    }
    if (!this.deps.isPresent('payments')) return false;
    if (lowersDebt && (!this.deps.isPresent('credit_limits') || (await this.deps.creditTopups.findForReturnCase(returnCaseId)))) return false;
    const record = await this.deps.refundRecords.findByIdempotencyKey(returnCaseId);
    return !record || record.state === 'failed';
  }

  /**
   * Whether the operator may state that this case's refund was not made: the
   * gateway was asked, and nothing says that the money moved. A corrective
   * invoice does, because it is issued only after the money step; so may one a
   * switched-off `invoices` cannot tell of. `decided`: a refund confirmed as not
   * made, whose decision could not be taken back, is the operator's to release too.
   */
  async refundUnconfirmed(returnCaseId: string, decided: boolean): Promise<boolean> {
    const { isPresent, isOff, refundRecords, issuedCorrections } = this.deps;
    if (!isPresent('payments') || isOff('invoices')) return false;
    const record = await refundRecords.findByIdempotencyKey(returnCaseId);
    if (record?.state !== 'pending' && !(decided && record?.state === 'failed')) return false;
    return !isPresent('invoices') || (await issuedCorrections.findByIdempotencyKey(returnCaseId)) === null;
  }

  /** What is known of the money of a decided settlement. */
  async moneyState(returnCaseId: string, { resolutionType, lowersDebt }: DecidedMoney): Promise<SettlementMoneyState> {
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
