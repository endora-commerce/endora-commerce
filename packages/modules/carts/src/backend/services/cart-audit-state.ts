/**
 * What a `carts` entry in the platform audit log may say (`specs/conventions/audit-state.md`,
 * D-288, #470).
 *
 * A `Cart` is `@CustomerScoped`, so the entries this module writes to `audit_log_entries` —
 * every `cart.<action>` landed by `CartAuditService`, `cart.anonymized` and
 * `cart.merge_reassign` — carry state codes, booleans, ids and counts: never a rejection
 * reason, a line's product or quantity, an amount, or the cart's own customer account or
 * Organization. The typed cart-detail feed (`cart_audit_entries`) is a separate table and
 * not what this list governs.
 */

/**
 * Every top-level key a `carts` audit state may hold. Anything else is a value until
 * somebody classifies it on purpose — `cart-audit-sentinels.test.ts` holds every recorded
 * state to this list.
 */
export const CARTS_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // A cart or approval state code (`CartAuditService`: `fromState` / `toState`).
  'state',
  // `cart.anonymized`: whether a rejection reason was cleared, never the reason.
  'hadRejectedReason',
  // `cart.merge_reassign` (`specs/192-organization-merge/`): the merge, the merged-away
  // Organization and the ids of the carts it moved, and how many.
  'mergeId',
  'loserId',
  'moved',
  'ids',
  // `cart.approval_limit_set`: whether the Organization has a limit, and which of its fields changed.
  'isSet',
  'changedFields',
]);
