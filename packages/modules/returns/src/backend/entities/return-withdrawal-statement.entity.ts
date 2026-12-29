import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { randomUUID } from 'crypto';
import { OrgScoped } from '@endora-commerce/platform/tenancy';

/**
 * ReturnWithdrawalStatement — issue #905 (design §4.1).
 *
 * A consumer's withdrawal statement as submitted through the withdrawal
 * function (Directive 2011/83 art. 11a): one per case, kept as the shop's
 * evidence of what the consumer sent, so it does not change when the case
 * does. Immutable after insert apart from its acknowledgement columns.
 *
 * `consumerName` and `confirmationEmail` are its only personal data, in
 * nullable columns of their own: the statement is kept after the customer is
 * anonymised, without them (owner ruling on #905, 2026-11-07).
 *
 * Written inside `return_case.create`, by the withdrawal function and by a
 * return the placer of a consumer's order files through the returns form.
 */
@OrgScoped()
@Entity({ tableName: 'return_withdrawal_statements' })
export class ReturnWithdrawalStatement {
  [OptionalProps]?:
    | 'id'
    | 'customerAccountId'
    | 'consumerName'
    | 'confirmationEmail'
    | 'periodEndsAt'
    | 'notIncludedLines'
    | 'submissionDigest'
    | 'acknowledgementSentAt'
    | 'acknowledgementCopySentAt'
    | 'acknowledgementAttempts'
    | 'acknowledgementLastAttemptAt'
    | 'acknowledgementLastFailure'
    | 'acknowledgementClaimedUntil'
    | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Unique()
  returnCaseId!: string;

  @Property({ type: 'uuid' })
  @Index()
  orderId!: string;

  @Property({ type: 'uuid' })
  @Index()
  organizationId!: string;

  @Property({ type: 'uuid', nullable: true })
  customerAccountId?: string | null;

  /** `withdrawal_function`, `withdrawal_function_public` or `returns_form`. */
  @Property({ type: 'string', length: 32 })
  channel!: string;

  /** The client's idempotency key: a replay answers the statement already stored. */
  @Property({ type: 'uuid' })
  @Unique()
  submissionId!: string;

  /** Server time of the confirmation: the art. 11a(4) "date and time". */
  @Property({ type: 'datetime' })
  submittedAt!: Date;

  @Property({ type: 'text', nullable: true })
  consumerName?: string | null;

  @Property({ type: 'string', length: 320, nullable: true })
  confirmationEmail?: string | null;

  /** The order's `businessId`, as a snapshot. */
  @Property({ type: 'string', length: 128 })
  orderNumber!: string;

  /** `whole_order` or `lines`. */
  @Property({ type: 'string', length: 16 })
  scope!: string;

  /** `[{ orderItemId, productName, quantity }]`, a snapshot of what was withdrawn. */
  @Property({ type: 'json' })
  lines!: Array<{ orderItemId: string; productName: string; quantity: number }>;

  /**
   * The lines a withdrawal from the whole order did not include, because they cannot be returned;
   * `null` = none.
   */
  @Property({ type: 'json', nullable: true })
  notIncludedLines?: Array<{ orderItemId: string; productName: string; quantity: number }> | null;

  /**
   * SHA-256 of the confirmed content, so a repeated `submissionId` with other content is not
   * answered with this statement. Cleared with the personal data it was made from.
   */
  @Property({ type: 'string', length: 64, nullable: true })
  submissionDigest?: string | null;

  @Property({ type: 'boolean' })
  withinStatutoryPeriod!: boolean;

  @Property({ type: 'datetime', nullable: true })
  periodEndsAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  acknowledgementSentAt?: Date | null;

  /** When the copy to the account's own address went out, when that is another one. */
  @Property({ type: 'datetime', nullable: true })
  acknowledgementCopySentAt?: Date | null;

  /** How many passes of the hourly retry failed to send it; the administrators are told at the fifth. */
  @Property({ type: 'integer' })
  acknowledgementAttempts: number = 0;

  /** When it was last tried, by the retry or an operator: the schedule of the next try counts from it. */
  @Property({ type: 'datetime', nullable: true })
  acknowledgementLastAttemptAt?: Date | null;

  /** Why the last try did not send it: the sender's answer by code (`failed`, `no_transport`, …). */
  @Property({ type: 'string', length: 32, nullable: true })
  acknowledgementLastFailure?: string | null;

  /**
   * Issue #905 — until when one try holds the acknowledgement, so that no other sends it at the same
   * time; `null` = none does. Claimed before the mail server is asked and let go after.
   */
  @Property({ type: 'datetime', nullable: true })
  acknowledgementClaimedUntil?: Date | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
