/**
 * What an `invoices` audit entry may say (`specs/conventions/audit-state.md`, D-288, #470).
 *
 * An `Invoice` is `@TransitivelyScoped` under its Organization, so the entries this module
 * writes — `invoice.issued`, `invoice.corrected`, `invoice.merge_reassign`, for an automatic
 * invoice that waits for a return `invoice.auto_issue_deferred` and
 * `invoice.auto_issue_withdrawn`, and, for a debit
 * note, `debit_note.issued` — carry
 * document numbers, codes, ids of other records and counts: never an amount, a buyer's
 * name, tax id or address, a line's name, or the invoice's Organization anchor.
 */

/**
 * Every top-level key an `invoices` audit state may hold. Anything else is a value until
 * somebody classifies it on purpose — `invoice-audit-sentinels.test.ts` holds every
 * recorded state to this list.
 */
export const INVOICES_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // Document numbers and codes.
  'number',
  'kind',
  'chargeKinds',
  // Ids of other records.
  'orderId',
  'salesChannelId',
  'originalInvoiceId',
  // `debit_note.issued` (issue #2787, PR 3): the return case the note documents damages for.
  'returnCaseId',
  // `invoice.auto_issue_deferred` and `invoice.auto_issue_withdrawn` (issue #2903): the code of
  // the refusal the invoice still waits with, or the wait ended with.
  'reason',
  // Counts.
  'priceReductionLines',
  'lineCount',
  // `invoice.merge_reassign` (`specs/192-organization-merge/`): the merge, the merged-away
  // Organization and the ids of the invoices it moved, and how many.
  'mergeId',
  'loserId',
  'moved',
  'ids',
]);
