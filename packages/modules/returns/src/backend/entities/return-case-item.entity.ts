import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import type { DeductionKind } from '@endora-commerce/contracts';

/**
 * ReturnCaseItem — feature 046.
 *
 * A returned/complained order line (full or partial quantity). `defaultRefundAmount`
 * is the amount paid for the returned quantity in the original order (incl.
 * proportional tax); `approvedRefundAmount` is the admin-adjustable settled value,
 * which MUST NOT exceed the default (FR-031/032).
 *
 * Classified `@TransitivelyScoped('ReturnCase', 'returnCaseId')` (issue #2537):
 * a line has no tenant column and belongs to exactly one `@OrgScoped` case. The
 * classification attaches no query filter, so every request-driven read loads
 * the case (or the page of cases) through its scoped read first and reads lines
 * by those case ids only.
 */
@TransitivelyScoped('ReturnCase', 'returnCaseId')
@Entity({ tableName: 'return_case_items' })
export class ReturnCaseItem {
  [OptionalProps]?:
    | 'id'
    | 'reasonId'
    | 'description'
    | 'inspectionOutcome'
    | 'approvedRefundAmount'
    | 'defaultDiscountAmount'
    | 'serialNumber'
    | 'deductionKind'
    | 'deductionAmount'
    | 'deductionReason';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  returnCaseId!: string;

  /** `null` on a line of a case without a platform order (180 FR-B12). */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  orderItemId!: string | null;

  /** `null` for a free-text model (180 FR-B12). */
  @Property({ type: 'uuid', nullable: true })
  productId!: string | null;

  @Property({ type: 'string', length: 512 })
  productName!: string;

  @Property({ type: 'integer' })
  quantity!: number;

  @Property({ type: 'uuid', nullable: true })
  reasonId?: string | null;

  @Property({ type: 'text', nullable: true })
  description?: string | null;

  /** `pending` | `passed` | `failed`; set at Received. */
  @Property({ type: 'string', length: 16, nullable: true })
  inspectionOutcome?: 'pending' | 'passed' | 'failed' | null;

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  defaultRefundAmount!: string;

  /**
   * Issue #417 — the part of the order-level discount the default refund
   * carries; a correction credits the goods at `refund + discount` and the
   * discount back on the invoice's discount line. `0` for a line recorded before.
   */
  @Property({ type: 'decimal', precision: 14, scale: 2, default: '0' })
  defaultDiscountAmount: string = '0';

  @Property({ type: 'decimal', precision: 14, scale: 2 })
  approvedRefundAmount: string = '0.00';

  /** 180 FR-B12 — the serial number the customer gave, on a complaint line. */
  @Property({ type: 'string', length: 100, nullable: true })
  serialNumber?: string | null;

  /**
   * Issue #2787 (PR 3) — what the operator withheld on a settled return line
   * below its effective default: a `fee`, which stays in the goods' value with
   * its VAT, or `damages`, outside VAT and documented on a debit note. `null`
   * when nothing was withheld, and on a line settled before 0.117.0, which
   * every reader takes as a fee (D-3).
   */
  @Property({ type: 'string', length: 16, nullable: true })
  deductionKind?: DeductionKind | null = null;

  /** The gross amount withheld, two places; set with `deductionKind`, never without it. */
  @Property({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  deductionAmount?: string | null = null;

  /** What the operator said was withheld; erased with the case's personal data (Q-7). */
  @Property({ type: 'string', length: 200, nullable: true })
  deductionReason?: string | null = null;
}
