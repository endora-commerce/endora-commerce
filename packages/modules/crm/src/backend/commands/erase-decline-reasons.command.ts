import { LockMode } from '@mikro-orm/postgresql';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { CrmOpportunityStatusHistory } from '../entities/crm-opportunity-status-history.entity.js';
import { eraseReasons } from './erase-personal-opportunity-texts.command.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const CRM_ERASE_DECLINE_REASONS_ACTION = 'crm.opportunity.erase_decline_reasons';

export interface EraseDeclineReasonsInput {
  readonly customerAccountId: string;
  /** The status changes that copied the reason this customer gave on their quote. */
  readonly statusHistoryIds: readonly string[];
  readonly erasure?: ErasureGrant | undefined;
}

/**
 * `crm.opportunity.erase_decline_reasons` — the reason an anonymised customer gave when declining a
 * quote, which the quote's Opportunity copied into its status history and change history (issue
 * #3914). It is the customer's own text, so it goes on every Opportunity, a company's included.
 * The status change stays. Idempotent; the audit entry holds a count.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13).
 */
export function makeEraseDeclineReasonsCommand(input: EraseDeclineReasonsInput): Command<number> {
  return {
    action: CRM_ERASE_DECLINE_REASONS_ACTION,
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    ...(input.erasure === undefined ? {} : { erasure: input.erasure }),
    run: async ({ em }) => {
      const rows = await em.find(
        CrmOpportunityStatusHistory,
        { id: { $in: [...input.statusHistoryIds] }, reason: { $ne: null } },
        { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE, disableIdentityMap: true },
      );
      await eraseReasons(em, rows);
      return rows.length > 0
        ? { result: rows.length, before: null, after: { statusChangeCount: rows.length } }
        : { result: 0, skipAudit: true };
    },
  };
}
