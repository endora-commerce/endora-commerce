import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  normalizeEmailAddress,
  type AuthSessionPort,
  type CustomerAuthenticationOrigin,
  type CustomerAuthenticationThrottlePort,
  type MfaLoginPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
// Feature 075, Phase C — a pure function over its argument, so it lives in the
// kernel rather than behind a gate that would answer 503 to "hash this string".
import { hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { recordAuditFromContext, type CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { makeRequestCustomerAccountPasswordResetCommand } from '../commands/customer-account-password-reset-request.command.js';
import { retireResetTokens, withdrawCustomerCredentials } from './credential-withdrawal.js';
import { CUSTOMER_THROTTLE_PROFILE } from './customer-authentication-throttle.js';
import { hashResetToken, stageResetToken } from './reset-token.js';

/**
 * Password reset flow (FR-045 / T119).
 *
 *   - request: always returns success regardless of account existence
 *     (account-enumeration defense). Issues a sha256-hashed token with a
 *     short TTL (1 hour) and retires every earlier unconsumed token of the
 *     account, so only the newest e-mail's link works. The raw token is
 *     returned for the email body. Requests are counted per folded e-mail
 *     address in the customer authentication throttle, known account or
 *     not, and refused with 429 once one address has asked too often.
 *     The storefront's request splits the two (issue #1422): it only counts
 *     (`countResetRequest`), and the queue consumer looks the address up and
 *     mints (`issueResetToken`).
 *   - request by account id (issue #2474): an operator's request for one
 *     account (`issueResetTokenForAccount`) is the
 *     `customer_account.password_reset_requested` Command, which mints the
 *     token and writes the one audit entry in a single transaction. It is
 *     counted in the same throttle, under the account's address, exactly as
 *     `requestReset` is.
 *   - confirm: validates token (one-shot, expiry), rehashes the new password,
 *     marks the token and every other outstanding token of the account
 *     consumed, then ends all of the account's sessions and withdraws the
 *     logins it had begun.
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
    /** Runs the operator's request by account id (`issueResetTokenForAccount`). */
    private readonly commandBus?: CommandBus,
  ) {}

  /** Returns the raw token only when the email matched a real account. Caller emails it. */
  async requestReset(
    email: string,
    context: CustomerAuthenticationOrigin = {},
  ): Promise<{ rawToken: string | null }> {
    // Folded like every other lookup on this table (see `normalizeEmailAddress`).
    // An unmatched address is indistinguishable from an unknown one here — the
    // method answers `{ rawToken: null }` to both — so a case-sensitive compare
    // silently denied a reset to exactly the accounts that most needed one.
    const folded = normalizeEmailAddress(email);
    if (!this.throttle) return this.issueToken(folded);
    let issued: { rawToken: string | null; customerAccountId?: string } = { rawToken: null };
    // Every request is counted, for an address nobody holds as much as for a
    // real one: the check answers `ok: false` whatever it did, so the counter
    // is never reset by a request and only its window forgets it.
    await this.throttle.verify(
      {
        factor: 'password_reset',
        account: folded,
        ...(context.knownDevice !== undefined ? { knownDevice: context.knownDevice } : {}),
      },
      async () => {
        issued = await this.issueToken(folded);
        return issued.customerAccountId === undefined
          ? { ok: false }
          : { ok: false, customerAccountId: issued.customerAccountId };
      },
    );
    return { rawToken: issued.rawToken };
  }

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
      // Never "successful", as in `requestReset`: only the end of the window clears it.
      async () => ({ ok: false }),
    );
  }

  /** Issue #1422 — the queue consumer's half: the lookup and the token, not counted. */
  async issueResetToken(email: string): Promise<{ rawToken: string | null }> {
    const { rawToken } = await this.issueToken(normalizeEmailAddress(email));
    return { rawToken };
  }

  /**
   * Issue #2474 — an operator's request for one account, by its id: the
   * `customer_account.password_reset_requested` Command, whose entry names the
   * actor of the current TenantContext. Counted in the customer authentication
   * throttle exactly as {@link requestReset} counts it — factor
   * `password_reset`, the account's folded address, never "successful" — so it
   * shares the budget with the holder's own requests, and a refusal (429)
   * reaches the caller before the Command runs. An id no live account has
   * answers `{ rawToken: null }` and is counted nowhere: there is no address
   * to count it under.
   */
  async issueResetTokenForAccount(customerAccountId: string): Promise<{ rawToken: string | null }> {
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
    let issued: { rawToken: string | null } = { rawToken: null };
    // As in `requestReset`: the check always answers `ok: false`, so only the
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

  private async issueToken(
    folded: string,
  ): Promise<{ rawToken: string | null; customerAccountId?: string }> {
    // command-coverage-ignore: issues a short-TTL, one-shot reset token for a
    // request by e-mail address — the storefront's own, rate-limited and
    // answered alike whether or not an account has the address; the actual
    // password change is audited at confirmReset (customer_account.password_reset).
    // An operator's request by account id is not this path: it runs as the
    // customer_account.password_reset_requested Command.
    const em = this.emFactory();
    const customer = await em.findOne(CustomerAccount, {
      email: folded,
      deletedAt: null,
    });
    if (!customer) return { rawToken: null };

    const rawToken = await stageResetToken(em, customer.id);
    await em.flush();
    return { rawToken, customerAccountId: customer.id };
  }

  async confirmReset(rawToken: string, newPassword: string): Promise<void> {
    const em = this.emFactory();
    const token = await em.findOne(PasswordResetToken, { tokenHash: hashResetToken(rawToken) });
    if (!token || token.consumedAt || token.expiresAt.getTime() <= Date.now()) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Reset token is invalid or has expired.',
      );
    }
    const customer = await em.findOne(CustomerAccount, { id: token.customerAccountId });
    if (!customer) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Associated account no longer exists.',
      );
    }
    customer.passwordHash = await hashPassword(newPassword);
    // Issue #222 — the holder proved control of the address and chose the
    // password themselves, so the account has one on record from here on. This
    // is also the one route into that state for an account federated sign-in
    // created: it never knew a current password to change.
    customer.passwordSetAt = new Date();
    token.consumedAt = new Date();
    await retireResetTokens(em, customer.id);
    if (this.auditLog) {
      recordAuditFromContext(this.auditLog, em, {
        action: 'customer_account.password_reset',
        objectType: 'customer_account',
        objectId: customer.id,
        stateBefore: null,
        stateAfter: { via: 'reset_token' },
      });
    }
    await em.flush();
    // Whoever redeems a token holds no session, so there is none to keep.
    await withdrawCustomerCredentials(this.sessions, this.getMfaLoginPort?.(), customer.id);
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
