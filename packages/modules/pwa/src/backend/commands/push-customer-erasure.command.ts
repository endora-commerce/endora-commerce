import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { PushNotificationPreference } from '../entities/push-notification-preference.entity.js';
import { PushSubscription } from '../entities/push-subscription.entity.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const PWA_ERASE_FOR_ACCOUNT_ACTION = 'pwa.erase_for_account';

export interface ErasedPushRows {
  readonly deletedSubscriptions: number;
  readonly deletedPreferences: number;
}

/**
 * `pwa.erase_for_account` (issue #3935) — the push subscriptions and the push preferences of a customer
 * are deleted once the account is anonymised; the deliveries of a subscription go with it (the
 * foreign key cascades). The subscription of a device that nobody signed in on stays.
 *
 * Filed under the account, with counts only. Nothing to delete, no entry. The caller runs it in the
 * system scope: the rows belong to the account's organization, whoever runs the anonymisation.
 */
export function makeErasePushDataForAccountCommand(customerAccountId: string, erasure: ErasureGrant): Command<ErasedPushRows> {
  return {
    action: PWA_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      const result = {
        deletedSubscriptions: await em.nativeDelete(PushSubscription, { customerAccountId }),
        deletedPreferences: await em.nativeDelete(PushNotificationPreference, { customerAccountId }),
      };
      if (result.deletedSubscriptions + result.deletedPreferences === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
