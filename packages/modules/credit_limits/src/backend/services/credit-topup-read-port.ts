import type { EntityManager } from '@mikro-orm/postgresql';
import type { CreditTopupReadPort, ReturnCreditTopup } from '@endora-commerce/contracts';
import { CreditLimitReturnTopup } from '../entities/credit-limit-return-topup.entity.js';

/** `creditTopupReadPort` — the credit a return case's settlement gave, if any (issue #2903). */
export class CreditTopupReadService implements CreditTopupReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findForReturnCase(returnCaseId: string): Promise<ReturnCreditTopup | null> {
    const row = await this.emFactory().findOne(
      CreditLimitReturnTopup,
      { returnCaseId },
      // The credited Organization may be a related payer outside the reader's
      // reach (`specs/182-related-payers/` RP-7). Filtered, the credit would read
      // as never given, and the money could go out a second time.
      { filters: { org: false } },
    );
    return row ? { amount: row.amount, currency: row.currency } : null;
  }
}
