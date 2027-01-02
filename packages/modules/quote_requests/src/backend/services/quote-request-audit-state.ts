/**
 * What a Quote Request audit entry may say (issue #470, D-288;
 * `specs/conventions/audit-state.md`).
 *
 * The platform audit log is one global table read under `audit_log:read`
 * without Organization reach, so a Quote Request's entry carries **names and
 * structure**: status and decision codes, revision numbers, counts, ids of
 * global records and of its own basket, and the names of what changed. Its
 * custom-field values, a cancellation's reason, its line groups' names, the
 * addresses its PDF went to, its share validity in days and the customer it
 * belongs to (the tenant anchor) stay out.
 *
 * A party write (`quote_request.change_parties`, `.fill_parties`) records the
 * payer by id, the version and the names of the parties it changed: a move of
 * the branch or the contact is `changedFields: ['organizationId']` /
 * `['customerAccountId']`, never the ids (§2). A carry records its source by
 * type, id and document number, and each value it skipped by key and reason
 * code, never the field's label.
 *
 * Those values already live in stores the module owns and reads under the
 * quote's own reach: the revisions (lines, prices, notes, groups), the history
 * events (`canceled` with its reason, `pdf-sent` with its recipients,
 * `custom-field-carry-skipped`) and the quote row itself. Nothing reads them
 * back out of the audit log, so no further store is needed.
 */

/**
 * Every top-level key a Quote Request audit state may hold. Anything else is a
 * value until somebody classifies it on purpose —
 * `quote-request-audit-sentinels.test.ts` holds the recorded states to this
 * list.
 */
export const QUOTE_REQUEST_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // `specs/219-quote-base-document/` (FR-040) — the base quote's id and the share choice's code.
  'baseQuoteRequestId',
  'baseQuoteOnShare',
  // The closure of a base quote: when, and the derived quote that closed it, by id.
  'supersededAt',
  'supersededByQuoteRequestId',
  // Codes and numbers.
  'status',
  'hasReason',
  // The basket a request was turned into, and its size.
  'cartId',
  'itemCount',
  // Feature 205 — how many quote lines a conversion read (a count) and whether consolidation was
  // on, the setting as the conversion read it (a boolean; contract §3, Q-3).
  'quoteLineCount',
  'consolidateLines',
  'currentRevisionNumber',
  'revisionNumber',
  'decision',
  'salesChannelId',
  'assignedAdminUserId',
  // Feature 159 — the grouping's shape: one line count per group, in order.
  'groups',
  // Spec 208 (data-model §1.6) — how many separators and how many described
  // lines; never a title or a description.
  'separatorCount',
  'lineDescriptionCount',
  // What changed among the custom fields, by key; what a carry did, by key and reason code.
  'changedCustomFields',
  'customFieldCarry',
  // Feature 153 — the PDF: its template (a global id), language and how many it went to.
  'documentTemplateId',
  'templateId',
  'language',
  'recipientCount',
  'failedRecipientCount',
  // Price negotiation policy: a boolean and a code.
  'priceProposalsAllowed',
  'override',
  // A `quoteRequestCommandPort` caller's code, and the module id of a command hook that
  // assigned, are the entry's own `callerSource`, never a key of the state (issue #2672).
  // The names of what changed: the parties of a party write, `shareValidityDays` of a
  // create that set one (never the days).
  'changedFields',
  // `specs/192-quote-request-draft-share/` — the share: a boolean, a date and the version.
  'sharedWithCustomer',
  'expiresAt',
  'version',
  // Issue #3558 — a completed line: the line, its product and the variant set, by id.
  'itemId',
  'productId',
  'variantId',
  // `specs/199-quote-request-parties/` — the payer, another record, by id. The branch and the
  // contact are the quote's tenant anchor and are named in `changedFields` only.
  'payerOrganizationId',
  // `quote_request.merge_reassign`: the merge and the other Organization by id, and the requests moved.
  'mergeId',
  'loserId',
  'moved',
  'ids',
  // `specs/228-bulk-owner-reassignment/` (research R-12) — the selection action or hand-over a
  // reassignment was part of, by id. A single assignment carries none.
  'operationId',
]);

/**
 * The keys whose **code** values the redaction of an anonymised customer's history keeps on a
 * request's entries (issue #3914; `AuditRedactionTarget.keepKeys`), beyond the shapes it keeps for
 * every module. Every key an entry holds a code, a count or a list of names under; an older entry's
 * text under any other key is erased. `reason` is left out on purpose: it used to hold the text.
 */
export const QUOTE_REQUEST_AUDIT_REDACTION_KEEP_KEYS: readonly string[] = [
  'baseQuoteOnShare',
  'itemCount',
  'quoteLineCount',
  'currentRevisionNumber',
  'revisionNumber',
  'decision',
  'groups',
  'separatorCount',
  'lineDescriptionCount',
  'changedCustomFields',
  'language',
  'recipientCount',
  'failedRecipientCount',
  'override',
  'changedFields',
  'moved',
];

/**
 * `quote_request.cancel` — an administrator cancelling a request: whether a
 * reason was given, never the reason. The reason is on the request
 * (`cancellationReason`) and on its `canceled` history event.
 */
export function cancelAuditState(reason: string | null | undefined): Record<string, unknown> {
  return { status: 'Canceled', hasReason: typeof reason === 'string' && reason.length > 0 };
}

/** What a conversion seeded: the basket, its lines, the quote lines read and whether consolidation was on. */
export interface ConversionAuditFacts {
  cartId: string;
  /** Basket lines seeded (FR-030). */
  itemCount: number;
  /** Quote lines converted (`specs/205-quote-conversion-line-consolidation/` Q-3). */
  quoteLineCount: number;
  /** Whether consolidation was on: the setting as this conversion read it for the basket's channel. */
  consolidateLines: boolean;
}

function conversionAuditState(seeded: ConversionAuditFacts): Record<string, unknown> {
  return {
    cartId: seeded.cartId,
    itemCount: seeded.itemCount,
    quoteLineCount: seeded.quoteLineCount,
    consolidateLines: seeded.consolidateLines,
  };
}

/**
 * `quote_request.convert_to_order` — the customer's basket seeded from the request: the basket,
 * its size, the quote lines it was seeded from and whether consolidation was on (the setting as read).
 */
export function convertToOrderAuditState(seeded: ConversionAuditFacts): Record<string, unknown> {
  return conversionAuditState(seeded);
}

/**
 * `quote_request.prepare_customer_basket` — the owner's basket seeded from the
 * request: the basket and its size, and (feature 205) the quote lines it was
 * seeded from and whether consolidation was on (the setting as read). Not the owner: the customer
 * is the request's tenant anchor, and the entry's objectId leads to it for a
 * reader who may see the request.
 */
export function prepareBasketAuditState(seeded: ConversionAuditFacts & { customerAccountId: string }): Record<string, unknown> {
  return conversionAuditState(seeded);
}

/**
 * `specs/208-quote-line-editing/` (data-model §1.6) — what `quote_request.modify`
 * and `.create_on_behalf` say of the separators and the representative's
 * descriptions: how many, never a title or a description. The History reads
 * those from the revision snapshots.
 */
export function lineContentAuditCounts(
  separators: readonly unknown[],
  lines: readonly { readonly lineDescription?: string | null | undefined }[],
): { separatorCount: number; lineDescriptionCount: number } {
  return {
    separatorCount: separators.length,
    lineDescriptionCount: lines.filter((line) => (line.lineDescription ?? null) !== null).length,
  };
}
