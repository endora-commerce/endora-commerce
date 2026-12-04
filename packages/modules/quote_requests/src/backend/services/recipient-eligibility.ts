import type { CustomerAccountRecord } from '@endora-commerce/contracts';

/**
 * Who may receive a quote — `specs/199-quote-request-parties/` research R-05
 * (FR-004, FR-004b, PQ-1 = A), widening 192 FR-027. **The one rule** for the
 * share, the first response, `change_parties`, the contacts list and the
 * notification recipients.
 */

/**
 * `eligible`, or why not — the tokens of `RFQ_SHARE_CUSTOMER_UNAVAILABLE`:
 * gone, or outside the branch and its root (`not_member`); deleted or
 * anonymised (`inactive`); blocked from signing in (`blocked`); a member of
 * the root without roll-up (`no_rollup`).
 */
export type RecipientEligibility = 'eligible' | 'not_member' | 'inactive' | 'blocked' | 'no_rollup';

export type RecipientAccount = Pick<
  CustomerAccountRecord,
  'organizationId' | 'deletedAt' | 'anonymizedAt' | 'blockedAt' | 'subtreeRollupEnabled'
>;

/**
 * Eligible: a live member of the quote's branch, or a live member of the root
 * of its tree holding roll-up. An account of an Organization between them is
 * `not_member` (PQ-1 = A). The record is read without `activeOnly`, so a
 * deleted account says so. On a root's own quote `rootId` equals the branch,
 * and its members are branch members.
 */
export function recipientEligibility(
  account: RecipientAccount | null,
  quoteOrganizationId: string,
  rootId: string,
): RecipientEligibility {
  if (account === null) return 'not_member';
  const branchMember = account.organizationId === quoteOrganizationId;
  const rootMember = !branchMember && account.organizationId === rootId;
  if (!branchMember && !rootMember) return 'not_member';
  if (account.deletedAt != null || account.anonymizedAt != null) return 'inactive';
  if (account.blockedAt != null) return 'blocked';
  if (rootMember && !account.subtreeRollupEnabled) return 'no_rollup';
  return 'eligible';
}

/** The root of an Organization's tree, read where the caller's scope may not reach it. */
export type QuoteRootOf = (organizationId: string) => Promise<string>;

/**
 * {@link recipientEligibility} for a quote's contact when only the quote's Organization is at
 * hand (T030): the root is read only for an account outside the branch, so the common case —
 * a branch member — costs no lookup.
 */
export async function contactEligibility(
  account: RecipientAccount | null,
  quoteOrganizationId: string,
  rootOf: QuoteRootOf,
): Promise<RecipientEligibility> {
  if (account === null || account.organizationId === quoteOrganizationId) {
    return recipientEligibility(account, quoteOrganizationId, quoteOrganizationId);
  }
  return recipientEligibility(account, quoteOrganizationId, await rootOf(quoteOrganizationId));
}
