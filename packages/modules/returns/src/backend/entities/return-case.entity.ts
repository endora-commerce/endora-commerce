import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { randomUUID } from 'crypto';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import type {
  AlternativeConsentSource,
  AlternativeResolution,
  DebitNoteOutcome,
  ReturnAddressSnapshot,
  ReturnContact,
  ShownClause,
} from '@endora-commerce/contracts';

/**
 * ReturnCase — feature 046 (RMA case).
 *
 * One per customer return/complaint submission against an order. `kind`
 * distinguishes a withdrawal-style Return from a warranty Complaint (the
 * free-return window applies only to `return`). `rmaNumber` is assigned on
 * authorization (`${prefix}${seq}${suffix}`) and unique; `statusCode` references
 * `return_statuses.code` and is governed by the configurable workflow.
 */
@OrgScoped()
@Entity({ tableName: 'return_cases' })
export class ReturnCase {
  [OptionalProps]?:
    | 'id'
    | 'rmaNumber'
    | 'organizationId'
    | 'returnDeliveryMethodId'
    | 'appliedReturnCost'
    | 'returnCostBearer'
    | 'statedCostBearer'
    | 'freeReturnEligible'
    | 'resolutionType'
    | 'refundPaymentMethodId'
    | 'totalRefundAmount'
    | 'defaultDeliveryRefund'
    | 'approvedDeliveryRefund'
    | 'defaultSurchargeRefund'
    | 'approvedSurchargeRefund'
    | 'rejectionReason'
    | 'authorizedAt'
    | 'authorizedByAdminUserId'
    | 'purchaseProofNumber'
    | 'purchaseDate'
    | 'contact'
    | 'returnAddress'
    | 'acceptedClauses'
    | 'clausesAcceptedAt'
    | 'resolutionNote'
    | 'submissionKey'
    | 'personalDataErasedAt'
    | 'guestSessionId'
    | 'language'
    | 'contactVerifiedAt'
    | 'trackingVersion'
    | 'resolvedAt'
    | 'settlementDecision'
    | 'settlementDecidedAt'
    | 'filedBeforeDecisions'
    | 'closedAt'
    | 'consumerWithdrawal'
    | 'deliveryRefused'
    | 'debitNoteOutcome'
    | 'debitNoteId'
    | 'debitNoteNumber'
    | 'withdrawalReceivedAt'
    | 'withdrawalReceivedNote'
    | 'goodsNotExpected'
    | 'goodsStatedAt'
    | 'goodsNotExpectedReason'
    | 'goodsStatedByAdminUserId'
    | 'withdrawalMarkedAt'
    | 'withdrawalMarkReason'
    | 'withdrawalMarkedByAdminUserId'
    | 'reimbursementDueAt'
    | 'reimbursementNotifiedState'
    | 'goodsReceivedAt'
    | 'nothingOwed'
    | 'differenceOwed'
    | 'differenceDueAt'
    | 'returnProofAt'
    | 'reimbursementExcludedAt'
    | 'reimbursementExcludedReason'
    | 'reimbursementExcludedByAdminUserId'
    | 'alternativeConsentResolution'
    | 'alternativeConsentAt'
    | 'alternativeConsentNote'
    | 'alternativeConsentByAdminUserId'
    | 'alternativeConsentSource'
    | 'refundAccountNumber'
    | 'refundAccountRejected'
    | 'refundAccountClearFailureNotifiedAt'
    | 'refundMethodConsentAt'
    | 'refundMethodConsentSource'
    | 'refundMethodConsentNote'
    | 'refundMethodConsentByAdminUserId'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** `return` (withdrawal) or `complaint` (defect/warranty). */
  @Property({ type: 'string', length: 16 })
  kind!: 'return' | 'complaint';

  /** Assigned on authorization; null until then. */
  @Property({ type: 'string', length: 64, nullable: true })
  @Unique()
  rmaNumber?: string | null;

  /**
   * `null` = a complaint without a platform order (`specs/180-off-platform-complaints/`
   * R5): *off-platform* is derived from this, never stored.
   */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  orderId!: string | null;

  @Property({ type: 'uuid' })
  @Index()
  salesChannelId!: string;

  /**
   * `null` = a **guest case** (`specs/181-guest-complaints/` research R-2): filed by a
   * person without an account, and then with no organization either — the database
   * refuses one that carries an organization (`return_cases_guest_no_org_check`, R-1).
   * *Guest* is derived from this, never stored. Required on creation, so every write
   * path says which it is.
   */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  customerAccountId!: string | null;

  @Property({ type: 'uuid', nullable: true })
  @Index()
  organizationId?: string | null;

  /**
   * A guest case only (issue #3346): the language the guest asked for the link in, taken from
   * the verification, and the one every e-mail about the case is written in. `null` on an
   * account's case, and on a guest's case filed before the column existed.
   */
  @Property({ type: 'string', length: 35, nullable: true })
  language?: string | null;

  @Property({ type: 'string', length: 64 })
  @Index()
  statusCode!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({ type: 'uuid', nullable: true })
  returnDeliveryMethodId?: string | null;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  appliedReturnCost: string = '0.00';

  /**
   * Who bears the return shipping cost: `shop` or `customer`. Written when the case is filed and
   * when a return delivery method is chosen, by `domain/return-cost.ts`, so it never contradicts
   * {@link statedCostBearer}.
   */
  @Property({ type: 'string', length: 16 })
  returnCostBearer: 'shop' | 'customer' = 'customer';

  /**
   * Issue #3896 — who pays for sending the goods back, as the customer was told when the case was
   * filed; `null` = nothing was said, and on every case filed before. Fixed at filing: changing
   * `returns.return_shipping_cost_bearer` later changes no case.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  statedCostBearer?: 'shop' | 'customer' | null;

  @Property({ type: 'boolean' })
  freeReturnEligible: boolean = false;

  /** `refund` | `credit` | `replacement` | `repair` | `settled_outside`; null until settlement. */
  @Property({ type: 'string', length: 16, nullable: true })
  resolutionType?: 'refund' | 'credit' | 'replacement' | 'repair' | 'settled_outside' | null;

  @Property({ type: 'uuid', nullable: true })
  refundPaymentMethodId?: string | null;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  totalRefundAmount: string = '0.00';

  /**
   * Issue #876 — what the case refunds of the order's delivery cost and of its
   * payment surcharge: a consumer's withdrawal from the whole sale refunds both
   * (Directive 2011/83 art. 13(1)) on the case that completes it
   * (`domain/charge-refunds.ts`). The default is the cap within the withdrawal
   * window and 0 outside it; the approved amount is what the case refunds —
   * provisional at creation, recomputed at settlement. `0.00` on every other
   * case. `totalRefundAmount` includes the approved amounts.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2 })
  defaultDeliveryRefund: string = '0.00';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  approvedDeliveryRefund: string = '0.00';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  defaultSurchargeRefund: string = '0.00';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  approvedSurchargeRefund: string = '0.00';

  @Property({ type: 'text', nullable: true })
  rejectionReason?: string | null;

  @Property({ type: 'datetime' })
  submittedAt!: Date;

  @Property({ type: 'datetime', nullable: true })
  authorizedAt?: Date | null;

  /**
   * `specs/180-off-platform-complaints/` FR-A40 — the administrator whose action
   * moved the case into `authorized`, stamped in the same flush as `authorizedAt`
   * by whichever path entered the status (research R-7.3). `null` for a system
   * actor, and for a case authorized before the column existed whose audit entry
   * names nobody (FR-A43). No FK: `admin_users` owns that table.
   */
  @Property({ type: 'uuid', nullable: true })
  authorizedByAdminUserId?: string | null;

  @Property({ type: 'datetime', nullable: true })
  resolvedAt?: Date | null;

  /**
   * Issue #2903 — what an unfinished settlement decided, written before its
   * money moves and cleared when the case is resolved, so a retry finishes the
   * same settlement instead of making another. Read only through
   * `readSettlementDecision`, which checks its version and shape.
   */
  @Property({ type: 'json', columnType: 'jsonb', nullable: true })
  settlementDecision?: unknown;

  /** When the decision was made; set exactly while one is open. */
  @Property({ type: 'datetime', nullable: true })
  settlementDecidedAt?: Date | null;

  /**
   * Issue #2903 — unsettled when decisions began to be stored, so an earlier
   * attempt at settling it can have left money and documents behind and no
   * decision. Set by the migration alone.
   */
  @Property({ type: 'boolean', default: false })
  filedBeforeDecisions: boolean = false;

  /**
   * When the case entered a terminal status (`specs/181-guest-complaints/` research
   * R-9, owner ruling 3): written by the transition service in the status's flush. A
   * terminal status has no exit, so it is written once. Not back-filled.
   */
  @Property({ type: 'datetime', nullable: true })
  closedAt?: Date | null;

  /**
   * Issue #905 (design §2) — a consumer's withdrawal from a distance contract:
   * a `return` by a personal Organization, filed while the withdrawal function
   * was available. Set when the case is filed; an operator can mark any other
   * return as one (`withdrawalMarkedAt`, issue #3722). `null` = filed before the classification existed, read as `false`.
   */
  @Property({ type: 'boolean', nullable: true })
  consumerWithdrawal?: boolean | null;

  /**
   * Issue #2787 — the operator marked the case *Parcel refused — never
   * delivered*: the goods never reached the buyer. Set before settlement only
   * (`return_case.delivery_refused.set`), and only on a `return`. Settled
   * before the order's first VAT invoice, its goods stay off that invoice and
   * its correction is a final `not_due`; settled after one, its correction says
   * the parcel was refused.
   */
  @Property({ type: 'boolean' })
  deliveryRefused: boolean = false;

  /**
   * Issue #2787 (PR 3) — the debit note damages withheld at settlement are
   * documented on, issued by `invoices` (`debitNotePort`): `issued`, `failed`
   * (retryable from the case), or `unavailable` (`invoices` was off; issued
   * from the case once it is on). `null` when the case withheld no damages.
   * The note's id and number are kept here, with no foreign key: `invoices`
   * is a non-binding edge, and the case names its note while it is off.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  debitNoteOutcome?: DebitNoteOutcome | null = null;

  @Property({ type: 'uuid', nullable: true })
  debitNoteId?: string | null = null;

  @Property({ type: 'string', length: 64, nullable: true })
  debitNoteNumber?: string | null = null;

  /**
   * When the trader received the consumer's withdrawal (design D2): the moment
   * the case was filed, or an earlier one an operator set, on a consumer
   * withdrawal; the start of the day an operator stated, on a marked one, until
   * the customer's data is erased. `null` on any other case.
   */
  @Property({ type: 'datetime', nullable: true })
  withdrawalReceivedAt?: Date | null;

  /** How it is known that the withdrawal came before the case was filed. */
  @Property({ type: 'text', nullable: true })
  withdrawalReceivedNote?: string | null;

  /**
   * The last instant to reimburse the withdrawal, counted from
   * `withdrawalReceivedAt` (`domain/reimbursement-deadline.ts`).
   */
  @Property({ type: 'datetime', nullable: true })
  reimbursementDueAt?: Date | null;

  /**
   * The shop has received no money for the order, so no deadline runs while it is so
   * (`services/money-owed.ts`). Judged when the withdrawal is received, and again every hour.
   */
  @Property({ type: 'boolean', default: false })
  nothingOwed: boolean = false;

  /**
   * Issue #3887 — on a withdrawal settled with nothing paid out (#3757): how much of the difference a
   * payment received later left owed to the consumer, and by when it is to be given back
   * (`services/late-difference.ts`). Judged every hour; `differenceOwed` is null once nothing is owed,
   * and `differenceDueAt` stays as the last deadline that ran.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  differenceOwed?: string | null;

  @Property({ type: 'datetime', nullable: true })
  differenceDueAt?: Date | null;

  /** What the admin bell last said about the deadline (`ReimbursementAlert`), so it says each thing once. */
  @Property({ type: 'string', length: 16, nullable: true })
  reimbursementNotifiedState?: string | null;

  /**
   * When the goods came back: the case first entered `received` while goods were expected, or an
   * inbound shipment was received. Never cleared.
   */
  @Property({ type: 'datetime', nullable: true })
  goodsReceivedAt?: Date | null;

  /** When the first inbound shipment with a tracking reference was recorded: the proof that the goods were sent back. */
  @Property({ type: 'datetime', nullable: true })
  returnProofAt?: Date | null;

  /**
   * No goods come back for this consumer's withdrawal (issue #905), so the
   * deadline to reimburse does not wait for them. Decided when it is received
   * (`services/goods-expectation.ts`), and changed only by an operator, whose last
   * word is the three columns below: when, who, and why no goods come back.
   */
  @Property({ type: 'boolean', default: false })
  goodsNotExpected: boolean = false;

  @Property({ type: 'datetime', nullable: true })
  goodsStatedAt?: Date | null;

  @Property({ type: 'text', nullable: true })
  goodsNotExpectedReason?: string | null;

  @Property({ type: 'uuid', nullable: true })
  goodsStatedByAdminUserId?: string | null;

  /**
   * Issue #3722 — an operator marked the return as a consumer's withdrawal,
   * whose statement reached the shop outside the storefront. Set exactly on
   * such a case; the reason goes with the customer's personal data, the day it was received stays.
   */
  @Property({ type: 'datetime', nullable: true })
  withdrawalMarkedAt?: Date | null;

  @Property({ type: 'text', nullable: true })
  withdrawalMarkReason?: string | null;

  @Property({ type: 'uuid', nullable: true })
  withdrawalMarkedByAdminUserId?: string | null;

  /** An operator took the case out of the deadline; the three are set and cleared together. */
  @Property({ type: 'datetime', nullable: true })
  reimbursementExcludedAt?: Date | null;

  @Property({ type: 'text', nullable: true })
  reimbursementExcludedReason?: string | null;

  @Property({ type: 'uuid', nullable: true })
  reimbursementExcludedByAdminUserId?: string | null;

  /**
   * The consumer's consent to settle the withdrawal otherwise than by a refund
   * (design D1): the resolution, when it was given, the operator's evidence
   * note, who recorded it and how. All null while none is on record.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  alternativeConsentResolution?: AlternativeResolution | null;

  @Property({ type: 'datetime', nullable: true })
  alternativeConsentAt?: Date | null;

  @Property({ type: 'text', nullable: true })
  alternativeConsentNote?: string | null;

  @Property({ type: 'uuid', nullable: true })
  alternativeConsentByAdminUserId?: string | null;

  @Property({ type: 'string', length: 32, nullable: true })
  alternativeConsentSource?: AlternativeConsentSource | null;

  /**
   * Issue #905 — the IBAN a consumer's refund goes to when their payment cannot be returned the way
   * it came. Personal data: read in full only through `ReturnRefundAccountService.read`.
   */
  @Property({ type: 'text', nullable: true })
  refundAccountNumber?: string | null;

  /** `true` = the number sent with the withdrawal was no valid one and was not kept. */
  @Property({ type: 'boolean', nullable: true })
  refundAccountRejected?: boolean | null;

  /**
   * Issue #905 — when the administrators were told that the hourly pass could not clear the number
   * after its 30 days; `null` = not told. Once per case: a pass that fails again tells nobody again.
   */
  @Property({ type: 'datetime', nullable: true })
  refundAccountClearFailureNotifiedAt?: Date | null;

  /** The consumer's consent to a transfer to that account; `null` = none is on record. */
  @Property({ type: 'datetime', nullable: true })
  refundMethodConsentAt?: Date | null;

  @Property({ type: 'string', length: 32, nullable: true })
  refundMethodConsentSource?: AlternativeConsentSource | null;

  /** The operator's evidence, for a consent given outside the storefront. */
  @Property({ type: 'text', nullable: true })
  refundMethodConsentNote?: string | null;

  @Property({ type: 'uuid', nullable: true })
  refundMethodConsentByAdminUserId?: string | null;

  // --- `specs/180-off-platform-complaints/` phase B (data-model §2.1) ---------

  /** The proof-of-purchase number the customer gave; off-platform cases only. */
  @Property({ type: 'string', length: 100, nullable: true })
  purchaseProofNumber?: string | null;

  /** The purchase date (`YYYY-MM-DD`); required on an off-platform case. */
  @Property({ type: 'date', nullable: true })
  purchaseDate?: string | null;

  /** Contact data as submitted; `null` on order cases and after erasure (FR-B43). */
  @Property({ type: 'json', nullable: true })
  contact?: ReturnContact | null;

  /** Ship-back address as submitted; `null` on order cases and after erasure. */
  @Property({ type: 'json', nullable: true })
  returnAddress?: ReturnAddressSnapshot | null;

  /** Every clause shown at submission, as shown (FR-B31). */
  @Property({ type: 'json' })
  acceptedClauses: ShownClause[] = [];

  @Property({ type: 'datetime', nullable: true })
  clausesAcceptedAt?: Date | null;

  /** How a `settled_outside` case was settled (FR-B33a). */
  @Property({ type: 'text', nullable: true })
  resolutionNote?: string | null;

  /** Idempotency key of the storefront post (research R-18). */
  @Property({ type: 'uuid', nullable: true })
  submissionKey?: string | null;

  /** When the filer's personal data was erased (FR-B43, D-8). */
  @Property({ type: 'datetime', nullable: true })
  personalDataErasedAt?: Date | null;

  // --- `specs/181-guest-complaints/` (data-model §1); guest cases only -------

  /**
   * The verification row (the guest session) that filed the case (research R-4). It
   * scopes the guest's submission key. No FK: that row is purged after 7 days.
   */
  @Property({ type: 'uuid', nullable: true })
  guestSessionId?: string | null;

  /** When the contact address was verified: the session's redemption (FR-063). */
  @Property({ type: 'datetime', nullable: true })
  contactVerifiedAt?: Date | null;

  /**
   * The tracking link's version (research R-5): `1` at filing, `+1` for every new link.
   * The link is derived from the case id and this number; nothing token-like is stored.
   */
  @Property({ type: 'integer', nullable: true })
  trackingVersion?: number | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
