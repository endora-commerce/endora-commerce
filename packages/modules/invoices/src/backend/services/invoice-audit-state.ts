/**
 * What an `invoices` audit entry may say (`specs/conventions/audit-state.md`, D-288, #470).
 *
 * An `Invoice` is `@TransitivelyScoped` under its Organization, so the entries this module
 * writes — `invoice.issued`, `invoice.corrected` and `invoice.merge_reassign` — carry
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
  // Counts.
  'priceReductionLines',
  // `invoice.merge_reassign` (`specs/192-organization-merge/`): the merge, the merged-away
  // Organization and the ids of the invoices it moved, and how many.
  'mergeId',
  'loserId',
  'moved',
  'ids',
]);
