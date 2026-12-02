import { createHash, randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { Organization } from '../entities/organization.entity.js';
import { EmailVerificationToken } from '../entities/email-verification-token.entity.js';
import type { OrganizationEventBus } from './registration-service.js';
import { recordAuditFromContext } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';

/**
 * Email verification flow (T118).
 *
 * Consumes a raw token, looks up the matching EmailVerificationToken row by
 * sha256 hash, marks it consumed (one-shot) and sets CustomerAccount.emailVerifiedAt.
 * Emits organization.verified.v1. It does not touch the Organization status —
 * moderation is that status's one writer (issue #1893).
 */
export interface EmailVerificationAccountPorts {
  /**
   * `customer_accounts`' published read and write (feature 075, Phase C).
   * Verifying an address stamps a column on *that* module's row; this service
   * used to load the entity and assign to it.
   *
   * With `customer_accounts` off the verification fails closed, which is the
   * only coherent answer for a flow whose whole subject is an account.
   */
  read: CustomerAccountReadPort;
  /** The verification stamp (`customerAccountCommandPort.markEmailVerified`). */
  write: Pick<CustomerAccountCommandPort, 'markEmailVerified'>;
}

/**
 * `specs/191-membership-join-requests/` research R-11 — a registrant on the
 * join path confirms their address, and their request is put before the
 * deciders: `organization.join_request.submit` for the account's request
 * awaiting confirmation, if it has one.
 */
export interface EmailVerificationJoinRequests {
  submitOpenFor(customerAccountId: string): Promise<void>;
}

export class EmailVerificationService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly events: OrganizationEventBus,
    private readonly accounts: EmailVerificationAccountPorts,
    private readonly auditLog?: AuditPort,
    private readonly joinRequests?: EmailVerificationJoinRequests,
  ) {}

  async verify(rawToken: string): Promise<{
    organizationId: string;
    customerAccountId: string;
    verifiedAt: Date;
  }> {
    const em = this.emFactory();
    const tokenHash = sha256Hex(rawToken);
    const token = await em.findOne(EmailVerificationToken, { tokenHash });
    if (!token) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Verification token is invalid or expired.',
      );
    }
    if (token.consumedAt) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Verification token has already been consumed.',
      );
    }
    if (token.expiresAt.getTime() <= Date.now()) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Verification token has expired.',
      );
    }

    const customer = await this.accounts.read.findById(token.customerAccountId);
    if (!customer) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Associated account was removed.',
      );
    }
    // Feature 026 US2 — Customer may have no Organization (post-026 schema).
    // Verification through this flow always carries an org today
    // (RegistrationService.registerOrganization always creates the pair),
    // but guard defensively in case a no-org Customer ever lands here.
    if (!customer.organizationId) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Verification flow requires an Organization.',
      );
    }
    const organization = await em.findOne(Organization, { id: customer.organizationId });
    if (!organization) {
      throw new HttpError(
        400,
        ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
        'Associated organization was removed.',
      );
    }

    const now = new Date();
    // Two units of work rather than one since the boundary cut: the account
    // column belongs to `customer_accounts`, the Organization status and the
    // token to this module (the join request's submit, below, is a third). The
    // account is stamped **first** because that half is the recoverable one —
    // the token is still unconsumed if a later step fails, so a retried
    // verification re-runs the whole flow, and
    // `markEmailVerified` keeps the first timestamp rather than moving it.
    //
    // The Organization status is left alone (issue #1893). `auto` moderation
    // approves on `organization.registered.v1`; `manual` waits for an operator,
    // and a verified address is not that operator's decision — nor does it undo
    // a rejection or a block. A personal Organization is no exception: the
    // join path's one awaits verification on a channel closed to private
    // registration, and an approval, not the address, moves its person out
    // (`specs/191-membership-join-requests/` R-11, R-26).
    await this.accounts.write.markEmailVerified(customer.id, { verifiedAt: now });

    // R-11 — the registrant's request awaiting confirmation is submitted after
    // the address is stamped and **before** the token is consumed. The submit
    // is a Command on the bus, so it commits in its own transaction; ordering
    // it ahead of the token keeps every step a retry can repeat:
    //  - a failed submit is raised with the token still unconsumed, so the
    //    registrant follows the link again and the whole flow re-runs;
    //  - a failed token flush after a committed submit re-runs as a no-op
    //    submit (no request awaits confirmation any longer) and a stamp that
    //    keeps its first timestamp.
    // Consuming the token first would leave a failed submit's request awaiting
    // confirmation until it expires, with no link left to confirm it again.
    // A request withdrawn or expired in between is not submitted
    // (`submitOpenFor` skips the lost race); any other failure is raised.
    await this.joinRequests?.submitOpenFor(customer.id);

    token.consumedAt = now;
    if (this.auditLog) {
      recordAuditFromContext(this.auditLog, em, {
        action: 'organization.email_verified',
        objectType: 'organization',
        objectId: organization.id,
        stateAfter: { customerAccountId: customer.id },
      });
    }
    await em.flush();

    this.events.emit('organization.verified.v1', {
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      organizationId: organization.id,
      customerAccountId: customer.id,
    });

    return {
      organizationId: organization.id,
      customerAccountId: customer.id,
      verifiedAt: now,
    };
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
    const em = this.emFactory();
    const row = await em.findOne(
      EmailVerificationToken,
      { consumedAt: null },
      { orderBy: { createdAt: 'desc' } },
    );
    return row?.id ?? null;
  }
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
