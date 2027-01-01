import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Refund — feature 046 (US5).
 *
 * The financial outcome of a settled case: either money back (`resolutionType =
 * 'refund'`, issued through the payments domain) or store credit
 * (`resolutionType = 'credit'`). `settlementState` records whether the money
 * movement succeeded, is pending manual handling (adapter can't auto-refund), or
 * failed. `attemptNo` supports retries (1 = first).
 *
 * Classified `@TransitivelyScoped('ReturnCase', 'returnCaseId')` (issue #2537):
 * a refund has no tenant column and belongs to exactly one `@OrgScoped` case.
 * The classification attaches no query filter, so every request-driven read
 * loads the case through its scoped read first (the case detail,
 * `ReturnRefundReadService.listForOrder`'s scoped load of the order's cases)
 * and reads refunds by those case ids only.
 */
@TransitivelyScoped('ReturnCase', 'returnCaseId')
@Entity({ tableName: 'refunds' })
export class Refund {
  [OptionalProps]?:
    | 'id'
    | 'payoutDue'
    | 'paidOutAt'
    | 'paidOutByAdminUserId'
    | 'paymentMethodId'
    | 'externalReference'
    | 'providerDetails'
    | 'failureReason'
    | 'correctiveInvoiceId'
    | 'correctiveInvoiceOutcome'
    | 'creditLimitTopupApplied'
    | 'creditDebtLowered'
    | 'amountDueLowered'
    | 'paymentStatedReceived'
    | 'attemptNo'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  returnCaseId!: string;

  /** `refund` (money) | `credit` (store credit). */
  @Property({ type: 'string', length: 16 })
  resolutionType!: 'refund' | 'credit';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'uuid', nullable: true })
  paymentMethodId?: string | null;

  /** `issued` | `pending_manual` | `failed`. */
  @Property({ type: 'string', length: 16 })
  settlementState!: 'issued' | 'pending_manual' | 'failed';

  @Property({ type: 'string', length: 128, nullable: true })
  externalReference?: string | null;

  @Property({ type: 'json', nullable: true })
  providerDetails?: Record<string, unknown> | null;

  @Property({ type: 'text', nullable: true })
  failureReason?: string | null;

  @Property({ type: 'uuid', nullable: true })
  correctiveInvoiceId?: string | null;

  /**
   * What became of the corrective invoice (D-92, issue #156).
   *
   * `correctiveInvoiceId` alone is a two-way answer to a three-way question —
   * `null` stood for "not due", "not requested" and "asked for, and we do not
   * know" at once, and the distinction lived only in the settlement response
   * and the audit entry, neither of which survives a reload. `issued` is
   * exactly the case where `correctiveInvoiceId` is set.
   *
   * Issue #2754 — `awaiting_invoice`: a complaint settled with money before the
   * order's first VAT invoice, whose correction follows that invoice; it moves
   * to `issued` or `failed` only through `return_case.corrective_invoice.record`.
   * `not_due` stays final for a return. A complaint's `not_due`, written by
   * 0.115.0 for a complaint settled before the invoice, is read as
   * `awaiting_invoice`.
   */
  @Property({ type: 'string', length: 16 })
  correctiveInvoiceOutcome: 'issued' | 'not_due' | 'not_requested' | 'awaiting_invoice' | 'failed' | 'replaced' = 'not_requested';

  /**
   * Issue #3412 — the document that stands in for the correction, as the
   * operator entered it. Both are set exactly when the outcome is `replaced`.
   */
  @Property({ type: 'string', length: 128, nullable: true })
  correctionReplacedByNumber?: string | null = null;

  /** Its calendar day, `YYYY-MM-DD`. */
  @Property({ type: 'date', nullable: true })
  correctionReplacedByDate?: string | null = null;

  @Property({ type: 'boolean' })
  creditLimitTopupApplied: boolean = false;

  /**
   * Issue #3395 — the part of `amount` that lowered what was owed for the order
   * on a credit limit; the rest was paid out, or raised the limit. `null`: none
   * did, or the case was settled before this was recorded.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  creditDebtLowered?: string | null = null;

  /**
   * Issue #3757 — the order had no recorded payment, so none of `amount` was paid out: what the
   * customer has to pay for the order is lower by this. `null`: the refund paid out, or lowered a
   * debt on a credit limit.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  amountDueLowered?: string | null = null;

  /**
   * Issue #3765 — the order had no recorded payment, and the operator stated that the money did
   * arrive. A later return of the order cannot say that it did not.
   */
  @Property({ type: 'boolean' })
  paymentStatedReceived: boolean = false;

  /**
   * Issue #905 — a person sends this money (all of `amount` but
   * `creditDebtLowered`): no gateway sent it and no credit limit was raised by
   * it. `settlementState` does not say so: a refund by bank transfer is `issued`
   * as soon as it is settled.
   */
  @Property({ type: 'boolean' })
  payoutDue: boolean = false;

  /** When an operator confirmed that they sent it; set only on a refund with `payoutDue`. */
  @Property({ type: 'datetime', nullable: true })
  paidOutAt?: Date | null = null;

  @Property({ type: 'uuid', nullable: true })
  paidOutByAdminUserId?: string | null = null;

  @Property({ type: 'integer' })
  attemptNo: number = 1;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
