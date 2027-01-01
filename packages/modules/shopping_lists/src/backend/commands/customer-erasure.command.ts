import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { ShoppingList } from '../entities/shopping-list.entity.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION = 'shopping_list.erase_for_account';

/**
 * `shopping_list.erase_for_account` (issue #3942) — a customer's lists are deleted once the account is
 * anonymised, the default one too; the items go with their list (the foreign key cascades).
 *
 * Filed under the account, with a count only. Nothing to delete, no entry. The caller runs it in the
 * system scope: the rows belong to the account's organization, whoever runs the anonymisation.
 */
export function makeEraseShoppingListsForAccountCommand(
  customerAccountId: string,
  erasure: ErasureGrant,
): Command<{ readonly deletedLists: number }> {
  return {
    action: SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      const result = { deletedLists: await em.nativeDelete(ShoppingList, { customerAccountId }) };
      if (result.deletedLists === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
