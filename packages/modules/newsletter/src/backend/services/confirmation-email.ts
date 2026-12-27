import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { describeEmailFailure, type EmailMailerPort, type TemplateEmailPort } from '@endora-commerce/contracts';

import { NEWSLETTER_CONFIRMATION_EMAIL_CODE } from '../email-templates/transactional-defaults.js';
import { makeRecordConfirmationExpiryCommand } from '../commands/record-confirmation-expiry.command.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import type { NewsletterOptInService } from './opt-in.service.js';
import type { NewsletterLinkBuilder } from './subscriber.service.js';

/**
 * One confirmation e-mail to send, as the queue carries it (issue #3155): the
 * sign-up by its ids, never the address, the token or the link. `expiresAt`
 * fixes the link's lifetime at the sign-up, so every attempt sends the same link.
 */
export interface ConfirmationEmailJob {
  readonly subscriberId: string;
  /** The sign-up the link confirms; `null`: an operator's first entry, which has no id. */
  readonly signupId: string | null;
  /** The channel the e-mail is written for. */
  readonly salesChannelId: string;
  /** One of the channel's languages; `null`: its default. */
  readonly language: string | null;
  /** When the link stops working, in seconds since 1970. */
  readonly expiresAt: number;
}

export type ConfirmationEmailOutcome =
  | { readonly status: 'sent' }
  | { readonly status: 'already_sent' }
  /** The sign-up was confirmed, ended or replaced, its link has expired, or the address takes no e-mail. */
  | { readonly status: 'not_due' };

/** What an earlier attempt of the same job did. */
export interface ConfirmationEmailAttempt {
  readonly alreadySent: boolean;
  recordSent(): Promise<void>;
}

export interface ConfirmationEmailDeps {
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  optIn: Pick<NewsletterOptInService, 'confirmTokenWithExpiry'>;
  links: Pick<NewsletterLinkBuilder, 'confirm'>;
  /** `emailMailer`, owned by `email`, as its published contract (feature 075); without one nothing is sent. */
  mailer?: EmailMailerPort;
  /** `templateEmailPort`; absent, or without a definition, the plain mailer sends the English text. */
  templateEmail?: TemplateEmailPort;
}

/** Why an attempt sent nothing, without the address: the queue and the log keep this error, not the one it stands for. */
export class ConfirmationEmailNotSentError extends Error {
  override readonly name = 'ConfirmationEmailNotSentError';
  /** The mail server refused the e-mail for good; another attempt is refused too. */
  readonly permanent: boolean;

  constructor(error: unknown) {
    const { text, permanent } = describeEmailFailure(error);
    super(`the confirmation e-mail was not sent: ${text}`);
    this.permanent = permanent;
  }
}

/** Whether the sign-up `signupId` names is the one the subscriber's link has to confirm. */
export function signupWaits(subscriber: Pick<NewsletterSubscriber, 'status' | 'pendingSignup'>, signupId: string | null): boolean {
  return (
    (subscriber.status === 'pending' || (subscriber.status === 'active' && Boolean(subscriber.pendingSignup))) &&
    (subscriber.pendingSignup?.id ?? null) === signupId
  );
}

export class NewsletterConfirmationEmail {
  constructor(private readonly deps: ConfirmationEmailDeps) {}

  /**
   * One run of one job. A failure throws {@link ConfirmationEmailNotSentError},
   * and the queue tries again. Runs in the system scope: the subscriber is read
   * by id, whoever owns it.
   *
   * The queue learns that the e-mail went out right after the mail server took
   * it. A worker that stops between the two sends it again.
   */
  async deliver(job: ConfirmationEmailJob, attempt?: ConfirmationEmailAttempt): Promise<ConfirmationEmailOutcome> {
    try {
      return await this.#attempt(job, attempt);
    } catch (err) {
      throw new ConfirmationEmailNotSentError(err);
    }
  }

  async #attempt(job: ConfirmationEmailJob, attempt?: ConfirmationEmailAttempt): Promise<ConfirmationEmailOutcome> {
    if (attempt?.alreadySent) return { status: 'already_sent' };
    if (!this.deps.mailer || job.expiresAt * 1000 <= Date.now()) return { status: 'not_due' };
    const em = this.deps.emFactory();
    const subscriber = await em.findOne(NewsletterSubscriber, { id: job.subscriberId });
    if (!subscriber || !signupWaits(subscriber, job.signupId)) return { status: 'not_due' };
    const refused = await em.count(NewsletterSuppression, { email: subscriber.email, reason: { $ne: 'unsubscribe' } });
    if (refused > 0) return { status: 'not_due' };
    const { token, exp } = this.deps.optIn.confirmTokenWithExpiry(job);
    if (job.signupId !== null && !(await this.deps.commandBus.run(
      makeRecordConfirmationExpiryCommand(job.subscriberId, job.signupId, exp),
    ))) return { status: 'not_due' };
    await this.#send(this.deps.mailer, subscriber.email, job, token);
    await attempt?.recordSent();
    return { status: 'sent' };
  }

  async #send(mailer: EmailMailerPort, to: string, job: ConfirmationEmailJob, token: string): Promise<void> {
    const url = this.deps.links.confirm(token);
    // One message per link, named by its digest: the delivery log keeps the id.
    const messageId = `newsletter-confirm-${createHash('sha256').update(token, 'utf8').digest('hex')}`;
    const handled = await this.deps.templateEmail?.trySend({
      code: NEWSLETTER_CONFIRMATION_EMAIL_CODE,
      to,
      messageId,
      variables: { confirmUrl: url },
      salesChannelId: job.salesChannelId,
      language: job.language,
    });
    if (handled) return;
    const outcome = await mailer.send({
      messageId,
      to,
      subject: 'Confirm your newsletter subscription',
      text: `Please confirm your subscription by opening this link:\n${url}\n`,
      html: `<p>Please confirm your subscription:</p><p><a href="${url}">Confirm subscription</a></p>`,
      kind: 'newsletter_confirmation',
    });
    // Only the transport's refusal is named here. `logged` (issue #186) is the
    // console driver saying no mail server is configured: it has already
    // written the message to the log itself, and the delivery record says so.
    if (outcome.status === 'suppressed') {
      // The sign-up waits either way; without the message the double opt-in
      // never completes, so it is named — and D-59's record is what an operator
      // reads when the subscriber says it never arrived.
      console.warn('[newsletter] the confirmation e-mail was not sent', {
        subscriberId: job.subscriberId,
        reason: outcome.reason,
      });
    }
  }
}
