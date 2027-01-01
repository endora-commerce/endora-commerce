import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { AvailabilityNotification } from '../entities/availability-notification.entity.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const AVAILABILITY_ERASE_FOR_ACCOUNT_ACTION = 'availability_notification.erase_for_account';

export interface ErasedAvailabilityRequests {
  readonly deletedRequests: number;
}

/**
 * `availability_notification.erase_for_account` (issue #3935) — the requests to be told when a product is back in stock that a
 * customer made while signed in are deleted once the account is anonymised, whatever their status.
 * A request that names only an address was made by a guest: it is matched by no account and stays.
 *
 * Filed under the account, with counts only. Nothing to delete, no entry. The caller runs it in the
 * system scope: the rows belong to the account's organization, whoever runs the anonymisation.
 */
export function makeEraseAvailabilityRequestsCommand(customerAccountId: string, erasure: ErasureGrant): Command<ErasedAvailabilityRequests> {
  return {
    action: AVAILABILITY_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      const result = {
        deletedRequests: await em.nativeDelete(AvailabilityNotification, { customerAccountId }),
      };
      if (result.deletedRequests === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
