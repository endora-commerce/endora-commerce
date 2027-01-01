import { z } from 'zod';
import type { TranslationLanguage } from './platform-language.js';
import {
  addressSnapshotSchema,
  canonicalUuidSchema,
  isoDateTimeSchema,
  OriginReferenceSchema,
  uuidSchema,
  type OriginReference,
} from './common.js';
import {
  lineGroupInputSchema,
  lineGroupKeySchema,
  lineGroupSchema,
  newLineGroupInputSchema,
  QUOTE_SEPARATORS_MAX,
  refineLineGrouping,
  separatorInputSchema,
} from './line-groups.js';
import { customFieldCarrySkipSchema, customFieldValuesSchema } from './custom-fields.js';
import { fourDecimalUnitPrice } from './money-input.js';
import { organizationOutOfReachSchema } from './organizations.js';
import { lineQuantitySchema, QUOTE_REQUEST_LINE_ITEMS_MAX } from './line-bounds.js';
import type { AggregateCommandOptions, CustomFieldMerge } from './aggregate-ports.js';
import type { HandoverJournal, HandoverMoveResult } from './record-handovers.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';

/**
 * Quote Requests (RFQ) module contracts — feature 008 workflow rewrite.
 * Source of truth per Principle V; the backend re-uses these schemas as
 * route validators and the frontends consume the inferred TS types.
 *
 * Replaces the foundation 001 contract entirely. The legacy seven-state
 * status set is gone; the feature-008 six-state set lives below.
 *
 * See specs/008-quote-requests/contracts/ for the HTTP contract docs.
 */

// ---------------------------------------------------------------------------
// Statuses
// ---------------------------------------------------------------------------

export const rfqStatusSchema = z.enum([
  'Created from admin',
  'Pending',
  'Canceled',
  'Approved',
  'Completed',
  'Expired',
  // `specs/219-quote-base-document/` (FR-050) — closed and final: replaced by a
  // quote derived from it, whose share closed it. Neither cancelled, expired nor open.
  'Superseded',
]);
/**
 * The status of a quote request as the HTTP API answers it.
 *
 * @extensible unknown values: treat it as closed, neither open nor orderable.
 */
export type RfqStatus = z.infer<typeof rfqStatusSchema>;

/**
 * `specs/219-quote-base-document/` (contracts/admin-api.md §5) — another quote of
 * the chain as a reader is allowed to see it: its id, its number and its status,
 * and nothing else. A quote the reader may not open is never one of these.
 */
export const relatedQuoteSchema = z
  .object({
    id: uuidSchema,
    businessId: z.string(),
    status: rfqStatusSchema,
  })
  .strict();
export type RelatedQuote = z.infer<typeof relatedQuoteSchema>;

/**
 * `specs/219-quote-base-document/` (FR-052, FR-053) — what sharing a derived
 * quote does to its base quote: `close` sets it to `Superseded`, `keep_open`
 * leaves it alone.
 */
export const BASE_QUOTE_ON_SHARE_VALUES = ['close', 'keep_open'] as const;
export const baseQuoteOnShareSchema = z.enum(BASE_QUOTE_ON_SHARE_VALUES);
export type BaseQuoteOnShare = z.infer<typeof baseQuoteOnShareSchema>;

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

/**
 * How to read a quote's `taxRate` (issue #3166). A quote stores net prices and
 * no VAT; an open one shows the VAT an order placed now would charge (issue
 * #3290), one that became an order the VAT its order was placed with.
 *
 * - `single` — `taxRate` holds for every line. An absent status reads as this.
 * - `mixed` — the quote's lines are charged at different rates: `taxRate`
 *   is `0` and says nothing, each line carries its own.
 * - `unknown` — the quote became an order whose rate for these lines cannot be
 *   read: every rate is `0` and none is one. Show net amounts and no VAT.
 */
export const quoteTaxRateStatusSchema = z.enum(['single', 'mixed', 'unknown']);
export type QuoteTaxRateStatus = z.infer<typeof quoteTaxRateStatusSchema>;

export const quoteRequestItemSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  productName: z.string(),
  productSlug: z.string().nullable(),
  variantId: uuidSchema.nullable(),
  variantLabel: z.string().nullable(),
  /**
   * Issue #3558 — the product is sold in variants and the line names none, or one that is gone. The
   * seller sets it (`PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant`) before the quote
   * can be ordered. Admin and customer replies; always `false` on a closed quote.
   */
  needsVariant: z.boolean().optional(),
  quantity: z.number().int().positive(),
  desiredUnitPrice: z.number().finite().nullable(),
  agreedUnitPrice: z.number().finite().nullable(),
  lineNote: z.string().nullable(),
  /**
   * Spec 208 (FR-001, FR-002) — the representative's description of the line,
   * separate from the customer's `lineNote`; `null` = none. Admin and customer
   * replies; absent on a reply written before the feature.
   */
  lineDescription: z.string().nullable().optional(),
  lineCurrency: z.string().length(3),
  discountPercent: z.number().finite().min(0).max(100).nullable(),
  /**
   * The VAT rate applied to this line's net unit price, as a fraction
   * (e.g. `0.23` for 23%). Resolved at read time from the product's type, the
   * Organization's VAT status and the tax rules, as placement resolves it. `0` when the
   * Organization is VAT-exempt / reverse-charge or no tax rule applies.
   */
  taxRate: z.number().finite().nonnegative().default(0),
  /**
   * Feature 146 — **admin replies only**; a customer reply does not carry the
   * key. The at-request reference unit price (net, per base piece) stored when
   * the line was created; `null` = none stored.
   */
  referencePrice: z
    .object({
      amount: z.number().finite(),
      currency: z.string().length(3),
      capturedAt: isoDateTimeSchema,
    })
    .nullable()
    .optional(),
  /**
   * Feature 146 — **admin replies only**. The customer's proposal for this
   * line: the line's own `desiredUnitPrice`, or — for a line of a request
   * revised before feature 146 — the value from the submission record.
   * `null` = the customer proposed nothing.
   */
  customerProposedUnitPrice: z.number().finite().nullable().optional(),
  /** Feature 043 packaging-unit snapshot, already stored on the row; both replies. */
  packagingUnitName: z.string().nullable().optional(),
  packagingUnitBaseQuantity: z.number().int().positive().nullable().optional(),
  /** Feature 155 — the resolved catalogue unit; admin and customer replies. */
  packagingUnitId: uuidSchema.nullable().optional(),
  /**
   * Feature 155 (FR-030) — **admin replies only**: set when the line is below its
   * product's current minimum. Informs only.
   */
  minimumWarning: z
    .object({
      kind: z.enum(['pieces', 'packaging_unit']),
      minimum: z.number().int().positive(),
      packagingUnitName: z.string().optional(),
    })
    .nullable()
    .optional(),
  /**
   * Feature 159 — the line's group (`itemGroups[].id`), `null` = ungrouped.
   * Admin and customer replies; defaulted so a reply written before the
   * feature parses.
   */
  groupId: uuidSchema.nullable().default(null),
  /** Feature 159 — 0-based order within the line's section (its group, or the ungrouped lines). */
  position: z.number().int().nonnegative().default(0),
  /**
   * `specs/202-product-visibility-rules/` (FR-043, OQ-12) — **admin replies only**, and only to an
   * administrator restricted to a visibility category: `true` when the line's product (or its
   * variant) is visible to them only through a "≥ 0" condition at price 0, read live. It is the
   * product fact whatever the line's agreed price; the screen shows the marker only while the line
   * has no agreed price above 0. It never decides `QUOTE_INCOMPLETE` or the share. Absent
   * otherwise — for an unrestricted administrator, with `product_visibility_rules` off, and in
   * every customer reply.
   */
  noFixedPrice: z.literal(true).optional(),
});
export type QuoteRequestItem = z.infer<typeof quoteRequestItemSchema>;

/**
 * Spec 208 (FR-020, research R-3) — a stored separator: a titled heading row
 * before the `lineIndex`-th product line of its section (its group, `null` =
 * ungrouped), several at one slot ordered by `ordinal`. It has no product,
 * quantity, price or value. Place it with `interleaveSeparators`.
 */
export const quoteRequestSeparatorSchema = z.object({
  id: uuidSchema,
  /** Plain operator text, never translated. */
  title: z.string(),
  groupId: uuidSchema.nullable(),
  lineIndex: z.number().int().nonnegative(),
  ordinal: z.number().int().nonnegative(),
});
export type QuoteRequestSeparator = z.infer<typeof quoteRequestSeparatorSchema>;

// ---------------------------------------------------------------------------
// Events (history)
// ---------------------------------------------------------------------------

export const rfqEventTypeSchema = z.enum([
  'created',
  'submitted',
  'modified',
  'approved',
  'canceled',
  'expired',
  'completed',
  'customer-accepted-revision',
  'customer-rejected-revision',
  're-submitted',
  'note-added',
  // Feature 153 (owner answer Q4) — the quote PDF was e-mailed. Admin replies
  // only: a customer reply leaves these events out.
  'pdf-sent',
  // Feature 162 — custom-field values a Sales Opportunity could not carry into
  // this request. Admin replies only: it names keys of possibly internal fields.
  'custom-field-carry-skipped',
  // `specs/192-quote-request-draft-share/` — an operator shared an unshared
  // quote with its customer. Admin and customer replies: the customer's history
  // starts at it (FR-012).
  'shared',
  // `specs/199-quote-request-parties/` (data-model §2) — an operator changed the
  // quote's contact, branch or set payer (`parties-changed`, payload
  // `{ contact?, branch?, payer? }`, each `{ before, after }` ids), or only
  // filled an empty payer (`parties-filled`, payload `{ payer: { before: null,
  // after } }`). A customer reply shows a contact change only, without names,
  // and never a fill.
  'parties-changed',
  'parties-filled',
  // `specs/219-quote-base-document/` (data-model §3) — the share of a quote derived from this
  // one closed it (`Superseded`). A customer reply never carries the derived quote's id.
  'superseded',
  // `specs/219-quote-base-document/` (customer-api.md §2) — customer replies only: a quote was
  // created based on this one. Projected at read time, never stored; its id is the derived quote's.
  'derived-quote-created',
  // Issue #3558 — an operator set the variant of a line stored without one; payload
  // `{ productName, validity? }`, `validity` when the same write moved the deadline. Admin and
  // customer replies.
  'variant-completed',
]);
export type RfqEventType = z.infer<typeof rfqEventTypeSchema>;

export const quoteRequestEventSchema = z.object({
  id: uuidSchema,
  eventType: rfqEventTypeSchema,
  /** Admin replies only; a customer reply does not carry the key. */
  actorAdminUserId: uuidSchema.nullable().optional(),
  actorCustomerAccountId: uuidSchema.nullable(),
  actorRoleLabel: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  revisionId: uuidSchema.nullable(),
  /**
   * `specs/219-quote-base-document/` (customer-api.md §2) — **customer replies**: the other quote
   * of the chain this event names, resolved for this reader (`null` = not readable). Absent on an
   * event that names none.
   */
  relatedQuote: relatedQuoteSchema.nullable().optional(),
  createdAt: isoDateTimeSchema,
});
export type QuoteRequestEvent = z.infer<typeof quoteRequestEventSchema>;

// ---------------------------------------------------------------------------
// Readable history (feature 146) — `GET /api/v1/admin/quote-requests/:id/history`
// ---------------------------------------------------------------------------

/** A line as a history change names it. */
export const quoteRequestHistoryLineRefSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  /** Snapshot name, packaging suffix included. */
  productName: z.string(),
  /** Resolved on read; `null` when the variant is gone. */
  variantLabel: z.string().nullable(),
  /**
   * Feature 159 (research N-32) — the line's group (`null` = ungrouped), present
   * only where it tells the line apart: its product, variant and packaging unit
   * sit on more than one line of either revision.
   */
  groupName: z.string().nullable().optional(),
});
export type QuoteRequestHistoryLineRef = z.infer<typeof quoteRequestHistoryLineRefSchema>;

/**
 * One change of a `modified` entry. Packaging-unit and custom-field changes
 * are never listed. The UI maps every `kind` to a bundle key.
 */
export const quoteRequestHistoryChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('line_added'),
    line: quoteRequestHistoryLineRefSchema,
    quantity: z.number().int().positive(),
    agreedUnitPrice: z.number().nullable(),
    currency: z.string().length(3),
  }),
  z.object({ kind: z.literal('line_removed'), line: quoteRequestHistoryLineRefSchema }),
  z.object({
    kind: z.literal('line_quantity'),
    line: quoteRequestHistoryLineRefSchema,
    before: z.number().int(),
    after: z.number().int(),
  }),
  z.object({
    kind: z.literal('line_agreed_unit_price'),
    line: quoteRequestHistoryLineRefSchema,
    before: z.number().nullable(),
    after: z.number().nullable(),
    currency: z.string().length(3),
  }),
  z.object({
    kind: z.literal('line_proposed_unit_price'),
    line: quoteRequestHistoryLineRefSchema,
    before: z.number().nullable(),
    after: z.number().nullable(),
    currency: z.string().length(3),
  }),
  z.object({
    kind: z.literal('line_note'),
    line: quoteRequestHistoryLineRefSchema,
    before: z.string().nullable(),
    after: z.string().nullable(),
  }),
  // Spec 208 (FR-003) — the representative's description, distinct from the customer's note.
  z.object({
    kind: z.literal('line_description'),
    line: quoteRequestHistoryLineRefSchema,
    before: z.string().nullable(),
    after: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('header_note'),
    before: z.string().nullable(),
    after: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('validity'),
    before: isoDateTimeSchema.nullable(),
    after: isoDateTimeSchema.nullable(),
  }),
  // `specs/192-quote-request-draft-share/` — the validity days of an unshared
  // quote, applied when it is shared; `null` = no deadline.
  z.object({
    kind: z.literal('validity_days'),
    before: z.number().int().nonnegative().nullable(),
    after: z.number().int().nonnegative().nullable(),
  }),
  // Feature 159 — the grouping as recorded in the revision snapshots. Groups
  // pair across snapshots by id; names are as recorded, `null` = ungrouped.
  z.object({
    kind: z.literal('group_added'),
    group: z.object({ id: uuidSchema, name: z.string() }),
  }),
  z.object({
    kind: z.literal('group_removed'),
    group: z.object({ id: uuidSchema, name: z.string() }),
  }),
  z.object({
    kind: z.literal('group_renamed'),
    groupId: uuidSchema,
    before: z.string(),
    after: z.string(),
  }),
  z.object({
    kind: z.literal('line_group'),
    line: quoteRequestHistoryLineRefSchema,
    before: z.string().nullable(),
    after: z.string().nullable(),
  }),
  /** Lines or groups reordered with no other change explaining it; at most once per entry. */
  z.object({ kind: z.literal('line_order') }),
  // Spec 208 (FR-022) — separators as recorded in the revision snapshots,
  // paired by id; a move inside its section is a `line_order`. Group names are
  // as recorded, `null` = ungrouped.
  z.object({
    kind: z.literal('separator_added'),
    separator: z.object({ id: uuidSchema, title: z.string() }),
  }),
  z.object({
    kind: z.literal('separator_removed'),
    separator: z.object({ id: uuidSchema, title: z.string() }),
  }),
  z.object({
    kind: z.literal('separator_renamed'),
    separatorId: uuidSchema,
    before: z.string(),
    after: z.string(),
  }),
  z.object({
    kind: z.literal('separator_group'),
    separator: z.object({ id: uuidSchema, title: z.string() }),
    before: z.string().nullable(),
    after: z.string().nullable(),
  }),
]);
export type QuoteRequestHistoryChange = z.infer<typeof quoteRequestHistoryChangeSchema>;

/**
 * Who an entry is attributed to. An administrator is named by first and last
 * name only — the admin arm has **no e-mail key** — and `name: null` means an
 * unknown user.
 */
export const quoteRequestHistoryActorSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('admin'),
    adminUserId: uuidSchema,
    name: z.string().nullable(),
    /** The stored `actorRoleLabel`. */
    recordedRole: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('customer'),
    customerAccountId: uuidSchema,
    name: z.string().nullable(),
    email: z.string().nullable(),
    recordedRole: z.string().nullable(),
  }),
  z.object({ kind: z.literal('system') }),
  z.object({ kind: z.literal('unknown'), recordedRole: z.string().nullable() }),
]);
export type QuoteRequestHistoryActor = z.infer<typeof quoteRequestHistoryActorSchema>;

export const quoteRequestHistoryEntryKindSchema = z.enum([
  'submitted',
  'resubmitted',
  'created_by_admin',
  'created',
  'modified',
  'approved',
  'accepted_by_customer',
  'rejected_by_customer',
  'canceled',
  'expired',
  'completed',
  'note_added',
  // Feature 153 (owner answer Q4).
  'pdf_sent',
  // Feature 162.
  'custom_field_carry_skipped',
  // `specs/192-quote-request-draft-share/` — an operator shared the quote.
  'shared',
  // `specs/199-quote-request-parties/` — the parties changed, or an empty payer
  // was filled.
  'parties_changed',
  'parties_filled',
  // `specs/219-quote-base-document/` (FR-013, FR-058) — a quote was created based on this one
  // (projected at read time from the derived quote's row, never stored), and this quote was
  // closed by the share of one derived from it.
  'derived_quote_created',
  'superseded',
  // Issue #3558 — the variant of a line was set; `note` names the line's product.
  'variant_completed',
  // `specs/228-bulk-owner-reassignment/` (FR-029, research R-12) — the assignee changed, one by one
  // or in bulk. Projected at read time from the audit log, never stored as an event: admin history only.
  'assigned',
]);
export type QuoteRequestHistoryEntryKind = z.infer<typeof quoteRequestHistoryEntryKindSchema>;

/**
 * `specs/179-rfq-and-customer-notifications/` — one notification delivery of a
 * history entry (`contracts/delivery-and-ports.md` §4): who was told, through
 * which channel, and with what outcome. Admin history only; the customer
 * projection never carries it (FR-071). The recipient's address is never part
 * of it — `displayName` is resolved at read, `''` when the person is gone.
 */
export const quoteRequestDeliveryChannelSchema = z.enum([
  'admin_in_app',
  'admin_email',
  'customer_email',
  'customer_in_app',
  'customer_push',
]);
export type QuoteRequestDeliveryChannel = z.infer<typeof quoteRequestDeliveryChannelSchema>;

export const quoteRequestDeliveryStatusSchema = z.enum([
  'pending',
  'sent',
  'skipped_stale',
  'skipped_module_off',
  'skipped_deactivated',
  'skipped_no_transport',
  'skipped_logged',
  'skipped_no_recipient',
  'skipped_preference',
  'skipped_no_subscription',
  'failed',
]);
export type QuoteRequestDeliveryStatus = z.infer<typeof quoteRequestDeliveryStatusSchema>;

export const quoteRequestDeliverySchema = z
  .object({
    id: uuidSchema,
    channel: quoteRequestDeliveryChannelSchema,
    recipient: z
      .object({
        kind: z.enum(['admin', 'customer']),
        id: uuidSchema,
        displayName: z.string(),
      })
      .strict(),
    status: quoteRequestDeliveryStatusSchema,
    attempts: z.number().int().nonnegative(),
    lastError: z.string().nullable(),
    closedAt: isoDateTimeSchema.nullable(),
  })
  .strict();
export type QuoteRequestDelivery = z.infer<typeof quoteRequestDeliverySchema>;

/**
 * `specs/199-quote-request-parties/` T036 — one party a `parties_changed` or `parties_filled`
 * entry changed: before and after (`null` = none), each by id and, where known, name.
 */
const quoteRequestHistoryPartyRefSchema = z.object({ id: uuidSchema, name: z.string().nullable() }).nullable();
export const quoteRequestHistoryPartyChangeSchema = z.object({
  party: z.enum(['contact', 'branch', 'payer']),
  before: quoteRequestHistoryPartyRefSchema,
  after: quoteRequestHistoryPartyRefSchema,
});
export type QuoteRequestHistoryPartyChange = z.infer<typeof quoteRequestHistoryPartyChangeSchema>;

/** `specs/228-bulk-owner-reassignment/` — an administrator an entry names, by first and last name only. */
const quoteRequestHistoryPersonSchema = z.object({ adminUserId: uuidSchema, name: z.string().nullable() });

export const quoteRequestHistoryEntrySchema = z.object({
  /** Id of the first merged event. */
  id: uuidSchema,
  eventIds: z.array(uuidSchema).min(1).max(2),
  kind: quoteRequestHistoryEntryKindSchema,
  occurredAt: isoDateTimeSchema,
  actor: quoteRequestHistoryActorSchema,
  revisionNumber: z.number().int().positive().nullable(),
  /** Approval note or standalone note — never the automatic creation note. */
  note: z.string().nullable(),
  /** Cancellation or rejection reason. */
  reason: z.string().nullable(),
  /** `modified` entries only; `[]` = a modification that changed nothing listable. */
  changes: z.array(quoteRequestHistoryChangeSchema).nullable(),
  /**
   * Resubmission source. `specs/219-quote-base-document/` (admin-api.md §6) — `null` when the
   * reader may not open that quote.
   */
  relatedQuoteRequestId: uuidSchema.nullable(),
  /**
   * `specs/219-quote-base-document/` (admin-api.md §6) — the other quote of the chain this entry
   * names, as the reader may see it: the base on a `created`, `created_by_admin`, `submitted` or
   * `resubmitted` entry, the derived quote on `derived_quote_created` and `superseded`. `null` when
   * the reader may not open it; absent on an older backend.
   */
  relatedQuote: relatedQuoteSchema.nullable().optional(),
  /** `specs/199-quote-request-parties/` T036 — `parties_changed` / `parties_filled` entries only. */
  parties: z.array(quoteRequestHistoryPartyChangeSchema).optional(),
  /** Completion. */
  orderId: uuidSchema.nullable(),
  /**
   * Feature 153 — `pdf_sent` entries only: who the quote PDF was e-mailed to,
   * with which template (`null` = the built-in layout) and in which language.
   */
  delivery: z
    .object({
      recipients: z.array(z.string()),
      templateName: z.string().nullable(),
      language: z.string().nullable(),
      message: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /**
   * Feature 162 — `custom_field_carry_skipped` entries only: the Sales
   * Opportunity the values came from and every key not carried, with its reason.
   */
  customFieldCarry: z
    .object({
      source: z.object({
        entityType: z.literal('opportunity'),
        recordId: uuidSchema,
        reference: z.string(),
      }),
      skipped: z.array(customFieldCarrySkipSchema).min(1),
    })
    .nullable()
    .optional(),
  /**
   * Feature 179 — admin history only: the notification deliveries whose source
   * event is one of `eventIds`. Absent on the customer route (FR-071).
   */
  deliveries: z.array(quoteRequestDeliverySchema).optional(),
  /**
   * `specs/228-bulk-owner-reassignment/` (FR-029) — `assigned` entries only: who held the quote and
   * who holds it now (`null` = nobody), named for the reader, and the bulk change it was part of by
   * id (`null` for a single assignment).
   */
  assignment: z
    .object({
      from: quoteRequestHistoryPersonSchema.nullable(),
      to: quoteRequestHistoryPersonSchema.nullable(),
      operationId: uuidSchema.nullable(),
    })
    .optional(),
});
export type QuoteRequestHistoryEntry = z.infer<typeof quoteRequestHistoryEntrySchema>;

/**
 * How many of a quote request's most recent events its history is built from
 * (threat model T9). Shared so the admin's truncation notice states the number
 * the server applies, rather than a copy of it.
 */
export const QUOTE_REQUEST_HISTORY_EVENT_WINDOW = 100;

/**
 * The history response body's `data`: entries oldest first, built from the
 * most recent {@link QUOTE_REQUEST_HISTORY_EVENT_WINDOW} events; `truncated` is
 * `true` when older ones exist.
 */
export const quoteRequestHistorySchema = z.object({
  entries: z.array(quoteRequestHistoryEntrySchema),
  truncated: z.boolean(),
});
export type QuoteRequestHistory = z.infer<typeof quoteRequestHistorySchema>;

// ---------------------------------------------------------------------------
// Comparison view (rendered when awaitingCustomerRevisionAcceptance is true)
// ---------------------------------------------------------------------------

/**
 * Feature 159 (research N-32) — the group of the line a comparison entry is
 * about (`null` = ungrouped), present only where the product sits on more than
 * one line of either revision (same variant and packaging unit), so "Bolt: 5 →
 * 3" says which Bolt line. The
 * group's name is one the customer was shown on that revision.
 */
const diffGroupNameSchema = z.string().nullable().optional();

export const rfqDiffEntrySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('header_note'),
    before: z.string().nullable(),
    after: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('line_added'),
    productId: uuidSchema,
    productName: z.string(),
    quantity: z.number().int().positive(),
    agreedUnitPrice: z.number().nullable(),
    groupName: diffGroupNameSchema,
  }),
  z.object({
    kind: z.literal('line_removed'),
    productId: uuidSchema,
    productName: z.string(),
    groupName: diffGroupNameSchema,
  }),
  z.object({
    kind: z.literal('line_quantity'),
    productId: uuidSchema,
    productName: z.string(),
    before: z.number().int().positive(),
    after: z.number().int().positive(),
    groupName: diffGroupNameSchema,
  }),
  z.object({
    kind: z.literal('line_agreed_unit_price'),
    productId: uuidSchema,
    productName: z.string(),
    before: z.number().nullable(),
    after: z.number().nullable(),
    groupName: diffGroupNameSchema,
  }),
  /**
   * Feature 159 — the arrangement of the lines (group names, group order,
   * membership, line order) differs. Carries no other key: it names nothing
   * the customer reply does not already carry.
   */
  z.object({ kind: z.literal('grouping') }),
]);
export type RfqDiffEntry = z.infer<typeof rfqDiffEntrySchema>;

export const rfqComparisonAgainstLastSeenSchema = z.object({
  diff: z.array(rfqDiffEntrySchema),
  lastSeenRevisionNumber: z.number().int().nonnegative(),
  currentRevisionNumber: z.number().int().nonnegative(),
});
export type RfqComparisonAgainstLastSeen = z.infer<typeof rfqComparisonAgainstLastSeenSchema>;

// ---------------------------------------------------------------------------
// Parties — payer, branch and contact (`specs/199-quote-request-parties/`)
// ---------------------------------------------------------------------------

/**
 * Where a payer candidate comes from: a usable `related_payers` link of the
 * branch, or the branch itself. `root` — the head office of the branch without
 * a link — is no longer produced (issue #3309): a head office pays for a branch
 * only through a payer link, and is then `linked`. The value stays readable.
 */
export const quoteRequestPayerKindSchema = z.enum(['linked', 'root', 'self']);
export type QuoteRequestPayerKind = z.infer<typeof quoteRequestPayerKindSchema>;

/**
 * A stored payer's kind on a detail reply (T034): one of the candidate kinds while it is still a
 * candidate of the branch, else `stored` — kept on the quote (a fixed payer whose link was
 * revoked, or an open one the operator has to re-pick), but no candidate any more.
 */
export const quoteRequestPartyPayerKindSchema = z.enum(['linked', 'root', 'self', 'stored']);
export type QuoteRequestPartyPayerKind = z.infer<typeof quoteRequestPartyPayerKindSchema>;

/** Whether a contact is an account of the branch or of the root (head office) of its tree. */
export const quoteRequestContactRoleSchema = z.enum(['branch', 'head_office']);
export type QuoteRequestContactRole = z.infer<typeof quoteRequestContactRoleSchema>;

/**
 * The stored contact's state now (FR-010): it stays shown on the quote
 * whatever happened to the account, marked. `left` = no longer a member of the
 * Organization it was a contact through.
 */
export const quoteRequestContactStatusSchema = z.enum(['active', 'inactive', 'blocked', 'left']);
export type QuoteRequestContactStatus = z.infer<typeof quoteRequestContactStatusSchema>;

/**
 * Who may set the payer now (data-model §1 *Regimes*): `open` — the operator
 * may still pick among the candidates; `fill` — the payer is empty and may be
 * filled once; `none` — it is fixed.
 */
export const quoteRequestPayerChangeableSchema = z.enum(['open', 'fill', 'none']);
export type QuoteRequestPayerChangeable = z.infer<typeof quoteRequestPayerChangeableSchema>;

/**
 * The quote's three customer roles as a detail reply shows them (data-model §4).
 * Names, tax IDs and addresses are read live. An Organization deleted after it
 * was stored stays named, with `deleted: true` (FR-015).
 *
 * - `payer` is `null` while it is still to be picked. A **customer** reply
 *   leaves the key out until the payer is fixed (I-5), and never carries
 *   `payerChangeable`.
 * - `taxId` is `null` for a personal Organization.
 */
export const quoteRequestPartiesSchema = z.object({
  branch: z.object({
    organizationId: uuidSchema,
    name: z.string(),
    taxId: z.string().nullable(),
    address: addressSnapshotSchema.nullable(),
    deleted: z.boolean(),
  }),
  payer: z
    .object({
      organizationId: uuidSchema,
      name: z.string(),
      taxId: z.string().nullable(),
      /** FR-006: the one address the link allows, else the payer's default billing address, else `null`. */
      address: addressSnapshotSchema.nullable(),
      kind: quoteRequestPartyPayerKindSchema,
      deleted: z.boolean(),
    })
    .nullable()
    .optional(),
  contact: z.object({
    customerAccountId: uuidSchema,
    name: z.string().nullable(),
    email: z.string(),
    /** The Organization the contact is an account of: the branch, the root, or — `left` — another. */
    organizationId: uuidSchema,
    /** `null` when the contact left: it is then an account of neither the branch nor the root. */
    role: quoteRequestContactRoleSchema.nullable(),
    status: quoteRequestContactStatusSchema,
  }),
  /** When the payer was fixed (the share, or the first response); `null` = open. */
  payerFixedAt: isoDateTimeSchema.nullable(),
  /** **Admin replies only.** */
  payerChangeable: quoteRequestPayerChangeableSchema.optional(),
});
export type QuoteRequestParties = z.infer<typeof quoteRequestPartiesSchema>;

// ---------------------------------------------------------------------------
// Quote Request — full and summary projections
// ---------------------------------------------------------------------------

export const quoteRequestSchema = z.object({
  id: uuidSchema,
  /**
   * Customer-facing business Quote Request ID, distinct from the internal
   * UUID `id`: `${prefix}${sequence}${suffix}`, where prefix/suffix come from
   * the `quote_requests.business_id.*` settings. This is the identifier shown
   * to the Customer; `id` stays internal. Mirrors `orders.businessId`.
   */
  businessId: z.string(),
  organizationId: uuidSchema,
  customerAccountId: uuidSchema,
  /**
   * Feature 146 — the sales channel the request was raised on. **Admin
   * replies only**, so the admin screen can ask for a current price on that
   * channel; `null` = raised before channel attribution (system default).
   */
  salesChannelId: uuidSchema.nullable().optional(),
  /**
   * `specs/199-quote-request-parties/` (FR-024) — the name of the store the quote is ordered in,
   * as `409 RFQ_CHANNEL_MISMATCH` gives it, so the buyer's quote page can name that store when its
   * conversion is refused. **Customer detail replies only**; `null` = no channel recorded, or a
   * channel with no name (the refusal's `unnamed` case). Absent on an older backend.
   */
  salesChannelName: z.string().nullable().optional(),
  /**
   * The administrator who created the quote on the customer's behalf, and the
   * one it is assigned to. **Admin replies only** — a customer reply carries
   * neither key: an administrator's identifier is not the customer's to read.
   */
  createdByAdminUserId: uuidSchema.nullable().optional(),
  assignedAdminUserId: uuidSchema.nullable().optional(),
  status: rfqStatusSchema,
  awaitingCustomerRevisionAcceptance: z.boolean(),
  /** Issue #3558 — a line has `needsVariant`: the quote cannot be ordered until the seller sets it. */
  awaitingSeller: z.boolean().optional(),
  currentRevisionNumber: z.number().int().nonnegative(),
  lastCustomerSeenRevisionNumber: z.number().int().nonnegative(),
  headerNote: z.string().nullable(),
  cancellationReason: z.string().nullable(),
  /** Feature 055 — custom-field values captured on this quote request. */
  customFieldValues: z.record(z.string(), z.unknown()).default({}),
  /**
   * Feature 159 — the quote's line groups in display order. Admin replies:
   * every group, empty ones included (the editor needs them). Customer
   * replies: groups holding at least one line only.
   */
  itemGroups: z.array(lineGroupSchema).default([]),
  /** In display order: each group's lines in order, then the ungrouped lines. */
  items: z.array(quoteRequestItemSchema),
  /**
   * Spec 208 — the quote's separators in display order (group, `lineIndex`,
   * `ordinal`). Admin replies: every separator. Customer replies: those of a
   * section holding a product line only (FR-023). Absent on an older backend.
   */
  separators: z.array(quoteRequestSeparatorSchema).optional(),
  events: z.array(quoteRequestEventSchema),
  comparisonAgainstLastSeen: rfqComparisonAgainstLastSeenSchema.nullable(),
  submittedAt: isoDateTimeSchema.nullable(),
  approvedAt: isoDateTimeSchema.nullable(),
  canceledAt: isoDateTimeSchema.nullable(),
  completedAt: isoDateTimeSchema.nullable(),
  expiredAt: isoDateTimeSchema.nullable(),
  expiresAt: isoDateTimeSchema.nullable(),
  convertedOrderId: uuidSchema.nullable(),
  /**
   * The VAT rate (fraction, e.g. `0.23`) applied across this quote's net
   * line prices. Resolved at read time from the Organization's VAT status
   * and the tax rules; `0` when VAT-exempt / reverse-charge. Per-line rates
   * live on each item's `taxRate`. Once the quote became an order, the rate
   * its order was placed with; read {@link quoteTaxRateStatusSchema} first.
   */
  taxRate: z.number().finite().nonnegative().default(0),
  taxRateStatus: quoteTaxRateStatusSchema.optional(),
  /**
   * Admin-detail enrichment (optional): the requesting Organization and
   * Customer resolved to display fields, so the admin RFQ detail can show
   * them by name the same way the Order detail does. Absent on the
   * storefront/customer serialization.
   */
  organization: z
    .object({
      id: uuidSchema,
      name: z.string(),
      legalName: z.string().nullable(),
      /** `null` for a personal (B2C) Organization, whose tax id is an internal placeholder (#767). */
      taxId: z.string().nullable(),
      /** A personal (B2C) Organization: the panel labels it an individual customer (#767). */
      isPersonal: z.boolean(),
      vatStatus: z.string(),
    })
    .nullable()
    .optional(),
  customer: z
    .object({
      id: uuidSchema,
      firstName: z.string().nullable(),
      lastName: z.string().nullable(),
      email: z.string(),
    })
    .nullable()
    .optional(),
  /**
   * Feature 153 (owner answer Q2) — the PDF template remembered for this quote,
   * `null` = none. **Admin replies only.** A stale id is kept: the export falls
   * back to the default and says so.
   */
  documentTemplateId: uuidSchema.nullable().optional(),
  /**
   * `specs/192-quote-request-draft-share/` — whether the customer may see the
   * quote (`false` = the Admin UI's *Not shared*), when and by whom it was shared,
   * and the validity days applied at the share (`null` = no deadline). **Admin
   * replies only** — a customer reply carries none of the keys, as
   * `createdByAdminUserId`.
   */
  sharedWithCustomer: z.boolean().optional(),
  sharedAt: isoDateTimeSchema.nullable().optional(),
  sharedByAdminUserId: uuidSchema.nullable().optional(),
  shareValidityDays: z.number().int().nonnegative().nullable().optional(),
  /**
   * `specs/199-quote-request-parties/` (FR-020) — the document currency, decided
   * by the raised-on channel when the quote was created; it never changes.
   * Optional, so a reply written before the feature parses.
   */
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  /** `specs/199-quote-request-parties/` — payer, branch and contact ({@link quoteRequestPartiesSchema}). */
  parties: quoteRequestPartiesSchema.optional(),
  /**
   * `specs/219-quote-base-document/` (contracts/admin-api.md §5, customer-api.md §1) — the quote
   * this one is based on, and the quotes based on it (newest first), each only when the reader may
   * open it. A quote the reader may not open is absent: `null`, or not in the array. Absent on an
   * older backend.
   */
  baseQuote: relatedQuoteSchema.nullable().optional(),
  derivedQuotes: z.array(relatedQuoteSchema).optional(),
  /**
   * **Admin replies only** (`specs/219-quote-base-document/`, FR-014) — that a related quote
   * exists outside the reader's reach; never how many, never which. A customer reply carries
   * neither key.
   */
  baseQuoteOutOfReach: z.boolean().optional(),
  derivedQuotesOutOfReach: z.boolean().optional(),
  /**
   * **Admin replies only** — what this quote's share does to its base; `null` without a base,
   * with a closed one, when the base is out of reach or of another Organization.
   */
  baseQuoteOnShare: baseQuoteOnShareSchema.nullable().optional(),
  /** **Admin replies only** — when the quote became `Superseded`. */
  supersededAt: isoDateTimeSchema.nullable().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  version: z.number().int().nonnegative(),
});
export type QuoteRequest = z.infer<typeof quoteRequestSchema>;

/**
 * How far a quote request is agreed (issue #456, PO ruling of 2026-11-08):
 * `agreed` — every line has an agreed price; `partial` — some lines do;
 * `none` — no line does (a quote without a line included).
 */
export const quoteRequestAgreementSchema = z.enum(['agreed', 'partial', 'none']);
export type QuoteRequestAgreement = z.infer<typeof quoteRequestAgreementSchema>;

/**
 * What a quote request is worth — **one rule**, owned by `quote_requests`
 * (issue #456, owner ruling of 2026-11-07). The quote desk list, a CRM
 * Opportunity's link and a Project's link all show this figure; none of them
 * re-derives it. Read it from `quoteRequestReadPort.amountOf`.
 *
 * - **Per line**: quantity × (agreed unit price ?? the price the customer
 *   asked for). The unit price keeps its four places; the line value is the
 *   rounding point, half-up to two places once (`lineAmountHalfUp`,
 *   `specs/conventions/pricing.md`), and the line values are summed exactly.
 * - **A line with neither price adds nothing** — it is not a zero price, it is
 *   no price. A quote none of whose lines has a price has **no amount**
 *   (`null`, shown as `—`), not `0.00`.
 * - Net of tax, in the currency of the first line (what the desk shows the
 *   total in); `null` for a quote without a line.
 *
 * A consumer shows a marker only beside an amount: *Partially agreed* for
 * `partial`, *Not yet agreed* for `none`.
 */
export const quoteRequestAmountSchema = z.object({
  /** Two places, non-negative: `35.00`; `null` when no line has a price. */
  amount: z.string().regex(/^\d+\.\d{2}$/).nullable(),
  currency: z.string().length(3).nullable(),
  agreement: quoteRequestAgreementSchema,
});
export type QuoteRequestAmount = z.infer<typeof quoteRequestAmountSchema>;

/**
 * Who made a quote request — the admin list's *Origin* column and its `source` filter. `admin`:
 * an operator created it on the Admin UI's create screen (it starts as `Created from admin`).
 * `customer`: it was raised through the buyer's path and submitted (`submittedAt` is set by that
 * path only) — the customer's own request, *Submit again*, a basket, a shopping list converted to
 * a quote, and also an operator's *Clone to quote* on an order and an operator's quick-order
 * build, which take the buyer's path and so read `customer` today. Not the create body's `origin`, which names the record a quote was opened
 * from (`OriginReference`).
 */
export const QUOTE_REQUEST_SOURCES = ['admin', 'customer'] as const;
export const quoteRequestSourceSchema = z.enum(QUOTE_REQUEST_SOURCES);
export type QuoteRequestSource = z.infer<typeof quoteRequestSourceSchema>;

export const quoteRequestSummarySchema = z.object({
  id: uuidSchema,
  businessId: z.string(),
  organizationId: uuidSchema,
  customerAccountId: uuidSchema,
  status: rfqStatusSchema,
  awaitingCustomerRevisionAcceptance: z.boolean(),
  lineCount: z.number().int().nonnegative(),
  /**
   * Net totals (tax-exclusive). Gross = total × (1 + `taxRate`) on a `single`
   * quote only: a `mixed` one's VAT needs the lines, which the detail carries.
   */
  totalAtCustomerPrice: z.number().nullable(),
  totalAtAgreedPrice: z.number().nullable(),
  /** The VAT rate (fraction) of a `single` quote, `0` otherwise; see {@link quoteTaxRateStatusSchema}. */
  taxRate: z.number().finite().nonnegative().default(0),
  taxRateStatus: quoteTaxRateStatusSchema.optional(),
  currency: z.string().length(3),
  submittedAt: isoDateTimeSchema.nullable(),
  expiresAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  version: z.number().int().nonnegative(),
  originalRequester: z
    .object({
      customerAccountId: uuidSchema,
      displayName: z.string().nullable(),
    })
    .optional(),
  organizationName: z.string().optional(),
  customerDisplayName: z.string().nullable().optional(),
  /**
   * Issue #456 — the quote's amount and how far it is agreed
   * ({@link quoteRequestAmountSchema}). **Admin list only**; the customer list
   * keeps its two every-line-or-`null` totals.
   */
  amount: quoteRequestAmountSchema.shape.amount.optional(),
  agreement: quoteRequestAgreementSchema.optional(),
  /**
   * Issue #455 — `status` named in the response language, in this module's
   * own wording (`QuoteRequestReadPort.statusName`), for another module's link
   * picker to show. **Admin list only**; declared by issue #1270.
   */
  statusName: z.string().optional(),
  /**
   * `specs/192-quote-request-draft-share/` — `false` for a quote the customer
   * cannot see yet (the list's *Not shared* badge). **Admin list only.**
   */
  sharedWithCustomer: z.boolean().optional(),
  /**
   * `specs/199-quote-request-parties/` (FR-005) — the stored payer and its name
   * (`null` = payer not set), and the contact's display name. **Admin list
   * only.** `organizationName` stays the branch's name.
   */
  payerOrganizationId: uuidSchema.nullable().optional(),
  payerName: z.string().nullable().optional(),
  contactDisplayName: z.string().nullable().optional(),
  /**
   * Who made the quote ({@link quoteRequestSourceSchema}), which outlives the status
   * `Created from admin`. **Admin list only.**
   */
  source: quoteRequestSourceSchema.optional(),
});
export type QuoteRequestSummary = z.infer<typeof quoteRequestSummarySchema>;

/**
 * `specs/225-quote-decline-reasons/` (FR-038, FR-040, DR-12, DR-13, R-12) — the two sections of the
 * customer's quote list, `GET /api/v1/quote-requests?section=current|closed`. *Closed* holds exactly
 * these statuses; *current* is every other one, written as "not closed", so a status added later is
 * shown first rather than hidden. Without `section` the list answers every visible quote, as before.
 */
export const CUSTOMER_QUOTE_REQUEST_SECTIONS = ['current', 'closed'] as const;
export type CustomerQuoteRequestSection = (typeof CUSTOMER_QUOTE_REQUEST_SECTIONS)[number];
export const CLOSED_SECTION_QUOTE_REQUEST_STATUSES: readonly QuoteRequestStatus[] = ['Canceled', 'Expired', 'Superseded'];
/** Not strict: a query parameter the list does not know is ignored, as it was before `section`. */
export const customerQuoteRequestListQuerySchema = z.object({
  section: z.enum(CUSTOMER_QUOTE_REQUEST_SECTIONS).optional(),
});
export type CustomerQuoteRequestListQuery = z.infer<typeof customerQuoteRequestListQuerySchema>;
/** How many quotes each section holds, under the visibility condition of the rows (FR-038). */
export const customerQuoteRequestSectionCountsSchema = z.object({
  current: z.number().int().nonnegative(),
  closed: z.number().int().nonnegative(),
});
export type CustomerQuoteRequestSectionCounts = z.infer<typeof customerQuoteRequestSectionCountsSchema>;
/** The list's reply; `counts` is present exactly when the request named a `section`. */
export const customerQuoteRequestListResponseSchema = z.object({
  data: z.array(quoteRequestSummarySchema),
  pagination: z.object({ limit: z.literal(50), nextCursor: z.null(), hasMore: z.literal(false) }),
  counts: customerQuoteRequestSectionCountsSchema.optional(),
});
export type CustomerQuoteRequestListResponse = z.infer<typeof customerQuoteRequestListResponseSchema>;

// ---------------------------------------------------------------------------
// Admin list query and envelope (issue #317)
// ---------------------------------------------------------------------------

/** The largest page `GET /api/v1/admin/quote-requests` answers. */
export const ADMIN_QUOTE_REQUEST_LIST_PAGE_SIZE_MAX = 200;

/**
 * The orders the admin list can be read in — `field:direction`, the spelling a
 * saved view of the list stores (`sort: { field, dir }`). `total` is the
 * amount the list shows (`quoteRequestAmountSchema`); a request without one
 * sorts as zero.
 */
export const ADMIN_QUOTE_REQUEST_LIST_SORTS = ['updatedAt:desc', 'updatedAt:asc', 'total:desc', 'total:asc'] as const;
export type AdminQuoteRequestListSort = (typeof ADMIN_QUOTE_REQUEST_LIST_SORTS)[number];

/**
 * The statuses a list request names, comma-separated or repeated. A value
 * that is not a status is dropped rather than refused, as the list has always
 * done; none left is no status filter.
 */
const adminQuoteRequestListStatusParam = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value): RfqStatus[] | undefined => {
    if (value === undefined) return undefined;
    const statuses = (Array.isArray(value) ? value : [value])
      .flatMap((entry) => entry.split(','))
      .map((entry) => entry.trim())
      .filter((entry): entry is RfqStatus => rfqStatusSchema.safeParse(entry).success);
    return statuses.length > 0 ? statuses : undefined;
  });

/**
 * `GET /api/v1/admin/quote-requests` — issue #317. The server applies every
 * filter, the sort and the page; the vocabulary is the one the list's saved
 * views store (scope, organization, status, search, sort). The custom-field
 * filters (`customFieldFilters`, feature 157) are read beside it by the route.
 *
 * `q` matches a fragment of the business id, the organization name or the
 * customer's name, or a whole request id.
 */
export const adminQuoteRequestListQuerySchema = z.object({
  assignmentScope: z.enum(['mine', 'unassigned', 'all']).optional(),
  organizationId: uuidSchema.optional(),
  status: adminQuoteRequestListStatusParam,
  q: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((value) => (value === undefined || value === '' ? undefined : value)),
  /**
   * `specs/192-quote-request-draft-share/` (FR-009) — only the quotes the
   * customer cannot see yet (`unshared`), or only those it can (`shared`);
   * absent = both.
   */
  sharing: z.enum(['unshared', 'shared']).optional(),
  /**
   * `specs/199-quote-request-parties/` (FR-005, FR-022) — the quotes whose
   * stored payer is this Organization (an empty payer never matches), whose
   * contact is this account, or whose document currency is this one.
   * `organizationId` stays the branch filter.
   */
  payerOrganizationId: uuidSchema.optional(),
  customerAccountId: uuidSchema.optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  /** Only the quotes an operator created (`admin`), or only those raised the buyer's way (`customer`); absent = both. */
  source: quoteRequestSourceSchema.optional(),
  /** The quote this order was placed from; at most one. */
  convertedOrderId: uuidSchema.optional(),
  sort: z.enum(ADMIN_QUOTE_REQUEST_LIST_SORTS).default('updatedAt:desc'),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(ADMIN_QUOTE_REQUEST_LIST_PAGE_SIZE_MAX).default(25),
});
export type AdminQuoteRequestListQuery = z.infer<typeof adminQuoteRequestListQuerySchema>;

/**
 * The admin list's pagination block: the page read, its size and how many
 * requests the filters match (`page`, `pageSize`, `total`, as on the orders
 * list). `limit` and `hasMore` are the envelope the list answered before
 * issue #317, now true for the page; the list has no cursor, so `nextCursor`
 * is always `null` — ask for the next `page`.
 */
export const adminQuoteRequestListPaginationSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive().max(ADMIN_QUOTE_REQUEST_LIST_PAGE_SIZE_MAX),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(ADMIN_QUOTE_REQUEST_LIST_PAGE_SIZE_MAX),
  hasMore: z.boolean(),
  nextCursor: z.null(),
});
export type AdminQuoteRequestListPagination = z.infer<typeof adminQuoteRequestListPaginationSchema>;

export const adminQuoteRequestListResponseSchema = z.object({
  data: z.array(quoteRequestSummarySchema),
  pagination: adminQuoteRequestListPaginationSchema,
});
export type AdminQuoteRequestListResponse = z.infer<typeof adminQuoteRequestListResponseSchema>;

// ---------------------------------------------------------------------------
// Customer-facing request schemas
// ---------------------------------------------------------------------------

/**
 * The longest note a quote request write carries — its header note and each
 * line's note. Counted in UTF-16 units, as every `z.string().max()` is.
 */
export const QUOTE_REQUEST_NOTE_MAX = 2000;

/** Feature 043 — the longest packaging unit name a customer's quote line snapshots. */
export const QUOTE_PACKAGING_UNIT_NAME_MAX = 160;

export const createQuoteRequestLineSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.optional(),
  quantity: lineQuantitySchema,
  desiredUnitPrice: fourDecimalUnitPrice(z.number().finite().nonnegative()).optional(),
  lineNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).optional(),
  /** Feature 043 — snapshot when the line was added as a packaging unit. */
  packagingUnitName: z.string().max(QUOTE_PACKAGING_UNIT_NAME_MAX).optional(),
  packagingUnitBaseQuantity: z.number().int().positive().optional(),
  /** Feature 155 (FR-026) — the catalogue unit the line is ordered in. Wins over name/base quantity. */
  packagingUnitId: uuidSchema.optional(),
});
export type CreateQuoteRequestLine = z.infer<typeof createQuoteRequestLineSchema>;

/**
 * Customer-facing: **not strict**, deliberately — an unknown key (a body
 * `lineReferencePrices`, a per-line `referenceUnitPrice`) is stripped, never
 * refused, and never reaches the service.
 */
export const createQuoteRequestSchema = z.object({
  headerNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).optional(),
  /** Issue #943 — up to {@link QUOTE_REQUEST_LINE_ITEMS_MAX} lines. */
  items: z.array(createQuoteRequestLineSchema).min(1).max(QUOTE_REQUEST_LINE_ITEMS_MAX),
});
export type CreateQuoteRequest = z.infer<typeof createQuoteRequestSchema>;

export const patchQuoteRequestSchema = z
  .object({
    headerNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).nullable().optional(),
    items: z.array(createQuoteRequestLineSchema).min(1).max(QUOTE_REQUEST_LINE_ITEMS_MAX).optional(),
  })
  .strict();
export type PatchQuoteRequest = z.infer<typeof patchQuoteRequestSchema>;

export const acceptRevisionSchema = z.object({
  expectedRevisionNumber: z.number().int().nonnegative(),
});
export type AcceptRevisionRequest = z.infer<typeof acceptRevisionSchema>;

export const rejectRevisionSchema = z.object({
  expectedRevisionNumber: z.number().int().nonnegative(),
  reason: z.string().max(2000).optional(),
});
export type RejectRevisionRequest = z.infer<typeof rejectRevisionSchema>;

export const resubmitQuoteRequestSchema = z
  .object({
    headerNote: z.string().max(2000).optional(),
  })
  .strict();
export type ResubmitQuoteRequest = z.infer<typeof resubmitQuoteRequestSchema>;

// ---------------------------------------------------------------------------
// Admin-facing request schemas
// ---------------------------------------------------------------------------

/** Spec 208 (FR-001) — the longest representative description of a line. */
export const QUOTE_LINE_DESCRIPTION_MAX = 2000;

/**
 * Spec 202 — the operator's line ids are lower-cased at parse (`canonicalUuidSchema`): the write
 * reads its products and stored lines by the database's lower-case id, and an id named in upper
 * case answered 500.
 */
export const adminCreateQuoteRequestLineSchema = z.object({
  productId: canonicalUuidSchema,
  variantId: canonicalUuidSchema.optional(),
  quantity: lineQuantitySchema,
  /**
   * `specs/192-quote-request-draft-share/` (FR-013) — absent or `null`: a line
   * without a price yet. An operator's new quote starts unshared, and sharing
   * it is refused while any line has no price.
   */
  agreedUnitPrice: fourDecimalUnitPrice(z.number().finite().nonnegative()).nullable().optional(),
  lineNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).optional(),
  /** Spec 208 (FR-001) — the representative's description; trimmed by the service, `''` = none. */
  lineDescription: z.string().trim().max(QUOTE_LINE_DESCRIPTION_MAX).nullable().optional(),
  /** Feature 159 — the `groups[].key` this line belongs to; absent or `null` = ungrouped. */
  groupKey: lineGroupKeySchema.nullable().optional(),
  /**
   * `specs/219-quote-base-document/` (research R-08) — the line of the base
   * quote this line was carried from. It must be a line of `baseQuoteRequestId`,
   * of the same product, named once, else `400 VALIDATION_FAILED`. The server
   * then copies its variant, variant label and packaging; a `variantId` sent
   * beside it must equal the stored one.
   */
  baseLineId: canonicalUuidSchema.optional(),
});
export type AdminCreateQuoteRequestLine = z.infer<typeof adminCreateQuoteRequestLineSchema>;

/**
 * `specs/192-quote-request-draft-share/` — the most validity days a quote may
 * carry, ten years: the typed `expiresInDays` and the
 * `quote_requests.default_validity_days` setting alike. Without a bound a huge
 * value made the share's date invalid and the share a `500`.
 */
export const QUOTE_VALIDITY_DAYS_MAX = 3650;
/** Validity days: a whole number from `0` (no deadline) to {@link QUOTE_VALIDITY_DAYS_MAX}. */
export const quoteValidityDaysSchema = z.number().int().min(0).max(QUOTE_VALIDITY_DAYS_MAX);

export const adminCreateQuoteRequestSchema = z
  .object({
    /** The branch: the Organization that buys. */
    organizationId: uuidSchema,
    /**
     * The contact: an active account of the branch or of the root of its tree
     * (`specs/199-quote-request-parties/` FR-004).
     */
    customerAccountId: uuidSchema,
    /**
     * `specs/199-quote-request-parties/` (FR-001) — the payer, one of the
     * branch's current payer candidates. Absent: the preset (the one linked
     * payer, else the branch); with several payer links there is none, and the route refuses `422 RFQ_PAYER_REQUIRED`.
     */
    payerOrganizationId: uuidSchema.optional(),
    headerNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).optional(),
    /** Feature 159 — the new quote's groups in display order; lines name them by `groupKey`. */
    groups: z.array(newLineGroupInputSchema).optional(),
    /** In display order: each group's lines, then the ungrouped lines. Issue #943 — up to 1,000. */
    items: z.array(adminCreateQuoteRequestLineSchema).min(1).max(QUOTE_REQUEST_LINE_ITEMS_MAX),
    /**
     * Spec 208 (FR-020) — the new quote's separators; `groupKey` names one of
     * this body's `groups`. Never counted as a line.
     */
    separators: z.array(separatorInputSchema).max(QUOTE_SEPARATORS_MAX).optional(),
    /**
     * `specs/192-quote-request-draft-share/` — the validity days, counted from
     * the share: absent = the `quote_requests.default_validity_days` setting;
     * `null` or `0` = no deadline.
     */
    expiresInDays: quoteValidityDaysSchema.nullable().optional(),
    /**
     * Feature 163 (FR-018) — the sales channel the operator raises the request on:
     * the channel it is stored on, its lines' names are snapshotted at (in that
     * channel's default language, N2) and its `warnings` speak about. Absent: the
     * channel the admin request itself resolved. Either way the channel must be one
     * of the Organization's active channels, else `422 RFQ_SALES_CHANNEL_NOT_ALLOWED`
     * before anything is written (owner decision 2026-10-29 "A": the server is the
     * sole enforcer, so omitting the id does not skip the check).
     */
    salesChannelId: uuidSchema.optional(),
    /**
     * Where the request is being created from — opaque to `quote_requests`,
     * which validates its shape and hands it on with `rfq.created_by_admin.v1`.
     * Not stored and not returned.
     */
    origin: OriginReferenceSchema.optional(),
    /**
     * Feature 175 (FR-019) — the request's custom-field values, validated with
     * the administrator's rules inside the creating Command.
     */
    customFieldValues: customFieldValuesSchema.optional(),
    /**
     * `specs/219-quote-base-document/` (FR-003, FR-009) — the quote this one is
     * based on. The caller must be able to read it, else `404 NOT_FOUND`, and it
     * must be of the request's Organization, else
     * `422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`. Stored once; never changed.
     */
    baseQuoteRequestId: canonicalUuidSchema.optional(),
    /**
     * `specs/219-quote-base-document/` (FR-052) — what this quote's share does to
     * its base. Absent with an open base: the default; with a closed base it is
     * stored as `null` whatever was sent. Without a base it is refused.
     */
    baseQuoteOnShare: baseQuoteOnShareSchema.optional(),
  })
  // A new quote has no stored group, so a separator's `groupKey` must name one of the body's.
  .superRefine((body, ctx) => {
    refineLineGrouping(ctx, { ...body, groups: body.groups ?? [] });
    if (body.baseQuoteOnShare !== undefined && body.baseQuoteRequestId === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseQuoteOnShare'],
        message: 'A choice for the base quote needs a base quote.',
      });
    }
  });
export type AdminCreateQuoteRequest = z.infer<typeof adminCreateQuoteRequestSchema>;

/**
 * `GET /api/v1/admin/quote-requests/:id/derivation-draft`
 * (`specs/219-quote-base-document/`, contracts/admin-api.md §1) — the prefill of
 * the create screen for a quote based on `:id`. Reads only. The customer's
 * proposed prices and the validity are never in it, not even as `null`.
 * `null` for a party or the channel: it is no longer eligible, so the screen
 * asks for another. `baseQuoteOnShareDefault` is `null` when the base is closed
 * and no choice is offered.
 */
export const adminQuoteRequestDerivationDraftLineSchema = z
  .object({
    baseLineId: uuidSchema,
    productId: uuidSchema,
    productName: z.string(),
    variantId: uuidSchema.nullable(),
    variantLabel: z.string().nullable(),
    packagingUnitName: z.string().nullable(),
    packagingUnitBaseQuantity: z.number().finite().positive().nullable(),
    quantity: z.number().int().positive(),
    agreedUnitPrice: z.number().finite().nullable(),
    lineNote: z.string().nullable(),
    lineDescription: z.string().nullable(),
    groupKey: lineGroupKeySchema.nullable(),
  })
  .strict();
export const adminQuoteRequestDerivationDraftSchema = z
  .object({
    baseQuote: relatedQuoteSchema,
    organizationId: uuidSchema,
    customerAccountId: uuidSchema.nullable(),
    payerOrganizationId: uuidSchema.nullable(),
    salesChannelId: uuidSchema.nullable(),
    currency: z.string().length(3),
    headerNote: z.string().nullable(),
    customFieldValues: z.record(z.string(), z.unknown()),
    groups: z.array(z.object({ key: lineGroupKeySchema, name: z.string() }).strict()),
    /** In display order. */
    lines: z.array(adminQuoteRequestDerivationDraftLineSchema),
    /** Anchored to the remaining lines. */
    separators: z.array(separatorInputSchema),
    /** Lines whose product the caller may no longer use, by A's stored name. */
    leftOutLines: z.array(z.object({ productName: z.string(), variantLabel: z.string().nullable() }).strict()),
    baseQuoteOnShareDefault: baseQuoteOnShareSchema.nullable(),
  })
  .strict();
export type AdminQuoteRequestDerivationDraft = z.infer<typeof adminQuoteRequestDerivationDraftSchema>;

/**
 * `PUT /api/v1/admin/quote-requests/:id/base-quote-choice`
 * (`specs/219-quote-base-document/`, contracts/admin-api.md §3) — change what the
 * share of this draft does to its base quote. Honours `If-Match`.
 */
export const adminSetBaseQuoteChoiceSchema = z.object({ onShare: baseQuoteOnShareSchema }).strict();
export type AdminSetBaseQuoteChoice = z.infer<typeof adminSetBaseQuoteChoiceSchema>;

/**
 * `GET /api/v1/admin/quote-requests/create-defaults`
 * (`specs/192-quote-request-draft-share/`, contracts/admin-api.md §2): what the
 * create screen pre-fills. `validityDays` is the
 * `quote_requests.default_validity_days` setting, `null` when it is `0`.
 */
export const adminQuoteRequestCreateDefaultsSchema = z.object({
  validityDays: z.number().int().positive().nullable(),
});
export type AdminQuoteRequestCreateDefaults = z.infer<typeof adminQuoteRequestCreateDefaultsSchema>;

/**
 * `PATCH /api/v1/admin/quote-requests/:id/parties` (`specs/199-quote-request-parties/`,
 * contracts/admin-api.md §3) — the contact, the branch and the payer, any of
 * them, at least one. Runs `quote_request.change_parties`; creates no revision.
 */
export const adminChangeQuoteRequestPartiesSchema = z
  .object({
    customerAccountId: uuidSchema.optional(),
    organizationId: uuidSchema.optional(),
    payerOrganizationId: uuidSchema.optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.customerAccountId !== undefined ||
      body.organizationId !== undefined ||
      body.payerOrganizationId !== undefined,
    { message: 'Name at least one of customerAccountId, organizationId, payerOrganizationId.' },
  );
export type AdminChangeQuoteRequestParties = z.infer<typeof adminChangeQuoteRequestPartiesSchema>;

/**
 * `GET /api/v1/admin/quote-requests/party-candidates` (contracts/admin-api.md §2)
 * — the payer candidates and contacts of a branch. `quoteRequestId` is for the
 * change dialog: the answer then says whether the stored payer is still a
 * candidate.
 */
export const adminQuoteRequestPartyCandidatesQuerySchema = z.object({
  organizationId: uuidSchema,
  salesChannelId: uuidSchema.optional(),
  quoteRequestId: uuidSchema.optional(),
});
export type AdminQuoteRequestPartyCandidatesQuery = z.infer<typeof adminQuoteRequestPartyCandidatesQuerySchema>;

/**
 * Whether a listed contact may be chosen: `eligible`; `no_rollup` (a head-office
 * account without roll-up — choosable on a draft, refused at the share);
 * `inactive` or `blocked` (listed disabled).
 */
export const quoteRequestContactEligibilitySchema = z.enum(['eligible', 'no_rollup', 'inactive', 'blocked']);
export type QuoteRequestContactEligibility = z.infer<typeof quoteRequestContactEligibilitySchema>;

const partyOrganizationRefSchema = z.object({
  organizationId: uuidSchema,
  name: z.string(),
  taxId: z.string().nullable(),
});

/**
 * The answer of the party-candidates route. Candidates are in the rule's order
 * (linked payers, then the branch); `preset` is `null` with several links.
 * `contacts` are every member account of the branch and of the root, deleted
 * ones and ones that left excluded. Organizations outside the operator's scope
 * are included, with these fields only (PQ-3).
 */
export const adminQuoteRequestPartyCandidatesResponseSchema = z.object({
  branch: partyOrganizationRefSchema.extend({ isRoot: z.boolean() }),
  /** `null` when the branch is the root. */
  root: partyOrganizationRefSchema.nullable(),
  candidates: z.array(
    partyOrganizationRefSchema.extend({
      kind: quoteRequestPayerKindSchema,
      address: addressSnapshotSchema.nullable(),
    }),
  ),
  preset: uuidSchema.nullable(),
  /** Only when `quoteRequestId` was given. */
  storedPayerIsCandidate: z.boolean().optional(),
  contacts: z.array(
    z.object({
      customerAccountId: uuidSchema,
      name: z.string().nullable(),
      email: z.string(),
      organizationId: uuidSchema,
      role: quoteRequestContactRoleSchema,
      eligibility: quoteRequestContactEligibilitySchema,
    }),
  ),
  /**
   * Only when `quoteRequestId` was given: the quote's current contact with its status (FR-010),
   * shown whatever became of the account — it is also in `contacts` while it is still an account
   * of the branch or the root.
   */
  currentContact: quoteRequestPartiesSchema.shape.contact.optional(),
});
export type AdminQuoteRequestPartyCandidatesResponse = z.infer<typeof adminQuoteRequestPartyCandidatesResponseSchema>;

/**
 * `GET /api/v1/admin/quote-requests/branch-search` (contracts/admin-api.md §2a,
 * FR-003) — Organizations matched by name or tax ID, each tree expanded from
 * its root, kept only where the operator reaches.
 */
export const adminQuoteRequestBranchSearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type AdminQuoteRequestBranchSearchQuery = z.infer<typeof adminQuoteRequestBranchSearchQuerySchema>;

export const adminQuoteRequestBranchSearchResponseSchema = z.object({
  items: z.array(
    partyOrganizationRefSchema.extend({
      /** Absolute depth in the tree; the root is `0`. */
      depth: z.number().int().nonnegative(),
      isRoot: z.boolean(),
      /** The head office; its name alone when the operator does not reach it. */
      root: z.union([partyOrganizationRefSchema, organizationOutOfReachSchema]),
    }),
  ),
});
export type AdminQuoteRequestBranchSearchResponse = z.infer<typeof adminQuoteRequestBranchSearchResponseSchema>;

/**
 * Feature 163 (FR-018) — what `POST /api/v1/admin/quote-requests` reports about
 * a line it accepted although the product is not available to the request's
 * Organization at the request's channel, in that channel's default language
 * (N2): switched off there, outside its publication window, or outside the
 * channel's audience rule. An operator surface, so the line is accepted and
 * named (a buyer seam answers one not-found instead). Additive: the response
 * carries `warnings` only when there is one.
 */
export const ADMIN_QUOTE_REQUEST_WARNING_CODES = ['PRODUCT_UNAVAILABLE_IN_SCOPE'] as const;
export const adminQuoteRequestWarningSchema = z.object({
  productId: uuidSchema,
  code: z.enum(ADMIN_QUOTE_REQUEST_WARNING_CODES),
});
export type AdminQuoteRequestWarning = z.infer<typeof adminQuoteRequestWarningSchema>;

/** The name of the event that announces a Quote Request an administrator created. */
export const RFQ_CREATED_BY_ADMIN_EVENT = 'rfq.created_by_admin.v1';

/**
 * Payload of `rfq.created_by_admin.v1`, beyond the event envelope (`eventId`,
 * `occurredAt`). Emitted once per Quote Request created through the admin
 * create path, after its rows are written; a customer's own submission is
 * `rfq.created.v1` and never this. `origin` is what the create request
 * carried, or `null`.
 *
 * `adminUserId` is the administrator who created it — `null` since issue #1824
 * when `quoteRequestCommandPort.create` ran with no administrator present (a
 * worker under `withSystemScope`, or an API key). Under an impersonation it is
 * the real administrator; a customer context is refused before anything is
 * created (spec 202 FR-095).
 */
export interface RfqCreatedByAdminEventPayload {
  rfqId: string;
  organizationId: string;
  adminUserId: string | null;
  origin: OriginReference | null;
  /**
   * `specs/219-quote-base-document/` (FR-042) — the quote this one is based on;
   * absent for a quote without one.
   */
  baseQuoteRequestId?: string;
}

/** Spec 202 — every id lower-cased at parse, as on {@link adminCreateQuoteRequestLineSchema}. */
export const adminPatchQuoteRequestLineSchema = z.object({
  id: canonicalUuidSchema.optional(),
  productId: canonicalUuidSchema,
  variantId: canonicalUuidSchema.optional(),
  quantity: lineQuantitySchema,
  agreedUnitPrice: fourDecimalUnitPrice(z.number().finite().nonnegative()).nullable().optional(),
  lineNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).nullable().optional(),
  /**
   * Spec 208 (FR-001) — the representative's description: absent keeps the
   * stored one (a split line takes its source's), `null` or `''` clears it.
   */
  lineDescription: z.string().trim().max(QUOTE_LINE_DESCRIPTION_MAX).nullable().optional(),
  /** Feature 159 — the `groups[].key` this line belongs to; `null` = ungrouped. */
  groupKey: lineGroupKeySchema.nullable().optional(),
  /**
   * Feature 159 (research N-33) — a new line split off a stored line of this
   * quote (*Split line*): with no `id`, it takes that line's variant, packaging
   * unit, customer's proposal, note, currency and stored reference, as the
   * line it was split from keeps them. A value naming no line of this quote is
   * ignored — the line is a plain new line.
   */
  splitFromId: canonicalUuidSchema.optional(),
});
export type AdminPatchQuoteRequestLine = z.infer<typeof adminPatchQuoteRequestLineSchema>;

export const adminPatchQuoteRequestSchema = z
  .object({
    headerNote: z.string().max(QUOTE_REQUEST_NOTE_MAX).nullable().optional(),
    /**
     * Feature 159 — the whole grouping in display order; requires `items`.
     * Absent with `items` present: every paired line keeps its group, new
     * lines are ungrouped, no group is deleted (research R-14).
     */
    groups: z.array(lineGroupInputSchema).optional(),
    /** In display order: each group's lines, then the ungrouped lines. Issue #943 — up to 1,000. */
    items: z.array(adminPatchQuoteRequestLineSchema).min(1).max(QUOTE_REQUEST_LINE_ITEMS_MAX).optional(),
    /**
     * Spec 208 (FR-020, research R-3) — requires `items`. Present: replaces the
     * quote's separators (an `id` keeps one, a stored one left out is deleted).
     * Absent: every stored separator is kept and stays before the line it
     * preceded.
     */
    separators: z.array(separatorInputSchema).max(QUOTE_SEPARATORS_MAX).optional(),
    /**
     * `specs/192-quote-request-draft-share/`: `0` or `null` = no deadline,
     * `N` = N days. Unshared quote: the days are applied at the share. Shared
     * quote: the deadline is now + N days, or none.
     */
    expiresInDays: quoteValidityDaysSchema.nullable().optional(),
    /** Feature 055 — custom-field values for this quote request (validated on write). */
    customFieldValues: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((body, ctx) => refineLineGrouping(ctx, body));
export type AdminPatchQuoteRequest = z.infer<typeof adminPatchQuoteRequestSchema>;

/**
 * `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant` (issue #3558) — the variant of a line
 * that has none, or whose variant is gone. The agreed price, the quantity and the revision stay.
 * `If-Match` carries the version, as on `PATCH /:id`.
 *
 * `expiresInDays` moves the validity date of a quote that has one, counted from now and only to a
 * later date: a quote that ran out while it waited for the seller stays usable, with no new
 * acceptance. An earlier date, or a quote without one, answers `400 VALIDATION_FAILED`.
 */
export const adminCompleteQuoteLineVariantSchema = z
  .object({
    variantId: canonicalUuidSchema,
    expiresInDays: z.number().int().min(1).max(QUOTE_VALIDITY_DAYS_MAX).optional(),
  })
  .strict();

/** One entry of `GET /api/v1/admin/quote-requests/:id/items/:itemId/variants`; `label` is the variant's attribute values, else its SKU. */
export interface QuoteLineVariantOption {
  readonly id: string;
  readonly sku: string;
  readonly label: string;
}
export type AdminCompleteQuoteLineVariant = z.infer<typeof adminCompleteQuoteLineVariantSchema>;

export const adminApproveQuoteRequestSchema = z
  .object({ note: z.string().max(2000).optional() })
  .strict();
export type AdminApproveQuoteRequest = z.infer<typeof adminApproveQuoteRequestSchema>;

/**
 * `POST /api/v1/admin/quote-requests/:id/share`
 * (`specs/192-quote-request-draft-share/`, contracts/admin-api.md §1) — an
 * empty object is accepted, any unknown key refused. `If-Match` carries the
 * version, as on `PATCH /:id`.
 *
 * `specs/219-quote-base-document/` (contracts/admin-api.md §4) —
 * `confirmedBaseQuoteStatus` is the base quote's status as the confirmation
 * showed it. A share set to close a base that is `Approved` at the lock is
 * refused `409 RFQ_BASE_QUOTE_ACCEPTED` unless this says `Approved`.
 */
export const adminShareQuoteRequestSchema = z.object({ confirmedBaseQuoteStatus: rfqStatusSchema.optional() }).strict();
export type AdminShareQuoteRequest = z.infer<typeof adminShareQuoteRequestSchema>;

export const adminCancelQuoteRequestSchema = z
  .object({ reason: z.string().max(2000).optional() })
  .strict();
export type AdminCancelQuoteRequest = z.infer<typeof adminCancelQuoteRequestSchema>;

/**
 * `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` (issue #170):
 * the approved request's lines are in the basket of the customer who owns it,
 * at the agreed prices, for that customer to check out.
 */
export const adminPrepareCustomerBasketResponseSchema = z.object({
  cartId: uuidSchema,
  customerAccountId: uuidSchema,
  itemCount: z.number().int().nonnegative(),
});
export type AdminPrepareCustomerBasketResponse = z.infer<typeof adminPrepareCustomerBasketResponseSchema>;

export const adminAssignQuoteRequestSchema = z.object({
  adminUserId: uuidSchema,
});
export type AdminAssignQuoteRequest = z.infer<typeof adminAssignQuoteRequestSchema>;

export const convertQuoteRequestResponseSchema = z.object({
  cartId: uuidSchema,
  checkoutUrl: z.string(),
});
export type ConvertQuoteRequestResponse = z.infer<typeof convertQuoteRequestResponseSchema>;

// ---------------------------------------------------------------------------
// Storefront public settings (FR-032 / FR-033)
// ---------------------------------------------------------------------------

export const storefrontQuoteRequestSettingsSchema = z.object({
  showAddToQuoteOnCard: z.boolean(),
  showAddToQuoteOnPdp: z.boolean(),
});
export type StorefrontQuoteRequestSettings = z.infer<typeof storefrontQuoteRequestSettingsSchema>;

// ---------------------------------------------------------------------------
// Price negotiation lock (feature 146)
// ---------------------------------------------------------------------------

/** `GET|PUT /api/v1/admin/organizations/:id/quote-price-negotiation` answer. */
export const quoteRequestOrgNegotiationSchema = z.object({
  organizationId: uuidSchema,
  priceProposalsAllowed: z.boolean(),
  /** `null` when no row exists yet (the default applies). */
  updatedAt: isoDateTimeSchema.nullable(),
});
export type QuoteRequestOrgNegotiation = z.infer<typeof quoteRequestOrgNegotiationSchema>;

/** Admin body — strict. */
export const setQuoteRequestOrgNegotiationSchema = z
  .object({ priceProposalsAllowed: z.boolean() })
  .strict();
export type SetQuoteRequestOrgNegotiation = z.infer<typeof setQuoteRequestOrgNegotiationSchema>;

export const quoteRequestNegotiationOverrideSchema = z.enum(['inherit', 'allowed', 'not_allowed']);
export type QuoteRequestNegotiationOverride = z.infer<typeof quoteRequestNegotiationOverrideSchema>;

/** `GET|PUT /api/v1/admin/customers/:id/quote-price-negotiation` answer. */
export const quoteRequestAccountNegotiationSchema = z.object({
  customerAccountId: uuidSchema,
  /** The account's current organization. */
  organizationId: uuidSchema,
  override: quoteRequestNegotiationOverrideSchema,
  organizationPriceProposalsAllowed: z.boolean(),
  /** The resulting value and where it comes from. */
  effectivePriceProposalsAllowed: z.boolean(),
  effectiveSource: z.enum(['account', 'organization', 'default']),
  updatedAt: isoDateTimeSchema.nullable(),
});
export type QuoteRequestAccountNegotiation = z.infer<typeof quoteRequestAccountNegotiationSchema>;

/** Admin body — strict. */
export const setQuoteRequestAccountNegotiationSchema = z
  .object({ override: quoteRequestNegotiationOverrideSchema })
  .strict();
export type SetQuoteRequestAccountNegotiation = z.infer<typeof setQuoteRequestAccountNegotiationSchema>;

/**
 * `GET /api/v1/quote-requests/price-negotiation` — the signed-in customer's
 * effective value and nothing else: no id, no organization value, no override.
 */
export const storefrontQuoteRequestNegotiationSchema = z.object({
  priceProposalsAllowed: z.boolean(),
});
export type StorefrontQuoteRequestNegotiation = z.infer<typeof storefrontQuoteRequestNegotiationSchema>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `quote_requests` publishes to the six modules that
// read it (feature 075, Phase P). Plain TypeScript, not Zod: these describe
// in-process calls, not an API boundary.
// ---------------------------------------------------------------------------

/**
 * The lifecycle statuses of a quote request.
 *
 * Published as a **union, not a port** (FR-013): `organizations`' sales-rep
 * screen counts the three open ones by name, and switching a module off does
 * not change what `'Pending'` is spelled. Unlike the order lifecycle these are
 * fixed at compile time — a quote's status set is not admin-configurable.
 *
 * The capitalised, space-separated spellings are the persisted column values
 * (research §R3); do not tidy them.
 *
 * @extensible unknown values: treat it as closed, neither open nor orderable.
 */
export type QuoteRequestStatus =
  | 'Created from admin'
  | 'Pending'
  | 'Canceled'
  | 'Approved'
  | 'Completed'
  | 'Expired'
  // `specs/219-quote-base-document/` (FR-050) — closed and final, never open.
  | 'Superseded';

/**
 * The module setting `quote_requests.visibility` (`specs/222-quote-request-visibility/`): which
 * quote requests an administrator without `rfqs:see_all` sees among those of the Organizations
 * they reach — `everyone` (the default): all of them; `own`: the ones they raised, the ones
 * assigned to them and those of the Organizations they are assigned to.
 */
export const QUOTE_REQUEST_VISIBILITY_SETTING_CODE = 'quote_requests.visibility';
/** The values of {@link QUOTE_REQUEST_VISIBILITY_SETTING_CODE}. */
export const quoteRequestVisibilitySettingSchema = z.enum(['everyone', 'own']);
export type QuoteRequestVisibilitySetting = z.infer<typeof quoteRequestVisibilitySettingSchema>;

/** The statuses that mean "this quote is still live". */
export const OPEN_QUOTE_REQUEST_STATUSES: readonly QuoteRequestStatus[] = [
  'Pending',
  'Created from admin',
  'Approved',
];

/**
 * A quote request as it crosses a module boundary — a plain shape, never the
 * ORM entity (FR-011). The full customer-facing projection is `RfqDto`
 * (`QuoteRequest` above), which carries the items, the events and the revision
 * comparison; this is the row, for the two modules that only need to count or
 * cross-reference one.
 */
export interface QuoteRequestRecord {
  id: string;
  businessId: string;
  organizationId: string;
  customerAccountId: string;
  /**
   * The channel the request was raised on; `null` when it was created outside
   * a request scope (`specs/149-pwa-order-status-push/`).
   */
  salesChannelId: string | null;
  createdByAdminUserId: string | null;
  assignedAdminUserId: string | null;
  status: QuoteRequestStatus;
  headerNote: string | null;
  cancellationReason: string | null;
  awaitingCustomerRevisionAcceptance: boolean;
  lastCustomerSeenRevisionNumber: number;
  currentRevisionNumber: number;
  submittedAt: Date | null;
  approvedAt: Date | null;
  canceledAt: Date | null;
  completedAt: Date | null;
  expiredAt: Date | null;
  expiresAt: Date | null;
  convertedOrderId: string | null;
  customFieldValues: Record<string, unknown>;
  /**
   * `specs/192-quote-request-draft-share/` — `false` while an operator's quote
   * is unshared: no customer read may return it. Required, so a consumer cannot
   * read "absent" as "shared".
   */
  sharedWithCustomer: boolean;
  /**
   * `specs/199-quote-request-parties/` (data-model §4) — the Organization that
   * pays; `null` while it is still to be picked. `organizationId` is the branch
   * that buys, `customerAccountId` the contact.
   */
  payerOrganizationId: string | null;
  /** When the payer was fixed (the share, or the first operator response); `null` = still open. */
  payerFixedAt: Date | null;
  /**
   * `specs/209-quote-led-crm/` — when an operator shared this quote (192); `null` for a
   * customer request or an unshared draft. Optional on the type so a test double still
   * compiles; always filled by `quote_requests`.
   */
  sharedAt?: Date | null;
  /**
   * `specs/209-quote-led-crm/` — who cancelled it, from the cancellation's history entry;
   * `null` while not cancelled. Optional on the type; always filled by `quote_requests`.
   */
  canceledBy?: 'customer' | 'admin' | null;
  /**
   * Issue #3914 — the customer account that cancelled it (declined the offer), whose words
   * `cancellationReason` then is; `null` for an operator's cancellation and while not cancelled.
   * Kept after the account is anonymised. Optional on the type; always filled by `quote_requests`
   * where `canceledBy` is.
   */
  canceledByCustomerAccountId?: string | null;
  /** The document currency (ISO 4217), decided at creation and never changed. */
  currency: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * One quote-request line, as the module that converts one back into a cart
 * reads it (feature 075, `carts`' cut), and as the ERP export readers read it.
 *
 * Narrower than the row on purpose: the conversion re-resolves every price
 * against the buyer's current price list (FR-017 of feature 075), so it ignores
 * every money field here — the quote → cart conversion never carries a price
 * over. The money fields (`lineCurrency`, `agreedUnitPrice`, `desiredUnitPrice`,
 * `referenceUnitPrice`, `referenceCurrency`) are for export readers.
 * `productName` travels because a dropped line is reported by name.
 */
export interface QuoteRequestLineRecord {
  id: string;
  quoteRequestId: string;
  productId: string;
  productName: string;
  variantId: string | null;
  quantity: number;
  packagingUnitName: string | null;
  packagingUnitBaseQuantity: number | null;
  /**
   * Feature 155 (FR-026) — the catalogue packaging unit the line resolved to;
   * `null` for a plain-pieces line or one stored before the feature. Optional,
   * so every structural stub of the port written before it still compiles.
   */
  packagingUnitId?: string | null;
  /** Present for ERP export callers; cart conversion ignores these (FR-017). */
  lineCurrency: string;
  agreedUnitPrice: string | null;
  desiredUnitPrice: string | null;
  /**
   * Feature 146 — the stored at-request reference unit price (net, per base
   * piece), decimal string; `null` when none is stored. For a cart-converted
   * line this is the cart's unit price — read it here, not from
   * `desiredUnitPrice`, which is `null` on those lines. Optional, so every
   * structural stub of the port written before it still compiles.
   */
  referenceUnitPrice?: string | null;
  /** Currency of `referenceUnitPrice`; `null` exactly when it is `null`. */
  referenceCurrency?: string | null;
  /**
   * Feature 159 (FR-087) — 0-based order within the line's section. Optional,
   * so every structural stub of the port written before it still compiles.
   */
  position?: number;
  /** Feature 159 — the line's group, or `null` when ungrouped. Optional as above. */
  group?: { id: string; name: string; position: number } | null;
}

/**
 * Container name: `quoteRequestReadPort`. Owner: `quote_requests`.
 *
 * Two consumers, two questions. `carts` resolves the quote a cart was
 * converted from, to show the buyer where the prices came from;
 * `organizations` counts the open quotes per organisation on the sales-rep
 * screen, which is where `OPEN_QUOTE_REQUEST_STATUSES` had been written out by
 * hand.
 *
 * **Who asks matters** (`specs/222-quote-request-visibility/` FR-005). While
 * {@link QUOTE_REQUEST_VISIBILITY_SETTING_CODE} is `own`, a call made for an administrator without
 * `rfqs:see_all` is narrowed to the quotes they may see: a hidden one answers as an unknown one,
 * `null` or absent from a batch. The system, a customer and an API key are not narrowed. So a module
 * that **stores a figure** derived from a quote reads it in a system scope (`withSystemScope`) first;
 * otherwise what it stores for everybody depends on whose request computed it.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `quote_requests` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface QuoteRequestReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`; absent or
   * empty, the answer is exactly what it was without it. The same holds for
   * {@link findByBusinessId} and {@link findByIds}.
   */
  findById(id: string, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<QuoteRequestRecord> | null>;
  /**
   * A status's name in `language`, in this module's own wording (the one its
   * global-search results use); a code outside {@link rfqStatusSchema} answers
   * as it is. Published for issue #455, so that a module showing a linked
   * Quote Request names its status as `quote_requests` does rather than
   * showing the stored code or keeping a copy of the wording. Reads no quote,
   * so it checks no permission.
   */
  statusName(status: string, language: TranslationLanguage): Promise<string>;
  /**
   * Open quotes for the given organisations. Empty `organizationIds` answers
   * the empty array rather than every quote — a rep assigned nothing sees
   * nothing, which is not the same question as "no filter".
   */
  listOpenForOrganizations(
    organizationIds: readonly string[],
  ): Promise<QuoteRequestRecord[]>;
  /**
   * The quote's lines, in display order (feature 159: groups in order, each
   * group's lines in order, then the ungrouped lines — insertion order for a
   * quote never grouped). Added in `carts`' cut: the
   * quote-to-cart conversion read `QuoteRequestItem` directly, so it kept
   * re-stocking a cart from quotes belonging to a module an operator had
   * switched off.
   */
  listItems(quoteRequestId: string): Promise<QuoteRequestLineRecord[]>;
  /**
   * The quote carrying this human-facing business id, or `null`.
   *
   * Added in `comarch_xl`'s cut: an ERP offer names the quote it answers by
   * the reference a person read off the document, never by the uuid, and the
   * connector had been reading `quote_requests` with a raw statement to
   * resolve it.
   */
  findByBusinessId(
    businessId: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<QuoteRequestRecord> | null>;
  /**
   * What the quote is worth, by the one rule of {@link quoteRequestAmountSchema},
   * or `null` when the quote is missing or out of the caller's scope — the
   * answer `findById` gives for it.
   *
   * Added for issue #456: `crm` and `projects` each kept a copy of the rule
   * over `listItems`, and the quote desk list a third, different one.
   */
  amountOf(quoteRequestId: string): Promise<QuoteRequestAmount | null>;
  /**
   * The quotes of `ids` in the caller's tenant scope, in no particular order —
   * what {@link findById} answers for each id, in one read. A missing,
   * out-of-scope or malformed id is simply absent.
   *
   * Added for issue #457: `projects` read the Quote Requests linked to a
   * Project one `findById` at a time.
   */
  findByIds(
    ids: readonly string[],
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<QuoteRequestRecord>[]>;
  /**
   * What each quote of `quoteRequestIds` is worth, keyed by quote id — what
   * {@link amountOf} answers for each id, in a fixed number of reads. A quote
   * `amountOf` answers `null` for (missing, out of scope, malformed id) has no
   * entry.
   *
   * Added for issue #457, beside {@link findByIds}.
   */
  amountsOf(quoteRequestIds: readonly string[]): Promise<Map<string, QuoteRequestAmount>>;
}

/**
 * Container name: `quoteRequestCommandPort`. Owner: `quote_requests`
 * (`specs/186-aggregate-ports/`, D-293, issue #1824).
 *
 * The QuoteRequest aggregate's write port: each method runs one audited
 * Command, the one the admin route for the same operation runs, with the
 * ambient actor — an administrator inside an admin request (or under
 * `withSystemScopeActingFor`), the `system` actor under `withSystemScope` in a
 * worker. **No permission is checked** — the caller is the gate; never resolve
 * it for a customer-facing route. Call it after your own commit: each call is a
 * transaction of its own.
 *
 * What the route does beside its write happens here too, exactly once: the
 * history entry, the revision, the buyer's and the team's notification records
 * and their delivery, and the domain event (`rfq.created_by_admin.v1`,
 * `rfq.modified.v1`, `rfq.approved.v1`, `rfq.canceled.v1`) dispatched on
 * commit.
 *
 * **A quote this port creates starts unshared**
 * (`specs/192-quote-request-draft-share/`), as the admin route's does: its
 * customer cannot see it and is told nothing — no notification is recorded or
 * delivered for its create, edits or cancellation. The events are still
 * emitted; a customer-facing subscriber checks
 * {@link QuoteRequestRecord.sharedWithCustomer}. The port has **no `share`**:
 * an operator shares the quote in the Admin UI, and only then is the customer
 * notified.
 *
 * **Who may call it** (spec 202 FR-095, FR-096; D2, D3, P3). The caller is
 * decided from the ambient actor as the **first** step of every method, before
 * its input is parsed:
 *
 * | Ambient actor | Acts as | Product visibility line check |
 * | --- | --- | --- |
 * | administrator | that administrator | the administrator's scope |
 * | administrator impersonating a customer | the real administrator | the real administrator's scope, never the customer's |
 * | administrator context with no id | — | throws (never the system) |
 * | API key, worker, other system context | the named system | none |
 * | customer, not an impersonation | — | `403 FORBIDDEN`, no `details`, nothing read or written |
 *
 * The customer refusal is the port's own authorisation, not a visibility rule:
 * it holds whatever the state of `product_visibility_rules`.
 *
 * **Inputs and refusals are the admin route's.** Each input is the body the
 * route validates, parsed here with the same schema — an invalid one throws
 * the validation error the route answers `400 VALIDATION_FAILED` with — and
 * each refusal is the route's `HttpError` with its `code`: `404 NOT_FOUND` for
 * an unknown, malformed or out-of-reach id, `409 RFQ_NOT_QUOTED` for a status
 * the operation does not apply to, `409 VERSION_CONFLICT`, and the create's and
 * update's own (`422 CUSTOM_FIELD_VALUE_INVALID`, `409 PRODUCT_ARCHIVED`,
 * `422 RFQ_SALES_CHANNEL_NOT_ALLOWED`, …).
 *
 * **Options** ({@link AggregateCommandOptions}): `expectedVersion` is honoured
 * by every method that changes the request — `update`, `approve` and `cancel`,
 * whose routes read `If-Match`, and `assign` and `setCustomFieldValues`;
 * `create` has no version to compare and `sendDocument` never touches the
 * offer, so both ignore it. `source` is recorded as the audit entry's
 * `callerSource`, beside the actor. `extensions` reaches the command hooks of the action; none of these
 * actions is declared hookable (the module's one hookable action is the
 * buyer's `quote_request.create`, issue #1906, which this port does not run),
 * so any key is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is
 * written.
 *
 * **Not offered, deliberately**: `resubmit`, `acceptRevision`,
 * `rejectRevision` and `convertToOrder`. They are the buyer's own decisions on
 * their quote, taken in the storefront, and no server-side caller acts for the
 * buyer in them (research R-9); a future case adds them additively. Customer
 * negotiation policy (`quote_request_policy.*`) and the PDF template choice are
 * configuration, not the aggregate.
 *
 * **Owner off:** fails closed — resolving the port throws `ModuleDisabledError`
 * and the call answers 503 `MODULE_DISABLED`, so nothing half-executes.
 * `quote_requests` is deactivatable: a consumer declares it in `dependencies`,
 * or as a `nonBindingDependencies` edge `refuses-without`, and resolves the
 * port per use with `lazyPort`.
 */
export interface QuoteRequestCommandPort {
  /**
   * `quote_request.create_on_behalf` — a request prepared for a customer of an
   * Organization, status `Created from admin`, awaiting the customer's answer.
   * Raised on `input.salesChannelId`, else on the channel of the ambient
   * request; with neither (a worker) it is refused
   * `422 RFQ_SALES_CHANNEL_NOT_ALLOWED` (`no_channel`), so a server-side caller
   * names the channel. Emits `rfq.created_by_admin.v1`, whose `adminUserId` is
   * `null` when no administrator was present.
   *
   * Spec 202 — its lines are checked against the caller's product visibility
   * category as the table above says: an administrator's (an impersonating
   * one's real) scope, none for the system; a customer context is refused
   * before anything else.
   *
   * The quote starts **unshared** (`sharedWithCustomer: false`, `expiresAt`
   * `null`): `expiresInDays`, else the `quote_requests.default_validity_days`
   * setting, is kept as days and becomes a date only when an operator shares
   * it in the Admin UI. A line may have no agreed price yet. Nothing is
   * recorded for the customer and no notification goes out.
   *
   * **Parties** (`specs/199-quote-request-parties/` FR-016): branch and contact
   * follow the admin route's rules. `payerOrganizationId` is optional and, when
   * named, must be one of the branch's current payer candidates
   * (`422 RFQ_PAYER_NOT_CANDIDATE`); absent, the preset applies. **Unlike the
   * route**, a branch with several payer links and no payer named is not
   * refused: the draft is created with an empty payer, and sharing it is
   * refused `422 RFQ_PAYER_REQUIRED` until an operator picks one.
   */
  create(input: AdminCreateQuoteRequest, options?: AggregateCommandOptions): Promise<QuoteRequestRecord>;
  /**
   * `quote_request.modify` — the operator's revision of a `Pending` or
   * `Created from admin` request: lines, prices, groups, note, validity and
   * custom-field values, as one new revision. On a shared quote the customer
   * is asked to accept it and is notified; on an unshared one the revision is
   * the operators' alone — the customer is told nothing, and `expiresInDays`
   * is kept as days until the share (no date is written). On a shared quote
   * `0` or `null` clears the deadline. (`quote_request.patch_draft` is the
   * buyer's draft edit; the admin route never runs it, so neither does this.)
   */
  update(id: string, patch: AdminPatchQuoteRequest, options?: AggregateCommandOptions): Promise<QuoteRequestRecord>;
  /**
   * `quote_request.custom_fields.update` — the request's custom-field values
   * alone, in any status, as the caller's `merge` over the current bag (the
   * owner does not validate: call `CustomFieldValuePort.validateAndMerge` inside
   * it). Records no revision and notifies nobody; the entry names the keys that
   * changed, never their values. A merge that changes nothing writes nothing.
   */
  setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options?: AggregateCommandOptions,
  ): Promise<QuoteRequestRecord>;
  /**
   * `quote_request.assign` — the request's handling administrator; `null`
   * clears it. Notifies nobody. A named administrator must be active, hold
   * `rfqs:handle` and reach the request's Organization, else
   * `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` before anything is written (issue #1906,
   * the rule `POST /api/v1/admin/quote-requests/:id/assign` applies too).
   */
  assign(
    id: string,
    input: { adminUserId: string | null },
    options?: AggregateCommandOptions,
  ): Promise<QuoteRequestRecord>;
  /**
   * `quote_request.assign` as a change of the responsible person
   * (`specs/228-bulk-owner-reassignment/`, research R-10): the same action, entry and
   * `rfq.assigned.v1` as {@link QuoteRequestCommandPort.assign}, answered per record instead of
   * refused. Decided on the row under its lock:
   *
   * - `unchanged` when `toAdminUserId` already holds it: no version, no entry, no event;
   * - `skipped` `no_longer_held` when anybody but `expectedAdminUserId` holds it (`orUnassigned`
   *   also accepts nobody), when it changed since it was read, or, with `requireOpen`, when it is
   *   no longer open;
   * - `skipped` `recipient_no_customer_access` when `toAdminUserId` fails the assignee rule for
   *   its Organization. Whether that person may take quotes at all is the caller's to ask first;
   * - `moved` otherwise: the entry's after-state carries `operationId`, and `journal` is called
   *   once, on the write's own transaction, before it commits.
   *
   * **Whose sight.** The ambient actor's, as for every method here: an administrator, or work done
   * on one's behalf (`withSystemScopeActingFor`), reaches only quotes of Organizations they reach and
   * sees them through `quote_requests.visibility`; a quote they may not see answers `404 NOT_FOUND`,
   * as an unknown id does. In the system scope (a worker, a subscriber, `withSystemScope`, an API
   * key) the reach is platform-wide and the visibility setting narrows nothing; an administrator's
   * context with no id throws rather than falling back to it. **The caller must have checked the
   * actor's permission (`rfqs:handle`) itself**: the port answers for the record, never for who may
   * ask. Ids are read lower-case. Notifies nobody.
   *
   * `EM` is the caller's MikroORM `EntityManager`, which `journal` is handed: a type parameter,
   * because this package holds no `@mikro-orm` import (`contracts/ports-and-events.md`).
   */
  reassign<EM = unknown>(
    id: string,
    input: {
      toAdminUserId: string;
      operationId: string;
      expectedAdminUserId: string | null;
      orUnassigned?: boolean;
      requireOpen?: boolean;
      journal?: HandoverJournal<EM>;
    },
    options?: AggregateCommandOptions,
  ): Promise<HandoverMoveResult>;
  /**
   * `quote_request.approve` — a `Pending` request whose every line is priced
   * (`409 QUOTE_INCOMPLETE` otherwise). The optional note becomes a history
   * entry; the buyer is notified.
   */
  approve(id: string, input: AdminApproveQuoteRequest, options?: AggregateCommandOptions): Promise<QuoteRequestRecord>;
  /**
   * `quote_request.cancel` — a `Pending` or `Created from admin` request. The
   * reason is kept on the request and its history entry, never in the audit
   * entry. The buyer is notified when the quote is shared; cancelling an
   * unshared quote tells the customer nothing (`rfq.canceled.v1` is still
   * emitted).
   */
  cancel(id: string, input: { reason: string | null }, options?: AggregateCommandOptions): Promise<QuoteRequestRecord>;
  /**
   * `quote_request.send_document` — renders the quote PDF and e-mails it to
   * each recipient, as `POST …/:id/pdf/send` does, and answers what was sent.
   * Refusals are that route's (`409 QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE`,
   * `422 QUOTE_REQUEST_PDF_TOO_LARGE`, `502 QUOTE_REQUEST_PDF_SEND_FAILED`), and
   * with `document_templates` off it answers 503 `MODULE_DISABLED`. The
   * per-administrator rate limit belongs to the route and does not apply here.
   * An `input.templateId` that differs from the remembered template first runs
   * `quote_request.set_document_template`, which receives the same `source`
   * and `extensions` (issue #1922): both entries record `source`, and an
   * unclaimed key is refused by that first Command, before the template is
   * written. Should either action become hookable, a call that changes the
   * template needs each key claimed on both.
   */
  sendDocument(
    id: string,
    input: QuoteRequestPdfSendRequest,
    options?: AggregateCommandOptions,
  ): Promise<QuoteRequestPdfSendResult>;
}

/** Who is asking, on a customer-facing quote path. */
export interface RfqCustomerContext {
  customerAccountId: string;
  organizationId: string;
}

/**
 * Container name: `rfqService`. Owner: `quote_requests`.
 *
 * The customer-facing quote surface five modules reach: `carts` converting a
 * cart, `orders` cloning an order to a quote, `shopping_lists` and
 * `quick_order` quoting a built list, `customers` listing a buyer's quotes.
 *
 * Both methods already answer with contract DTOs, so this port needed no
 * adapter — only a published name for the shape the five were importing the
 * class to get.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `quote_requests` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
/**
 * Feature 146 — the optional third argument of
 * `RfqCustomerPort.createForCustomer`.
 */
export interface CreateForCustomerOptions {
  /**
   * Server-side reference prices, index-aligned with `input.items`. Set only by
   * an in-process caller that holds a snapshot the buyer could not have forged —
   * `carts`' conversion, whose cart line price is the reference. Unreachable
   * from HTTP: the route parses its body with `createQuoteRequestSchema`, which
   * has no such field and strips it. `null` at an index = resolve that line.
   *
   * Validated before any write; each violation is a programming error and
   * throws:
   * - the array length equals `input.items.length`;
   * - each non-`null` entry's `amount` is a finite decimal string ≥ 0 with at
   *   most two decimals, and its `currency` matches `/^[A-Z]{3}$/`.
   */
  lineReferencePrices?: ReadonlyArray<{ amount: string; currency: string } | null>;
  /**
   * Feature 155 (FR-012, FR-030) — `'enforce'` (default): a buyer is writing, minimums refuse.
   * `'warn'`: a sales representative is writing through the buyer's path (admin clone-to-quote,
   * admin quick-order build); nothing is refused for minimums and the admin read flags the lines.
   * In-process only: no HTTP body can carry it (`createQuoteRequestSchema` has no such key and
   * strips it). Packaging validation (FR-026) applies either way.
   */
  minimums?: 'enforce' | 'warn';
  /**
   * Feature 155 (D3/D4) — the language a refusal names a product in: the language the
   * caller's response is answered in (`request.responseLanguage()`). Absent, the record's
   * own fallback chain. A message language only: it never decides which (channel,
   * language) a line is asked about — that is `languageTag`'s.
   */
  language?: string;
  /**
   * Feature 163 — the buyer request's language tag, which the scope language L of every
   * line is resolved from against the channel's own languages (`scopeLanguageOf`), as the
   * basket's is. The customer routes pass the channel language the whole `Accept-Language`
   * asks for (`requestScopeLanguage`, issue #1011), which resolves to itself. Absent: the
   * channel's default language. Distinct from `language`, which falls back to a
   * bundle language the channel may switch a product off in. In-process only.
   */
  languageTag?: string;
  /**
   * Feature 163 — the sales channel the buyer's route resolved, named explicitly so
   * a buyer's lines are always asked about at a channel (`catalogProductAvailabilityPort`)
   * and never by audience alone. Absent only for a caller outside a request (a worker, a
   * fixture), which reads the request scope and, finding none, falls back to the audience
   * rule. In-process only, like `minimums`.
   */
  salesChannelId?: string;
  /**
   * `specs/202-product-visibility-rules/` FR-091 — the operator's clone of an order to a quote
   * request (`orders`' `OrderCloneToQuoteService`): a line whose product is absent from the
   * channel only because the channel's website rule leaves it out is accepted, judged as if it were
   * on the channel (`ProductAvailabilityScope.admitRuleExcluded`). Reaches the create's
   * availability read only. **Explicit, never derived** from `minimums: 'warn'` or from who is
   * acting: the admin quick-order build creates with `minimums: 'warn'` and does not set it.
   * In-process only: no HTTP body can carry it.
   */
  admitRuleExcluded?: true;
  /**
   * Issue #3558 — the operator's copy of an order: its lines are taken with the variants they have,
   * also none or one that was deleted since, as an operator's own quote takes a line without one.
   * The quote cannot be shared or approved until each is set. In-process only.
   */
  variantsLater?: true;
}

export interface RfqCustomerPort {
  /**
   * `options` is optional and trailing, so every existing caller and every
   * two-argument implementation stays valid.
   */
  createForCustomer(
    ctx: RfqCustomerContext,
    input: CreateQuoteRequest,
    options?: CreateForCustomerOptions,
  ): Promise<QuoteRequest>;
  listForCustomer(ctx: RfqCustomerContext): Promise<QuoteRequestSummary[]>;
}

// ---------------------------------------------------------------------------
// Events offered to outbound webhooks
// ---------------------------------------------------------------------------
//
// The webhook delivery bridge serialises an event whole, so for these two
// **the event payload is the webhook payload** — a public, versioned contract.
// Each has a strict schema and `quote_requests` pushes exactly these names into
// `webhookEventRegistry`. Adding a field is a reviewed change here; removing or
// renaming one is a new `.v2` event offered beside the old.
//
// Both carry identifiers only — no line, price, note or person. A Quote Request
// belongs to one Organization, and `organizationId` is what the bridge filters
// on: a subscription bound to an Organization receives only that Organization's
// events, and an event without it would reach no bound subscription at all.

const quoteRequestWebhookEventEnvelopeShape = {
  eventId: z.string().min(1),
  occurredAt: isoDateTimeSchema,
};

/** The fixed names of the Quote Request events offered to outbound webhooks. */
export const QUOTE_REQUEST_WEBHOOK_EVENTS = {
  CREATED: 'rfq.created.v1',
  EXPIRED: 'rfq.expired.v1',
} as const;

/**
 * Payload of `rfq.created.v1` — a customer submitted a Quote Request. One an
 * administrator creates is announced as `rfq.created_by_admin.v1`, which is not
 * offered to webhooks.
 */
export const RfqCreatedEventV1Schema = z
  .object({
    ...quoteRequestWebhookEventEnvelopeShape,
    rfqId: uuidSchema,
    /** Always present — what lets a subscription bound to one Organization receive only its own events. */
    organizationId: uuidSchema,
  })
  .strict();
export type RfqCreatedEventV1 = z.infer<typeof RfqCreatedEventV1Schema>;

/** Payload of `rfq.expired.v1` — the expiry sweep moved a Quote Request to `Expired`. */
export const RfqExpiredEventV1Schema = z
  .object({
    ...quoteRequestWebhookEventEnvelopeShape,
    rfqId: uuidSchema,
    /** Always present — what lets a subscription bound to one Organization receive only its own events. */
    organizationId: uuidSchema,
  })
  .strict();
export type RfqExpiredEventV1 = z.infer<typeof RfqExpiredEventV1Schema>;

/** The event types `quote_requests` offers to outbound webhooks, in the order they are offered. */
export const QUOTE_REQUEST_WEBHOOK_EVENT_TYPES = [
  QUOTE_REQUEST_WEBHOOK_EVENTS.CREATED,
  QUOTE_REQUEST_WEBHOOK_EVENTS.EXPIRED,
] as const;

/** The strict schema of each offered event's payload, by event type. */
export const QUOTE_REQUEST_WEBHOOK_EVENT_SCHEMAS = {
  [QUOTE_REQUEST_WEBHOOK_EVENTS.CREATED]: RfqCreatedEventV1Schema,
  [QUOTE_REQUEST_WEBHOOK_EVENTS.EXPIRED]: RfqExpiredEventV1Schema,
} as const;

// ---------------------------------------------------------------------------
// In-process quote events for quote-led CRM (`specs/209-quote-led-crm/`
// contracts/events-and-ports.md §1, §1a)
// ---------------------------------------------------------------------------
//
// Each is emitted through its Command's `event:` property, so the bus
// dispatches it after the commit and drops it on rollback. None is offered to
// outbound webhooks (FR-052): ids and dates only, and a consumer re-reads the
// record through `quoteRequestReadPort`. Adding a field later is a reviewed
// change; removing one is a `.v2` event.

const quoteRequestDomainEventEnvelopeShape = {
  eventId: z.string().min(1),
  occurredAt: isoDateTimeSchema,
};

/** An operator shared an unshared quote (*Share*, *Create and share*). */
export const RFQ_SHARED_EVENT = 'rfq.shared.v1' as const;

/** Payload of `rfq.shared.v1`. */
export const RfqSharedEventV1Schema = z
  .object({
    ...quoteRequestDomainEventEnvelopeShape,
    rfqId: uuidSchema,
    organizationId: uuidSchema,
    /** The sharing administrator; `null` only if a future system path shares. */
    sharedByAdminUserId: uuidSchema.nullable(),
    sharedAt: isoDateTimeSchema,
    expiresAt: isoDateTimeSchema.nullable(),
    currentRevisionNumber: z.number().int().min(1),
  })
  .strict();
export type RfqSharedEvent = z.infer<typeof RfqSharedEventV1Schema>;

/**
 * `specs/219-quote-base-document/` (FR-059) — a base quote was closed as *Superseded* by the share of a
 * quote derived from it (`quote_request.supersede`, a child of `quote_request.share`). Emitted once,
 * after the share's transaction commits, whether or not anyone listens. Not offered to webhooks. A
 * customer-facing subscriber must check `sharedWithCustomer` of both quotes.
 */
export const RFQ_SUPERSEDED_EVENT = 'rfq.superseded.v1' as const;

/** Payload of `rfq.superseded.v1`. */
export const RfqSupersededEventV1Schema = z
  .object({
    ...quoteRequestDomainEventEnvelopeShape,
    /** The base quote, now *Superseded*. */
    rfqId: uuidSchema,
    /** The derived quote whose share closed it. */
    supersededByRfqId: uuidSchema,
    organizationId: uuidSchema,
  })
  .strict();
export type RfqSupersededEvent = z.infer<typeof RfqSupersededEventV1Schema>;

/** The contact, the branch or the payer of a quote changed (`change_parties`, `fill_parties`). */
export const RFQ_PARTIES_CHANGED_EVENT = 'rfq.parties_changed.v1' as const;

/** Payload of `rfq.parties_changed.v1`. */
export const RfqPartiesChangedEventV1Schema = z
  .object({
    ...quoteRequestDomainEventEnvelopeShape,
    rfqId: uuidSchema,
    /** After the change. */
    organizationId: uuidSchema,
    /** Equal to `organizationId` when the branch did not change. */
    previousOrganizationId: uuidSchema,
    changed: z.array(z.enum(['contact', 'branch', 'payer'])).min(1),
  })
  .strict();
export type RfqPartiesChangedEvent = z.infer<typeof RfqPartiesChangedEventV1Schema>;

/** A quote's assigned operator changed (`quote_request.assign`, also as a child of a buyer create). */
export const RFQ_ASSIGNED_EVENT = 'rfq.assigned.v1' as const;

/** Payload of `rfq.assigned.v1`. */
export const RfqAssignedEventV1Schema = z
  .object({
    ...quoteRequestDomainEventEnvelopeShape,
    rfqId: uuidSchema,
    organizationId: uuidSchema,
    assignedAdminUserId: uuidSchema.nullable(),
    previousAdminUserId: uuidSchema.nullable(),
  })
  .strict();
export type RfqAssignedEvent = z.infer<typeof RfqAssignedEventV1Schema>;

/**
 * A customer submitted a quote again (*Submit again*): a new request. `rfq.created.v1` is
 * still not emitted for it.
 */
export const RFQ_RESUBMITTED_EVENT = 'rfq.resubmitted.v1' as const;

/** Payload of `rfq.resubmitted.v1`. */
export const RfqResubmittedEventV1Schema = z
  .object({
    ...quoteRequestDomainEventEnvelopeShape,
    /** The new request. */
    rfqId: uuidSchema,
    /** The one submitted again from. */
    sourceRfqId: uuidSchema,
    organizationId: uuidSchema,
  })
  .strict();
export type RfqResubmittedEvent = z.infer<typeof RfqResubmittedEventV1Schema>;

// ---------------------------------------------------------------------------
// Feature 153 — the quote PDF (`specs/153-quote-request-pdf-template/`)
// ---------------------------------------------------------------------------

/** The document type `quote_requests` registers with the document-template facility. */
export const QUOTE_REQUEST_DOCUMENT_TYPE = 'quote_requests.quote_request';

/** Owner answer Q4 — what one *Send PDF to customer* may carry. */
export const QUOTE_REQUEST_PDF_LIMITS = {
  maxRecipients: 5,
  maxMessageLength: 2000,
  /** 10 MiB — larger PDFs are refused rather than handed to a mail server. */
  maxAttachmentBytes: 10 * 1024 * 1024,
} as const;

const documentLanguageCode = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/);

const documentAddressSchema = z.object({
  line1: z.string(),
  line2: z.string().nullable(),
  postalCode: z.string(),
  city: z.string(),
  country: z.string(),
});

/**
 * The data one quote PDF prints, built for the requesting administrator
 * (`data-model.md` §4.1). JSON-serialisable: the editor's sample is the same
 * shape.
 */
export const quoteRequestDocumentDataSchema = z.object({
  generatedAt: isoDateTimeSchema,
  quote: z.object({
    id: z.string(),
    businessId: z.string(),
    status: z.string(),
    revisionNumber: z.number().int().nonnegative(),
    /**
     * The date the quote prints as its own (issue #3423): when its current revision was made, else
     * when it was submitted, else when it was created. Never the moment of the download.
     */
    issuedAt: isoDateTimeSchema,
    createdAt: isoDateTimeSchema,
    submittedAt: isoDateTimeSchema.nullable(),
    approvedAt: isoDateTimeSchema.nullable(),
    expiresAt: isoDateTimeSchema.nullable(),
    headerNote: z.string().nullable(),
    /** A fraction: `0.23`. */
    taxRate: z.number(),
    /** Issue #3166 — absent reads as `single`. */
    taxRateStatus: quoteTaxRateStatusSchema.optional(),
    currency: z.string(),
  }),
  channel: z.object({ id: z.string(), name: z.string() }).nullable(),
  buyer: z.object({
    organizationName: z.string(),
    legalName: z.string().nullable(),
    taxId: z.string().nullable(),
    address: documentAddressSchema.nullable(),
    customerName: z.string().nullable(),
    customerEmail: z.string().nullable(),
  }),
  /**
   * `specs/199-quote-request-parties/` T035 (FR-002, FR-006) — the payer, read live: its name, tax
   * ID and FR-006 address (`null` = none). `sameAsBuyer` when it is the branch, so it prints once.
   * `null` when there is no payer to print: none stored, or a shared request before its first
   * response (I-5). An operator draft's preview prints it.
   */
  payer: z
    .object({
      organizationName: z.string(),
      taxId: z.string().nullable(),
      address: documentAddressSchema.nullable(),
      sameAsBuyer: z.boolean(),
    })
    .nullable()
    .default(null),
  salesRep: z.object({ name: z.string(), email: z.string() }).nullable(),
  /** The quote's custom fields whose definition customers may see, with a value. */
  details: z.array(z.object({ label: z.string(), value: z.string() })),
  /** Feature 159 — the groups holding at least one line, in display order. */
  groups: z.array(lineGroupSchema).default([]),
  /**
   * Spec 208 (FR-023) — the separators of the sections holding a line, in
   * display order; `lineIndex` counts the lines of their section.
   */
  separators: z.array(quoteRequestSeparatorSchema).default([]),
  /** In display order. */
  lines: z.array(
    z.object({
      id: z.string(),
      productId: z.string(),
      productName: z.string(),
      variantLabel: z.string().nullable(),
      sku: z.string().nullable(),
      quantity: z.number(),
      packagingUnitName: z.string().nullable(),
      packagingUnitBaseQuantity: z.number().nullable(),
      agreedUnitPrice: z.number().nullable(),
      proposedUnitPrice: z.number().nullable(),
      referenceUnitPrice: z.number().nullable(),
      referenceCurrency: z.string().nullable(),
      lineCurrency: z.string(),
      /** Issue #3166 — the line's own rate, a fraction; absent = the quote's. */
      taxRate: z.number().optional(),
      lineNote: z.string().nullable(),
      /** Spec 208 (FR-002) — the representative's description; `null` = none. */
      lineDescription: z.string().nullable().default(null),
      /** Attribute code → display text in the export language. */
      attributes: z.record(z.string(), z.string()),
      /** Feature 159 — the line's group (`groups[].id`), `null` = ungrouped. */
      groupId: z.string().nullable().default(null),
      /** Feature 159 — order within the line's section. */
      position: z.number().int().nonnegative().default(0),
      /**
       * Issue #1904 — the product's storefront page in the document's language,
       * on the quote's channel's storefront; `null` for a product deleted since
       * the quote was made, or where no storefront address is configured.
       */
      productUrl: z.string().nullable().default(null),
    }),
  ),
});
export type QuoteRequestDocumentData = z.infer<typeof quoteRequestDocumentDataSchema>;
export type QuoteRequestDocumentLine = QuoteRequestDocumentData['lines'][number];

/** `GET /api/v1/admin/quote-requests/:id/document-templates` — the export and send dialogs' choices. */
export const quoteRequestDocumentChoicesSchema = z.object({
  templates: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      salesChannelId: uuidSchema.nullable(),
      languages: z.array(z.string()),
      isDefault: z.boolean(),
    }),
  ),
  rememberedTemplateId: uuidSchema.nullable(),
  /** The remembered id is not among `templates` (deleted or out of reach). */
  rememberedTemplateMissing: z.boolean(),
  /** What an export without a choice uses; `null` = the built-in layout. */
  effectiveDefaultId: uuidSchema.nullable(),
  builtInLanguages: z.array(z.string()),
  /** The default language of the quote's channel (the system default channel when none). */
  suggestedLanguage: z.string(),
  /** Owner answer Q4 — the requesting customer's e-mail, the send dialog's preselected recipient. */
  requesterEmail: z.string().nullable(),
});
export type QuoteRequestDocumentChoices = z.infer<typeof quoteRequestDocumentChoicesSchema>;

/** `PUT /api/v1/admin/quote-requests/:id/document-template`. */
export const setQuoteRequestDocumentTemplateSchema = z.object({
  documentTemplateId: uuidSchema.nullable(),
});
export type SetQuoteRequestDocumentTemplate = z.infer<typeof setQuoteRequestDocumentTemplateSchema>;

/** `GET /api/v1/admin/quote-requests/:id/pdf` query. */
export const quoteRequestPdfQuerySchema = z.object({
  templateId: uuidSchema.optional(),
  language: documentLanguageCode.optional(),
});
export type QuoteRequestPdfQuery = z.infer<typeof quoteRequestPdfQuerySchema>;

/**
 * `POST /api/v1/admin/quote-requests/:id/pdf/send` (owner answer Q4). The
 * recipients are trimmed and de-duplicated case-insensitively — the first
 * spelling kept — before the 1–5 bound is applied.
 */
export const quoteRequestPdfSendRequestSchema = z.object({
  templateId: uuidSchema.optional(),
  language: documentLanguageCode.optional(),
  recipients: z
    .array(z.string().trim().max(254).email())
    .transform((addresses) => {
      const seen = new Set<string>();
      return addresses.filter((address) => {
        const key = address.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    })
    .pipe(z.array(z.string()).min(1).max(QUOTE_REQUEST_PDF_LIMITS.maxRecipients)),
  message: z.string().max(QUOTE_REQUEST_PDF_LIMITS.maxMessageLength).optional(),
});
export type QuoteRequestPdfSendRequest = z.infer<typeof quoteRequestPdfSendRequestSchema>;

export const quoteRequestPdfSendResultSchema = z.object({
  /** Addresses the e-mail was handed to. */
  sent: z.array(z.string()),
  /** Addresses whose delivery failed at the transport. */
  failed: z.array(z.string()),
  templateId: uuidSchema.nullable(),
  templateSource: z.enum(['explicit', 'default', 'built_in', 'canvas']),
  requestedTemplateMissing: z.boolean(),
});
export type QuoteRequestPdfSendResult = z.infer<typeof quoteRequestPdfSendResultSchema>;

// ---------------------------------------------------------------------------
// Spec 208 — the line catalogue (contracts/quote-line-api.md §3, research R-7)
// ---------------------------------------------------------------------------

/** The most lines `POST /api/v1/admin/quote-requests/line-catalog` answers in one batch. */
export const QUOTE_LINE_CATALOG_LINES_MAX = 200;

/**
 * `POST /api/v1/admin/quote-requests/line-catalog` (`rfqs:handle` and `catalog:read`) — the
 * identification data of lines not saved yet. Ids are lower-cased at parse, so the reply's keys
 * are always lower case. `salesChannelId` decides the thumbnail's channel when given; else the
 * platform default channel's.
 */
export const quoteLineCatalogRequestSchema = z
  .object({
    salesChannelId: uuidSchema.optional(),
    lines: z
      .array(z.object({ productId: canonicalUuidSchema, variantId: canonicalUuidSchema.nullable() }).strict())
      .min(1)
      .max(QUOTE_LINE_CATALOG_LINES_MAX),
  })
  .strict();
export type QuoteLineCatalogRequest = z.infer<typeof quoteLineCatalogRequestSchema>;

/** One line's identification data. `exists: false` is the neutral entry ({@link QUOTE_LINE_CATALOG_NEUTRAL_ENTRY}). */
export const quoteLineCatalogEntrySchema = z.object({
  /** `false`: the neutral entry — no link, a placeholder image, empty cells. */
  exists: z.boolean(),
  /** The variant's sku, else the product's. */
  sku: z.string().nullable(),
  /** The product's primary image (thumbnail → base_image → first → legacy); `null` = placeholder. */
  thumbnailUrl: z.string().nullable(),
  /** Per configured column key, the value as formatted text in the admin's language. */
  values: z.record(z.string(), z.string().nullable()),
  /** The option value of the kind attribute; `null` = unclassified. */
  kindValue: z.string().nullable(),
});
export type QuoteLineCatalogEntry = z.infer<typeof quoteLineCatalogEntrySchema>;

/**
 * The one answer for a line that is unknown, deleted, archived, or that the requesting
 * administrator may not see (spec 208 Q-13, S2). Byte-identical in every case, from the GET and
 * the POST alike, so visibility cannot be probed through it.
 */
export const QUOTE_LINE_CATALOG_NEUTRAL_ENTRY: Readonly<QuoteLineCatalogEntry> = Object.freeze({
  exists: false,
  sku: null,
  thumbnailUrl: null,
  values: Object.freeze({}) as Record<string, string | null>,
  kindValue: null,
});

/** The reply of both line-catalogue routes. */
export const quoteLineCatalogSchema = z.object({
  /** The configured extra columns that resolve, in setting order. */
  columns: z.array(z.object({ key: z.string(), label: z.string() })),
  /** `null` = no per-kind summary: none chosen, the attribute is missing, or it is no longer single-select. */
  kind: z
    .object({
      key: z.string(),
      label: z.string(),
      options: z.array(z.object({ value: z.string(), label: z.string() })),
    })
    .nullable(),
  /** Keyed {@link quoteLineCatalogKey}: `${productId}:${variantId ?? '-'}`. */
  entries: z.record(z.string(), quoteLineCatalogEntrySchema),
});
export type QuoteLineCatalog = z.infer<typeof quoteLineCatalogSchema>;

/** The key of a line in {@link QuoteLineCatalog}`.entries`: `${productId}:${variantId ?? '-'}`. */
export function quoteLineCatalogKey(productId: string, variantId: string | null | undefined): string {
  return `${productId}:${variantId ?? '-'}`;
}

// ---------------------------------------------------------------------------
// Spec 208 — accessory suggestions (contracts/quote-line-api.md §4, research R-10)
// ---------------------------------------------------------------------------

/** The most product ids `POST /api/v1/admin/quote-requests/accessory-suggestions` takes in one request. */
export const QUOTE_ACCESSORY_SUGGESTIONS_PRODUCTS_MAX = 200;

/**
 * `POST /api/v1/admin/quote-requests/accessory-suggestions` (`rfqs:handle` and `catalog:read`) — the
 * products whose accessories to suggest, typically the batch just added to a quote. Ids are lower-cased
 * at parse. Nothing is written.
 */
export const quoteAccessorySuggestionsRequestSchema = z
  .object({
    productIds: z.array(canonicalUuidSchema).min(1).max(QUOTE_ACCESSORY_SUGGESTIONS_PRODUCTS_MAX),
  })
  .strict();
export type QuoteAccessorySuggestionsRequest = z.infer<typeof quoteAccessorySuggestionsRequestSchema>;

/**
 * The reply: each accessory once, ordered by its first suggesting product's index in `productIds`, then
 * by link position. Accessories that are inactive, archived, deleted or hidden from the administrator are
 * left out, and a hidden source product suggests nothing. One level only: an accessory's own accessories
 * are not listed. An empty list is the "no suggestion" case.
 */
export const quoteAccessorySuggestionsSchema = z.object({
  suggestions: z.array(
    z.object({
      /** The accessory, with its Global name. */
      product: z.object({ id: uuidSchema, sku: z.string(), name: z.string(), slug: z.string() }),
      /** The requested products that link to it, in request order. */
      suggestedBy: z.array(uuidSchema).min(1),
    }),
  ),
});
export type QuoteAccessorySuggestions = z.infer<typeof quoteAccessorySuggestionsSchema>;
