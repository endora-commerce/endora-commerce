import { z } from 'zod';
import { calendarDateSchema, isoDateTimeSchema } from './common.js';
import { collectionEnvelope, dataEnvelope } from './envelopes.js';
import { customFieldFilterSchema, customFieldValuesSchema } from './custom-fields.js';
import type { AggregateCommandOptions, CustomFieldMerge } from './aggregate-ports.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';
import type { TranslationLanguage } from './platform-language.js';
import type { QuoteRequestStatus } from './quote-requests.js';
import { twoDecimalAmountString } from './money-input.js';
import { EntityExtensionsInputSchema, ExtensionAttributesSchema } from './schema-extensions.js';
import {
  RecordReferenceSchema as OpportunityReferenceSchema,
  recordReferenceTypeSchema,
  type RecordReferenceType,
} from './record-references.js';

/**
 * CRM — Sales Opportunities (`specs/143-crm-sales-opportunities/`).
 *
 * Every request, response, event and port shape of the `crm` module, written
 * before the first route (Constitution II). The normative prose is
 * `specs/143-crm-sales-opportunities/contracts/admin-api.md` and
 * `contracts/events-and-ports.md`; this file is what the backend validates
 * with and what the admin types its calls from.
 *
 * Base path of the HTTP API: `/api/v1/admin/crm`. There is no storefront or
 * customer route.
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/**
 * A status code — stable, snake_case, immutable after create. The grammar is
 * what lets a templated event name be built without escaping.
 */
export const opportunityStatusCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'Status code must be snake_case and start with a letter');

/**
 * What a status means for the Opportunity: still worked, or closed as won / lost.
 *
 * @deprecated since 0.116.0; use {@link OpportunityStageKind} instead.
 */
export const opportunityStatusKindSchema = z.enum(['open', 'won', 'lost']);
/** @deprecated since 0.116.0; use {@link OpportunityStageKind} instead. */
export type OpportunityStatusKind = z.infer<typeof opportunityStatusKindSchema>;

/** @deprecated since 0.116.0; use {@link OpportunityStageKind} instead. */
export const opportunityClosedKindSchema = z.enum(['won', 'lost']);
/** @deprecated since 0.116.0; use {@link OpportunityStageKind} instead. */
export type OpportunityClosedKind = z.infer<typeof opportunityClosedKindSchema>;

/** The values of {@link OpportunityStageKind}. */
export const opportunityStageKindSchema = z.enum(['open', 'won', 'lost', 'closed']);
/**
 * What a stage means for the Opportunity: still worked, or closed — won, lost, or closed
 * neither won nor lost (`specs/209-quote-led-crm/` FR-053). The successor of
 * {@link OpportunityStatusKind}, whose three members a pre-209 consumer reads through
 * {@link legacyStatusKind}.
 *
 * @extensible unknown values: treat it as closed, neither won nor lost.
 */
export type OpportunityStageKind = z.infer<typeof opportunityStageKindSchema>;

/** The values of {@link OpportunityStageTransitionCause}. */
export const opportunityStageTransitionCauseSchema = z.enum(['manual', 'order_status', 'system', 'quote_trigger']);
/**
 * What moved an Opportunity from one stage to another. The successor of
 * {@link OpportunityTransitionCause}; `quote_trigger` is a quote's progress in quote-led
 * mode (`specs/209-quote-led-crm/` FR-042).
 *
 * @extensible unknown values: treat it as system.
 */
export type OpportunityStageTransitionCause = z.infer<typeof opportunityStageTransitionCauseSchema>;

/** The three-member reading a pre-209 consumer understands: `closed` reads as `lost`. */
export function legacyStatusKind(kind: OpportunityStageKind): OpportunityStatusKind {
  return kind === 'closed' ? 'lost' : kind;
}

/** The three-member reading a pre-209 consumer understands: `quote_trigger` reads as `system`. */
export function legacyTransitionCause(cause: OpportunityStageTransitionCause): OpportunityTransitionCause {
  return cause === 'quote_trigger' ? 'system' : cause;
}

export const opportunityValueModeSchema = z.enum(['manual', 'computed']);
export type OpportunityValueMode = z.infer<typeof opportunityValueModeSchema>;

export const opportunitySourceSchema = z.enum(['manual', 'order', 'quote_request']);
export type OpportunitySource = z.infer<typeof opportunitySourceSchema>;

export const opportunityDocumentKindSchema = z.enum(['order', 'quote_request']);
export type OpportunityDocumentKind = z.infer<typeof opportunityDocumentKindSchema>;

export const opportunityLinkSourceSchema = z.enum([
  'manual',
  'auto',
  'created_from_opportunity',
  'quote_conversion',
]);
export type OpportunityLinkSource = z.infer<typeof opportunityLinkSourceSchema>;

export const orderStatusMappingDirectionSchema = z.enum([
  'opportunity_to_order',
  'order_to_opportunity',
]);
export type OrderStatusMappingDirection = z.infer<typeof orderStatusMappingDirectionSchema>;

/**
 * What became of one attempt to carry a status across the Opportunity ↔ Order
 * link. The first six are `OrderTransitionOutcome`'s answers, recorded
 * verbatim; `failed` is a call that did not return one, `skipped` is the
 * reverse direction declining to move the Opportunity, and `pending` is a row
 * written before the call that has not been resolved yet.
 */
export const propagationOutcomeKindSchema = z.enum([
  'pending',
  'applied',
  'already_there',
  'not_found',
  'unknown_status',
  'not_permitted',
  'vetoed',
  'skipped',
  'failed',
]);
export type PropagationOutcomeKind = z.infer<typeof propagationOutcomeKindSchema>;

export const opportunityCommentKindSchema = z.enum(['note', 'message']);
export type OpportunityCommentKind = z.infer<typeof opportunityCommentKindSchema>;

/**
 * What a free text can refer to — the shared reference types of
 * `record-references.ts` (`specs/163-projects-and-tasks/` research R-14): a
 * Product, an Order, a person (`admin_user`), and since that feature a Quote
 * Request and a Task. An alias, not a copy: CRM and Projects read one grammar.
 */
export const opportunityReferenceTypeSchema = recordReferenceTypeSchema;
export type OpportunityReferenceType = RecordReferenceType;

/**
 * Every `QuoteRequestStatus` value — a fixed union, unlike Order statuses.
 * `specs/219-quote-base-document/` (FR-034, FR-050) added `Superseded`, which
 * counts towards an Opportunity's value only when an administrator selects it.
 */
export const QUOTE_REQUEST_STATUS_VALUES = [
  'Created from admin',
  'Pending',
  'Canceled',
  'Approved',
  'Completed',
  'Expired',
  'Superseded',
] as const satisfies readonly QuoteRequestStatus[];
const quoteRequestStatusValueSchema = z.enum(QUOTE_REQUEST_STATUS_VALUES);

// ---------------------------------------------------------------------------
// Field primitives
// ---------------------------------------------------------------------------

const colorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a #rrggbb hex value');

const currencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Currency must be an ISO 4217 code, e.g. PLN');

/**
 * A non-negative decimal held as a string, as `numeric(14,2)` money is
 * everywhere: the shape here, and more than two decimal places refused with the
 * platform's one precision code (`money-input.ts`, issue #417).
 */
const decimalAmountSchema = twoDecimalAmountString(z.string(), {
  pattern: /^\d{1,12}(\.\d+)?$/,
  message: 'Amount must be a non-negative decimal with at most two places',
});

const isoTimestampSchema = z.string();

/**
 * A query-string field that may repeat. One occurrence arrives as a string and
 * several as an array; both normalise to an array.
 */
function repeatable<T extends z.ZodTypeAny>(item: T) {
  return z.preprocess(
    (value) => (value === undefined || Array.isArray(value) ? value : [value]),
    z.array(item).max(50).optional(),
  );
}

const statusNameSchema = z.record(z.string().min(2).max(16), z.string().min(1).max(120));

// ---------------------------------------------------------------------------
// §9 References
// ---------------------------------------------------------------------------

/**
 * The reference-token grammar: `[[<type>:<uuid>]]` for the five types of
 * {@link opportunityReferenceTypeSchema}.
 *
 * Written once, in `record-references.ts` (`specs/163-projects-and-tasks/`
 * research R-14, FR-044), and exported here under the names CRM has always
 * exported — each an **alias** of the shared function or schema, never a copy,
 * so CRM and Projects cannot drift. What a person types to get one — `@`, `@@`,
 * `@@@` — is the composer's and is never stored.
 */
export {
  extractRecordReferenceTokens as extractOpportunityReferenceTokens,
  formatRecordReferenceToken as formatOpportunityReferenceToken,
  mentionedAdminUserIds,
  RecordReferenceOrderSchema as OpportunityReferenceOrderSchema,
  RecordReferenceSchema as OpportunityReferenceSchema,
  splitRecordReferenceText as splitOpportunityReferenceText,
  type RecordReference as OpportunityReference,
  type RecordReferenceOrder as OpportunityReferenceOrder,
  type RecordReferenceTextPart as OpportunityReferenceTextPart,
  type RecordReferenceToken as OpportunityReferenceToken,
} from './record-references.js';

// ---------------------------------------------------------------------------
// §1 Opportunities
// ---------------------------------------------------------------------------

/** The list's `state` filter: a stage kind (`closed` since 209, FR-053). */
export const opportunityStateSchema = opportunityStageKindSchema;

export const opportunitySortSchema = z.enum([
  'createdAt',
  'updatedAt',
  'value',
  'expectedCloseDate',
  'number',
]);

/** `me` and `unassigned` are tokens the service resolves; anything else is a user id. */
const assigneeFilterSchema = z.union([z.literal('me'), z.literal('unassigned'), z.string().uuid()]);

// --- §12c Board card fields (US19) — declared here because the field filters
// are among the filters the list and the board share.

/** How many fields a board card shows at most, the title besides. */
export const OPPORTUNITY_BOARD_CARD_MAX_FIELDS = 6;

/** The fields every Opportunity has that a board card can show, in the order they are offered. */
export const OPPORTUNITY_BOARD_BUILTIN_FIELD_KEYS = [
  'number',
  'organization',
  'contact',
  'assignee',
  'value',
  'salesChannel',
  'tags',
  'expectedCloseDate',
  'source',
  'createdAt',
  'updatedAt',
  'closedAt',
  'linkedOrders',
  'linkedQuoteRequests',
] as const;
export type OpportunityBoardBuiltinFieldKey = (typeof OPPORTUNITY_BOARD_BUILTIN_FIELD_KEYS)[number];

/** `builtin:<key>` or `custom:<definition key>`. */
export const opportunityBoardFieldRefSchema = z
  .string()
  .regex(/^(builtin:[A-Za-z]{1,40}|custom:[a-z][a-z0-9_]{0,63})$/, 'Not a board field reference');

export function opportunityBoardBuiltinFieldRef(key: OpportunityBoardBuiltinFieldKey): string {
  return `builtin:${key}`;
}

export function opportunityBoardCustomFieldRef(definitionKey: string): string {
  return `custom:${definitionKey}`;
}

/** The card as it was before it could be configured — what an untouched instance shows. */
export const OPPORTUNITY_BOARD_DEFAULT_CARD_FIELDS: readonly string[] = [
  'builtin:number',
  'builtin:organization',
  'builtin:value',
  'builtin:assignee',
  'builtin:tags',
];

/** What a field is to a renderer and to a filter. */
export const opportunityBoardFieldKindSchema = z.enum([
  'text',
  'number',
  'money',
  'boolean',
  'date',
  'select',
  'multiselect',
  'organization',
  'assignee',
  'salesChannel',
  'tags',
  'contact',
]);
export type OpportunityBoardFieldKind = z.infer<typeof opportunityBoardFieldKindSchema>;

export const OpportunityBoardCardFieldSchema = z.object({
  ref: opportunityBoardFieldRefSchema,
  source: z.enum(['builtin', 'custom']),
  key: z.string(),
  kind: opportunityBoardFieldKindSchema,
  /** A custom field's labels per language; empty for a built-in field, which the Admin UI names. */
  label: z.record(z.string(), z.string()),
  labelDefault: z.string().nullable(),
  options: z.array(
    z.object({ value: z.string(), label: z.record(z.string(), z.string()), labelDefault: z.string() }),
  ),
});
export type OpportunityBoardCardField = z.infer<typeof OpportunityBoardCardFieldSchema>;

export const SetOpportunityBoardCardFieldsRequestSchema = z
  .object({
    fields: z
      .array(opportunityBoardFieldRefSchema)
      .max(OPPORTUNITY_BOARD_CARD_MAX_FIELDS)
      .refine((refs) => new Set(refs).size === refs.length, 'A field can be shown once'),
  })
  .strict();
export type SetOpportunityBoardCardFieldsRequest = z.infer<
  typeof SetOpportunityBoardCardFieldsRequestSchema
>;

export const OpportunityBoardCardConfigSchema = z.object({
  /** The stored choice, resolved, in order. */
  fields: z.array(OpportunityBoardCardFieldSchema),
  /** Everything that can be chosen. */
  available: z.array(OpportunityBoardCardFieldSchema),
  maxFields: z.number().int().positive(),
});
export type OpportunityBoardCardConfig = z.infer<typeof OpportunityBoardCardConfigSchema>;

export const OpportunityBoardCardConfigResponseSchema = dataEnvelope(OpportunityBoardCardConfigSchema);

/**
 * One field's filter: the operators of every kind in one object. Which of them
 * apply is the field's kind to say. The board ignores the others; the
 * Opportunities list refuses them on a `custom:` reference with 400
 * `VALIDATION_FAILED`, as it refuses an inverted range.
 *
 * The same object as the admin lists' custom-field filter
 * (`specs/157-custom-fields-list-filters/`), so a board filter and a list
 * filter read one grammar.
 */
export const OpportunityFieldFilterSchema = customFieldFilterSchema;
export type OpportunityFieldFilter = z.infer<typeof OpportunityFieldFilterSchema>;

export const OpportunityFieldFiltersSchema = z
  .record(opportunityBoardFieldRefSchema, OpportunityFieldFilterSchema)
  .refine((filters) => Object.keys(filters).length <= 20, 'Too many field filters');
export type OpportunityFieldFilters = z.infer<typeof OpportunityFieldFiltersSchema>;

/** The `fieldFilters` query parameter: {@link OpportunityFieldFiltersSchema} as JSON. */
const fieldFiltersParamSchema = z
  .string()
  .max(8000)
  .optional()
  .transform((raw, ctx): OpportunityFieldFilters | undefined => {
    if (raw === undefined || raw === '') return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'fieldFilters is not JSON' });
      return z.NEVER;
    }
    const result = OpportunityFieldFiltersSchema.safeParse(parsed);
    if (!result.success) {
      for (const issue of result.error.issues) {
        // Relative to this parameter: the query schema names it already.
        ctx.addIssue({ code: 'custom', message: issue.message, path: [...issue.path] });
      }
      return z.NEVER;
    }
    return result.data;
  });

/** A query-string boolean: exactly `true` or `false`. */
const booleanFlagSchema = z.enum(['true', 'false']).transform((flag) => flag === 'true');

/** The filters the list and the board share. */
const opportunityFilterShape = {
  q: z.string().trim().min(1).max(200).optional(),
  organizationId: z.string().uuid().optional(),
  assignedAdminUserId: assigneeFilterSchema.optional(),
  salesChannelId: z.string().uuid().optional(),
  /** Every tag must be carried (AND). */
  tagId: repeatable(z.string().uuid()),
  /** Calendar days of the reporting time zone (`specs/224-crm-stalled-opportunities/` FR-035). */
  createdFrom: calendarDateSchema.optional(),
  createdTo: calendarDateSchema.optional(),
  /**
   * `specs/224-crm-stalled-opportunities/` FR-032 — `true` keeps only the stalled Opportunities,
   * `false` only the others; absent, no filter.
   */
  stalled: booleanFlagSchema.optional(),
  /** FR-032 — `true` keeps only the overdue Opportunities, `false` only the others. */
  overdue: booleanFlagSchema.optional(),
  /**
   * §12c — filters on fields, in one of two modes.
   *
   * - On the board, and on the list with `cardValues=true` (a board lane's
   *   continuation): the card rule — a field the card does not show is ignored.
   * - On the list otherwise: a `custom:` reference is governed by the
   *   definition's list-filter option — filtered when it is on, whether or not
   *   the card shows the field, and refused with 400
   *   `CUSTOM_FIELD_FILTER_UNAVAILABLE` when it is off; `builtin:` references
   *   keep the card rule.
   *
   * `cardValues` is a mode switch, never a security boundary: both modes run in
   * the same tenant-scoped, assignment-scoped statement.
   */
  fieldFilters: fieldFiltersParamSchema,
};

export const OpportunityListQuerySchema = z.object({
  ...opportunityFilterShape,
  /** §12c — `true` adds `cardValues` to every summary, as the board answers them. */
  cardValues: z
    .enum(['true', 'false'])
    .optional()
    .transform((flag): true | undefined => (flag === 'true' ? true : undefined)),
  statusCode: repeatable(opportunityStatusCodeSchema),
  state: opportunityStateSchema.optional(),
  sort: opportunitySortSchema.optional(),
  order: z.enum(['asc', 'desc']).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
});
export type OpportunityListQuery = z.infer<typeof OpportunityListQuerySchema>;

export const CreateOpportunityRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  organizationId: z.string().uuid(),
  currency: currencyCodeSchema,
  description: z.string().max(20_000).nullable().optional(),
  customerAccountId: z.string().uuid().nullable().optional(),
  salesChannelId: z.string().uuid().nullable().optional(),
  /** `null` = explicitly unassigned; absent = apply the default-assignee rule. */
  assignedAdminUserId: z.string().uuid().nullable().optional(),
  valueMode: opportunityValueModeSchema.optional(),
  manualValue: decimalAmountSchema.nullable().optional(),
  expectedCloseDate: calendarDateSchema.nullable().optional(),
  tagIds: z.array(z.string().uuid()).max(50).optional(),
  // §12a (US15) — operator-defined fields, keyed by definition key. On an edit,
  // absent means "leave the values as they are".
  customFieldValues: customFieldValuesSchema.optional(),
});
export type CreateOpportunityRequest = z.infer<typeof CreateOpportunityRequestSchema>;

/**
 * Every create field except the two immutable ones. Strict, so a body naming
 * `organizationId` or `currency` is refused instead of silently ignored.
 */
export const UpdateOpportunityRequestSchema = CreateOpportunityRequestSchema.omit({
  organizationId: true,
  currency: true,
})
  .partial()
  .strict();
export type UpdateOpportunityRequest = z.infer<typeof UpdateOpportunityRequestSchema>;

/**
 * `POST /api/v1/admin/crm/opportunities` — the create body plus, from
 * `specs/193-admin-form-extensions/` FR-013, the slot fields' values of the
 * modules hooked on `crm.opportunity.create`, per module id, forwarded to the
 * Command unchanged. A key no present hook module claims is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Only the admin
 * route carries it: `opportunityCommandPort` takes `options.extensions`.
 */
export const AdminCreateOpportunityBodySchema = CreateOpportunityRequestSchema.extend({
  extensions: EntityExtensionsInputSchema.optional(),
});
export type AdminCreateOpportunityBody = z.infer<typeof AdminCreateOpportunityBodySchema>;

/**
 * `PATCH /api/v1/admin/crm/opportunities/:id` — the update body plus
 * `extensions` for the hooks on `crm.opportunity.update` (FR-013), as the
 * create. Strict, as the update body is.
 */
export const AdminUpdateOpportunityBodySchema = CreateOpportunityRequestSchema.omit({
  organizationId: true,
  currency: true,
})
  .partial()
  .extend({ extensions: EntityExtensionsInputSchema.optional() })
  .strict();
export type AdminUpdateOpportunityBody = z.infer<typeof AdminUpdateOpportunityBodySchema>;

export const OpportunityStatusRefSchema = z.object({
  code: z.string(),
  name: z.string(),
  color: z.string(),
  kind: opportunityStageKindSchema,
});
export type OpportunityStatusRef = z.infer<typeof OpportunityStatusRefSchema>;

export const OpportunityTagRefSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  color: z.string(),
});
export type OpportunityTagRef = z.infer<typeof OpportunityTagRefSchema>;

/** `specs/224-crm-stalled-opportunities/` §2 — the stalled mark of an Opportunity summary. */
export const OpportunityStallMarkSchema = z.object({
  enteredAt: isoTimestampSchema,
  thresholdDays: z.number().int().min(1).max(365),
  stalledSince: isoTimestampSchema,
});
export type OpportunityStallMark = z.infer<typeof OpportunityStallMarkSchema>;

export const OpportunitySummarySchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  title: z.string(),
  organization: z.object({ id: z.string().uuid(), name: z.string() }),
  status: OpportunityStatusRefSchema,
  assignee: z.object({ id: z.string().uuid(), name: z.string(), active: z.boolean() }).nullable(),
  /** The effective value: `manualValue` or `computedValue`, by `valueMode`. */
  value: z.string().nullable(),
  valueMode: opportunityValueModeSchema,
  currency: z.string(),
  salesChannelId: z.string().uuid().nullable(),
  expectedCloseDate: z.string().nullable(),
  tags: z.array(OpportunityTagRefSchema),
  closedAt: isoTimestampSchema.nullable(),
  /** A stage kind other than `open` (`closed` since 209, FR-053). */
  closedKind: z.enum(['won', 'lost', 'closed']).nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  /**
   * `specs/209-quote-led-crm/` FR-016 — the Organization that pays, for an Opportunity created
   * in quote-led mode with a payer; omitted otherwise (FR-003).
   */
  payerOrganization: z.object({ id: z.string().uuid(), name: z.string() }).optional(),
  /**
   * `specs/209-quote-led-crm/` FR-048 — the quote this Opportunity belongs to, only while
   * quote-led mode is on and the Opportunity was created for it; omitted otherwise. `id` only for
   * a reader who may open quotes (`rfqs:read` or `rfqs:handle`); the number always (A-11).
   */
  quoteRequest: z.object({ id: z.string().uuid().optional(), businessId: z.string() }).optional(),
  /** `specs/209-quote-led-crm/` — `true` for an active quote's Opportunity; omitted otherwise. */
  quoteLed: z.literal(true).optional(),
  /**
   * §12c — the values of the board card's chosen fields this summary does not
   * carry as a member of its own, keyed by field reference. Present only where
   * it was asked for: the board, and the list with `cardValues=true`.
   */
  cardValues: z.record(z.string(), z.unknown()).optional(),
  /**
   * `specs/224-crm-stalled-opportunities/` FR-030 — present only while the Opportunity is
   * stalled: its current stay began at `enteredAt` and passed its status's threshold of
   * `thresholdDays` 24-hour periods at `stalledSince`.
   */
  stall: OpportunityStallMarkSchema.optional(),
  /** FR-030 — `true` while the Opportunity is open and its expected close date has passed; omitted otherwise. */
  overdue: z.literal(true).optional(),
});
export type OpportunitySummary = z.infer<typeof OpportunitySummarySchema>;

// ---------------------------------------------------------------------------
// §3 Links
// ---------------------------------------------------------------------------

export const CreateOpportunityLinkRequestSchema = z.object({
  documentKind: opportunityDocumentKindSchema,
  documentId: z.string().uuid(),
  syncStatus: z.boolean().optional(),
});
export type CreateOpportunityLinkRequest = z.infer<typeof CreateOpportunityLinkRequestSchema>;

export const UpdateOpportunityLinkRequestSchema = z.object({
  syncStatus: z.boolean(),
});
export type UpdateOpportunityLinkRequest = z.infer<typeof UpdateOpportunityLinkRequestSchema>;

/**
 * A linked document. `number`, `status`, `total` and `currency` are present
 * only when `available` — a document the reader may not see, or whose owning
 * module is switched off, renders as unavailable.
 */
export const OpportunityLinkSchema = z.object({
  id: z.string().uuid(),
  documentKind: opportunityDocumentKindSchema,
  documentId: z.string().uuid(),
  available: z.boolean(),
  number: z.string().optional(),
  status: z.string().optional(),
  total: z.string().optional(),
  currency: z.string().optional(),
  /**
   * A Quote Request's link only, while available — how far its lines are
   * agreed (issue #456, `quoteRequestAmountSchema`). `total` is absent when
   * no line has a price.
   */
  agreement: z.enum(['agreed', 'partial', 'none']).optional(),
  syncStatus: z.boolean(),
  linkSource: opportunityLinkSourceSchema,
  createdAt: isoTimestampSchema,
});
export type OpportunityLink = z.infer<typeof OpportunityLinkSchema>;

// ---------------------------------------------------------------------------
// §2 Transition
// ---------------------------------------------------------------------------

export const TransitionOpportunityRequestSchema = z.object({
  to: opportunityStatusCodeSchema,
  reason: z.string().max(2000).nullable().optional(),
});
export type TransitionOpportunityRequest = z.infer<typeof TransitionOpportunityRequestSchema>;

export const PropagationOutcomeSchema = z.object({
  id: z.string().uuid(),
  orderId: z.string().uuid(),
  orderNumber: z.string().nullable(),
  direction: orderStatusMappingDirectionSchema,
  orderStatusCode: z.string(),
  outcome: propagationOutcomeKindSchema.exclude(['pending']),
  detail: z.string().nullable(),
  createdAt: isoTimestampSchema,
});
export type PropagationOutcome = z.infer<typeof PropagationOutcomeSchema>;

export const OpportunityExcludedDocumentSchema = z.object({
  kind: opportunityDocumentKindSchema,
  id: z.string().uuid(),
  reason: z.string(),
});
export type OpportunityExcludedDocument = z.infer<typeof OpportunityExcludedDocumentSchema>;

export const OpportunityDetailSchema = OpportunitySummarySchema.extend({
  description: z.string().nullable(),
  references: z.array(OpportunityReferenceSchema),
  customerAccount: z
    .object({ id: z.string().uuid(), name: z.string(), email: z.string() })
    .nullable(),
  manualValue: z.string().nullable(),
  computedValue: z.string(),
  excludedDocuments: z.array(OpportunityExcludedDocumentSchema),
  source: opportunitySourceSchema,
  version: z.number().int(),
  allowedTransitions: z.array(OpportunityStatusRefSchema),
  links: z.array(OpportunityLinkSchema),
  unresolvedPropagations: z.array(PropagationOutcomeSchema),
  // §12a (US15) — the values of the fields defined today; a value whose
  // definition was removed is not returned.
  customFieldValues: customFieldValuesSchema,
  // §12d (US21) — the Opportunity's Events that have not ended yet. It is what
  // the *Events* tab's label carries, so the tab strip needs no second request.
  upcomingEventCount: z.number().int().nonnegative(),
  // What the other tabs of the Opportunity screen carry on their labels, for the
  // same reason: the strip is drawn before any tab is opened. Each is a count
  // in the database and never the length of a list. `noteCount` leaves out
  // deleted notes and counts no message; the linked documents need no member of
  // their own, `links` being whole.
  noteCount: z.number().int().nonnegative(),
  attachmentCount: z.number().int().nonnegative(),
  // The messages of the Opportunity that **the administrator asking** has not
  // read: written by somebody else, after the point they have read up to. It is
  // the reader's and nobody else's — two administrators get two numbers — and a
  // caller that is no administrator gets 0.
  unreadMessageCount: z.number().int().nonnegative(),
  /**
   * `specs/193-admin-form-extensions/` D-300.1 — present only when the request
   * named modules with `?extensions=`: per module serving the Opportunity in
   * admin reads, its side-table loader's value keyed by field, or `null` for an
   * Opportunity it holds nothing for. A module not served there is absent.
   */
  extensions: ExtensionAttributesSchema.optional(),
});
export type OpportunityDetail = z.infer<typeof OpportunityDetailSchema>;

export const OpportunityTransitionResultSchema = z.object({
  opportunity: OpportunityDetailSchema,
  from: z.string(),
  to: z.string(),
  propagation: z.array(PropagationOutcomeSchema),
});
export type OpportunityTransitionResult = z.infer<typeof OpportunityTransitionResultSchema>;

export const OpportunityListResponseSchema = collectionEnvelope(OpportunitySummarySchema);
// §12b (US17) — the Opportunity a document is linked to, or `null` for a
// document that exists, is visible to the caller and is linked to none.
export const OpportunityOfDocumentResponseSchema = dataEnvelope(OpportunitySummarySchema.nullable());
export const OpportunityDetailResponseSchema = dataEnvelope(OpportunityDetailSchema);
export const OpportunityLinkResponseSchema = dataEnvelope(OpportunityLinkSchema);
export const OpportunityTransitionResponseSchema = dataEnvelope(OpportunityTransitionResultSchema);
export const PropagationOutcomeResponseSchema = dataEnvelope(PropagationOutcomeSchema);

// ---------------------------------------------------------------------------
// §4 Workflow configuration
// ---------------------------------------------------------------------------

export const CreateOpportunityStatusRequestSchema = z.object({
  code: opportunityStatusCodeSchema,
  name: statusNameSchema.optional(),
  defaultName: z.string().trim().min(1).max(120),
  /** `closed` is refused while quote-led mode is off (`closed_kind_not_offered`, FR-056). */
  kind: opportunityStageKindSchema,
  isInitial: z.boolean().optional(),
  weight: z.number().int().min(0).max(100_000).optional(),
  color: colorSchema.optional(),
  /**
   * `specs/224-crm-stalled-opportunities/` FR-010 — an open status's idle threshold, in 24-hour
   * periods; `null` clears it. Refused on a status that is not open (`stall_threshold_not_open`).
   */
  stallThresholdDays: z.number().int().min(1).max(365).nullable().optional(),
  /** FR-014 — an open status's win probability, in per cent; `null` clears it. No default. */
  winProbability: z.number().int().min(0).max(100).nullable().optional(),
});
export type CreateOpportunityStatusRequest = z.infer<typeof CreateOpportunityStatusRequestSchema>;

/** `code` is immutable; strict, so a body naming it is refused. */
export const UpdateOpportunityStatusRequestSchema = CreateOpportunityStatusRequestSchema.omit({
  code: true,
})
  .partial()
  .strict();
export type UpdateOpportunityStatusRequest = z.infer<typeof UpdateOpportunityStatusRequestSchema>;

/**
 * `PUT /crm/statuses/order` (issue #1560) — the whole status list in its new
 * order, one Command. `orderedCodes` must be exactly the configured codes,
 * each once: anything else — a code that is not configured, a status left out,
 * one named twice — answers 409 `ORDER_STALE` (the list changed under the
 * caller; reload it). Duplicates are therefore not refused by the schema.
 */
export const ReorderOpportunityStatusesRequestSchema = z
  .object({ orderedCodes: z.array(opportunityStatusCodeSchema).min(1).max(500) })
  .strict();
export type ReorderOpportunityStatusesRequest = z.infer<typeof ReorderOpportunityStatusesRequestSchema>;

export const OpportunityTransitionEdgeSchema = z
  .object({
    fromStatusCode: opportunityStatusCodeSchema,
    toStatusCode: opportunityStatusCodeSchema,
  })
  .refine((edge) => edge.fromStatusCode !== edge.toStatusCode, {
    message: 'A transition must connect two different statuses',
  });
export type OpportunityTransitionEdge = z.infer<typeof OpportunityTransitionEdgeSchema>;

export const SetOpportunityTransitionsRequestSchema = z.object({
  add: z.array(OpportunityTransitionEdgeSchema).max(500).optional(),
  remove: z.array(OpportunityTransitionEdgeSchema).max(500).optional(),
});
export type SetOpportunityTransitionsRequest = z.infer<typeof SetOpportunityTransitionsRequestSchema>;

export const OrderStatusMappingSchema = z.object({
  direction: orderStatusMappingDirectionSchema,
  opportunityStatusCode: opportunityStatusCodeSchema,
  /** An Order status code, by value — the Order workflow is the operator's. */
  orderStatusCode: z.string().min(1).max(64),
  /** Meaningful for `order_to_opportunity` only. */
  requireAllOrders: z.boolean().optional(),
});
export type OrderStatusMapping = z.infer<typeof OrderStatusMappingSchema>;

/** Replaces the whole set. */
export const SetOrderStatusMappingsRequestSchema = z.object({
  mappings: z.array(OrderStatusMappingSchema).max(500),
});
export type SetOrderStatusMappingsRequest = z.infer<typeof SetOrderStatusMappingsRequestSchema>;

export const SetValueCountingStatusesRequestSchema = z.object({
  order: z.array(z.string().min(1).max(64)).max(200),
  quoteRequest: z.array(quoteRequestStatusValueSchema).max(QUOTE_REQUEST_STATUS_VALUES.length),
});
export type SetValueCountingStatusesRequest = z.infer<typeof SetValueCountingStatusesRequestSchema>;

export const OpportunityWorkflowStatusSchema = z.object({
  code: z.string(),
  name: z.record(z.string(), z.string()),
  defaultName: z.string(),
  kind: opportunityStageKindSchema,
  isInitial: z.boolean(),
  weight: z.number().int(),
  color: z.string(),
  /**
   * `specs/224-crm-stalled-opportunities/` — the idle threshold (24-hour periods), the moment it
   * took its current value, and the win probability (per cent); `null` when unset. Optional, so
   * an answer from before feature 224 parses.
   */
  stallThresholdDays: z.number().int().nullable().optional(),
  stallThresholdSetAt: isoTimestampSchema.nullable().optional(),
  winProbability: z.number().int().nullable().optional(),
  /** Opportunities currently in this status that the caller may see. */
  inUseCount: z.number().int().nonnegative(),
});
export type OpportunityWorkflowStatus = z.infer<typeof OpportunityWorkflowStatusSchema>;

export const OpportunityWorkflowSchema = z.object({
  statuses: z.array(OpportunityWorkflowStatusSchema),
  transitions: z.array(z.object({ fromStatusCode: z.string(), toStatusCode: z.string() })),
  orderStatusMappings: z.array(
    z.object({
      direction: orderStatusMappingDirectionSchema,
      opportunityStatusCode: z.string(),
      orderStatusCode: z.string(),
      requireAllOrders: z.boolean(),
      /** `false` once the Order status the mapping names no longer exists. */
      orderStatusKnown: z.boolean(),
    }),
  ),
  valueCountingStatuses: z.object({
    order: z.array(z.string()),
    quoteRequest: z.array(z.string()),
  }),
  /**
   * The status the `shared` quote trigger sets, `null` when it is mapped to none. In quote-led mode
   * an operator cannot move a quote's Opportunity there (`409 CRM_QUOTE_LED_MANAGED`, `shared_stage`).
   */
  quoteSharedStatusCode: z.string().nullable().optional(),
});
export type OpportunityWorkflow = z.infer<typeof OpportunityWorkflowSchema>;

export const OpportunityWorkflowResponseSchema = dataEnvelope(OpportunityWorkflowSchema);

// ---------------------------------------------------------------------------
// §5 Assignment
// ---------------------------------------------------------------------------

export const AssignOpportunityRequestSchema = z.object({
  adminUserId: z.string().uuid().nullable(),
});
export type AssignOpportunityRequest = z.infer<typeof AssignOpportunityRequestSchema>;

// ---------------------------------------------------------------------------
// §6 Notes and messages
// ---------------------------------------------------------------------------

const commentBodySchema = z.string().min(1).max(10_000);

export const OpportunityCommentListQuerySchema = z.object({
  kind: opportunityCommentKindSchema,
});
export type OpportunityCommentListQuery = z.infer<typeof OpportunityCommentListQuerySchema>;

/**
 * `POST /opportunities/:id/comments`. `customFieldValues` (issue #2005) are the
 * note's values, keyed by `opportunity_note` definition key and validated with
 * the administrator's rules; a `required` definition is enforced on every note
 * create, also when none are sent. A message is not a custom-field host: a
 * message with a non-empty bag is refused `422 VALIDATION_FAILED`.
 */
export const CreateOpportunityCommentRequestSchema = z.object({
  kind: opportunityCommentKindSchema,
  body: commentBodySchema,
  customFieldValues: customFieldValuesSchema.optional(),
});
export type CreateOpportunityCommentRequest = z.infer<typeof CreateOpportunityCommentRequestSchema>;

/**
 * `POST /opportunities/:id/messages/read` — the administrator asking has read
 * the conversation up to and including this message. Named by the message and
 * not by a time, so no clock of the browser's is part of it.
 */
export const MarkOpportunityMessagesReadRequestSchema = z.object({
  throughMessageId: z.string().uuid(),
});
export type MarkOpportunityMessagesReadRequest = z.infer<typeof MarkOpportunityMessagesReadRequestSchema>;

/** What is left unread for the administrator asking, after the marker moved. */
export const OpportunityUnreadMessagesSchema = z.object({
  unreadMessageCount: z.number().int().nonnegative(),
});
export type OpportunityUnreadMessages = z.infer<typeof OpportunityUnreadMessagesSchema>;

/**
 * `PATCH /opportunities/:id/comments/:commentId` — a note's text and, merged
 * key by key into what it holds, its custom-field values (issue #2005). Absent
 * `customFieldValues` leaves them as they are.
 */
export const UpdateOpportunityCommentRequestSchema = z.object({
  body: commentBodySchema,
  customFieldValues: customFieldValuesSchema.optional(),
});
export type UpdateOpportunityCommentRequest = z.infer<typeof UpdateOpportunityCommentRequestSchema>;

export const OpportunityCommentSchema = z.object({
  id: z.string().uuid(),
  kind: opportunityCommentKindSchema,
  author: z.object({ id: z.string().uuid(), name: z.string() }),
  body: z.string(),
  references: z.array(OpportunityReferenceSchema),
  editedAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  /** A note's `opportunity_note` values (issue #2005); always `{}` on a message. */
  customFieldValues: customFieldValuesSchema,
});
export type OpportunityComment = z.infer<typeof OpportunityCommentSchema>;

export const OpportunityCommentResponseSchema = dataEnvelope(OpportunityCommentSchema);
export const OpportunityUnreadMessagesResponseSchema = dataEnvelope(OpportunityUnreadMessagesSchema);
export const OpportunityCommentListResponseSchema = dataEnvelope(z.array(OpportunityCommentSchema));

// ---------------------------------------------------------------------------
// §7 Attachments
// ---------------------------------------------------------------------------

export const CreateOpportunityAttachmentRequestSchema = z.object({
  assetId: z.string().uuid(),
});
export type CreateOpportunityAttachmentRequest = z.infer<
  typeof CreateOpportunityAttachmentRequestSchema
>;

export const OpportunityAttachmentSchema = z.object({
  id: z.string().uuid(),
  assetId: z.string().uuid(),
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  url: z.string().nullable(),
  uploadedBy: z.object({ id: z.string().uuid(), name: z.string() }),
  createdAt: isoTimestampSchema,
});
export type OpportunityAttachment = z.infer<typeof OpportunityAttachmentSchema>;

export const OpportunityAttachmentResponseSchema = dataEnvelope(OpportunityAttachmentSchema);
export const OpportunityAttachmentListResponseSchema = dataEnvelope(
  z.array(OpportunityAttachmentSchema),
);

/**
 * §7a — the largest file `POST /opportunities/:id/attachments/upload` reads,
 * in bytes (25 MB). The route holds the whole file in memory before the media
 * library decides anything about it, so this is the bound on what one request
 * may make the process allocate; what a file may otherwise *be* — its type, a
 * smaller size limit — is the media library's upload policy, applied as it is
 * for any other upload. The screen reads it to refuse a larger file before
 * sending it. Above it: 413 `CRM_ATTACHMENT_TOO_LARGE`.
 */
export const OPPORTUNITY_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

// ---------------------------------------------------------------------------
// §8 Tags
// ---------------------------------------------------------------------------

const tagNameSchema = z.string().trim().min(1).max(64);

export const CreateOpportunityTagRequestSchema = z.object({
  name: tagNameSchema,
  color: colorSchema.optional(),
});
export type CreateOpportunityTagRequest = z.infer<typeof CreateOpportunityTagRequestSchema>;

export const UpdateOpportunityTagRequestSchema = z.object({
  name: tagNameSchema.optional(),
  color: colorSchema.optional(),
});
export type UpdateOpportunityTagRequest = z.infer<typeof UpdateOpportunityTagRequestSchema>;

/** Replaces the Opportunity's whole tag set. */
export const SetOpportunityTagsRequestSchema = z.object({
  tagIds: z.array(z.string().uuid()).max(50),
});
export type SetOpportunityTagsRequest = z.infer<typeof SetOpportunityTagsRequestSchema>;

export const OpportunityTagSchema = OpportunityTagRefSchema.extend({
  /** Opportunities carrying the tag that the caller may see. */
  usageCount: z.number().int().nonnegative(),
});
export type OpportunityTag = z.infer<typeof OpportunityTagSchema>;

export const OpportunityTagResponseSchema = dataEnvelope(OpportunityTagSchema);
export const OpportunityTagListResponseSchema = dataEnvelope(z.array(OpportunityTagSchema));

// ---------------------------------------------------------------------------
// §10 Board
// ---------------------------------------------------------------------------

/** The list filters minus `statusCode` / `state` — the columns *are* the statuses. */
export const OpportunityBoardQuerySchema = z.object({
  ...opportunityFilterShape,
  perColumn: z.coerce.number().int().positive().max(200).default(50),
});
export type OpportunityBoardQuery = z.infer<typeof OpportunityBoardQuerySchema>;

export const OpportunityCurrencyTotalSchema = z.object({
  currency: z.string(),
  total: z.string(),
});
export type OpportunityCurrencyTotal = z.infer<typeof OpportunityCurrencyTotalSchema>;

export const OpportunityBoardColumnSchema = z.object({
  status: OpportunityStatusRefSchema,
  count: z.number().int().nonnegative(),
  valueTotals: z.array(OpportunityCurrencyTotalSchema),
  items: z.array(OpportunitySummarySchema),
  hasMore: z.boolean(),
  /**
   * `specs/224-crm-stalled-opportunities/` FR-033 — how many of the column's Opportunities that
   * match the filters are stalled; present for a status with an idle threshold.
   */
  stalledCount: z.number().int().nonnegative().optional(),
});
export type OpportunityBoardColumn = z.infer<typeof OpportunityBoardColumnSchema>;

export const OpportunityBoardSchema = z.object({
  columns: z.array(OpportunityBoardColumnSchema),
  /** §12c — the fields a card shows, in order; what `cardValues` and `fieldFilters` refer to. */
  cardFields: z.array(OpportunityBoardCardFieldSchema),
});
export type OpportunityBoard = z.infer<typeof OpportunityBoardSchema>;

export const OpportunityBoardResponseSchema = dataEnvelope(OpportunityBoardSchema);

// ---------------------------------------------------------------------------
// §10a Lookups — what the CRM screens' pickers choose from
// ---------------------------------------------------------------------------
//
// The Organization, Sales Channel, assignee and contact-person pickers of the
// CRM screens read from CRM's own endpoints, gated by CRM's own codes, and not
// from the admin lists of the modules that own those rows: a Sales Rep holding
// `crm:read` / `crm:write` holds neither `customers:read`, `sales_channels:read`
// nor `admin_users:manage`, and must not need them to fill in a form
// (`specs/143-crm-sales-opportunities/research.md` N-D4). Each answer is the
// minimum a picker shows — an id and a label.

const lookupLimitSchema = z.coerce.number().int().positive().max(50).default(20);
const lookupSearchSchema = z.string().trim().max(200).optional();

/** `id` asks for one Organization by id (the label of a preselection); `q` searches by name. */
export const OpportunityOrganizationLookupQuerySchema = z.object({
  q: lookupSearchSchema,
  id: z.string().uuid().optional(),
  limit: lookupLimitSchema,
});
export type OpportunityOrganizationLookupQuery = z.infer<
  typeof OpportunityOrganizationLookupQuerySchema
>;

export const OpportunityOrganizationOptionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
});
export type OpportunityOrganizationOption = z.infer<typeof OpportunityOrganizationOptionSchema>;
export const OpportunityOrganizationLookupResponseSchema = dataEnvelope(
  z.array(OpportunityOrganizationOptionSchema),
);

/** `name` is per language, as the channel stores it; the screen resolves it. */
export const OpportunitySalesChannelOptionSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.record(z.string(), z.string()),
  active: z.boolean(),
  systemDefault: z.boolean(),
  /** The currencies the channel sells in — what an Opportunity's currency is chosen from. */
  defaultCurrency: z.string(),
  currencies: z.array(z.string()),
});
export type OpportunitySalesChannelOption = z.infer<typeof OpportunitySalesChannelOptionSchema>;
export const OpportunitySalesChannelLookupResponseSchema = dataEnvelope(
  z.array(OpportunitySalesChannelOptionSchema),
);

export const OpportunityAssigneeLookupQuerySchema = z.object({
  q: lookupSearchSchema,
  limit: lookupLimitSchema,
});
export type OpportunityAssigneeLookupQuery = z.infer<typeof OpportunityAssigneeLookupQuerySchema>;

/** An administrator who may be assigned — active ones only, by name. */
export const OpportunityAssigneeOptionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
});
export type OpportunityAssigneeOption = z.infer<typeof OpportunityAssigneeOptionSchema>;
export const OpportunityAssigneeLookupResponseSchema = dataEnvelope(
  z.array(OpportunityAssigneeOptionSchema),
);

/**
 * Who may be mentioned in a text (User Story 18). With `organizationId` — the
 * Opportunity's — only people who may see that Organization are offered.
 */
export const OpportunityMentionLookupQuerySchema = z.object({
  q: lookupSearchSchema,
  organizationId: z.string().uuid().optional(),
  limit: lookupLimitSchema,
});
export type OpportunityMentionLookupQuery = z.infer<typeof OpportunityMentionLookupQuerySchema>;

/** A person to mention: a name to choose by — no e-mail address, no role. */
export const OpportunityMentionOptionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
});
export type OpportunityMentionOption = z.infer<typeof OpportunityMentionOptionSchema>;
export const OpportunityMentionLookupResponseSchema = dataEnvelope(
  z.array(OpportunityMentionOptionSchema),
);

export const OpportunityContactLookupQuerySchema = z.object({
  organizationId: z.string().uuid(),
  q: lookupSearchSchema,
  limit: lookupLimitSchema,
});
export type OpportunityContactLookupQuery = z.infer<typeof OpportunityContactLookupQuerySchema>;

/** A member of the Organization who may be the Opportunity's contact person. */
export const OpportunityContactOptionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  email: z.string(),
});
export type OpportunityContactOption = z.infer<typeof OpportunityContactOptionSchema>;
export const OpportunityContactLookupResponseSchema = dataEnvelope(
  z.array(OpportunityContactOptionSchema),
);

/**
 * The Quote Requests of one Organization that can still be linked — the open
 * ones, plus the one whose number is typed in full. Gated by CRM's own code:
 * the quote desk's list is behind `rfqs:handle`, the right to handle quotes,
 * which linking one to an Opportunity does not need (research N-H2).
 */
export const OpportunityQuoteRequestLookupQuerySchema = z.object({
  organizationId: z.string().uuid(),
  q: lookupSearchSchema,
  limit: lookupLimitSchema,
});
export type OpportunityQuoteRequestLookupQuery = z.infer<
  typeof OpportunityQuoteRequestLookupQuerySchema
>;

/**
 * `GET /crm/lookups/documents` — the `@@` document list of an Opportunity's
 * texts (`specs/163-projects-and-tasks/` FR-044). The answer is the shared
 * `RecordDocumentLookupResponse` (`record-references.ts`), the one Projects
 * serves too. Orders and Quote Requests are those of the Opportunity's
 * Organization — or, on the create form before there is an Opportunity, of the
 * Organization chosen there; with neither, the list offers Tasks only.
 */
export const OpportunityDocumentLookupQuerySchema = z.object({
  opportunityId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  q: lookupSearchSchema,
});
export type OpportunityDocumentLookupQuery = z.infer<typeof OpportunityDocumentLookupQuerySchema>;

export const OpportunityQuoteRequestOptionSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  status: z.string(),
});
export type OpportunityQuoteRequestOption = z.infer<typeof OpportunityQuoteRequestOptionSchema>;
export const OpportunityQuoteRequestLookupResponseSchema = dataEnvelope(
  z.array(OpportunityQuoteRequestOptionSchema),
);

// ---------------------------------------------------------------------------
// §11 History
// ---------------------------------------------------------------------------

export const OpportunityHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(200).default(50),
  cursor: z.string().optional(),
});
export type OpportunityHistoryQuery = z.infer<typeof OpportunityHistoryQuerySchema>;

export const OpportunityHistoryEntrySchema = z.object({
  id: z.string(),
  actedAt: isoTimestampSchema,
  action: z.string(),
  actor: z.object({
    kind: z.string(),
    id: z.string().nullable(),
    name: z.string().nullable(),
  }),
  /**
   * Issue #2720 — the code the caller named itself with (an integration, `import_export`, a hook
   * module), shown beside the actor as the audit log shows it. `null` when no caller named one.
   * Optional so an answer of a server that predates it still parses.
   */
  callerSource: z.string().nullable().optional(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  /**
   * What the tokens in this entry's texts — a description as it was and as it
   * is — name for this reader (§9), so the history shows names and not codes.
   */
  references: z.array(OpportunityReferenceSchema),
});
export type OpportunityHistoryEntry = z.infer<typeof OpportunityHistoryEntrySchema>;

/**
 * `truncated` is beside `pagination` and not part of it: `hasMore` goes on
 * meaning "there is a next page to ask for". It is `true` on the last page a
 * history can serve when the Opportunity has earlier entries beyond it — the
 * history reaches a fixed way back — and `false` on every other page.
 */
export const OpportunityHistoryResponseSchema = collectionEnvelope(OpportunityHistoryEntrySchema).extend({
  truncated: z.boolean(),
});
export type OpportunityHistoryResponse = z.infer<typeof OpportunityHistoryResponseSchema>;

// ---------------------------------------------------------------------------
// §12 Analytics
// ---------------------------------------------------------------------------

const analyticsRangeShape = {
  from: calendarDateSchema,
  to: calendarDateSchema,
  salesChannelId: z.string().uuid().optional(),
  assignedAdminUserId: z.string().uuid().optional(),
};

export const OpportunityAnalyticsQuerySchema = z.object(analyticsRangeShape);
export type OpportunityAnalyticsQuery = z.infer<typeof OpportunityAnalyticsQuerySchema>;

export const OpportunityTimeInStatusQuerySchema = z.object({
  ...analyticsRangeShape,
  statusCode: repeatable(opportunityStatusCodeSchema),
});
export type OpportunityTimeInStatusQuery = z.infer<typeof OpportunityTimeInStatusQuerySchema>;

export const TopOpportunitiesQuerySchema = z.object({
  ...analyticsRangeShape,
  limit: z.coerce.number().int().positive().max(100).default(10),
  basis: z.enum(['created', 'closed']).default('created'),
});
export type TopOpportunitiesQuery = z.infer<typeof TopOpportunitiesQuerySchema>;

export const OpportunityHandlingTimeSchema = z.object({
  averageSeconds: z.number().nullable(),
  closedCount: z.number().int().nonnegative(),
  byOutcome: z.object({
    won: z.object({ averageSeconds: z.number().nullable(), closedCount: z.number().int() }),
    lost: z.object({ averageSeconds: z.number().nullable(), closedCount: z.number().int() }),
  }),
});
export type OpportunityHandlingTime = z.infer<typeof OpportunityHandlingTimeSchema>;

export const OpportunityTimeInStatusRowSchema = z.object({
  statusCode: z.string(),
  averageSeconds: z.number().nullable(),
  sampleCount: z.number().int().nonnegative(),
  /**
   * `specs/224-crm-stalled-opportunities/` FR-053 — the status's idle threshold **now**, in
   * 24-hour periods; `null` for a status without one. Optional: an older answer parses.
   */
  thresholdDays: z.number().int().nullable().optional(),
  /**
   * Of the `sampleCount` stays, how many lasted (or have lasted so far) longer than
   * `thresholdDays` × 24 hours — measured against today's threshold; `null` without one.
   */
  overThresholdCount: z.number().int().nonnegative().nullable().optional(),
});
export type OpportunityTimeInStatusRow = z.infer<typeof OpportunityTimeInStatusRowSchema>;

export const OpportunityRepEffectivenessRowSchema = z.object({
  /** `YYYY-MM`. */
  month: z.string(),
  adminUser: z.object({ id: z.string().uuid(), name: z.string() }),
  wonCount: z.number().int().nonnegative(),
  wonValue: z.array(OpportunityCurrencyTotalSchema),
});
export type OpportunityRepEffectivenessRow = z.infer<typeof OpportunityRepEffectivenessRowSchema>;

export const OpportunityAverageValueRowSchema = z.object({
  currency: z.string(),
  average: z.string(),
  count: z.number().int().nonnegative(),
});
export type OpportunityAverageValueRow = z.infer<typeof OpportunityAverageValueRowSchema>;

/**
 * Every analytics figure answers in this envelope: the figure, and the time
 * zone its days and months were counted in (issues #474, #475) — the
 * `analytics` module's reporting time zone, or `UTC` while that module is off.
 * An IANA name. Additive: `data` is where it always was, and a reply without
 * the zone parses as before.
 */
export function opportunityAnalyticsEnvelope<T extends z.ZodTypeAny>(data: T) {
  return z.object({ data, timeZone: z.string().min(1).optional() });
}

export const OpportunityHandlingTimeResponseSchema = opportunityAnalyticsEnvelope(OpportunityHandlingTimeSchema);
export const OpportunityTimeInStatusResponseSchema = opportunityAnalyticsEnvelope(
  z.array(OpportunityTimeInStatusRowSchema),
);
export const OpportunityRepEffectivenessResponseSchema = opportunityAnalyticsEnvelope(
  z.array(OpportunityRepEffectivenessRowSchema),
);
export const TopOpportunitiesResponseSchema = opportunityAnalyticsEnvelope(z.array(OpportunitySummarySchema));
export const OpportunityAverageValueResponseSchema = opportunityAnalyticsEnvelope(
  z.array(OpportunityAverageValueRowSchema),
);

// ---------------------------------------------------------------------------
// §12 Analytics — stalled opportunities (`specs/224-crm-stalled-opportunities/`
// `contracts/admin-api.md` §4, FR-050 – FR-057)
// ---------------------------------------------------------------------------

/**
 * What a set of Opportunities is worth in one currency. Amounts are never added across
 * currencies. `weighted` is the sum of value × win probability ÷ 100 over the rows whose status
 * carries a probability, and `null` when none does — never a guessed 0 (FR-054);
 * `unweightedCount` says how many rows in this currency carry none.
 */
export const OpportunityStallValueSchema = z.object({
  currency: z.string(),
  /** `numeric(16,2)` as text: the sum of the values; an Opportunity with no value adds nothing. */
  total: z.string(),
  weighted: z.string().nullable(),
  unweightedCount: z.number().int().nonnegative(),
});
export type OpportunityStallValue = z.infer<typeof OpportunityStallValueSchema>;

/** The four dimensions a stall figure is broken down by. */
export const stallGroupBySchema = z.enum(['status', 'assignee', 'source', 'organization']);
export type StallGroupBy = z.infer<typeof stallGroupBySchema>;

/**
 * One row's group: a status code, an administrator id, a source or an organization id — `null`
 * for none (unassigned) — and its name, resolved by the server. `''` when it cannot be named:
 * a source (worded by the Admin UI) or an administrator nobody can find; a status that no
 * longer exists is named by its code.
 */
export const OpportunityStallGroupKeySchema = z.object({
  kind: stallGroupBySchema,
  id: z.string().nullable(),
  name: z.string(),
});
export type OpportunityStallGroupKey = z.infer<typeof OpportunityStallGroupKeySchema>;

/** How many Opportunities, and what they are worth per currency. */
export const OpportunityStallBucketSchema = z.object({
  count: z.number().int().nonnegative(),
  values: z.array(OpportunityStallValueSchema),
});
export type OpportunityStallBucket = z.infer<typeof OpportunityStallBucketSchema>;

const stallCountSchema = z.object({ count: z.number().int().nonnegative() });

/** `GET /analytics/stalled-now` — now, so no range. */
export const OpportunityStalledNowQuerySchema = z.object({
  groupBy: stallGroupBySchema.default('status'),
  salesChannelId: z.string().uuid().optional(),
  assignedAdminUserId: z.string().uuid().optional(),
});
export type OpportunityStalledNowQuery = z.infer<typeof OpportunityStalledNowQuerySchema>;

const stalledNowFiguresShape = {
  stalled: OpportunityStallBucketSchema,
  overdue: OpportunityStallBucketSchema,
  both: stallCountSchema,
};

export const OpportunityStalledNowSchema = z.object({
  groupBy: stallGroupBySchema,
  rows: z.array(z.object({ key: OpportunityStallGroupKeySchema, ...stalledNowFiguresShape })),
  totals: z.object(stalledNowFiguresShape),
  /** Whether rows were left out: the organization breakdown answers its 50 largest groups. */
  truncated: z.boolean(),
});
export type OpportunityStalledNow = z.infer<typeof OpportunityStalledNowSchema>;
export const OpportunityStalledNowResponseSchema = opportunityAnalyticsEnvelope(OpportunityStalledNowSchema);

/** `GET /analytics/stall-trend` — the range selects facts by when they were recorded. */
export const OpportunityStallTrendQuerySchema = OpportunityAnalyticsQuerySchema;
export type OpportunityStallTrendQuery = OpportunityAnalyticsQuery;

export const OpportunityStallTrendSchema = z.object({
  /** `day` for a range of at most 62 days, else `month` — of the reporting time zone. */
  bucket: z.enum(['day', 'month']),
  /** The earliest fact the reader may see: nothing before it was recorded (FR-057). */
  firstRecordedAt: isoTimestampSchema.nullable(),
  /** The periods that hold a fact, oldest first. */
  rows: z.array(
    z.object({
      /** `YYYY-MM-DD` or `YYYY-MM`. */
      period: z.string(),
      crossed: OpportunityStallBucketSchema,
      /** Recorded without a notification: already over the threshold when it was set, or found late. */
      silent: OpportunityStallBucketSchema,
    }),
  ),
});
export type OpportunityStallTrend = z.infer<typeof OpportunityStallTrendSchema>;
export const OpportunityStallTrendResponseSchema = opportunityAnalyticsEnvelope(OpportunityStallTrendSchema);

/** `GET /analytics/stall-outcomes` — each Opportunity by its first fact recorded in the range. */
export const OpportunityStallOutcomesQuerySchema = z.object({
  ...analyticsRangeShape,
  groupBy: stallGroupBySchema.default('status'),
});
export type OpportunityStallOutcomesQuery = z.infer<typeof OpportunityStallOutcomesQuerySchema>;

const stallOutcomesShape = {
  won: OpportunityStallBucketSchema,
  lost: OpportunityStallBucketSchema,
  /** Closed, neither won nor lost (`specs/209-quote-led-crm/` FR-054). */
  closed: OpportunityStallBucketSchema,
  /** Open, and the stay that stalled has ended. */
  movedOn: OpportunityStallBucketSchema,
  /** Open, and still in the stay that stalled. */
  stillStalled: OpportunityStallBucketSchema,
};

export const OpportunityStallOutcomesSchema = z.object({
  groupBy: stallGroupBySchema,
  rows: z.array(z.object({ key: OpportunityStallGroupKeySchema, ...stallOutcomesShape })),
  totals: z.object(stallOutcomesShape),
  truncated: z.boolean(),
});
export type OpportunityStallOutcomes = z.infer<typeof OpportunityStallOutcomesSchema>;
export const OpportunityStallOutcomesResponseSchema = opportunityAnalyticsEnvelope(OpportunityStallOutcomesSchema);

// ---------------------------------------------------------------------------
// §12d Events on an Opportunity and the Calendar (US21, US22)
// ---------------------------------------------------------------------------
//
// "Event" here is an entry in a calendar — a meeting, a call, a deadline. The
// in-process events the module publishes are the next section's.

/**
 * The longest an Event may be. An Event is one calendar day in its own zone,
 * and the day a clock goes back is 25 hours long — so this is the bound that
 * needs no zone data, and "one local day" is the service's to refuse.
 */
export const OPPORTUNITY_EVENT_MAX_SPAN_HOURS = 25;

/**
 * The widest range a Calendar read may ask for: the six-week month grid (42
 * days), a day each side for an all-day Event of a far zone, and one.
 */
export const CALENDAR_EVENTS_MAX_RANGE_DAYS = 45;

/** A Calendar read answers this many Events at most, and says when it cut. */
export const CALENDAR_EVENTS_MAX_RESULTS = 500;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Why a well-formed Event is refused — `details.rule` of a 422
 * `VALIDATION_FAILED`, beside `details.field`. The first is also refused by
 * the schema when both instants arrive in one body (400); the service repeats
 * it for an edit that names one of them.
 */
export const opportunityEventRuleSchema = z.enum([
  'ends_before_start',
  'spans_days',
  'not_whole_day',
  'unknown_time_zone',
  'reminder_in_past',
]);
export type OpportunityEventRule = z.infer<typeof opportunityEventRuleSchema>;

/**
 * What became of an Event's reminder, folded for a reader: `paused` is
 * `scheduled` on a closed Opportunity and is derived on read, and a reminder
 * being sent right now is reported as `scheduled`.
 */
export const opportunityEventReminderStateSchema = z.enum([
  'scheduled',
  'paused',
  'sent',
  'missed',
  'no_recipient',
  'undeliverable',
  'interrupted',
]);
export type OpportunityEventReminderState = z.infer<typeof opportunityEventReminderStateSchema>;

export const opportunityEventReminderChannelSchema = z.enum(['bell', 'email']);
export type OpportunityEventReminderChannel = z.infer<typeof opportunityEventReminderChannelSchema>;

export const calendarScopeSchema = z.enum(['mine', 'all']);
export type CalendarScope = z.infer<typeof calendarScopeSchema>;

/**
 * An instant of an Event, of a reminder or of a Calendar range: one the
 * database holds and every zone can date.
 *
 * `isoDateTimeSchema` accepts any four-digit year **as written**, and an offset
 * carries `9999-12-31T22:00:00-14:00` into the year 10000 — which JavaScript
 * serialises with a signed six-digit year and PostgreSQL refuses, so the
 * request used to end in a 500 (research N-CALR4). The range is the years
 * 0001 – 9999 in UTC **less two days at each end**: the local date of an
 * instant in any zone, and the 25 hours the Calendar read looks back before
 * its `from`, then stay inside four-digit years as well.
 */
const EVENT_INSTANT_MIN_MS = Date.parse('0001-01-03T00:00:00.000Z');
const EVENT_INSTANT_MAX_MS = Date.parse('9999-12-30T00:00:00.000Z');

const eventInstantSchema = isoDateTimeSchema
  .refine((value) => {
    const instant = Date.parse(value);
    return instant >= EVENT_INSTANT_MIN_MS && instant < EVENT_INSTANT_MAX_MS;
  }, 'The instant must lie between 0001-01-03 and 9999-12-30 (UTC)')
  .describe('ISO-8601 datetime with offset, e.g. 2026-04-23T10:15:30.000Z');

const opportunityEventWriteShape = {
  name: z.string().trim().min(1).max(200),
  /** Plain text; reference tokens are not parsed. */
  description: z.string().max(5000).nullable().optional(),
  allDay: z.boolean(),
  /** For an all-day Event, the local midnight that starts its date. */
  startsAt: eventInstantSchema,
  /** Exclusive. For an all-day Event, the next local midnight. */
  endsAt: eventInstantSchema,
  /**
   * The IANA zone the times were chosen in —
   * `Intl.DateTimeFormat().resolvedOptions().timeZone` in the browser. Whether
   * the runtime knows the zone is the service's to say (`unknown_time_zone`).
   */
  timeZone: z.string().min(1).max(64),
  /** `null` or absent = no reminder. Must be later than now — the service's rule. */
  remindAt: eventInstantSchema.nullable().optional(),
};

/**
 * The two rules that need neither a clock nor zone data. They are judged only
 * when both instants are present, which on a create is always and on an edit
 * is when the body names both.
 */
function refineEventSpan(
  value: { startsAt?: string | undefined; endsAt?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.startsAt === undefined || value.endsAt === undefined) return;
  const span = Date.parse(value.endsAt) - Date.parse(value.startsAt);
  if (span <= 0) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'An Event ends after it starts' });
  } else if (span > OPPORTUNITY_EVENT_MAX_SPAN_HOURS * HOUR_MS) {
    ctx.addIssue({
      code: 'custom',
      path: ['endsAt'],
      message: `An Event is at most ${OPPORTUNITY_EVENT_MAX_SPAN_HOURS} hours long`,
    });
  }
}

export const CreateOpportunityEventRequestSchema = z
  .object(opportunityEventWriteShape)
  .superRefine(refineEventSpan);
export type CreateOpportunityEventRequest = z.infer<typeof CreateOpportunityEventRequestSchema>;

/**
 * Every member of the create, all optional; strict, so a body naming anything
 * else is refused instead of ignored. The rules are applied by the service to
 * the Event **as it would be after the change**; `remindAt: null` removes the
 * reminder and a different `remindAt` arms it again.
 */
export const UpdateOpportunityEventRequestSchema = z
  .object({
    ...opportunityEventWriteShape,
    /**
     * The Event's `updatedAt` as the caller read it. Sent, the edit is refused with 409
     * `VERSION_CONFLICT` when the Event changed since; absent, nothing is checked.
     */
    expectedUpdatedAt: isoDateTimeSchema,
  })
  .partial()
  .strict()
  .superRefine(refineEventSpan);
export type UpdateOpportunityEventRequest = z.infer<typeof UpdateOpportunityEventRequestSchema>;

export const OpportunityEventReminderSchema = z
  .object({
    at: isoDateTimeSchema,
    state: opportunityEventReminderStateSchema,
    handledAt: isoDateTimeSchema.nullable(),
    channels: z.array(opportunityEventReminderChannelSchema),
  })
  .refine((reminder) => (reminder.state === 'sent') === reminder.channels.length > 0, {
    path: ['channels'],
    message: 'channels is non-empty exactly when the reminder was sent',
  });
export type OpportunityEventReminder = z.infer<typeof OpportunityEventReminderSchema>;

export const OpportunityEventSchema = z.object({
  id: z.string().uuid(),
  opportunityId: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  allDay: z.boolean(),
  /** UTC instants ("Z"); `endsAt` is exclusive. */
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  timeZone: z.string(),
  /**
   * The date of an all-day Event, computed by the server in `timeZone`; `null`
   * for a timed one. A calendar places an all-day Event by this, whatever the
   * reader's own zone.
   */
  allDayDate: calendarDateSchema.nullable(),
  reminder: OpportunityEventReminderSchema.nullable(),
  createdBy: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});
export type OpportunityEvent = z.infer<typeof OpportunityEventSchema>;

export const OpportunityEventResponseSchema = dataEnvelope(OpportunityEventSchema);
export const OpportunityEventListResponseSchema = dataEnvelope(z.array(OpportunityEventSchema));

/**
 * `GET /calendar/events`. `from` is inclusive and `to` exclusive; an Event is
 * in the answer when it overlaps the range. `scope` absent = the caller's
 * default, and the server decides what is honoured: `all` asked by a caller
 * confined to some Organizations is answered as `mine`, not refused.
 *
 * Write the instants in UTC (`Date#toISOString`): a `+` of an offset in a
 * query string that is not percent-encoded arrives as a space.
 */
export const CalendarEventsQuerySchema = z
  .object({
    from: eventInstantSchema,
    to: eventInstantSchema,
    scope: calendarScopeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const span = Date.parse(value.to) - Date.parse(value.from);
    if (span <= 0) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'The range ends after it starts' });
    } else if (span > CALENDAR_EVENTS_MAX_RANGE_DAYS * DAY_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `The range is at most ${CALENDAR_EVENTS_MAX_RANGE_DAYS} days`,
      });
    }
  });
export type CalendarEventsQuery = z.infer<typeof CalendarEventsQuerySchema>;

/** What a calendar draws and nothing more — deliberately no description. */
export const CalendarEventSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  allDay: z.boolean(),
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  allDayDate: calendarDateSchema.nullable(),
  hasReminder: z.boolean(),
  opportunity: z.object({
    id: z.string().uuid(),
    number: z.string(),
    title: z.string(),
    assignee: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
    /**
     * `specs/209-quote-led-crm/` research R-13 — the quote an active quote's Opportunity belongs
     * to, so the calendar leads to the quote page; omitted otherwise (FR-003).
     */
    /** As on the summary: `id` only for a reader who may open quotes. */
    quoteRequest: z.object({ id: z.string().uuid().optional(), businessId: z.string() }).optional(),
  }),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

/**
 * `scope` is the one applied and `scopes` the ones this caller may ask for;
 * `truncated` says more than `CALENDAR_EVENTS_MAX_RESULTS` Events matched and
 * the first by `startsAt`, then `id`, were returned.
 */
export const CalendarEventsMetaSchema = z.object({
  scope: calendarScopeSchema,
  scopes: z.array(calendarScopeSchema).min(1),
  truncated: z.boolean(),
});
export type CalendarEventsMeta = z.infer<typeof CalendarEventsMetaSchema>;

export const CalendarEventsResponseSchema = z.object({
  data: z.array(CalendarEventSchema),
  meta: CalendarEventsMetaSchema,
});
export type CalendarEventsResponse = z.infer<typeof CalendarEventsResponseSchema>;

// ---------------------------------------------------------------------------
// §14 Quote-led mode (`specs/209-quote-led-crm/` contracts/admin-api.md §2)
// ---------------------------------------------------------------------------

/**
 * A quote trigger's code: a string, not an enum, so another module mints one without a
 * contracts change (the capability-key precedent).
 */
export const quoteTriggerCodeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/, 'Trigger code must be snake_case, start with a letter, at most 64 characters');

/**
 * Where a quote stands with its Opportunity: `off` while quote-led mode is off; `none` for a
 * quote with no pairing (one created before the mode); otherwise the pairing's state.
 */
export const quoteLedPairingStateSchema = z.enum([
  'off',
  'none',
  'created',
  'pending',
  'failed',
  'skipped',
  'abandoned',
  'detached',
]);
export type QuoteLedPairingState = z.infer<typeof quoteLedPairingStateSchema>;

/**
 * `GET /crm/quote-requests/:quoteRequestId/pairing`. `legacy` marks a pre-mode 1:1 link
 * (research R-14, H-10). Strict: no reply ever carries the pairing's stored error.
 */
export const QuoteLedPairingSchema = z
  .object({
    state: quoteLedPairingStateSchema,
    opportunityId: z.string().uuid().optional(),
    legacy: z.literal(true).optional(),
  })
  .strict();
export type QuoteLedPairing = z.infer<typeof QuoteLedPairingSchema>;
export const QuoteLedPairingResponseSchema = dataEnvelope(QuoteLedPairingSchema);

/** One trigger the mapping screen offers: a built-in one, or one another module registered. */
export const QuoteTriggerSchema = z
  .object({
    code: quoteTriggerCodeSchema,
    /** In the reader's language. */
    label: z.string(),
    /** The module that registered it. */
    owner: z.string(),
    builtIn: z.boolean(),
  })
  .strict();
export type QuoteTrigger = z.infer<typeof QuoteTriggerSchema>;

/** One trigger → stage row. A trigger mapped to nothing has no row (FR-040). */
export const QuoteTriggerMappingSchema = z
  .object({
    triggerCode: quoteTriggerCodeSchema,
    opportunityStatusCode: opportunityStatusCodeSchema,
  })
  .strict();
export type QuoteTriggerMapping = z.infer<typeof QuoteTriggerMappingSchema>;

/** `GET /crm/quote-trigger-mappings` (and the `PUT`'s reply). */
export const QuoteTriggerMappingsSchema = z
  .object({
    triggers: z.array(QuoteTriggerSchema),
    mappings: z.array(QuoteTriggerMappingSchema),
  })
  .strict();
export type QuoteTriggerMappings = z.infer<typeof QuoteTriggerMappingsSchema>;
export const QuoteTriggerMappingsResponseSchema = dataEnvelope(QuoteTriggerMappingsSchema);

/** `PUT /crm/quote-trigger-mappings` — replaces the whole set. */
export const SetQuoteTriggerMappingsRequestSchema = z
  .object({ mappings: z.array(QuoteTriggerMappingSchema).max(500) })
  .strict();
export type SetQuoteTriggerMappingsRequest = z.infer<typeof SetQuoteTriggerMappingsRequestSchema>;

// ---------------------------------------------------------------------------
// Events (`contracts/events-and-ports.md` §1)
// ---------------------------------------------------------------------------

/**
 * The `eventId` / `occurredAt` envelope every in-process event carries. Spelled
 * structurally because this package may not import the platform's `EventBase`;
 * the two are the same shape.
 */
interface CrmEventEnvelope {
  eventId: string;
  occurredAt: string;
}

export type OpportunityStatusEventKind = 'fromToBefore' | 'fromBefore' | 'fromToAfter' | 'toAfter';

/**
 * The concrete name of one of the four templated status events. Statuses are
 * configured at runtime, so the names are not known at compile time — this is
 * the one place the scheme is written, for the emitter and every subscriber.
 */
export function opportunityStatusEventName(
  kind: OpportunityStatusEventKind,
  p: { from?: string; to?: string },
): string {
  switch (kind) {
    case 'fromToBefore':
      return `crm.opportunity.status.from_${p.from}_to_${p.to}.before`;
    case 'fromBefore':
      return `crm.opportunity.status.from_${p.from}.before`;
    case 'fromToAfter':
      return `crm.opportunity.status.from_${p.from}_to_${p.to}.after`;
    case 'toAfter':
      return `crm.opportunity.status.to_${p.to}.after`;
  }
}

/** The fixed event names CRM emits. */
export const CRM_EVENTS = {
  STATUS_CHANGED: 'crm.opportunity.status_changed.v1',
  CREATED: 'crm.opportunity.created.v1',
  CLOSED: 'crm.opportunity.closed.v1',
  ASSIGNED: 'crm.opportunity.assigned.v1',
  DOCUMENT_LINKED: 'crm.opportunity.document_linked.v1',
  /** `specs/209-quote-led-crm/` (AQ-1 = A) — the true stage kind and cause, beside v1. */
  STATUS_CHANGED_V2: 'crm.opportunity.status_changed.v2',
  /** `specs/209-quote-led-crm/` (AQ-1 = A) — `outcome` may be `closed`, beside v1. */
  CLOSED_V2: 'crm.opportunity.closed.v2',
} as const;

export interface OpportunityStatusActor {
  kind: 'admin' | 'system';
  adminUserId?: string;
}

/** @deprecated since 0.116.0; use {@link OpportunityStageTransitionCause} instead. */
export type OpportunityTransitionCause = 'manual' | 'order_status' | 'system';

/** Payload of the four templated status events, and what a guard is handed. */
export interface OpportunityStatusEvent extends CrmEventEnvelope {
  opportunityId: string;
  organizationId: string;
  salesChannelId: string | null;
  from: string;
  to: string;
  /** The legacy projection of {@link fromStageKind} (`closed` reads as `lost`). */
  fromKind: OpportunityStatusKind;
  /** The legacy projection of {@link toStageKind} (`closed` reads as `lost`). */
  toKind: OpportunityStatusKind;
  actor: OpportunityStatusActor;
  /** The legacy projection of {@link stageCause} (`quote_trigger` reads as `system`). */
  cause: OpportunityTransitionCause;
  causeOrderId?: string;
  reason: string | null;
  /** `specs/209-quote-led-crm/` — the true kind of the stage left. */
  fromStageKind: OpportunityStageKind;
  /** `specs/209-quote-led-crm/` — the true kind of the stage entered. */
  toStageKind: OpportunityStageKind;
  /** `specs/209-quote-led-crm/` — the true cause. */
  stageCause: OpportunityStageTransitionCause;
  /** The quote whose progress moved the Opportunity, with `stageCause` `quote_trigger`. */
  causeQuoteRequestId?: string;
  /** The trigger code that moved it, with `stageCause` `quote_trigger`. */
  causeTrigger?: string;
}

// ---------------------------------------------------------------------------
// Events offered to outbound webhooks (`contracts/events-and-ports.md` §6)
// ---------------------------------------------------------------------------
//
// The webhook delivery bridge serialises an event whole, so for these three
// **the event payload is the webhook payload** — a public, versioned contract.
// Each has a strict schema, the payload type is inferred from it (one
// definition), and a test holds every event the module emits to it. Adding a
// field is a reviewed change here; removing or renaming one is a new `.v2`
// event offered beside the old. No description, title, note or message is in
// any of them: `reason` is the short text somebody typed for one transition.

const webhookEventEnvelopeShape = {
  eventId: z.string().min(1),
  occurredAt: isoDateTimeSchema,
};

/** Payload of `crm.opportunity.status_changed.v1`. */
export const OpportunityStatusChangedEventV1Schema = z
  .object({
    ...webhookEventEnvelopeShape,
    opportunityId: z.string().uuid(),
    number: z.string().min(1),
    /** Always present — what lets a subscription bound to one Organization receive only its own events. */
    organizationId: z.string().uuid(),
    salesChannelId: z.string().uuid().nullable(),
    from: z.string().min(1),
    to: z.string().min(1),
    fromKind: opportunityStatusKindSchema,
    toKind: opportunityStatusKindSchema,
    actor: z
      .object({ kind: z.enum(['admin', 'system']), adminUserId: z.string().uuid().optional() })
      .strict(),
    cause: z.enum(['manual', 'order_status', 'system']),
    /** The Order whose status caused the move, when `cause` is `order_status`. */
    causeOrderId: z.string().uuid().optional(),
    reason: z.string().max(2000).nullable(),
  })
  .strict();
export type OpportunityStatusChangedEvent = z.infer<typeof OpportunityStatusChangedEventV1Schema>;

/** Payload of `crm.opportunity.created.v1`. */
export const OpportunityCreatedEventV1Schema = z
  .object({
    ...webhookEventEnvelopeShape,
    opportunityId: z.string().uuid(),
    number: z.string().min(1),
    organizationId: z.string().uuid(),
    source: opportunitySourceSchema,
  })
  .strict();
export type OpportunityCreatedEvent = z.infer<typeof OpportunityCreatedEventV1Schema>;

/**
 * Payload of `crm.opportunity.closed.v1` — one event for won and lost, told
 * apart by `outcome`.
 */
export const OpportunityClosedEventV1Schema = z
  .object({
    ...webhookEventEnvelopeShape,
    opportunityId: z.string().uuid(),
    organizationId: z.string().uuid(),
    outcome: opportunityClosedKindSchema,
    /** The Opportunity's effective value when it closed; `null` when it has none. */
    value: z.string().nullable(),
    currency: currencyCodeSchema,
  })
  .strict();
export type OpportunityClosedEvent = z.infer<typeof OpportunityClosedEventV1Schema>;

/**
 * Payload of `crm.opportunity.status_changed.v2` (`specs/209-quote-led-crm/` AQ-1 = A) — v1 with
 * the true stage kinds and cause. Emitted for every transition beside v1, whatever the mode.
 */
export const OpportunityStatusChangedEventV2Schema = OpportunityStatusChangedEventV1Schema.omit({
  fromKind: true,
  toKind: true,
  cause: true,
})
  .extend({
    fromKind: opportunityStageKindSchema,
    toKind: opportunityStageKindSchema,
    cause: opportunityStageTransitionCauseSchema,
    /** The quote whose progress caused the move, when `cause` is `quote_trigger`. */
    causeQuoteRequestId: z.string().uuid().optional(),
    /** The trigger code, when `cause` is `quote_trigger`. */
    causeTrigger: z.string().min(1).max(64).optional(),
    /**
     * Set when `reason` is withheld (`specs/209-quote-led-crm/` SEC-1 = A): a customer-caused
     * move carries `reason: null` and this code instead of the customer's text, which stays in
     * CRM.
     */
    reasonKind: z.enum(['customer_rejection', 'operator_cancellation', 'trigger']).optional(),
  })
  .strict();
export type OpportunityStatusChangedEventV2 = z.infer<typeof OpportunityStatusChangedEventV2Schema>;

/** Payload of `crm.opportunity.closed.v2` — v1 whose `outcome` may also be `closed`. */
export const OpportunityClosedEventV2Schema = OpportunityClosedEventV1Schema.omit({ outcome: true })
  .extend({ outcome: z.enum(['won', 'lost', 'closed']) })
  .strict();
export type OpportunityClosedEventV2 = z.infer<typeof OpportunityClosedEventV2Schema>;

/** The event types CRM offers to outbound webhooks, in the order they are offered. */
export const CRM_WEBHOOK_EVENT_TYPES = [
  CRM_EVENTS.STATUS_CHANGED,
  CRM_EVENTS.CREATED,
  CRM_EVENTS.CLOSED,
  CRM_EVENTS.STATUS_CHANGED_V2,
  CRM_EVENTS.CLOSED_V2,
] as const;

/** The strict schema of each offered event's payload, by event type. */
export const CRM_WEBHOOK_EVENT_SCHEMAS = {
  [CRM_EVENTS.STATUS_CHANGED]: OpportunityStatusChangedEventV1Schema,
  [CRM_EVENTS.CREATED]: OpportunityCreatedEventV1Schema,
  [CRM_EVENTS.CLOSED]: OpportunityClosedEventV1Schema,
  [CRM_EVENTS.STATUS_CHANGED_V2]: OpportunityStatusChangedEventV2Schema,
  [CRM_EVENTS.CLOSED_V2]: OpportunityClosedEventV2Schema,
} as const;

/** Payload of `crm.opportunity.assigned.v1`. */
export interface OpportunityAssignedEvent extends CrmEventEnvelope {
  opportunityId: string;
  organizationId: string;
  assignedAdminUserId: string | null;
  previousAdminUserId: string | null;
}

/** Payload of `crm.opportunity.document_linked.v1`. */
export interface OpportunityDocumentLinkedEvent extends CrmEventEnvelope {
  opportunityId: string;
  organizationId: string;
  documentKind: OpportunityDocumentKind;
  documentId: string;
  linkSource: OpportunityLinkSource;
}

// ---------------------------------------------------------------------------
// The guard registry (`contracts/events-and-ports.md` §3)
// ---------------------------------------------------------------------------

/** Thrown by a guard to refuse a transition; the message is what the Sales Rep reads. */
export class OpportunityTransitionVetoError extends Error {
  constructor(
    message: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(message);
    this.name = 'OpportunityTransitionVetoError';
  }
}

export interface OpportunityTransitionGuard {
  /** The contributing module — required; an absent owner's guard is skipped. */
  readonly ownerModuleId: string;
  /** Omit a field to match any status. `{}` matches every transition. */
  readonly match: { readonly from?: string; readonly to?: string };
  /** Throw `OpportunityTransitionVetoError` to refuse. Anything else thrown is a 500. */
  guard(event: OpportunityStatusEvent): void | Promise<void>;
}

/**
 * Container name: `opportunityTransitionGuardRegistry`. Owner: `crm`.
 *
 * The registry a module pushes an {@link OpportunityTransitionGuard} into.
 *
 * A **contribution seam**: registered ungated (a plain `ctx.di.register`),
 * pushed into from a contribution-only boot hook, declared by the contributor
 * as a `contributes-to` edge. A boot hook that resolved a gated port would stop
 * the backend from starting whenever CRM was switched off.
 *
 * **Owner off:** no transition can happen, so no guard runs.
 *
 * **Enumeration policy: skipped while the contributing module is absent.** CRM
 * skips a guard whose `ownerModuleId` is not effectively present at dispatch —
 * a switched-off module does not veto.
 */
export interface OpportunityTransitionGuardRegistryPort {
  register(guard: OpportunityTransitionGuard): void;
  /** Contributing modules, in registration order — for diagnostics and composition tests. */
  owners(): readonly string[];
}

// ---------------------------------------------------------------------------
// Published ports (`contracts/events-and-ports.md` §4)
// ---------------------------------------------------------------------------

/** An Opportunity as it crosses a module boundary — a plain shape, never the entity. */
export interface OpportunityRecord {
  id: string;
  number: string;
  title: string;
  organizationId: string;
  customerAccountId: string | null;
  salesChannelId: string | null;
  statusCode: string;
  /** The legacy projection of {@link stageKind} (`closed` reads as `lost`). */
  statusKind: OpportunityStatusKind;
  /**
   * `specs/209-quote-led-crm/` — the stage's true kind. Always filled by `crm`; optional on the
   * type so a consumer's test double still compiles (the R-21.4 precedent).
   */
  stageKind?: OpportunityStageKind;
  /**
   * The quote this Opportunity belongs to in quote-led mode (`specs/209-quote-led-crm/`
   * FR-032a): set only while the mode is on and the Opportunity was created for that quote;
   * `null` otherwise. A consumer listing records beside the quote shows the quote only.
   */
  quoteRequestId?: string | null;
  /** The payer Organization (FR-016); `null` for every Opportunity not created in quote-led mode. */
  payerOrganizationId?: string | null;
  assignedAdminUserId: string | null;
  value: string | null;
  valueMode: OpportunityValueMode;
  currency: string;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * The operator-defined field values (User Story 15), keyed by definition key
   * — the bag `opportunityCommandPort.setCustomFieldValues` writes
   * (`specs/186-aggregate-ports/` R-8). Always filled by `crm`; optional on the
   * type so a record built by a consumer's test double before 0.113.0 still
   * compiles (research R-21.4).
   */
  customFieldValues?: Record<string, unknown>;
}

/**
 * Container name: `opportunityReadPort`. Owner: `crm`.
 *
 * Reading Opportunities from another module.
 *
 * Reads run under the **caller's** ambient tenant context.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`.
 */
export interface OpportunityReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`, loaded for the
   * Opportunities the caller's scope returned and no other; absent or empty,
   * the answer is exactly what it was without it. The same holds for
   * {@link findByDocument}, {@link listOpenForOrganization}, {@link findByIds}
   * and {@link search}.
   */
  findById(id: string, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OpportunityRecord> | null>;
  findByDocument(
    kind: OpportunityDocumentKind,
    documentId: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OpportunityRecord> | null>;
  listOpenForOrganization(
    organizationId: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OpportunityRecord>[]>;
  /**
   * The Opportunities of `ids` in the caller's tenant scope, in no particular
   * order — a missing or malformed id is simply absent. One query for a page of
   * references (`specs/165-task-management/` R-5). Checks no permission: the
   * caller checks `crm:read`, as for every other method.
   */
  findByIds(ids: readonly string[], options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OpportunityRecord>[]>;
  /**
   * Opportunities in the caller's tenant scope whose number or title contains
   * `q` (case-insensitively; every one for an empty `q`), newest first, at most
   * `limit` (≤ 20) — the Opportunities group of the `@@` list and the Tasks
   * link picker (R-5, R-16).
   */
  search(query: OpportunitySearchQuery, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OpportunityRecord>[]>;
  /**
   * A status's name in `language` — any enabled translation language (issue
   * #2557; English and Polish only before 0.116.0) — by this module's own rule,
   * the order every operator-entered name follows: the operator's name in that
   * language, else one stored for the same primary language, else the status's
   * default name, else its English name, else the code (a status the workflow
   * no longer holds). Published for issue #455, so that a
   * module showing a linked Opportunity names its status as `crm` does rather
   * than showing `statusCode`. Reads no Opportunity, so it checks no
   * permission.
   */
  statusName(code: string, language: TranslationLanguage): Promise<string>;
  /**
   * The notes written on the Opportunities in the caller's tenant scope, one
   * page at a time, oldest first — for a cross-record notes list or an export
   * (issue #1905). Narrowed by Organization, author and creation time, all
   * optional and combined with *and*. A note is a `note` comment that has not
   * been deleted; the internal **messages** of an Opportunity are not notes
   * and are never listed.
   *
   * The reach is the one every other method has: the caller's ambient tenant
   * scope, so a note of an Opportunity whose Organization the caller may not
   * reach is absent, as one that does not exist is — a sales representative
   * sees the notes of the Organizations their scope reaches. A malformed
   * `organizationId` or `authorAdminUserId` selects nothing. A `cursor` this
   * port did not issue, or an invalid `Date`, is refused with 422
   * `VALIDATION_FAILED`. Checks no permission: the caller checks `crm:read`.
   */
  listNotes(query: OpportunityNoteQuery): Promise<OpportunityNotePage>;
}

/** What `OpportunityReadPort.search` is asked. */
export interface OpportunitySearchQuery {
  q?: string;
  /** At most {@link OPPORTUNITY_READ_PORT_SEARCH_MAX}. */
  limit: number;
}

/** The most Opportunities one `OpportunityReadPort.search` answers. */
export const OPPORTUNITY_READ_PORT_SEARCH_MAX = 20;

/** A note on an Opportunity as it crosses a module boundary — a plain shape, never the entity. */
export interface OpportunityNoteRecord {
  id: string;
  opportunityId: string;
  /** The Opportunity's Organization — a note has none of its own. */
  organizationId: string;
  /** Who wrote it; `name` is `''` for an administrator `admin_users` no longer knows. */
  author: { id: string; name: string };
  /** The text as stored, reference tokens included. */
  body: string;
  createdAt: Date;
  /** When its author last edited it; `null` for a note never edited. */
  editedAt: Date | null;
  /** Its `opportunity_note` custom-field values (issue #2005), every key as stored; `{}` for none. */
  customFieldValues: Record<string, unknown>;
}

/** What `OpportunityReadPort.listNotes` is asked. */
export interface OpportunityNoteQuery {
  /** Only the notes of this Organization's Opportunities. */
  organizationId?: string | undefined;
  /** Only the notes this administrator wrote. */
  authorAdminUserId?: string | undefined;
  /** Only notes created at or after this instant. */
  createdFrom?: Date | undefined;
  /** Only notes created strictly before this instant. */
  createdBefore?: Date | undefined;
  /** The previous page's `nextCursor`; absent or `null` for the first page. */
  cursor?: string | null | undefined;
  /** At most {@link OPPORTUNITY_READ_PORT_NOTES_MAX}; `0` answers an empty page. */
  limit: number;
}

/** One page of `OpportunityReadPort.listNotes`; `nextCursor` is `null` on the last. */
export interface OpportunityNotePage {
  items: OpportunityNoteRecord[];
  nextCursor: string | null;
}

/** The most notes one `OpportunityReadPort.listNotes` page answers. */
export const OPPORTUNITY_READ_PORT_NOTES_MAX = 100;

/** Why a requested transition did not happen. */
export const OPPORTUNITY_TRANSITION_REFUSALS = [
  'not_found',
  'unknown_status',
  'not_permitted',
  'vetoed',
] as const;
export type OpportunityTransitionRefusal = (typeof OPPORTUNITY_TRANSITION_REFUSALS)[number];

/**
 * What became of a requested transition — deliberately the shape of
 * `OrderTransitionOutcome`. `already_there` is not a refusal: the Opportunity
 * is where the caller wanted it and nothing was recorded.
 */
export type OpportunityTransitionOutcome =
  | { applied: true; from: string; to: string }
  | { applied: false; reason: 'already_there'; from: string }
  | { applied: false; reason: OpportunityTransitionRefusal; from: string | null; detail: string };

/** What `opportunityCommandPort.transition` is asked: the route's body. */
export interface OpportunityTransitionInput {
  to: string;
  reason?: string | null;
}

/**
 * Container name: `opportunityCommandPort`. Owner: `crm`
 * (`specs/186-aggregate-ports/`, D-293, issue #1827).
 *
 * The Opportunity aggregate's write port: each method runs one audited
 * Command, the one the admin route for the same operation runs, with the
 * ambient actor — an administrator inside an admin request (or under
 * `withSystemScopeActingFor`), the `system` actor under `withSystemScope` in a
 * worker. **No permission is checked** — the caller is the gate; never resolve
 * it for a customer-facing route. Call it after your own commit: each call is a
 * transaction of its own.
 *
 * What the route does beside its write happens here too: the domain events
 * (`crm.opportunity.created.v1`, `.assigned.v1`, `.document_linked.v1`, the
 * status events) dispatched on commit, the assignee's and the mentioned
 * people's notices, the value recalculation after a link changes or the mode
 * becomes `computed`, and — for a transition — the guards, the linked Orders
 * asked to follow, and the after-events.
 *
 * **Inputs and refusals are the admin route's.** Each input is the body the
 * route validates, parsed with the same schema — an invalid one is refused
 * `422 VALIDATION_FAILED` — and each refusal is the route's `HttpError` with
 * its `code`: `404 CRM_OPPORTUNITY_NOT_FOUND` for an unknown, malformed or
 * out-of-reach id, `422 CRM_ASSIGNEE_INVALID`, `422 CUSTOM_FIELD_VALUE_INVALID`,
 * `409 CRM_DOCUMENT_ALREADY_LINKED`, `422 CRM_LINK_ORGANIZATION_MISMATCH`, and
 * the others the routes answer. **`transition` is the exception** (FR-008): it
 * answers its refusals as an {@link OpportunityTransitionOutcome}, as the
 * removed `opportunityTransitionPort` did, so a caller answering a third party never
 * reads an HTTP error to learn that a guard vetoed the move.
 *
 * **`addComment` needs an ambient administrator.** A note or message has an
 * author, so under a bare `withSystemScope` it is refused `403 FORBIDDEN`, as
 * the route refuses a request with no administrator; a worker writes one under
 * `withSystemScopeActingFor(adminUserId, reason)`, which records that
 * administrator as author and actor. This is the one method that narrows
 * FR-005 ("callable from a worker with no administrator", research R-21.3).
 *
 * **Options** ({@link AggregateCommandOptions}): `expectedVersion` is honoured
 * by `update` and `setCustomFieldValues` — both run `crm.opportunity.update`,
 * whose route checks `If-Match` — and refused `409 VERSION_CONFLICT` when the
 * Opportunity has moved on; every other method ignores it, as its route has
 * no version rule. `source` is recorded as the audit entry's `callerSource`,
 * beside the actor; the create entry's `stateAfter.source` stays the
 * Opportunity's origin (`manual`, `order`, `quote_request`) whatever the caller
 * names (issue #2672 — before 0.116.0 the caller's code replaced it). `extensions`: `create`,
 * `update` and `setCustomFieldValues` run the hookable `crm.opportunity.create`
 * and `crm.opportunity.update` (`OPPORTUNITY_HOOKABLE_ACTIONS`,
 * `specs/193-admin-form-extensions/` FR-111) and forward it to the Command,
 * whose bus refuses a key no present hook module claims with
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Every other
 * method runs a Command that is not hookable and refuses any key itself, before
 * anything is read or written.
 *
 * **Not offered, deliberately**: attachments (an upload flow), Events and
 * their reminders, the retry and dismissal of a refused Order propagation, the
 * value recalculation, the follow flag of a link — sub-entities and
 * maintenance, each additive later. The status workflow, tags and order-status
 * mappings are configuration, not the aggregate.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`; nothing
 * half-executes. A consumer declares `crm` in `dependencies` (or as a
 * `nonBindingDependencies` `refuses-without` edge) and never wraps the call in a
 * bare `catch`.
 */
export interface OpportunityCommandPort {
  /** `crm.opportunity.create` — `POST /opportunities`. An absent `assignedAdminUserId` applies the default rule. */
  create(input: CreateOpportunityRequest, options?: AggregateCommandOptions): Promise<OpportunityRecord>;
  /**
   * `crm.opportunity.update` — `PATCH /opportunities/:id`; honours
   * `expectedVersion`. A patch whose every field equals the stored one writes
   * nothing: no audit entry, no version bump.
   */
  update(id: string, patch: UpdateOpportunityRequest, options?: AggregateCommandOptions): Promise<OpportunityRecord>;
  /**
   * `crm.opportunity.update`, values only — what the route's `PATCH` records
   * for a body of `customFieldValues` alone. `merge` runs under the
   * Opportunity's row lock, inside the Command; the caller validates inside it
   * (`CustomFieldValuePort.validateAndMerge`), and a refusal it throws
   * propagates unchanged and writes nothing. Honours `expectedVersion` as
   * `update` does, checked under the lock before `merge` runs. A merge that
   * answers the bag it was handed writes nothing: no audit entry, no version
   * bump, as the route's `PATCH` and `update` answer an edit that changes
   * nothing.
   */
  setCustomFieldValues(id: string, merge: CustomFieldMerge, options?: AggregateCommandOptions): Promise<OpportunityRecord>;
  /** `crm.opportunity.assign` — `POST /opportunities/:id/assign`; `null` unassigns, the same assignee writes nothing. */
  assign(id: string, input: { adminUserId: string | null }, options?: AggregateCommandOptions): Promise<OpportunityRecord>;
  /**
   * `crm.opportunity.transition` — `POST /opportunities/:id/transition`, the
   * guards and events included. A refusal is a value; a concurrent move
   * (`409 CRM_TRANSITION_CONFLICT`) and the module switched off are thrown.
   */
  transition(
    id: string,
    input: OpportunityTransitionInput,
    options?: AggregateCommandOptions,
  ): Promise<OpportunityTransitionOutcome>;
  /** `crm.opportunity.tag_set` — `PUT /opportunities/:id/tags`; replaces the whole set. */
  setTags(id: string, input: { tagIds: readonly string[] }, options?: AggregateCommandOptions): Promise<OpportunityRecord>;
  /** `crm.opportunity.link_add` — `POST /opportunities/:id/links`. */
  link(id: string, input: CreateOpportunityLinkRequest, options?: AggregateCommandOptions): Promise<OpportunityLink>;
  /** `crm.opportunity.link_remove` — `DELETE /opportunities/:id/links/:linkId`. */
  unlink(id: string, linkId: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * `crm.opportunity.note_add` or `.message_add`, by `kind` — `POST /opportunities/:id/comments`.
   * Needs an ambient administrator, the author: `403 FORBIDDEN` under a bare
   * `withSystemScope`; a worker calls it under `withSystemScopeActingFor`
   * (R-21.3 — narrows FR-005 for this method only). A note's
   * `customFieldValues` (issue #2005) are validated as the route validates
   * them — the administrator's rules, `required` included —, refused `422
   * CUSTOM_FIELD_VALUE_INVALID`, and written with the note; on a message a
   * non-empty bag is `422 VALIDATION_FAILED`.
   */
  addComment(
    id: string,
    input: CreateOpportunityCommentRequest,
    options?: AggregateCommandOptions,
  ): Promise<OpportunityComment>;
  /** `crm.opportunity.delete` — `DELETE /opportunities/:id`, its children with it. */
  delete(id: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * `specs/209-quote-led-crm/` FR-047 — fire quote trigger `trigger` for the quote's
   * Opportunity: runs `crm.opportunity.transition` with cause `quote_trigger` when the trigger
   * is mapped, the mode is on, the Opportunity was created for the quote and is open; otherwise
   * records the outcome and moves nothing. Never refused for an unknown pairing: answers
   * `{ outcome: 'no_pairing' }`. `trigger` is a code a module **registered** through
   * `quoteTriggerRegistry`, never a stage and never one of CRM's built-ins
   * ({@link BUILT_IN_QUOTE_TRIGGERS}, which fire only from the quote's own events): either is
   * refused `422 VALIDATION_FAILED` before anything is read.
   * **`reason` is stored, shown in the Opportunity's history and published** on the status
   * events and their webhooks: a caller MUST NOT pass text a customer wrote (a rejection's or
   * a message's words) — only its own operator-facing sentence.
   * **Owner off:** the seam fails closed (503 `MODULE_DISABLED`).
   */
  applyQuoteTrigger(
    quoteRequestId: string,
    trigger: string,
    options?: AggregateCommandOptions & { reason?: string | null },
  ): Promise<QuoteTriggerOutcome>;
}

/** What became of one {@link OpportunityCommandPort.applyQuoteTrigger} call. */
export type QuoteTriggerOutcome =
  | { outcome: 'applied'; opportunityId: string; to: string }
  | { outcome: 'unmapped' | 'ignored_closed' | 'mode_off' | 'no_pairing' }
  | { outcome: 'skipped'; opportunityId: string; code: string };

// ---------------------------------------------------------------------------
// Quote triggers (`specs/209-quote-led-crm/` contracts/events-and-ports.md §8)
// ---------------------------------------------------------------------------

/** Codes: {@link quoteTriggerCodeSchema} (§14). */
/** The triggers CRM derives from the quote's own events and record (research R-06). */
export const BUILT_IN_QUOTE_TRIGGERS = [
  'shared',
  'accepted',
  'converted',
  'rejected',
  'canceled',
  'draft_discarded',
  // `specs/219-quote-base-document/` (FR-030, research R-09) — the quote was closed as
  // superseded by the share of a quote derived from it.
  'superseded',
  'expired',
] as const;

/**
 * One trigger a module offered to the trigger mapping: its owner (a trigger whose owner is
 * absent is not listed), its code ({@link quoteTriggerCodeSchema}) and the i18n keys of its
 * name and description in the owner's bundle.
 */
export type RegisteredQuoteTrigger = Readonly<{
  ownerModuleId: string;
  code: string;
  labelKey: string;
  descriptionKey?: string;
}>;

/**
 * Container name: `quoteTriggerRegistry`. Owner: `crm`.
 *
 * A **contribution seam**, registered ungated, pushed into from a contribution-only boot hook
 * (as {@link OpportunityTransitionGuardRegistryPort}). A module fires its trigger through
 * {@link OpportunityCommandPort.applyQuoteTrigger}.
 *
 * **Enumeration policy: skipped while the contributing module is absent** — its stored mapping
 * row is kept.
 */
export interface QuoteTriggerRegistryPort {
  register(trigger: { ownerModuleId: string; code: string; labelKey: string; descriptionKey?: string }): void;
  /** The triggers whose owner is effectively present, in registration order. */
  list(): readonly RegisteredQuoteTrigger[];
}
