import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountMemberCommandPort, CustomerAccountReadPort, CustomerPasswordResetResult } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { Organization } from '../entities/organization.entity.js';
import { EmailVerificationToken } from '../entities/email-verification-token.entity.js';
import { recipientProofOf, verificationTokenHash } from './verification-token.js';
import {
  makeVerifyEmailCommand,
  VerificationTokenConsumed,
  verificationTokenRefused,
  type EmailVerificationJoinRequests,
  type EmailVerifiedOutcome,
  type VerifyEmailCommandInput,
} from '../commands/verify-email.command.js';

export type { EmailVerificationJoinRequests } from '../commands/verify-email.command.js';

/**
 * Email verification flow (T118).
 *
 * Redeems a raw token: looks up the matching EmailVerificationToken row by
 * sha256 hash and runs `organization.email_verified` (issue #2128), the one
 * Command that consumes the token under a row lock, stamps
 * CustomerAccount.emailVerifiedAt and submits the registrant's join request,
 * and on commit emits organization.verified.v1. It does not touch the
 * Organization status — moderation is that status's one writer (issue #1893).
 *
 * A link proves the address it was sent to and no other: once the account has
 * another address, the link is refused.
 *
 * A link followed again while it is still valid answers as the first time and
 * writes nothing: browsers and mail programs load a page twice, and the person
 * whose address is confirmed must not read that it is not.
 */
export interface EmailVerificationAccountPorts {
  /**
   * `customer_accounts`' published read (feature 075, Phase C). With
   * `customer_accounts` off the verification fails closed, which is the only
   * coherent answer for a flow whose whole subject is an account.
   */
  read: Pick<CustomerAccountReadPort, 'findById'>;
  /** The verification stamp as a child Command (`customerAccountMemberCommandPort.markEmailVerifiedCommand`). */
  commands: Pick<CustomerAccountMemberCommandPort, 'markEmailVerifiedCommand'>;
}

export interface EmailVerificationServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: { run<T>(command: Command<T>): Promise<T> };
  readonly accounts: EmailVerificationAccountPorts;
  /** Absent, confirming an address submits nothing. */
  readonly joinRequests?: EmailVerificationJoinRequests;
}

export class EmailVerificationService {
  constructor(private readonly deps: EmailVerificationServiceDeps) {}

  async verify(rawToken: string): Promise<EmailVerifiedOutcome> {
    const em = this.deps.emFactory();
    const tokenHash = verificationTokenHash(rawToken);
    // Read outside the transaction: the Organization the entry is recorded
    // against must be known before the Command is built, and a link that is
    // plainly spent is refused without opening one. The Command reads the
    // token again under its lock, which is what a concurrent click meets.
    const token = await em.findOne(EmailVerificationToken, { tokenHash });
    if (!token) throw verificationTokenRefused('Verification token is invalid or expired.');
    if (token.expiresAt.getTime() <= Date.now()) throw verificationTokenRefused('Verification token has expired.');

    const customer = await this.deps.accounts.read.findById(token.customerAccountId);
    if (!customer) throw verificationTokenRefused('Associated account was removed.');
    // Feature 026 US2 — Customer may have no Organization (post-026 schema).
    // Verification through this flow always carries an org today
    // (RegistrationService.registerOrganization always creates the pair),
    // but guard defensively in case a no-org Customer ever lands here.
    if (!customer.organizationId) throw verificationTokenRefused('Verification flow requires an Organization.');
    const organization = await em.findOne(Organization, { id: customer.organizationId });
    if (!organization) throw verificationTokenRefused('Associated organization was removed.');
    // The link proves the address it was sent to, which must be the account's own today:
    // for a link followed again and for one that a newer link retired as well.
    if (token.recipientProof !== recipientProofOf(rawToken, customer.email)) {
      throw verificationTokenRefused('Verification token was issued for another address.');
    }
    if (token.consumedAt) return alreadyVerified(customer, organization.id);

    try {
      return await this.#run({
        tokenId: token.id,
        customerAccountId: customer.id,
        provenEmail: customer.email,
        organizationId: organization.id,
      });
    } catch (err) {
      // The other of two clicks at once consumed the token first and has committed.
      if (!(err instanceof VerificationTokenConsumed)) throw err;
      const verified = await this.deps.accounts.read.findById(customer.id);
      if (!verified) throw err;
      return alreadyVerified(verified, organization.id);
    }
  }

  /**
   * Issue #3174 — a completed password reset proved an address: the person
   * opened a link sent to it. Verifies the account as its own verification link
   * would, and answers whether it did. An account that is verified already, was
   * removed or has another address by now is left alone.
   */
  async verifyFromPasswordReset(reset: CustomerPasswordResetResult): Promise<boolean> {
    if (reset.provenEmail === null) return false;
    const customer = await this.deps.accounts.read.findById(reset.customerAccountId);
    if (!customer || customer.deletedAt || customer.emailVerifiedAt || !customer.organizationId) return false;
    if (customer.email !== reset.provenEmail) return false;
    await this.#run({
      tokenId: null,
      customerAccountId: customer.id,
      provenEmail: reset.provenEmail,
      organizationId: customer.organizationId,
    });
    return true;
  }

  async #run(input: Omit<VerifyEmailCommandInput, 'now'>): Promise<EmailVerifiedOutcome> {
    const { organizationId, customerAccountId, verifiedAt } = await this.deps.commandBus.run(
      makeVerifyEmailCommand(
        {
          stamp: this.deps.accounts.commands,
          ...(this.deps.joinRequests ? { joinRequests: this.deps.joinRequests } : {}),
        },
        { ...input, now: new Date() },
      ),
    );
    return { organizationId, customerAccountId, verifiedAt };
  }

  /**
   * Test-only helper used by the `/api/v1/_test/latest-verification-token`
   * probe — exposes the most recent UNCONSUMED, unexpired token so integration
   * tests can complete the verification step without touching Mailhog.
   *
   * Returns null if no such token exists. Callers gate this behind an env
   * check so the probe is never exposed outside of tests.
   */
  async latestUnconsumedTokenId(): Promise<string | null> {
    const em = this.deps.emFactory();
    const row = await em.findOne(
      EmailVerificationToken,
      { consumedAt: null },
      { orderBy: { createdAt: 'desc' } },
    );
    return row?.id ?? null;
  }
}

/**
 * The first answer again, from the account's own stamp. An account without one
 * changed its address since, which this link does not confirm.
 */
function alreadyVerified(
  account: { readonly id: string; readonly emailVerifiedAt: Date | null },
  organizationId: string,
): EmailVerifiedOutcome {
  if (!account.emailVerifiedAt) throw new VerificationTokenConsumed();
  return { organizationId, customerAccountId: account.id, verifiedAt: account.emailVerifiedAt };
}
