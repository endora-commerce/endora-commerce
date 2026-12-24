import type { EntityManager } from '@mikro-orm/postgresql';
import {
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
  /** The channels an Organization belongs to. */
  readonly organizationChannelIds: (organizationId: string) => Promise<readonly string[]>;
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
   * queue retries it, minting again. Earlier links stay valid until they
   * expire: a customer who asked twice may open either message, and each link
   * proves the one address it was sent to.
   */
  async deliver(job: EmailVerificationJob, attempt: EmailVerificationDeliveryAttempt): Promise<EmailVerificationDeliveryOutcome> {
    if (attempt.alreadySent) return 'already_sent';
    const account = await this.deps.accounts().findById(job.customerAccountId);
    if (!account || account.deletedAt || account.blockedAt || account.emailVerifiedAt) return 'nothing_to_verify';

    const salesChannelId = job.salesChannelId ?? (await this.deps.organizationChannelIds(account.organizationId))[0] ?? null;
    const channel = salesChannelId === null ? null : await this.deps.channelById(salesChannelId);
    const language = job.language ?? account.preferredLanguage ?? null;
    const storefrontBaseUrl = await this.deps.originFor(salesChannelId);

    const em = this.deps.emFactory();
    const token = newVerificationToken(account.email);
    const row = em.create(EmailVerificationToken, {
      customerAccountId: account.id,
      tokenHash: token.tokenHash,
      recipientProof: token.recipientProof,
      expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TOKEN_TTL_HOURS * 60 * 60 * 1_000),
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
    const link = {
      customerAccountId: account.id,
      rawToken: token.rawToken,
      recipientEmail: account.email,
      storefrontBaseUrl,
      pagePath: (path: string) => storefrontPagePathFor({ path, channel, requestedLanguage: language }),
    };
    const composed: { code: string; message: EmailMailerSendInput; variables: Record<string, unknown> } = joining
      ? joinRequestMessage(link, joining)
      : customerMessage(link);
    // Each message is its own: the sender drops one whose id it has seen.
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
    await attempt.recordSent();
    return 'sent';
  }
}

type VerificationLink = Parameters<typeof buildCustomerVerificationEmail>[0];

function customerMessage(link: VerificationLink) {
  const message = buildCustomerVerificationEmail(link);
  return {
    code: CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE,
    message,
    variables: { verifyUrl: (message.meta as { verifyUrl: string }).verifyUrl },
  };
}

function joinRequestMessage(link: VerificationLink, request: OrganizationJoinRequest) {
  const about = { requestedName: request.requestedName ?? '', taxId: request.requestedTaxId };
  const message = buildJoinRequestConfirmationEmail({ ...link, ...about });
  return {
    code: JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
    message,
    variables: { ...about, confirmUrl: (message.meta as { confirmUrl: string }).confirmUrl },
  };
}
