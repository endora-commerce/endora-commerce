import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import {
  ERROR_CODES,
  type CustomerAccountEmailVerifiedCommand,
  type CustomerAccountEmailVerifiedResult,
  type CustomerAccountMemberCommandPort,
} from '@endora-commerce/contracts';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { EmailVerificationToken } from '../entities/email-verification-token.entity.js';

/**
 * `organization.email_verified` — a registrant follows their verification link
 * (issue #2128). **One** Command: the token, the account's stamp and the
 * join request's submit commit together with their entries and the
 * `organization.verified.v1` event, or none of them does.
 *
 * The link of a completed password reset proves an address as well
 * (`EmailVerificationService.verifyFromPasswordReset`): the Command then has no
 * token, and skips steps 2 and 3.
 *
 * 1. `customer_account.email_verified` stamps the account, as a **child**
 *    (`customerAccountMemberCommandPort.markEmailVerifiedCommand`), under a row
 *    lock. It comes first, so that every Command about one account's links
 *    locks the account before a link and none waits for another in a circle. An
 *    account already verified keeps its first stamp and records nothing; one
 *    whose address is no longer the proven one refuses.
 * 2. The token is read again **under a row lock** (`for update`) and refused
 *    if it was consumed or has expired meanwhile. Of two clicks on one link the
 *    second therefore waits for the first to commit, then finds the token
 *    consumed and fails with {@link VerificationTokenConsumed} and nothing
 *    written; the service answers it from the account's stamp.
 * 3. The token is consumed.
 * 4. `organization.join_request.submit` for the account's request awaiting
 *    confirmation, if it has one, as a child
 *    (`specs/191-membership-join-requests/` R-11).
 *
 * An account that was verified already, by another link or a password reset,
 * was verified once: the Command answers its first stamp, records nothing of
 * its own and emits no second event.
 *
 * Any step that fails rolls every step back, the token included, so the
 * registrant can follow the same link again. The Organization status is left
 * alone (issue #1893): moderation is its one writer. The entry is recorded
 * against the Organization and names the account: `{ customerAccountId }`.
 */
export const EMAIL_VERIFIED_ACTION = 'organization.email_verified';

/**
 * `specs/191-membership-join-requests/` research R-11 — a registrant on the
 * join path confirms their address, and their request is put before the
 * deciders: `organization.join_request.submit` for the account's request
 * awaiting confirmation, if it has one, as a child of this Command — on its
 * `em`, through its `run`.
 */
export interface EmailVerificationJoinRequests {
  submitOpenWithin(ctx: Required<Pick<CommandContext, 'em' | 'run'>>, customerAccountId: string): Promise<void>;
}

export interface VerifyEmailCommandDeps {
  /** `customer_accounts`' child-Command factory for the stamp. */
  readonly stamp: Pick<CustomerAccountMemberCommandPort, 'markEmailVerifiedCommand'>;
  /** Absent, nothing is submitted. */
  readonly joinRequests?: EmailVerificationJoinRequests;
}

export interface VerifyEmailCommandInput {
  /** The token the caller found by its hash, outside the transaction; `null`: the proof was not a verification link. */
  readonly tokenId: string | null;
  readonly customerAccountId: string;
  /** The address the link was sent to; the stamp is refused when the account has another by then. */
  readonly provenEmail: string;
  readonly organizationId: string;
  readonly now: Date;
}

export interface EmailVerifiedOutcome {
  readonly organizationId: string;
  readonly customerAccountId: string;
  /** The account's stamp: the first verification's. */
  readonly verifiedAt: Date;
}

/** The answer, and whether the account was verified before the Command ran. */
interface VerifyEmailCommandResult extends EmailVerifiedOutcome {
  readonly alreadyVerified: boolean;
}

/** The one refusal a verification link gets, whatever is wrong with it. */
export function verificationTokenRefused(message: string): HttpError {
  return new HttpError(400, ERROR_CODES.TOKEN_INVALID_OR_EXPIRED, message);
}

/** The token was redeemed before: a refusal like the others, told apart so that a repeated click can be answered. */
export class VerificationTokenConsumed extends HttpError {
  constructor() {
    super(400, ERROR_CODES.TOKEN_INVALID_OR_EXPIRED, 'Verification token has already been consumed.');
  }
}

/**
 * The stamp, as the bus types it. `@endora-commerce/contracts` names the
 * Command structurally — `run(ctx: never)`, since it may name no
 * `EntityManager` — so the platform's `Command<T>` is assignable to it but not
 * back. The result type is kept; the bus is the only caller of `run`.
 */
function asChildCommand(command: CustomerAccountEmailVerifiedCommand): Command<CustomerAccountEmailVerifiedResult> {
  return command as unknown as Command<CustomerAccountEmailVerifiedResult>;
}

export function makeVerifyEmailCommand(
  deps: VerifyEmailCommandDeps,
  input: VerifyEmailCommandInput,
): Command<VerifyEmailCommandResult> {
  return {
    action: EMAIL_VERIFIED_ACTION,
    objectType: 'organization',
    objectId: input.organizationId,
    event: (outcome) =>
      outcome.alreadyVerified
        ? undefined
        : {
            eventName: 'organization.verified.v1',
            payload: {
              eventId: randomUUID(),
              occurredAt: outcome.verifiedAt.toISOString(),
              organizationId: outcome.organizationId,
              customerAccountId: outcome.customerAccountId,
            },
          },
    run: async ({ em, run }) => {
      if (!run) throw new Error(`${EMAIL_VERIFIED_ACTION} runs the account's stamp as a child Command; run it on the bus.`);
      // 1.
      const stamp = await run(
        asChildCommand(
          deps.stamp.markEmailVerifiedCommand(input.customerAccountId, {
            verifiedAt: input.now,
            expectedEmail: input.provenEmail,
          }),
        ),
      );
      if (input.tokenId !== null) {
        // 2.
        const token = await em.findOne(
          EmailVerificationToken,
          { id: input.tokenId },
          { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
        );
        if (!token || token.customerAccountId !== input.customerAccountId) {
          throw verificationTokenRefused('Verification token is invalid or expired.');
        }
        if (token.consumedAt) throw new VerificationTokenConsumed();
        if (token.expiresAt.getTime() <= input.now.getTime()) throw verificationTokenRefused('Verification token has expired.');
        // 3.
        token.consumedAt = input.now;
      }
      // 4.
      await deps.joinRequests?.submitOpenWithin({ em, run }, input.customerAccountId);
      await em.flush();
      const alreadyVerified = stamp.alreadyVerified === true;
      return {
        result: {
          organizationId: input.organizationId,
          customerAccountId: input.customerAccountId,
          verifiedAt: stamp.emailVerifiedAt,
          alreadyVerified,
        },
        ...(alreadyVerified ? { skipAudit: true } : { after: { customerAccountId: input.customerAccountId } }),
      };
    },
  };
}
