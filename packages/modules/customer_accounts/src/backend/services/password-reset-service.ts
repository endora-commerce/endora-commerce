import type { EntityManager } from '@mikro-orm/postgresql';
import {
  isUuidShape,
  normalizeEmailAddress,
  type AuthSessionPort,
  type CustomerAuthenticationOrigin,
  type CustomerAuthenticationThrottlePort,
  type CustomerPasswordResetResult,
  type MfaLoginPort,
} from '@endora-commerce/contracts';
// Feature 075, Phase C — a pure function over its argument, so it lives in the
// kernel rather than behind a gate that would answer 503 to "hash this string".
import { hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import {
  makeConfirmCustomerAccountPasswordResetCommand,
  resetTokenRefusal,
} from '../commands/customer-account-confirm-password-reset.command.js';
import { makeRequestCustomerAccountPasswordResetCommand } from '../commands/customer-account-password-reset-request.command.js';
import { withdrawCustomerCredentials } from './credential-withdrawal.js';
import { CUSTOMER_THROTTLE_PROFILE } from './customer-authentication-throttle.js';
import { hashResetToken, resetRecipientProof, stageResetToken } from './reset-token.js';

/**
 * Password reset flow (FR-045 / T119).
 *
 *   - request by e-mail address, in two halves (issue #1422). The
 *     storefront's request only counts (`countResetRequest`): per folded
 *     address in the customer authentication throttle, known account or not,
 *     refused with 429 once one address has asked too often. The queue
 *     consumer looks the address up and mints (`issueResetToken`): a
 *     sha256-hashed token with a short TTL (1 hour), retiring every earlier
 *     unconsumed token of the account, so only the newest e-mail's link
 *     works. The raw token is returned for the email body, and an unknown
 *     address answers `{ rawToken: null }` (account-enumeration defense).
 *   - request by account id (issue #2474): an operator's request for one
 *     account (`issueResetTokenForAccount`) is the
 *     `customer_account.password_reset_requested` Command, which mints the
 *     token and writes the one audit entry in a single transaction. It is
 *     counted in the same throttle, under the account's address, exactly as
 *     `countResetRequest` counts.
 *   - confirm: validates token (one-shot, expiry) and rehashes the new
 *     password, then runs the `customer_account.password_reset` Command
 *     (issue #2474), which persists the hash and marks the token and every
 *     other outstanding token of the account consumed; then ends all of the
 *     account's sessions and withdraws the logins it had begun.
 */

export class PasswordResetService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `auth`'s session surface: a reset ends the sessions the old password minted. */
    private readonly sessions: AuthSessionPort,
    private readonly auditLog?: AuditPort,
    /** `mfa`'s login port, resolved lazily and absent while `mfa` is. */
    private readonly getMfaLoginPort?: () => MfaLoginPort | undefined,
    /** The customer authentication throttle; reset requests are counted in it. */
    private readonly throttle?: CustomerAuthenticationThrottlePort,
    /**
     * Runs the operator's request by account id (`issueResetTokenForAccount`)
     * and the confirmation (`confirmReset`) as Commands.
     */
    private readonly commandBus?: CommandBus,
  ) {}

  /**
   * Issue #1422 — the storefront request's half: count the folded address and
   * read nothing else. The account lookup and the token belong to
   * {@link issueResetToken}, which the queue consumer runs, so the request does
   * the same work for every address.
   */
  async countResetRequest(email: string, context: CustomerAuthenticationOrigin = {}): Promise<void> {
    if (!this.throttle) return;
    await this.throttle.verify(
      {
        factor: 'password_reset',
        account: normalizeEmailAddress(email),
        ...(context.knownDevice !== undefined ? { knownDevice: context.knownDevice } : {}),
      },
      // Every request is counted, for an address nobody holds as much as for a
      // real one: the check answers `ok: false`, so a request never resets the
      // counter and only the end of the window clears it.
      async () => ({ ok: false }),
    );
  }

  /** Issue #1422 — the queue consumer's half: the lookup and the token, not counted. */
  async issueResetToken(email: string): Promise<{ rawToken: string | null }> {
    // command-coverage-ignore: issues a short-TTL, one-shot reset token for a
    // request by e-mail address — the storefront's own, rate-limited and
    // answered alike whether or not an account has the address; the actual
    // password change is audited at confirmReset (customer_account.password_reset).
    // An operator's request by account id is not this path: it runs as the
    // customer_account.password_reset_requested Command.
    const em = this.emFactory();
    // Folded like every other lookup on this table: a case-sensitive compare
    // would silently deny a reset, since an unmatched address answers as an
    // unknown one does.
    const customer = await em.findOne(CustomerAccount, {
      email: normalizeEmailAddress(email),
      deletedAt: null,
    });
    if (!customer) return { rawToken: null };

    const rawToken = await stageResetToken(em, customer);
    await em.flush();
    return { rawToken };
  }

  /**
   * Issue #2474 — an operator's request for one account, by its id: the
   * `customer_account.password_reset_requested` Command, whose entry names the
   * actor of the current TenantContext. Counted in the customer authentication
   * throttle exactly as {@link countResetRequest} counts — factor
   * `password_reset`, the account's folded address, never "successful" — so it
   * shares the budget with the holder's own requests, and a refusal (429)
   * reaches the caller before the Command runs. An id no live account has
   * answers `{ rawToken: null }` and is counted nowhere: there is no address
   * to count it under.
   */
  async issueResetTokenForAccount(
    customerAccountId: string,
  ): Promise<{ rawToken: string | null; recipientEmail?: string }> {
    const commandBus = this.commandBus;
    if (!commandBus) throw new Error('PasswordResetService: issueResetTokenForAccount needs the Command Bus');
    if (!isUuidShape(customerAccountId)) return { rawToken: null };
    const customer = await this.emFactory().findOne(CustomerAccount, {
      id: customerAccountId,
      deletedAt: null,
    });
    if (!customer) return { rawToken: null };
    const run = () =>
      commandBus.run(makeRequestCustomerAccountPasswordResetCommand({ customerAccountId: customer.id }));
    if (!this.throttle) return run();
    let issued: { rawToken: string | null; recipientEmail?: string } = { rawToken: null };
    // As in `countResetRequest`: the check always answers `ok: false`, so only the
    // end of the window clears a request.
    await this.throttle.verify(
      { factor: 'password_reset', account: normalizeEmailAddress(customer.email) },
      async () => {
        issued = await run();
        return { ok: false, customerAccountId: customer.id };
      },
    );
    return issued;
  }

  /**
   * Owner ruling of 2026-12-09 — the audit entry for a reset request the
   * throttle refused, written by the queue consumer rather than the request:
   * the request reads no account, so only the consumer can tell whether one
   * has the address. One entry per queued job; the request side queues at most
   * one per address per delay. Not counted in the throttle.
   */
  async recordResetRequestThrottled(
    email: string,
    details: { readonly retryAfterSeconds: number },
  ): Promise<{ recorded: boolean }> {
    if (!this.auditLog) return { recorded: false };
    const customer = await this.emFactory().findOne(CustomerAccount, {
      email: normalizeEmailAddress(email),
      deletedAt: null,
    });
    if (!customer) return { recorded: false };
    // command-coverage-ignore: a throttled reset request changes no data; the throttle is decided in the reset-request queue consumer, which records it here.
    await this.auditLog.record({
      action: CUSTOMER_THROTTLE_PROFILE.auditActions.throttled,
      objectType: CUSTOMER_THROTTLE_PROFILE.objectType,
      objectId: customer.id,
      stateAfter: { factor: 'password_reset', retryAfterSeconds: details.retryAfterSeconds },
    });
    return { recorded: true };
  }

  /**
   * Issue #2474 — the `customer_account.password_reset` Command. The token is
   * checked and the new password hashed before the Command's transaction opens,
   * so a refusal (400 `TOKEN_INVALID_OR_EXPIRED`) writes nothing and records
   * nothing; the sessions and pending logins end after the commit. The answer
   * names the address the link proved (`CustomerPasswordResetPort`).
   */
  async redeemReset(rawToken: string, newPassword: string): Promise<CustomerPasswordResetResult> {
    const commandBus = this.commandBus;
    if (!commandBus) throw new Error('PasswordResetService: redeemReset needs the Command Bus');
    const em = this.emFactory();
    const token = await em.findOne(PasswordResetToken, { tokenHash: hashResetToken(rawToken) });
    if (!token || token.consumedAt || token.expiresAt.getTime() <= Date.now()) {
      throw resetTokenRefusal();
    }
    const customer = await em.findOne(CustomerAccount, { id: token.customerAccountId });
    if (!customer) throw resetTokenRefusal('Associated account no longer exists.');
    // The link belongs to the address it was sent to. A token without a proof was
    // issued before the column existed: it sets the password and proves nothing.
    const bound = token.recipientProof != null;
    if (bound && token.recipientProof !== resetRecipientProof(rawToken, customer.email)) {
      throw resetTokenRefusal();
    }
    const passwordHash = await hashPassword(newPassword);
    await commandBus.run(
      makeConfirmCustomerAccountPasswordResetCommand({
        customerAccountId: customer.id,
        tokenId: token.id,
        accountEmail: customer.email,
        passwordHash,
      }),
    );
    // After the commit. Whoever redeems a token holds no session, so there is none to keep.
    await withdrawCustomerCredentials(this.sessions, this.getMfaLoginPort?.(), customer.id);
    return { customerAccountId: customer.id, provenEmail: bound ? customer.email : null };
  }

  async confirmReset(rawToken: string, newPassword: string): Promise<void> {
    await this.redeemReset(rawToken, newPassword);
  }

  /** Test-only — returns the latest unconsumed token id for probe tests. */
  async latestUnconsumedTokenId(): Promise<string | null> {
    const em = this.emFactory();
    const row = await em.findOne(
      PasswordResetToken,
      { consumedAt: null },
      { orderBy: { createdAt: 'desc' } },
    );
    return row?.id ?? null;
  }
}
