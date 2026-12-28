// Issue #1422 — the half of the self-service password reset that runs from the
// queue: look the address up, mint the token and send the link.
//
// The request (`POST /api/v1/auth/password-reset/request`) counts the address in
// the customer authentication throttle and queues
// `{ normalizedEmail, salesChannelId, language, origin }` for every address, then
// answers an empty 202. It reads no account and writes no token, so a known and
// an unknown address cost the request the same. Everything that depends on
// whether an account has the address happens here, in the consumer, and the
// token and the link exist only for the length of one run: neither is ever part
// of the job.
//
// Owner ruling of 2026-12-09 — a request the throttle refuses queues a
// `throttled` job instead, at most one per address per delay, and the consumer
// writes the `customer_account.authentication_throttled` audit entry when an
// account has the address ({@link PasswordResetDelivery.recordThrottled}).

import { createHash } from 'node:crypto';
import { storefrontPagePathFor, type ChannelUrlFacts, type CustomerPasswordResetPort } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { sendPasswordResetEmail, type PasswordResetEmailDeps } from './password-reset-email.js';

/** What the request queues. Never a token, never a link. */
export interface PasswordResetRequestJob {
  /** The address as the lookup folds it (`normalizeEmailAddress`). */
  readonly normalizedEmail: string;
  /** The request's sales channel; `null`: none was resolved. */
  readonly salesChannelId: string | null;
  /** The channel language the request resolved to (`requestScopeLanguage`); `null`: the channel decides. */
  readonly language: string | null;
  /** The storefront origin of the request's channel, without a trailing slash. */
  readonly origin: string;
}

/** What a refused request queues: the address and how long its delay runs. */
export interface PasswordResetThrottledJob {
  /** The address as the lookup folds it (`normalizeEmailAddress`). */
  readonly normalizedEmail: string;
  /** The `retryAfterSeconds` the refusal answered with. */
  readonly retryAfterSeconds: number;
}

export type PasswordResetThrottledOutcome = { readonly status: 'recorded' } | { readonly status: 'no_account' };

export type PasswordResetDeliveryOutcome =
  | { readonly status: 'sent' }
  | { readonly status: 'no_account' }
  | { readonly status: 'already_sent' };

/**
 * What an earlier attempt of the same job did. A job whose e-mail went out is
 * never run again: a second e-mail would carry a second token.
 */
export interface PasswordResetDeliveryAttempt {
  readonly alreadySent: boolean;
  recordSent(): Promise<void>;
}

export interface PasswordResetDeliveryDeps {
  /** `customer_accounts`' port, resolved per call. */
  readonly tokens: () => Pick<CustomerPasswordResetPort, 'issueResetToken' | 'recordResetRequestThrottled'>;
  /** The channel's URL facts, for the language prefix of the link; `null`: no such channel. */
  readonly channelById: (salesChannelId: string) => Promise<ChannelUrlFacts | null>;
  readonly email: PasswordResetEmailDeps;
  readonly log: Pick<PlatformLogger, 'warn'>;
}

export class PasswordResetDelivery {
  constructor(private readonly deps: PasswordResetDeliveryDeps) {}

  /**
   * One run of one job. A failure before the e-mail is accepted throws, and the
   * queue retries the job; the retry mints again, and a new token retires every
   * earlier one of the account, so the account never has more than the one
   * token the e-mail that went out carries.
   */
  async deliver(job: PasswordResetRequestJob, attempt: PasswordResetDeliveryAttempt): Promise<PasswordResetDeliveryOutcome> {
    if (attempt.alreadySent) return { status: 'already_sent' };
    const { rawToken } = await this.deps.tokens().issueResetToken(job.normalizedEmail);
    if (rawToken === null) return { status: 'no_account' };

    const channel = job.salesChannelId === null ? null : await this.deps.channelById(job.salesChannelId);
    const resetUrl =
      job.origin +
      storefrontPagePathFor({
        path: `/password-reset/confirm?token=${encodeURIComponent(rawToken)}`,
        channel,
        requestedLanguage: job.language,
      });
    // The folded address is the one the lookup matched, which is the account's
    // own: the link never goes to the address as typed.
    const sent = await sendPasswordResetEmail(this.deps.email, {
      to: job.normalizedEmail,
      // One message per token, named by its digest: the delivery log keeps the id.
      messageId: `customer-pwd-reset.${createHash('sha256').update(rawToken, 'utf8').digest('hex').slice(0, 16)}`,
      resetUrl,
      salesChannelId: job.salesChannelId,
      language: job.language,
    });
    // `logged` (issue #186) is the console driver's own answer and already in
    // the log; only the transport's refusal is named here.
    if (sent.via === 'mailer' && sent.outcome.status === 'suppressed') {
      this.deps.log.warn({ reason: sent.outcome.reason }, '[organizations] the password-reset e-mail was not sent');
    }
    await attempt.recordSent();
    return { status: 'sent' };
  }

  /**
   * One run of one `throttled` job: the audit entry for the account that has
   * the address, nothing for an address no account has. Mints and sends nothing.
   */
  async recordThrottled(job: PasswordResetThrottledJob): Promise<PasswordResetThrottledOutcome> {
    const { recorded } = await this.deps.tokens().recordResetRequestThrottled(job.normalizedEmail, {
      retryAfterSeconds: job.retryAfterSeconds,
    });
    return recorded ? { status: 'recorded' } : { status: 'no_account' };
  }
}
