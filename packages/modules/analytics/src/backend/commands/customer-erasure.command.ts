import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { AnalyticsEvent } from '../entities/analytics-event.entity.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const ANALYTICS_ERASE_FOR_ACCOUNT_ACTION = 'analytics_event.erase_for_account';

/** How many events one Command clears: the table can outgrow every other one. */
export const ERASURE_BATCH = 1000;

/**
 * `analytics_event.erase_for_account` (issue #3942) — once an account is anonymised its events stay for
 * the counts, without the account, the session and `properties`, which hold whatever the sender put in
 * them. At most {@link ERASURE_BATCH} events; the caller asks again until fewer come back.
 *
 * Filed under the account, with a count only. Nothing to clear, no entry. The caller runs it in the
 * system scope: the rows belong to the account's organization, whoever runs the anonymisation.
 */
export function makeEraseAnalyticsForAccountCommand(
  customerAccountId: string,
  erasure: ErasureGrant,
): Command<{ readonly clearedEvents: number }> {
  return {
    action: ANALYTICS_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      const events = await em.find(AnalyticsEvent, { customerAccountId }, { fields: ['id'], limit: ERASURE_BATCH });
      const result = { clearedEvents: events.length };
      if (events.length === 0) return { result, skipAudit: true };
      await em.nativeUpdate(
        AnalyticsEvent,
        { id: { $in: events.map((event) => event.id) } },
        { customerAccountId: null, sessionId: null, properties: null },
      );
      return { result, before: null, after: { ...result } };
    },
  };
}
