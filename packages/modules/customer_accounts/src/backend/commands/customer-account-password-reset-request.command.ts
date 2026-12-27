import type { Command } from '@endora-commerce/platform/commands';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { stageResetToken } from '../services/reset-token.js';

export interface RequestCustomerAccountPasswordResetInput {
  readonly customerAccountId: string;
}

/**
 * `customer_account.password_reset_requested` (issue #2474) — an operator's
 * password-reset request for one account, reached through
 * `passwordResetService.issueResetTokenForAccount`.
 *
 * Retires every earlier unconsumed token of the account and mints a new one on
 * the Command's transaction, so the token and the one audit entry the Command
 * Bus writes commit together. The entry has the shape the `customers` route
 * wrote by hand before: the account by id, the actor from the TenantContext,
 * and no state — the token is the caller's result and never reaches the audit
 * log. An id no live account has writes nothing (`skipAudit`) and answers
 * `{ rawToken: null }`.
 *
 * Throttling is the caller's: the service counts the request in the customer
 * authentication throttle around this Command, as `countResetRequest` does.
 */
export function makeRequestCustomerAccountPasswordResetCommand(
  input: RequestCustomerAccountPasswordResetInput,
): Command<{ rawToken: string | null; recipientEmail?: string }> {
  return {
    action: 'customer_account.password_reset_requested',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const account = await em.findOne(CustomerAccount, { id: input.customerAccountId, deletedAt: null });
      if (account === null) return { result: { rawToken: null }, skipAudit: true };
      const rawToken = await stageResetToken(em, account);
      await em.flush();
      return { result: { rawToken, recipientEmail: account.email }, before: null, after: null };
    },
  };
}
