import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { Comparison } from '../entities/comparison.entity.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const COMPARISONS_ERASE_FOR_ACCOUNT_ACTION = 'comparison.erase_for_account';

/**
 * `comparison.erase_for_account` (issue #3942) — a customer's comparisons are deleted once the account
 * is anonymised, so their share links stop resolving; the products in them go with the comparison (the
 * foreign key cascades). A visitor's comparison belongs to no account and stays.
 *
 * Filed under the account, with a count only. Nothing to delete, no entry. The caller runs it in the
 * system scope: the rows belong to the account's organization, whoever runs the anonymisation.
 */
export function makeEraseComparisonsForAccountCommand(
  customerAccountId: string,
  erasure: ErasureGrant,
): Command<{ readonly deletedComparisons: number }> {
  return {
    action: COMPARISONS_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      const result = { deletedComparisons: await em.nativeDelete(Comparison, { customerAccountId }) };
      if (result.deletedComparisons === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
