/**
 * What a `credit_limits` audit entry may say (`specs/conventions/audit-state.md`, D-288, #470).
 *
 * A credit limit and its return top-ups are `@OrgScoped`, so `credit_limit.grant`,
 * `credit_limit.adjust`, `credit_limit.credit_from_return`, `credit_limit.refund_from_return`,
 * `credit_limit.refund_from_return_undone` and
 * `credit_limit.merge_reassign`
 * record field names, ids and counts: never an amount, a currency's value, or the
 * Organization the limit belongs to.
 */

/**
 * Every top-level key a `credit_limits` audit state may hold. Anything else is a value until
 * somebody classifies it on purpose — `credit-limit-audit-sentinels.test.ts` holds every
 * recorded state to this list.
 */
export const CREDIT_LIMITS_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // The names of what changed.
  'changedFields',
  // Ids of other records: the return case, and the reservation it lowered (issue #3377).
  'returnCaseId',
  'reservationId',
  // `credit_limit.merge_reassign` (`specs/192-organization-merge/`): the merge, the
  // merged-away Organization, which participation, and the ids of the rows it moved.
  'mergeId',
  'loserId',
  'part',
  'moved',
  'ids',
]);
