import type { EntityManager } from '@mikro-orm/postgresql';
import type { PaymentRefundPort } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { ReturnCase } from '../entities/return-case.entity.js';

const PAGE = 500;

export interface RefundStatementErasureDeps {
  readonly emFactory: () => EntityManager;
  readonly paymentsPresent: () => boolean;
  readonly paymentRefund: Pick<PaymentRefundPort, 'eraseStatementReasons'>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * Why an operator stated the outcome of a case's refund is free text about the
 * customer, and `payments` keeps it on the refund's record (issue #3419). It is
 * cleared once the case's data was erased: at once, and by the daily
 * maintenance for what that missed (`payments` off, or a failure). A guest's case
 * has no platform order, so no gateway refund and no statement.
 */
export class RefundStatementErasure {
  constructor(private readonly deps: RefundStatementErasureDeps) {}

  /** After an erasure, which stands whatever happens here. */
  async clear(customerAccountId: string): Promise<void> {
    if (!this.deps.paymentsPresent()) return;
    try {
      const cases = await this.deps
        .emFactory()
        .find(ReturnCase, { customerAccountId, personalDataErasedAt: { $ne: null }, orderId: { $ne: null } }, { fields: ['id'] });
      await this.deps.paymentRefund.eraseStatementReasons(cases.map((c) => c.id));
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.deps.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'returns: the reason of a refund statement was not cleared; the daily maintenance retries',
      );
    }
  }

  async hasWork(): Promise<boolean> {
    return this.deps.paymentsPresent();
  }

  /** Every erased case, so a reason stated after its erasure goes too. */
  async reconcile(): Promise<number> {
    let cleared = 0;
    let after: string | null = null;
    for (;;) {
      const page: Array<{ id: string }> = await this.deps.emFactory().find(
        ReturnCase,
        { personalDataErasedAt: { $ne: null }, orderId: { $ne: null }, ...(after ? { id: { $gt: after } } : {}) },
        { fields: ['id'], orderBy: { id: 'asc' }, limit: PAGE },
      );
      cleared += await this.deps.paymentRefund.eraseStatementReasons(page.map((c) => c.id));
      if (page.length < PAGE) return cleared;
      after = page[page.length - 1]!.id;
    }
  }
}
