import type { EntityManager } from '@mikro-orm/postgresql';
import type { CreditTopupReadPort, ReturnCreditTopup } from '@endora-commerce/contracts';
import { CreditLimitReservation } from '../entities/credit-limit-reservation.entity.js';
import { CreditLimitReturnTopup } from '../entities/credit-limit-return-topup.entity.js';

/** `creditTopupReadPort` — what a return case's settlement did here, if anything (issue #2903). */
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
    return row
      ? {
          amount: row.amount,
          currency: row.currency,
          resolution: row.resolution,
          reservationLowered: row.reservationLowered,
        }
      : null;
  }

  async owedForOrder(orderId: string): Promise<{ amount: string; currency: string } | null> {
    const row = await this.emFactory().findOne(
      CreditLimitReservation,
      { orderId, status: 'active' },
      { orderBy: { createdAt: 'desc' } },
    );
    return row ? { amount: row.amount, currency: row.currency } : null;
  }
}
