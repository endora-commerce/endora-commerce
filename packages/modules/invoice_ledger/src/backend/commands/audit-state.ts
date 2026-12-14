/**
 * What an `invoice_ledger` audit entry about a tenant-scoped row may say
 * (`specs/conventions/audit-state.md`, D-288, #470).
 *
 * A delivery is scoped through its invoice, and the client and document maps are
 * `@OrgScoped`, so `invoice_ledger.delivery.retry` and `invoice_ledger.merge_reassign` record
 * codes, ids and counts: never a delivery's error text, a vendor's document number or
 * remote id, the idempotency key, or an Organization anchor. The routing Commands write a
 * platform-global setting and are outside this list (§5).
 */

/**
 * Every top-level key those audit states may hold. Anything else is a value until somebody
 * classifies it on purpose — `audit-state.test.ts` holds every recorded state to this list.
 */
export const INVOICE_LEDGER_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // `invoice_ledger.delivery.retry`: codes from closed sets, and the configured credential's
  // code (operator configuration, never a secret).
  'status',
  'credentialCode',
  'environment',
  'ksefRouting',
  // `invoice_ledger.merge_reassign` (`specs/192-organization-merge/`): the merge, the
  // merged-away Organization, which participation, and the ids of the rows it moved.
  'mergeId',
  'loserId',
  'part',
  'moved',
  'ids',
]);
