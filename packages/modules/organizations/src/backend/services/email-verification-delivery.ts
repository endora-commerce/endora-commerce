import type { EntityManager } from '@mikro-orm/postgresql';
import {
  accountMessageLanguage,
  storefrontPagePathFor,
  type ChannelUrlFacts,
  type CustomerAccountReadPort,
  type EmailMailerPort,
  type EmailMailerSendInput,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { EMAIL_VERIFICATION_TOKEN_TTL_HOURS } from '../commands/register-organization.command.js';
import {
  CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE,
  buildCustomerVerificationEmail,
} from '../email-templates/customer-verification.js';
import {
  JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
  buildJoinRequestConfirmationEmail,
} from '../email-templates/join-request-defaults.js';
import { verifyLinkOf } from '../email-templates/verify-link.js';
import { EmailVerificationToken } from '../entities/email-verification-token.entity.js';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import type { OrgTemplateEmail } from './org-template-email.js';
import { newVerificationToken } from './verification-token.js';

/**
 * Issue #3174 — the half of `customerEmailVerificationPort` that runs from the
 * queue, as the password reset's does ({@link PasswordResetDelivery}): read the
 * account, mint a token and send the link. The job holds ids and a language;
 * the token, the link and the address never enter the queue.
 */

/** What a request queues. */
export interface EmailVerificationJob {
  readonly customerAccountId: string;
  /** `null`: the channel of the account's Organization. */
  readonly salesChannelId: string | null;
  /** `null`: the language the account prefers, else the channel's. */
  readonly language: string | null;
}

/** What an earlier attempt of the same job did: a job whose e-mail went out sends nothing again. */
export interface EmailVerificationDeliveryAttempt {
  readonly alreadySent: boolean;
  recordSent(): Promise<void>;
}

export interface EmailVerificationDeliveryDeps {
  readonly emFactory: () => EntityManager;
  /** `customer_accounts`' port, resolved per call. */
  readonly accounts: () => Pick<CustomerAccountReadPort, 'findById'>;
  /** The channel of an account's Organization, else the default one: where a request named none. */
  readonly accountChannelId: (organizationId: string) => Promise<string>;
  /** The channel's URL facts, for the language prefix of the link; `null`: no such channel. */
  readonly channelById: (salesChannelId: string) => Promise<ChannelUrlFacts | null>;
  /** The storefront origin of a channel, without a trailing slash. */
  readonly originFor: (salesChannelId: string | null) => Promise<string>;
  readonly templateEmail: OrgTemplateEmail;
  readonly mailer: EmailMailerPort;
  readonly log: Pick<PlatformLogger, 'warn'>;
}

export type EmailVerificationDeliveryOutcome = 'sent' | 'nothing_to_verify' | 'already_sent';

export class EmailVerificationDelivery {
  constructor(private readonly deps: EmailVerificationDeliveryDeps) {}

  /**
   * One run of one job. A failure before the e-mail is accepted throws and the
   * queue retries it, minting again. A new link retires the earlier ones, as a
   * new password-reset link does: only the message that arrived last works. Once
   * the e-mail is accepted nothing makes the queue run the job again, so a
   * progress that could not be recorded sends no second one.
   */
  async deliver(job: EmailVerificationJob, attempt: EmailVerificationDeliveryAttempt): Promise<EmailVerificationDeliveryOutcome> {
    if (attempt.alreadySent) return 'already_sent';
    const account = await this.deps.accounts().findById(job.customerAccountId);
    if (!account || account.deletedAt || account.blockedAt || account.emailVerifiedAt) return 'nothing_to_verify';

    const salesChannelId = job.salesChannelId ?? (await this.deps.accountChannelId(account.organizationId));
    const channel = await this.deps.channelById(salesChannelId);
    const language = accountMessageLanguage(channel, job.language ?? account.preferredLanguage);
    const storefrontBaseUrl = await this.deps.originFor(salesChannelId);

    const em = this.deps.emFactory();
    const token = newVerificationToken(account.email);
    const now = new Date();
    for (const earlier of await em.find(EmailVerificationToken, { customerAccountId: account.id, consumedAt: null })) {
      earlier.consumedAt = now;
    }
    const row = em.create(EmailVerificationToken, {
      customerAccountId: account.id,
      tokenHash: token.tokenHash,
      recipientProof: token.recipientProof,
      expiresAt: new Date(now.getTime() + EMAIL_VERIFICATION_TOKEN_TTL_HOURS * 60 * 60 * 1_000),
    });
    // command-coverage-ignore: issues a short-lived, one-shot verification token,
    // as the password reset's queue consumer does; what it proves is recorded when
    // the link is opened (organization.email_verified, customer_account.email_verified).
    await em.persist(row).flush();

    // Opening the link submits a request to join a company that waits for this
    // address, so its registrant is told so, in the message they first got.
    const joining = await em.findOne(OrganizationJoinRequest, {
      customerAccountId: account.id,
      state: 'awaiting_email_confirmation',
    });
    const verifyUrl = verifyLinkOf({
      rawToken: token.rawToken,
      storefrontBaseUrl,
      pagePath: (path) => storefrontPagePathFor({ path, channel, requestedLanguage: language }),
    });
    const composed: { code: string; message: EmailMailerSendInput; variables: Record<string, unknown> } = joining
      ? joinRequestMessage(account, verifyUrl, joining)
      : customerMessage(account, verifyUrl);
    // Each message is its own. The id drops nothing over SMTP: a job that comes again after the
    // e-mail went out sends another one, with a new link.
    const message = { ...composed.message, messageId: `${composed.code}:${row.id}` };
    const handled = await this.deps.templateEmail.trySend({
      code: composed.code,
      to: account.email,
      messageId: message.messageId,
      variables: composed.variables,
      meta: message.meta,
      salesChannelId,
      language,
    });
    if (!handled) {
      const outcome = await this.deps.mailer.send(message);
      if (outcome.status === 'suppressed') {
        this.deps.log.warn({ reason: outcome.reason }, '[organizations] the e-mail verification message was not sent');
      }
    }
    try {
      await attempt.recordSent();
    } catch (err) {
      this.deps.log.warn({ err }, '[organizations] a sent e-mail verification message could not be recorded as sent');
    }
    return 'sent';
  }
}

interface Recipient {
  readonly id: string;
  readonly email: string;
}

function customerMessage(account: Recipient, verifyUrl: string) {
  return {
    code: CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE,
    message: buildCustomerVerificationEmail({ customerAccountId: account.id, recipientEmail: account.email, verifyUrl }),
    variables: { verifyUrl },
  };
}

function joinRequestMessage(account: Recipient, confirmUrl: string, request: OrganizationJoinRequest) {
  const variables = { requestedName: request.requestedName ?? '', taxId: request.requestedTaxId, confirmUrl };
  return {
    code: JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
    message: buildJoinRequestConfirmationEmail({ customerAccountId: account.id, recipientEmail: account.email, ...variables }),
    variables,
  };
}
