import type { CustomerAccountReadPort, OrderReadPort, PaymentStatementReasonErasurePort } from '@endora-commerce/contracts';
import type { PaymentRefundLedger } from './payment-refund-ledger.js';

/**
 * Issue #3915 — `paymentStatementReasonErasurePort`, which the erasure pass of
 * `returns` uses, also while this module is off; the contract is
 * {@link PaymentStatementReasonErasurePort}'s.
 */
export class StatementReasonErasure implements PaymentStatementReasonErasurePort {
  constructor(
    private readonly accounts: Pick<CustomerAccountReadPort, 'findById'>,
    private readonly orders: Pick<OrderReadPort, 'findByIds'>,
    private readonly ledger: Pick<PaymentRefundLedger, 'eraseStatementReasons'>,
  ) {}

  async eraseForAccount(customerAccountId: string, idempotencyKeys: readonly string[]): Promise<number> {
    const account = await this.accounts.findById(customerAccountId);
    if (account !== null && account.anonymizedAt === null) {
      throw new Error(`[payments] the account ${customerAccountId} is not anonymised; the reasons of its refund statements stay.`);
    }
    return this.ledger.eraseStatementReasons(idempotencyKeys, async (orderIds) => {
      const orders = await this.orders.findByIds(orderIds);
      // A member can file a return for an order a colleague placed.
      const theirs = orders.filter(
        (order) => order.placedByCustomerAccountId === customerAccountId || (account !== null && order.organizationId === account.organizationId),
      );
      return new Set(theirs.map((order) => order.id));
    });
  }
}
