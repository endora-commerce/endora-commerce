import type {
  CreditTopupReadPort,
  IssuedCorrectionReadPort,
  PaymentRefundRecordReadPort,
  SettlementMoneyState,
} from '@endora-commerce/contracts';
import type { EarlierAttempt } from '../domain/earlier-attempt.js';

export interface SettlementAttemptsDeps {
  /** Each owner is asked only while it is present: a switched-off one refuses the resolution it serves, and no other. */
  isPresent: (moduleId: 'payments' | 'credit_limits' | 'invoices') => boolean;
  refundRecords: PaymentRefundRecordReadPort;
  creditTopups: CreditTopupReadPort;
  issuedCorrections: IssuedCorrectionReadPort;
}

/** What an unfinished settlement left behind in the modules that move money and issue documents (issue #2903). */
export class SettlementAttempts {
  constructor(private readonly deps: SettlementAttemptsDeps) {}

  /**
   * What an attempt that stored no decision made, or `null` when nothing
   * recorded one. A refund the gateway refused moved nothing, so it is none.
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
          ? { resolutionType: 'credit' as const, amount: credit.amount }
          : null;
    return moved || correction ? { moved, correction } : null;
  }

  /** What is known of the money of a decided settlement. */
  async moneyState(returnCaseId: string, resolutionType: 'refund' | 'credit'): Promise<SettlementMoneyState> {
    if (resolutionType === 'credit') {
      if (!this.deps.isPresent('credit_limits')) return 'unknown';
      return (await this.deps.creditTopups.findForReturnCase(returnCaseId)) ? 'moved' : 'not_recorded';
    }
    if (!this.deps.isPresent('payments')) return 'unknown';
    const record = await this.deps.refundRecords.findByIdempotencyKey(returnCaseId);
    if (!record || record.state === 'failed') return 'not_recorded';
    if (record.state === 'pending') return 'unknown';
    // On the platform's books for a person to pay: nothing went out by itself.
    return record.state === 'issued' ? 'moved' : 'not_recorded';
  }
}
