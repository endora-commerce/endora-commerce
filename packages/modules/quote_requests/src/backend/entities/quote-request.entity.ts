import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * QuoteRequest — feature 008 workflow rewrite.
 *
 * Statuses (replacing the foundation 001 set):
 *   Created from admin → Approved | Canceled | Expired
 *   Pending            → Approved | Canceled | Expired
 *   Approved           → Completed
 *   Canceled, Completed, Expired are terminal.
 *
 * `version` is bumped on every row mutation; PATCH-shaped endpoints
 * enforce optimistic concurrency via the `If-Match` header (foundation
 * 001 convention). Customer accept/reject revision additionally pin
 * `expectedRevisionNumber` against `current_revision_number`
 * (research §R3).
 *
 * Orthogonal to the status: `sharedWithCustomer`
 * (`specs/192-quote-request-draft-share/`). An operator's new quote starts
 * unshared — still `Created from admin`, but invisible and silent to every
 * customer read — until the share Command (`quote_request.share`) flips it.
 * Every other creation path keeps the column's default, `true`.
 */
export type QuoteRequestStatus =
  | 'Created from admin'
  | 'Pending'
  | 'Canceled'
  | 'Approved'
  | 'Completed'
  | 'Expired'
  // `specs/219-quote-base-document/` (FR-050) — closed and final.
  | 'Superseded';

@OrgScoped()
@Entity({ tableName: 'quote_requests' })
export class QuoteRequest {
  [OptionalProps]?:
    | 'customFieldValues'
    | 'id'
    | 'businessId'
    | 'createdAt'
    | 'updatedAt'
    | 'status'
    | 'headerNote'
    | 'createdByAdminUserId'
    | 'cancellationReason'
    | 'awaitingCustomerRevisionAcceptance'
    | 'lastCustomerSeenRevisionNumber'
    | 'currentRevisionNumber'
    | 'assignedAdminUserId'
    | 'submittedAt'
    | 'approvedAt'
    | 'canceledAt'
    | 'completedAt'
    | 'expiredAt'
    | 'expiresAt'
    | 'convertedOrderId'
    | 'salesChannelId'
    | 'documentTemplateId'
    | 'sharedWithCustomer'
    | 'sharedAt'
    | 'sharedByAdminUserId'
    | 'shareValidityDays'
    | 'payerOrganizationId'
    | 'payerFixedAt'
    | 'baseQuoteRequestId'
    | 'baseQuoteOnShare'
    | 'supersededAt'
    | 'version';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /**
   * Customer-facing business Quote Request ID, distinct from `id`. Real RFQs
   * are stamped by RfqService / RfqAdminService via the business-ID sequence +
   * prefix/suffix settings. The placeholder default keeps direct
   * `em.create(QuoteRequest, …)` fixtures unique without forcing every caller
   * to pass it (mirrors `Order.businessId`).
   */
  @Property({ type: 'string', length: 128 })
  @Unique()
  businessId: string = `QR-${randomUUID()}`;

  @Property({ type: 'uuid' })
  @Index()
  organizationId!: string;

  @Property({ type: 'uuid' })
  @Index()
  customerAccountId!: string;

  @Property({ type: 'uuid', nullable: true })
  createdByAdminUserId?: string | null;

  @Property({ type: 'string', length: 32 })
  @Index()
  status: QuoteRequestStatus = 'Pending';

  @Property({ type: 'text', nullable: true, fieldName: 'header_note' })
  headerNote?: string | null;

  @Property({ type: 'text', nullable: true })
  cancellationReason?: string | null;

  @Property({ type: 'boolean' })
  awaitingCustomerRevisionAcceptance: boolean = false;

  @Property({ type: 'integer' })
  lastCustomerSeenRevisionNumber: number = 0;

  @Property({ type: 'integer' })
  currentRevisionNumber: number = 0;

  @Property({ type: 'uuid', nullable: true })
  assignedAdminUserId?: string | null;

  @Property({ type: 'datetime', nullable: true })
  submittedAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  approvedAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  canceledAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  completedAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  expiredAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  expiresAt?: Date | null;

  @Property({ type: 'uuid', nullable: true })
  convertedOrderId?: string | null;

  /**
   * The sales channel this request was raised on — feature 005 / FR-012,
   * recorded since issue #266.
   *
   * The column, its index and its `on delete restrict` foreign key have existed
   * since `20260430T170044_core_sales_channels_promote`; the property that was
   * supposed to follow never landed, so nothing on the request path wrote it
   * and the FR-006 channel-delete guard has never seen an RFQ attribution.
   * Written from the **resolved request channel** (`currentSalesChannel()`),
   * never from a second lookup or a default of this module's choosing
   * (Principle XII).
   *
   * Held as a plain uuid FK target, exactly as `Order.salesChannelId` is,
   * rather than as an ORM relation: the schema's own foreign key is what keeps
   * the value honest.
   *
   * **Nullable, and it stays nullable.** Two shapes answer `null`: every row
   * raised before this property existed — the owner ruled those are developer
   * data not worth backfilling, and projecting them onto the system default
   * would invent an attribution the guard would then refuse on — and a request
   * created with no channel on the scope at all (a CLI, a worker, a fixture
   * that calls the service directly). "No channel" is spelled `null`, never an
   * empty string, a nil uuid or a fresh one (D-47…D-51).
   *
   * **Why the column was born nullable, and what a `NOT NULL` flip would cost**
   * (D-167, from the deleted `scripts/backfill-quote-channel.ts`). Feature 005
   * added it nullable on purpose, so the deploy that shipped it did not depend
   * on the boot-time `DefaultChannelReconciler` having already run — the
   * standard phased shape: add nullable, start writing, backfill, then flip.
   * The flip deliberately never followed and cannot, because the middle step
   * has no honest input: nothing wrote the column between the migration and
   * issue #266, so every request raised in that window carries `null` and no
   * record anywhere says which channel it came from. A deployment that
   * genuinely needs the column non-nullable therefore deletes the null tail or
   * takes a per-row answer from a source that knows one; it does not project
   * the system default over the gap, which would hand the FR-006 channel-delete
   * guard evidence the platform invented.
   */
  @Property({ type: 'uuid', nullable: true })
  salesChannelId?: string | null;

  /**
   * Feature 153 (owner answer Q2) — the PDF template remembered for this quote,
   * or `null`. Written only by the Command `quote_request.set_document_template`;
   * it is presentation, not offer content, so writing it moves neither
   * `version` nor a revision. **No foreign key**: the template is
   * `document_templates`' row, and a stale id falls back to the default at
   * render rather than being cleared.
   */
  @Property({ type: 'uuid', nullable: true })
  documentTemplateId?: string | null;

  /**
   * `specs/192-quote-request-draft-share/` (data-model §1) — whether any
   * customer read may return this quote; `false` is the Admin UI's *Draft*.
   * Only `createOnBehalf` writes `false`, only the share Command writes it back
   * to `true`, and nothing makes a shared quote unshared again (FR-025).
   */
  @Property({ type: 'boolean' })
  sharedWithCustomer: boolean = true;

  /** When an operator shared a quote that started unshared; `null` otherwise. */
  @Property({ type: 'datetime', nullable: true })
  sharedAt?: Date | null;

  /** Who shared it. A plain uuid, no foreign key (as `createdByAdminUserId`). Admin replies only. */
  @Property({ type: 'uuid', nullable: true })
  sharedByAdminUserId?: string | null;

  /**
   * The validity days applied at the share (`expiresAt = sharedAt + days`);
   * `null` = no deadline. Kept after the share as the record of what was applied.
   */
  @Property({ type: 'integer', nullable: true })
  shareValidityDays?: number | null;

  /**
   * `specs/199-quote-request-parties/` (data-model §1) — the payer: the
   * Organization that pays for and is invoiced for what the branch
   * (`organizationId`) buys. `null` only while it is still to be picked
   * (several payer links and nobody picked, or a quote from before the feature
   * the `parties-fill` CLI has not reached). A plain uuid with no foreign key,
   * as `organizationId`; an Organization merge re-points both.
   */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  payerOrganizationId?: string | null;

  /**
   * When the payer was fixed — at the share, or at the first operator response
   * to a customer request; `null` = still open. Never set on an unshared quote
   * (data-model I-4). Once set, only an Organization merge rewrites the payer.
   */
  @Property({ type: 'datetime', nullable: true })
  payerFixedAt?: Date | null;

  /**
   * The document currency (FR-020, FR-025): the raised-on channel's default
   * currency, written once at creation and never changed. Every line carries it
   * (data-model I-1). Required, so no creation path can leave it out.
   */
  @Property({ type: 'string', length: 3, columnType: 'char(3)' })
  currency!: string;

  /**
   * `specs/219-quote-base-document/` (data-model §1) — the quote this one is based on (its base
   * document): an operator's derivation or the customer's *Submit again*. Set at insert, never
   * updated by application code; always of the same Organization. `on delete set null`, indexed
   * by `quote_requests_base_idx` for the derived quotes.
   */
  @Property({ type: 'uuid', nullable: true })
  baseQuoteRequestId?: string | null;

  /**
   * `specs/219-quote-base-document/` (FR-052, FR-053) — until the share, the draft's choice of what
   * its share does to the base: `close` sets it to `Superseded`, `keep_open` leaves it. From the
   * share on, what the share did: `close` it closed the base, `keep_open` it left an open, reachable
   * base of the same Organization open, `null` otherwise. `null` without a base, when the base was
   * closed at creation, and for *Submit again*.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  baseQuoteOnShare?: 'close' | 'keep_open' | null;

  /** `specs/219-quote-base-document/` — when the quote became `Superseded`, set with the status. */
  @Property({ type: 'datetime', nullable: true })
  supersededAt?: Date | null;

  @Property({ type: 'integer' })
  version: number = 0;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();

  // Feature 055 — Custom Fields Layer value bag (inherits host tenant scope).
  @Property({ type: 'json' })
  customFieldValues: Record<string, unknown> = {};
}
