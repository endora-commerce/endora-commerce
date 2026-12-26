import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { retireResetTokens } from '../services/credential-withdrawal.js';

export interface ConfirmCustomerAccountPasswordResetInput {
  readonly customerAccountId: string;
  /** The reset token the caller checked, by id — never the raw token or its hash. */
  readonly tokenId: string;
  /** The account's address when the caller checked the token against it. */
  readonly accountEmail: string;
  /** The new password, hashed by the caller before the Command's transaction opens. */
  readonly passwordHash: string;
}

/** The refusal of a token that cannot set a password, as `confirmReset` has always answered it. */
export function resetTokenRefusal(message = 'Reset token is invalid or has expired.'): HttpError {
  return new HttpError(400, ERROR_CODES.TOKEN_INVALID_OR_EXPIRED, message);
}

/**
 * `customer_account.password_reset` (issue #2474) — redeeming a password-reset
 * token, reached through `passwordResetService.redeemReset`.
 *
 * The caller has checked the token (known, unconsumed, unexpired, its account
 * present) and hashed the new password before this runs, so a refusal opens no
 * transaction and records nothing. The Command locks the account, then reads the
 * token again **under a row lock**, and refuses with the same 400 when another
 * redemption consumed it meanwhile, or when the account got another address: of
 * two at once the second waits, then finds the token consumed. The account comes
 * first here, in `customer_account.email_verified` and in a profile edit, so
 * none of them waits for another in a circle. Otherwise it writes the hash,
 * stamps `passwordSetAt` (issue #222),
 * consumes the token and retires the account's other outstanding tokens, and the
 * Command Bus writes its one audit entry on the same transaction. Ending the
 * account's sessions and pending logins is the caller's, after the commit.
 *
 * The entry has the shape the service wrote by hand before: the account by id,
 * the actor from the TenantContext — nobody, as the confirmation route
 * identifies nobody — `stateBefore: null` and `stateAfter: { via: 'reset_token' }`.
 * Never the e-mail address, the token, its hash, a password or a hash
 * (`specs/conventions/audit-state.md`).
 */
export function makeConfirmCustomerAccountPasswordResetCommand(
  input: ConfirmCustomerAccountPasswordResetInput,
): Command<void> {
  return {
    action: 'customer_account.password_reset',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const account = await em.findOne(
        CustomerAccount,
        { id: input.customerAccountId },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (!account) throw resetTokenRefusal('Associated account no longer exists.');
      // A change of the address that committed since the check ends the link.
      if (account.email !== input.accountEmail) throw resetTokenRefusal();
      const token = await em.findOne(
        PasswordResetToken,
        { id: input.tokenId },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (
        !token ||
        token.customerAccountId !== input.customerAccountId ||
        token.consumedAt ||
        token.expiresAt.getTime() <= Date.now()
      ) {
        throw resetTokenRefusal();
      }
      account.passwordHash = input.passwordHash;
      // Issue #222 — the holder proved control of the address and chose the
      // password themselves, so the account has one on record from here on. This
      // is also the one route into that state for an account federated sign-in
      // created: it never knew a current password to change.
      account.passwordSetAt = new Date();
      token.consumedAt = new Date();
      await retireResetTokens(em, account.id);
      await em.flush();
      return { result: undefined, before: null, after: { via: 'reset_token' } };
    },
  };
}
