import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { retireResetTokens } from '../services/credential-withdrawal.js';

export interface ChangeCustomerAccountPasswordInput {
  readonly customerAccountId: string;
  /** The new password, hashed by the caller before the Command's transaction opens. */
  readonly passwordHash: string;
}

/**
 * `customer_account.change_password` (issue #2474) — a customer's change of
 * their own password, reached through `customerAuthService.changePassword`.
 *
 * The caller has checked the current password (inside the customer
 * authentication throttle) and hashed the new one before this runs, so the
 * transaction holds neither the throttle's round trip nor the hash. The Command
 * writes the hash, stamps `passwordSetAt` (issue #222) and retires the
 * account's outstanding reset tokens, and the Command Bus writes its one audit
 * entry on the same transaction. Ending the other sessions and the pending
 * logins is the caller's, after the commit.
 *
 * The entry has the shape the service wrote by hand before: the account by id,
 * the actor from the TenantContext, `stateBefore: null` and
 * `stateAfter: { via: 'self_service' }`. Never the e-mail address, a password
 * or a hash (`specs/conventions/audit-state.md`).
 */
export function makeChangeCustomerAccountPasswordCommand(input: ChangeCustomerAccountPasswordInput): Command<void> {
  return {
    action: 'customer_account.change_password',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const account = await em.findOne(CustomerAccount, { id: input.customerAccountId });
      if (!account) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Customer session required.');
      }
      account.passwordHash = input.passwordHash;
      await retireResetTokens(em, account.id);
      // Issue #222 — the holder proved the current password and chose the new
      // one, so the account has a password on record whatever it had before.
      account.passwordSetAt = new Date();
      await em.flush();
      return { result: undefined, before: null, after: { via: 'self_service' } };
    },
  };
}
