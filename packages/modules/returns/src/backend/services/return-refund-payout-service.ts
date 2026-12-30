import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape, moneyDifference } from '@endora-commerce/contracts';
import type { AdminUserReadPort, PaymentRefundPort, ReturnRefundPayout } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { makeRecordRefundPayoutCommand } from '../commands/return-case-refund-payout-record.command.js';
import { refundStatementRefused } from '../domain/settlement-decision.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { adminNameOf } from './authorizer-names.js';

export interface ReturnRefundPayoutServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  paymentRefund: Pick<PaymentRefundPort, 'statePaidByHand'>;
  /** Absent: whoever confirmed a payout is not named. */
  adminUsers?: Pick<AdminUserReadPort, 'findByIds'>;
}

type PayoutFacts = Pick<Refund, 'amount' | 'creditDebtLowered' | 'payoutDue' | 'paidOutAt' | 'paidOutByAdminUserId'>;

/** What a person sends of a refund, as the case detail reads it; `null` when nobody has to. */
export async function refundPayoutOf(
  refund: PayoutFacts | null,
  adminUsers: Pick<AdminUserReadPort, 'findByIds'> | undefined,
): Promise<ReturnRefundPayout | null> {
  if (!refund?.payoutDue) return null;
  return {
    amount: Number(toPayOut(refund)),
    paidOutAt: refund.paidOutAt?.toISOString() ?? null,
    by: await adminNameOf(adminUsers, refund.paidOutByAdminUserId),
  };
}

/** All of the refund but what only lowered a debt (issue #3395). */
const toPayOut = (refund: Pick<Refund, 'amount' | 'creditDebtLowered'>): string =>
  moneyDifference(refund.amount, refund.creditDebtLowered ?? '0.00');

/**
 * Issue #905 — *Mark as paid out*. A refund no gateway sends is recorded when
 * the case is settled, and the money goes out later, by a person. The deadline
 * of a consumer's withdrawal ends when an operator confirms that; the
 * confirmation may be taken back. `settlementState` stays what the settlement
 * recorded. An invoice and the *refunded* mark count the refund from the confirmation on (issue #3819).
 */
export class ReturnRefundPayoutService {
  constructor(private readonly deps: ReturnRefundPayoutServiceDeps) {}

  async record(caseId: string, paidOut: boolean): Promise<ReturnRefundPayout> {
    const rc = isUuidShape(caseId) ? await this.deps.emFactory().findOne(ReturnCase, { id: caseId }) : null;
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const refund = await this.deps.emFactory().findOne(Refund, { returnCaseId: rc.id });
    if (!refund?.payoutDue) throw refundStatementRefused(rc, 'no_payout_due');
    // `payments` is told first, so no gateway is asked for it afterwards; told again, it changes
    // nothing. Taking the confirmation back does not untell it: the money is still to be sent by hand.
    if (paidOut && !refund.paidOutAt && refund.settlementState === 'pending_manual' && refund.resolutionType === 'refund' && rc.orderId != null) {
      const told = await this.deps.paymentRefund.statePaidByHand({
        orderId: rc.orderId,
        amount: Number(toPayOut(refund)),
        currency: refund.currency,
        ...(refund.paymentMethodId ? { paymentMethodId: refund.paymentMethodId } : {}),
        idempotencyKey: rc.id,
      });
      if (!told) throw refundStatementRefused(rc, 'gateway_asked');
    }
    await this.deps.commandBus.run<void>(makeRecordRefundPayoutCommand({ returnCaseId: rc.id, refundId: refund.id, paidOut }));
    const stored = await this.deps.emFactory().findOneOrFail(Refund, { id: refund.id });
    return (await refundPayoutOf(stored, this.deps.adminUsers))!;
  }
}
