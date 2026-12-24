import type { EntityManager } from '@mikro-orm/postgresql';
import {
  channelUrlLanguages,
  isUuidShape,
  type ChannelUrlFacts,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type EmailMailerPort,
  type NewsletterConsentSource,
  type NewsletterSubscriberHookData,
  type TemplateEmailPort,
} from '@endora-commerce/contracts';
import { randomUUID } from 'node:crypto';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { NEWSLETTER_CONFIRMATION_EMAIL_CODE } from '../email-templates/transactional-defaults.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSubscriberTag } from '../entities/newsletter-subscriber-tag.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { makeConfirmSubscriberCommand } from '../commands/confirm-subscriber.command.js';
import { makeSubscribeSubscriberCommand, type SubscribeEntry } from '../commands/subscribe-subscriber.command.js';
import {
  makeSuppressSubscriberCommand,
  type SuppressionTarget,
} from '../commands/suppress-subscriber.command.js';
import { makeWithdrawSignupCommand } from '../commands/withdraw-signup.command.js';
import { makeUnsubscribeSubscriberCommand } from '../commands/unsubscribe-subscriber.command.js';
import type { SubscriberEnrolmentTransition } from './automation.service.js';
import { assertConsentsGiven, type ConsentGrant, type NewsletterConsentCatalog } from './consent-catalog.service.js';
import type { NewsletterOptInService } from './opt-in.service.js';
import type { ResolvedSubscriberOwner } from './subscriber-fields.js';

export { mergeTypedCustomFields, NEWSLETTER_CUSTOM_FIELD_TEXT_MAX } from './subscriber-fields.js';

export interface NewsletterLinkBuilder {
  confirm(token: string): string;
  unsubscribe(token: string): string;
}

/**
 * Feature 196 — what a submission says about consent, and whether the required
 * set is enforced on it. Required on every subscribe, so no path can subscribe
 * without having decided (research R-7).
 */
export interface SubscribeConsentsInput {
  /** The ticked codes as the client sent them; filtered to the applicable set (FR-009). */
  readonly codes: readonly string[];
  /** The page language; absent or untranslated, the platform default (FR-023 for admin creates). */
  readonly language?: string | undefined;
  /** The record source (FR-010). */
  readonly source: NewsletterConsentSource;
  /**
   * The channel the applicable set is resolved for when it is not the
   * subscriber's own (`salesChannelId`): the self-subscribe's resolved request
   * channel. Absent, the subscriber's channel, else the system default (FR-003).
   */
  readonly channelId?: string | null | undefined;
  /** True for the public and self paths (FR-008); false for an operator-created subscriber (FR-023). */
  readonly enforce: boolean;
}

export interface SubscribeInput {
  email: string;
  salesChannelId: string | null;
  tags?: string[];
  customFields?: Record<string, string | number | boolean | null>;
  source?: string;
  customerAccountId?: string | null;
  /** Who enters the address ({@link SubscribeEntry}); absent, `public`, which trusts it least. */
  entry?: SubscribeEntry;
  consents: SubscribeConsentsInput;
}

/** What a submission resolves to before anything about its address is read. */
interface ResolvedSubmission {
  /** The submission time (D8): the records' grant time and `consentAt`. */
  readonly grantedAt: Date;
  readonly grants: readonly ConsentGrant[];
  /** The channel the opt-in mode and the link's lifetime are read for. */
  readonly settingsChannelId: string | null;
  /** The channel and the language of the page: what the confirmation e-mail is written for. */
  readonly page: { readonly channelId: string; readonly language: string | null };
  readonly mode: 'single' | 'double';
}

export interface SubscriberServiceDeps {
  emFactory: () => EntityManager;
  optIn: NewsletterOptInService;
  /** Channel used for opt-in reads when a subscriber has no origin channel. */
  /**
   * The channel a subscriber with no origin channel belongs to, **resolved per
   * call** since `specs/117-instance-bring-up/` Phase 6.
   *
   * It was a value the composition awaited and passed in, which is what made
   * `newsletterBridge` a thing only a composition root could assemble. An
   * accessor lets this module resolve the system-default channel itself,
   * through the port the platform already contributes.
   */
  resolveDefaultChannelId: () => Promise<string | null>;
  links: NewsletterLinkBuilder;
  /**
   * `customer_accounts`' read model, for the one field the owner stamp needs:
   * the organisation the owning account belongs to (feature 087, D-187).
   *
   * **Required**. The two optional slots below it are collaborators a
   * composition may genuinely lack — a transport and an event emitter — and
   * each has a defined behaviour when absent. This one has none: there is no
   * composition in which an owned subscriber written with no organisation is
   * correct, because
   * `newsletter_subscribers_organization_attribution_chk` refuses that row.
   * Making it optional would move the failure from this constructor to a
   * Postgres error naming a constraint the caller never heard of, on the first
   * signed-in subscribe rather than at composition.
   *
   * Resolved through `lazyPort`, so a switched-off `customer_accounts` refuses
   * at the call with the 503 `MODULE_DISABLED` envelope rather than at
   * composition time.
   */
  customerAccounts: CustomerAccountReadPort;
  /** `emailMailer`, owned by `email`, as its published contract (feature 075). */
  mailer?: EmailMailerPort;
  /** `templateEmailPort`; absent, or without a definition, the plain mailer sends the English text. */
  templateEmail?: TemplateEmailPort;
  /** A channel's languages, which the page language is held to. */
  channelById?: (salesChannelId: string) => Promise<ChannelUrlFacts | null>;
  /**
   * Every subscriber write runs a Command on it (issue #1381, Principle XIII),
   * so the write and its one audit entry commit together. Required: a consent
   * recorded nowhere is indistinguishable from one never given.
   */
  commandBus: CommandBus;
  /** Optional observability emitter (wraps the in-process EventBus). */
  emitEvent?: (name: string, payload: Record<string, unknown>) => void;
  /**
   * Enrols a subscriber into the active automations its committed write newly
   * matches (issue #1833) — `NewsletterAutomationService.enrolMatching`.
   * Called after the Command commits, so a rolled-back write enrols nobody.
   * Absent, nothing is enrolled.
   */
  enrolAutomations?: (transition: SubscriberEnrolmentTransition) => Promise<unknown>;
  /**
   * Feature 196 — resolves a submission's consents for its channel and
   * language (`specs/196-newsletter-consents/` research R-6). Required: a
   * subscribe that could not check the required set must not happen.
   */
  consentCatalog: Pick<NewsletterConsentCatalog, 'resolveSubmission'>;
}

/**
 * The least time {@link NewsletterSubscriberService.signUp} takes to answer. The
 * writes it covers take a few milliseconds; the e-mail is not waited for.
 */
const PUBLIC_ANSWER_MS = 400;

/**
 * Subscriber lifecycle (feature 048, US1/US3). Email is the global identity;
 * re-submitting merges tags/custom fields. Suppression (table) overrides
 * everything. Double opt-in creates a `pending` row + confirmation mail; single
 * opt-in activates immediately.
 */
export class NewsletterSubscriberService {
  constructor(private readonly deps: SubscriberServiceDeps) {}

  /**
   * The organisation that owns a subscriber belonging to this account — feature
   * 087 Group B, D-187.
   *
   * Total, and refuses rather than returning `null`:
   * `customer_accounts.organization_id` is `NOT NULL` (D-178), so an account
   * that resolves always has one, and an account that does not resolve is a
   * caller naming a row that is not there. Either way there is no organisation
   * to stamp, and a subscriber written without one is a buyer hidden from the
   * representative who serves them — and absent from that representative's CSV
   * export, which is the surface R-6 is about. So the write stops here, where
   * the message can name the account, instead of at the constraint.
   */
  async #accountOf(customerAccountId: string): Promise<CustomerAccountRecord> {
    const account = await this.deps.customerAccounts.findById(customerAccountId);
    if (!account) {
      throw new Error(
        `NewsletterSubscriberService: customer account ${customerAccountId} does not resolve, ` +
          'so the subscriber it would own has no organisation to carry.',
      );
    }
    return account;
  }

  /** The caller's owner input, with the organisation a customer owner implies, and whether the account has shown the address to be its own. */
  async #resolveOwner(
    customerAccountId: string | null | undefined,
    email: string,
  ): Promise<{ owner: ResolvedSubscriberOwner; addressProven: boolean }> {
    if (customerAccountId === null || customerAccountId === undefined) {
      return { owner: { kind: 'anonymous' }, addressProven: false };
    }
    const { organizationId, emailVerifiedAt, email: own } = await this.#accountOf(customerAccountId);
    return {
      owner: { kind: 'customer', customerAccountId, organizationId },
      addressProven: Boolean(emailVerifiedAt) && own.toLowerCase() === email,
    };
  }

  /**
   * The subscriber of a customer account's address, and whether it is the
   * account's: linked to it, or of an address the account has shown to be its own.
   * Any other subscriber is not to be told to the account.
   */
  async forAccount(
    email: string,
    customerAccountId: string,
  ): Promise<{ subscriber: NewsletterSubscriber | null; own: boolean }> {
    const address = email.trim().toLowerCase();
    const { addressProven } = await this.#resolveOwner(customerAccountId, address);
    const subscriber = await this.deps.emFactory().findOne(NewsletterSubscriber, { email: address });
    return { subscriber, own: addressProven || subscriber?.customerAccountId === customerAccountId };
  }

  /**
   * The account a followed link links the subscriber to: the one the link was
   * sent for, while it exists and still has the address.
   */
  async #claimedOwner({ email, pendingSignup }: NewsletterSubscriber): Promise<ResolvedSubscriberOwner | undefined> {
    if (!pendingSignup?.account?.byLink) return undefined;
    const account = await this.deps.customerAccounts.findById(pendingSignup.account.id);
    if (!account || account.anonymizedAt || account.deletedAt || account.email.toLowerCase() !== email) return undefined;
    return { kind: 'customer', customerAccountId: account.id, organizationId: account.organizationId };
  }

  /**
   * A sign-up whose answer says nothing about the address: a public form's, and
   * a customer account's that has not shown the address to be its own. It depends
   * on the opt-in mode alone, and under double opt-in it always says that a
   * confirmation was sent: the address is confirmed, or its new consents are
   * recorded, when the link is followed.
   * The e-mail goes out after the answer, so a failure to send it is logged.
   */
  async signUp(input: SubscribeInput): Promise<{ status: 'pending' | 'active' }> {
    const answerable = new Promise<void>((resolve) => setTimeout(resolve, PUBLIC_ANSWER_MS));
    const email = input.email.trim().toLowerCase();
    const submission = await this.#resolveSubmission(input);
    try {
      const { confirmation } = await this.#write(input, email, submission);
      if (confirmation) {
        void this.sendConfirmation(confirmation, email, submission).catch((err: unknown) => {
          console.warn('[newsletter] the confirmation e-mail was not sent', {
            subscriberId: confirmation.subscriberId,
            err: err instanceof Error ? err.message : String(err),
          });
        });
      }
    } finally {
      await answerable;
    }
    return { status: submission.mode === 'single' ? 'active' : 'pending' };
  }

  /**
   * Subscribe (idempotent on email). Returns the resulting status.
   *
   * The write is the `newsletter_subscriber.subscribe` / `.resubscribe` Command
   * (issue #1381, Principle XIII): the row and its one audit entry commit
   * together. Everything that reads another module or the settings — the opt-in
   * mode, the owner's organisation — is resolved here first, and so is whether
   * the address already has a subscriber, which fixes the action and the
   * `objectId` the entry carries. The confirmation e-mail and the
   * observability event follow the commit.
   *
   * Feature 196 — the consents are resolved first of all, for a concrete
   * channel (FR-003), and a missing required one is refused
   * `422 NEWSLETTER_CONSENT_REQUIRED` before anything is read or written
   * (FR-008): no subscriber, record, audit entry, e-mail or event.
   */
  async subscribe(input: SubscribeInput): Promise<{ status: 'pending' | 'active' }> {
    const email = input.email.trim().toLowerCase();
    const submission = await this.#resolveSubmission(input);
    const { status, confirmation } = await this.#write(input, email, submission);
    if (confirmation) await this.sendConfirmation(confirmation, email, submission);
    return { status: status === 'active' ? 'active' : 'pending' };
  }

  /** The consents given, and the opt-in mode — read before anything about the address. */
  async #resolveSubmission(input: SubscribeInput): Promise<ResolvedSubmission> {
    // The submission time (D8): the records' grant time and `consentAt`.
    const grantedAt = new Date();

    const channelId = input.salesChannelId;
    let defaultChannelId: Promise<string | null> | undefined;
    const systemDefault = (): Promise<string | null> => (defaultChannelId ??= this.deps.resolveDefaultChannelId());
    const consentChannelId = input.consents.channelId ?? channelId ?? (await systemDefault());
    if (consentChannelId === null) {
      // FR-003 — a request always resolves a concrete channel; a composition
      // with no system-default channel cannot say which consents apply.
      throw new Error('NewsletterSubscriberService: no sales channel resolves, so the applicable consents are unknown.');
    }
    const { missing, grants } = await this.deps.consentCatalog.resolveSubmission({
      channelId: consentChannelId,
      language: input.consents.language,
      codes: input.consents.codes,
      enforce: input.consents.enforce,
    });
    assertConsentsGiven(missing);

    const settingsChannelId = channelId ?? (await systemDefault());
    const mode = await this.deps.optIn.resolveMode(settingsChannelId);
    const page = { channelId: consentChannelId, language: input.consents.language ?? null };
    return { grantedAt, grants, settingsChannelId, page, mode };
  }

  /** The Command, then the enrolment and the event that follow its commit. */
  async #write(
    input: SubscribeInput,
    email: string,
    { grantedAt, grants, mode }: ResolvedSubmission,
  ): Promise<{
    status: NewsletterSubscriberHookData['status'];
    confirmation: { subscriberId: string; signupId: string | null } | null;
  }> {
    // D-187 — resolved **before** the write, so a refusal leaves no owned,
    // unattributed subscriber behind.
    const { owner, addressProven } = await this.#resolveOwner(input.customerAccountId, email);

    const em = this.deps.emFactory();
    const existing = await em.findOne(NewsletterSubscriber, { email });
    // The tags before the write, so enrolment can tell a newly given tag from
    // one the subscriber already carried (issue #1833).
    const tagIdsBefore = existing
      ? (await em.find(NewsletterSubscriberTag, { subscriberId: existing.id })).map((link) => link.tagId)
      : [];
    const { subscriber, applied, confirmation } = await this.deps.commandBus.run(
      makeSubscribeSubscriberCommand({
        subscriberId: existing?.id ?? randomUUID(),
        isNew: existing === null,
        email,
        salesChannelId: input.salesChannelId,
        mode,
        entry: input.entry ?? 'public',
        owner,
        addressProven,
        source: input.source ?? null,
        tags: input.tags,
        customFields: input.customFields,
        consents: { source: input.consents.source, grantedAt, grants },
      }),
    );

    // A sign-up that waits for its link has subscribed nobody to anything yet:
    // `confirm` enrols the address and emits the event.
    if (applied) {
      await this.#enrol({ ...subscriber, tagIdsBefore });
      this.#emitSubscribed(subscriber, email);
    }

    return {
      status: subscriber.status,
      confirmation: confirmation && { subscriberId: subscriber.subscriberId, signupId: confirmation.signupId },
    };
  }

  /**
   * Confirm a sign-up from its signed token: the subscriber's id and, where the
   * sign-up has one, its own. The `newsletter_subscriber.confirm` Command (issue
   * #1381) runs only for the sign-up that waits: a `pending` subscriber, or an
   * active one whose newer consents wait for the link. Any other link changes
   * nothing and fires no hook (issue #1843) — `{ ok: true }` while the address is
   * subscribed, so a re-clicked link still answers well, else `{ ok: false }`.
   */
  async confirm(subscriberId: string, signupId: string | null = null): Promise<{ ok: boolean }> {
    if (!isUuidShape(subscriberId)) return { ok: false };
    const em = this.deps.emFactory();
    const subscriber = await em.findOne(NewsletterSubscriber, { id: subscriberId });
    if (!subscriber) return { ok: false };
    const waits =
      (subscriber.status === 'pending' || Boolean(subscriber.pendingSignup)) &&
      (subscriber.pendingSignup?.id ?? null) === signupId;
    if (subscriber.status !== 'active' && !(subscriber.status === 'pending' && waits)) return { ok: false };
    if (!waits) return { ok: true };
    // An address that becomes active is enrolled with every tag it carries; one
    // that was active, for the tags this sign-up adds.
    const tagIdsBefore =
      subscriber.status === 'active'
        ? (await em.find(NewsletterSubscriberTag, { subscriberId })).map((link) => link.tagId)
        : null;
    const owner = await this.#claimedOwner(subscriber);
    const { subscriber: confirmed, applied } = await this.deps.commandBus.run(
      makeConfirmSubscriberCommand({ subscriberId, signupId, ...(owner ? { owner } : {}) }),
    );
    if (!applied) return { ok: confirmed.status === 'active' };
    await this.#enrol({ ...confirmed, tagIdsBefore: tagIdsBefore ?? confirmed.tagIds });
    // A subscriber who was pending had the event with the sign-up.
    if (confirmed.previousStatus === 'active') this.#emitSubscribed(confirmed, subscriber.email);
    return { ok: true };
  }

  #emitSubscribed({ subscriberId, status }: NewsletterSubscriberHookData, email: string): void {
    this.deps.emitEvent?.('newsletter.subscribed.v1', { subscriberId, email, status });
  }

  /**
   * Automation enrolment after a committed subscribe or confirmation (issue
   * #1833). The subscriber write has already committed, so a failure to enrol
   * is named and does not turn the visitor's successful sign-up into an
   * error — the same treatment as the confirmation e-mail.
   */
  async #enrol(written: NewsletterSubscriberHookData & { tagIdsBefore: readonly string[] }): Promise<void> {
    if (!this.deps.enrolAutomations) return;
    try {
      await this.deps.enrolAutomations({
        subscriberId: written.subscriberId,
        previousStatus: written.previousStatus,
        status: written.status,
        tagIdsBefore: written.tagIdsBefore,
        tagIdsAfter: written.tagIds,
      });
    } catch (err) {
      console.warn('[newsletter] automation enrolment failed after a committed subscriber write', {
        subscriberId: written.subscriberId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Unsubscribe with an optional reason; writes a suppression row. Idempotent.
   * The `newsletter_subscriber.unsubscribe` Command (issue #1381); the observability event
   * follows the commit.
   */
  async unsubscribe(subscriberId: string, reason?: string): Promise<{ ok: boolean }> {
    const outcome = await this.deps.commandBus.run(makeUnsubscribeSubscriberCommand({ subscriberId, reason }));
    if (outcome.unsubscribed) {
      this.deps.emitEvent?.('newsletter.unsubscribed.v1', {
        subscriberId: outcome.unsubscribed.subscriberId,
        email: outcome.unsubscribed.email,
        reason: reason ?? null,
      });
    }
    return { ok: outcome.ok };
  }

  /** Takes back a sign-up an account made with an address that is not shown to be its own. */
  async withdrawSignup(subscriberId: string, customerAccountId: string): Promise<{ ok: true }> {
    await this.deps.commandBus.run(makeWithdrawSignupCommand({ subscriberId, customerAccountId }));
    return { ok: true };
  }

  /**
   * Suppress an address on provider feedback (hard bounce / complaint — FR-035).
   * Writes a suppression row (idempotent) so the address is excluded from all
   * future sends regardless of targeting; a complaint/bounce suppression is NOT
   * lifted by a later re-subscribe (only an explicit unsubscribe is).
   *
   * The `newsletter_suppression.bounce` / `newsletter_suppression.complaint` Command (issue #1381).
   * Which row the entry is filed under is resolved here first: the address's
   * subscriber, or else its suppression row (#470).
   */
  async suppress(email: string, reason: 'bounce' | 'complaint', detail?: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    const em = this.deps.emFactory();
    const subscriber = await em.findOne(NewsletterSubscriber, { email: normalized });
    const suppression = subscriber ? null : await em.findOne(NewsletterSuppression, { email: normalized });
    const target: SuppressionTarget = subscriber
      ? { objectType: 'newsletter_subscriber', objectId: subscriber.id }
      : {
          objectType: 'newsletter_suppression',
          objectId: suppression?.id ?? randomUUID(),
          exists: suppression !== null,
        };
    await this.deps.commandBus.run(makeSuppressSubscriberCommand({ email: normalized, reason, detail, target }));
  }

  private async sendConfirmation(
    { subscriberId, signupId }: { subscriberId: string; signupId: string | null },
    email: string,
    { settingsChannelId, page }: Pick<ResolvedSubmission, 'settingsChannelId' | 'page'>,
  ): Promise<void> {
    if (!this.deps.mailer) return;
    const channel = (await this.deps.channelById?.(page.channelId)) ?? null;
    const language = channel && channelLanguage(channel, page.language);
    const token = await this.deps.optIn.mintConfirmToken(subscriberId, settingsChannelId, signupId, language);
    const url = this.deps.links.confirm(token);
    const handled = await this.deps.templateEmail?.trySend({
      code: NEWSLETTER_CONFIRMATION_EMAIL_CODE,
      to: email,
      messageId: `newsletter-confirm-${token}`,
      variables: { confirmUrl: url },
      salesChannelId: page.channelId,
      language,
    });
    if (handled) return;
    const outcome = await this.deps.mailer.send({
      messageId: `newsletter-confirm-${token}`,
      to: email,
      subject: 'Confirm your newsletter subscription',
      text: `Please confirm your subscription by opening this link:\n${url}\n`,
      html: `<p>Please confirm your subscription:</p><p><a href="${url}">Confirm subscription</a></p>`,
      kind: 'newsletter_confirmation',
    });
    // Only the transport's refusal is named here. `logged` (issue #186) is the
    // console driver saying no mail server is configured: it has already
    // written the message to the log itself, and the delivery record says so.
    if (outcome.status === 'suppressed') {
      // The subscriber row exists in `pending` either way; without the message
      // the double opt-in never completes, so it is named — and D-59's record
      // is what an operator reads when the subscriber says it never arrived.
      console.warn('[newsletter] the confirmation e-mail was not sent', {
        subscriberId,
        reason: outcome.reason,
      });
    }
  }
}

/** The channel language a page language names, by its whole tag or its first part; `null`: the channel's default. */
function channelLanguage(channel: ChannelUrlFacts, requested: string | null): string | null {
  const wanted = requested?.toLowerCase();
  if (wanted === undefined) return null;
  const codes = channelUrlLanguages(channel).map((language) => language.languageCode);
  const primary = (code: string): string => code.toLowerCase().split('-')[0]!;
  return codes.find((code) => code.toLowerCase() === wanted) ?? codes.find((code) => primary(code) === primary(wanted)) ?? null;
}
