/**
 * What a `pwa` audit entry may say (`specs/conventions/audit-state.md`, D-288, #470).
 *
 * A push preference and a push subscription are `@CustomerScoped`, so
 * `pwa.push_preference.update` and `pwa.merge_reassign` record booleans, ids and counts:
 * never a subscription's endpoint or keys, and never the customer account or Organization
 * the row belongs to.
 */

/**
 * Every top-level key a `pwa` audit state may hold. Anything else is a value until somebody
 * classifies it on purpose — `push-audit-sentinels.test.ts` holds every recorded state to
 * this list.
 */
export const PWA_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // `pwa.push_preference.update`: the two account-wide switches.
  'orderStatus',
  'quoteStatus',
  // `pwa.merge_reassign` (`specs/192-organization-merge/`): the merge, the merged-away
  // Organization and the ids of the rows it moved, and how many.
  'mergeId',
  'loserId',
  'moved',
  'ids',
]);
