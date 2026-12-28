import type { EntityManager } from '@mikro-orm/postgresql';
import {
  NEWSLETTER_EVENTS,
  channelUrlLanguages,
  isUuidShape,
  type ChannelUrlFacts,
  type CustomerAccountReadPort,
  type NewsletterConsentSource,
  type NewsletterSubscriberHookData,
  type NewsletterSubscriberConfirmedEventV1,
} from '@endora-commerce/contracts';
import { randomUUID } from 'node:crypto';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { getTenantContext, mergeWriteRefusal, withSystemScope } from '@endora-commerce/platform/tenancy';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSubscriberTag } from '../entities/newsletter-subscriber-tag.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { makeConfirmSubscriberCommand } from '../commands/confirm-subscriber.command.js';
import { makeSubscribeSubscriberCommand, type SubscribeEntry } from '../commands/subscribe-subscriber.command.js';
import {
  makeSuppressSubscriberCommand,
  type SuppressionTarget,
} from '../commands/suppress-subscriber.command.js';
import { makeUnsubscribeSubscriberCommand } from '../commands/unsubscribe-subscriber.command.js';
import type { SubscriberEnrolmentTransition } from './automation.service.js';
import { assertConsentsGiven, type ConsentGrant, type NewsletterConsentCatalog } from './consent-catalog.service.js';
import { signupWaits, type ConfirmationEmailJob, type NewsletterConfirmationEmail } from './confirmation-email.js';
import type { NewsletterOptInService } from './opt-in.service.js';
import type { ResolvedSubscriberOwner } from './subscriber-fields.js';

export { mergeTypedCustomFields, NEWSLETTER_CUSTOM_FIELD_TEXT_MAX } from './subscriber-fields.js';

export interface NewsletterLinkBuilder {
  confirm(token: string): string;
  unsubscribe(token: string): string;
}

export function newsletterLinkBuilder(publicBaseUrl: string): NewsletterLinkBuilder {
  const to = (path: string) => (token: string) =>
    `${publicBaseUrl}/api/v1/newsletter/${path}?token=${encodeURIComponent(token)}`;
  return { confirm: to('confirm'), unsubscribe: to('unsubscribe') };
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
  /** The subscriber's language, as an operator names it; a sign-up's is that of its page (`consents.language`). */
  language?: string;
  /** Who enters the address ({@link SubscribeEntry}); absent, `public`, which trusts it least. */
  entry?: SubscribeEntry;
  /** The account that verified the address signs up, and the subscriber is not its yet. */
  byAddressHolder?: boolean;
  consents: SubscribeConsentsInput;
}

/** What a submission resolves to before anything about its address is read. */
interface ResolvedSubmission {
  /** The submission time (D8): the records' grant time and `consentAt`. */
  readonly grantedAt: Date;
  readonly grants: readonly ConsentGrant[];
  /** The channel whose consents were asked; `null` where only the system default could stand in for it. */
  readonly consentChannelId: string | null;
  /** The language to record; `null` when the page's is not one of the channel's. */
  readonly language: string | null;
  /** The channel and the language of the page: what the confirmation e-mail is written for. */
  readonly page: { readonly channelId: string; readonly language: string | null };
  readonly mode: 'single' | 'double';
  /** Resolved once before the Command so the queued job and stored proposal share one expiry. */
  readonly confirmationExpiresAt: number | undefined;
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
  /**
   * `customer_accounts`' read model: which account has verified the address, and
   * so owns the subscriber. Required: without the answer a subscriber would be
   * written as nobody's while its account exists. The module is
   * `nonDeactivatable`, so the port always answers.
   */
  customerAccounts: Pick<CustomerAccountReadPort, 'findVerifiedByEmails'>;
  confirmationEmail: Pick<NewsletterConfirmationEmail, 'deliver'>;
  /** Hands the confirmation e-mail to the worker; absent, without a queue, it is sent in place. */
  enqueueConfirmation?: (job: ConfirmationEmailJob) => Promise<unknown>;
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
  /** The automations a sign-up could open to a subscriber (issue #3590) — `NewsletterAutomationService.closedTo`. */
  automationsClosedTo?: (subscriberId: string) => Promise<string[]>;
  /**
   * Feature 196 — resolves a submission's consents for its channel and
   * language (`specs/196-newsletter-consents/` research R-6). Required: a
   * subscribe that could not check the required set must not happen.
   */
  consentCatalog: Pick<NewsletterConsentCatalog, 'resolveSubmission'>;
}

export const NEWSLETTER_SIGN_UP_REASON = 'newsletter: a sign-up by e-mail address';
const NEWSLETTER_CONFIRMATION_EMAIL_REASON = 'newsletter: the confirmation e-mail of a sign-up';

/** Runs `fn` in the system scope, entering one only where the caller is not in it already. */
export function inSystemScope<T>(reason: string, fn: () => Promise<T>): Promise<T> {
  return getTenantContext()?.mode === 'system' ? fn() : withSystemScope(reason, fn);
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
   * The owner of an address: the account that has verified it, whoever enters
   * the address. The session says nothing about it — a customer may have an
   * address that is not theirs, and sign up with any other in the footer.
   *
   * Nobody's while the account's organization, or the one of the account that
   * owns the subscriber so far, is being merged and takes no write; the daily
   * check links the subscriber afterwards.
   */
  async #ownerOf(email: string, existing: NewsletterSubscriber | null): Promise<ResolvedSubscriberOwner> {
    const [holder] = await this.deps.customerAccounts.findVerifiedByEmails([email]);
    const writable = (id: string | null | undefined): boolean => !id || mergeWriteRefusal('organization', id) === null;
    return holder && writable(holder.organizationId) && writable(existing?.organizationId)
      ? { kind: 'customer', customerAccountId: holder.customerAccountId, organizationId: holder.organizationId }
      : { kind: 'anonymous' };
  }

  /**
   * A sign-up by somebody who has not shown that the address is theirs: a public
   * form's, and one in an account whose address is not verified. The answer
   * depends on the opt-in mode alone, and
   * under double opt-in it always says that a confirmation was sent: the address
   * is confirmed, or its new consents are recorded, when the link is followed.
   * The e-mail goes out after the answer, from the queue where there is one.
   *
   * The address decides, not who is signed in: a customer's session reaches only
   * the customer's own subscribers, so the write runs in the system scope.
   */
  async signUp(input: Omit<SubscribeInput, 'entry'>): Promise<{ status: 'pending' | 'active' }> {
    const answerable = new Promise<void>((resolve) => setTimeout(resolve, PUBLIC_ANSWER_MS));
    const email = input.email.trim().toLowerCase();
    const submission = await this.#resolveSubmission(input);
    try {
      const { confirmation } = await inSystemScope(NEWSLETTER_SIGN_UP_REASON, () =>
        this.#write({ ...input, entry: 'public' }, email, submission),
      );
      if (confirmation) {
        void this.#sendConfirmation(confirmation, submission).catch((err: unknown) =>
          logUnsent(confirmation.subscriberId, err),
        );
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
    if (confirmation) await this.#sendConfirmation(confirmation, submission);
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
    const confirmationExpiresAt = mode === 'double'
      ? Math.floor(Date.now() / 1000) + await this.deps.optIn.confirmTtlSeconds(settingsChannelId)
      : undefined;
    const page = { channelId: consentChannelId, language: input.consents.language ?? null };
    return {
      grantedAt,
      grants,
      consentChannelId: input.consents.channelId ?? channelId,
      language: input.language ?? (await this.#pageLanguage(page)),
      page,
      mode,
      confirmationExpiresAt,
    };
  }

  /** The channel's language a page names; `null` when the page names none of them. */
  async #pageLanguage(page: ResolvedSubmission['page']): Promise<string | null> {
    if (page.language === null) return null;
    const channel = await this.deps.channelById?.(page.channelId);
    return channel ? channelLanguage(channel, page.language) : null;
  }

  /** The Command, then the enrolment and the event that follow its commit. */
  async #write(
    input: SubscribeInput,
    email: string,
    { grantedAt, grants, consentChannelId, language, mode, confirmationExpiresAt }: ResolvedSubmission,
  ): Promise<{
    status: NewsletterSubscriberHookData['status'];
    confirmation: { subscriberId: string; signupId: string | null; expiresAt: number } | null;
  }> {
    // D-187 — resolved **before** the write: it is another module's answer.
    const em = this.deps.emFactory();
    const existing = await em.findOne(NewsletterSubscriber, { email });
    const owner = await this.#ownerOf(email, existing);
    // The tags before the write, so enrolment can tell a newly given tag from
    // one the subscriber already carried (issue #1833).
    const tagIdsBefore = existing
      ? (await em.find(NewsletterSubscriberTag, { subscriberId: existing.id })).map((link) => link.tagId)
      : [];
    // Only the person's own sign-up opens an automation: an operator's entries, however many, start none by it.
    const closedBefore = existing && input.entry !== 'operator' ? await this.#closedTo(existing.id) : [];
    const { subscriber, applied, confirmation } = await this.deps.commandBus.run(
      makeSubscribeSubscriberCommand({
        subscriberId: existing?.id ?? randomUUID(),
        isNew: existing === null,
        email,
        salesChannelId: input.salesChannelId,
        mode,
        confirmationExpiresAt,
        entry: input.entry ?? 'public',
        byAddressHolder: input.byAddressHolder,
        owner,
        source: input.source ?? null,
        tags: input.tags,
        customFields: input.customFields,
        language,
        consents: { source: input.consents.source, grantedAt, grants, salesChannelId: consentChannelId },
      }),
    );

    // A sign-up that waits for its link has subscribed nobody to anything yet:
    // `confirm` enrols the address and emits the event.
    if (applied) {
      await this.#enrol({ ...subscriber, tagIdsBefore, closedBefore });
      this.#emitSubscribed(subscriber, email);
    }

    return {
      status: subscriber.status,
      confirmation: confirmation && { subscriberId: subscriber.subscriberId, ...confirmation },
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
    if (!signupWaits(subscriber, signupId)) return { ok: subscriber.pendingSignup?.expired === true ? false : subscriber.status === 'active' };
    // An address that becomes active is enrolled with every tag it carries; one
    // that was active, for the tags this sign-up adds.
    const tagIdsBefore =
      subscriber.status === 'active'
        ? (await em.find(NewsletterSubscriberTag, { subscriberId })).map((link) => link.tagId)
        : null;
    const closedBefore = await this.#closedTo(subscriberId);
    const { subscriber: confirmed, applied } = await this.deps.commandBus.run(
      makeConfirmSubscriberCommand({ subscriberId, signupId }),
    );
    if (!applied) return { ok: confirmed.status === 'active' };
    await this.#enrol({ ...confirmed, tagIdsBefore: tagIdsBefore ?? confirmed.tagIds, closedBefore });
    // A subscriber who was pending had `subscribed` with the sign-up, and is subscribed only now (issue #1898).
    if (confirmed.previousStatus === 'active') this.#emitSubscribed(confirmed, subscriber.email);
    else this.#emitConfirmed({ subscriberId, email: subscriber.email, salesChannelId: confirmed.salesChannelId });
    return { ok: true };
  }

  #emitSubscribed({ subscriberId, status }: NewsletterSubscriberHookData, email: string): void {
    this.deps.emitEvent?.(NEWSLETTER_EVENTS.SUBSCRIBED, { subscriberId, email, status });
  }

  #emitConfirmed(event: NewsletterSubscriberConfirmedEventV1): void {
    this.deps.emitEvent?.(NEWSLETTER_EVENTS.SUBSCRIBER_CONFIRMED, { ...event });
  }

  /** A failure to ask is named and does not stop the sign-up, as one to enrol does not. */
  async #closedTo(subscriberId: string): Promise<string[]> {
    try {
      return (await this.deps.automationsClosedTo?.(subscriberId)) ?? [];
    } catch (err) {
      console.warn('[newsletter] the automations a sign-up could open were not read', {
        subscriberId,
        err: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /**
   * Automation enrolment after a committed subscribe or confirmation (issue
   * #1833). The subscriber write has already committed, so a failure to enrol
   * is named and does not turn the visitor's successful sign-up into an
   * error — the same treatment as the confirmation e-mail.
   */
  async #enrol(
    written: NewsletterSubscriberHookData & Pick<SubscriberEnrolmentTransition, 'tagIdsBefore' | 'closedBefore'>,
  ): Promise<void> {
    if (!this.deps.enrolAutomations) return;
    try {
      await this.deps.enrolAutomations({
        subscriberId: written.subscriberId,
        previousStatus: written.previousStatus,
        status: written.status,
        tagIdsBefore: written.tagIdsBefore,
        tagIdsAfter: written.tagIds,
        closedBefore: written.closedBefore,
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
  async unsubscribe(
    subscriberId: string,
    reason?: string,
    options: { readonly ownedBy?: string; readonly byAddressHolder?: boolean } = {},
  ): Promise<{ ok: boolean }> {
    const outcome = await this.deps.commandBus.run(
      makeUnsubscribeSubscriberCommand({ subscriberId, reason, ...options }),
    );
    if (outcome.unsubscribed) {
      this.deps.emitEvent?.(NEWSLETTER_EVENTS.UNSUBSCRIBED, {
        subscriberId: outcome.unsubscribed.subscriberId,
        email: outcome.unsubscribed.email,
        reason: reason ?? null,
      });
    }
    return { ok: outcome.ok };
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

  /**
   * Has the confirmation e-mail sent (issue #3155): by the worker, which tries
   * again when the mail server does not take it, or here, once, where there is
   * no queue or the queue refuses the job. The queue is not waited for.
   */
  async #sendConfirmation(
    { subscriberId, signupId, expiresAt }: { subscriberId: string; signupId: string | null; expiresAt: number },
    { page }: Pick<ResolvedSubmission, 'page'>,
  ): Promise<void> {
    const job: ConfirmationEmailJob = {
      subscriberId,
      signupId,
      salesChannelId: page.channelId,
      language: await this.#pageLanguage(page),
      expiresAt,
    };
    const sendHere = async (): Promise<void> => {
      await inSystemScope(NEWSLETTER_CONFIRMATION_EMAIL_REASON, () => this.deps.confirmationEmail.deliver(job));
    };
    const { enqueueConfirmation } = this.deps;
    if (!enqueueConfirmation) return sendHere();
    void enqueueConfirmation(job)
      .catch((err: unknown) => {
        console.warn('[newsletter] the confirmation e-mail could not be queued', { subscriberId, err: messageOf(err) });
        return sendHere();
      })
      .catch((err: unknown) => logUnsent(subscriberId, err));
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function logUnsent(subscriberId: string, err: unknown): void {
  console.warn('[newsletter] the confirmation e-mail was not sent', { subscriberId, err: messageOf(err) });
}

/** The channel language a page language names, by its whole tag or its first part; `null`: the channel's default. */
function channelLanguage(channel: ChannelUrlFacts, requested: string | null): string | null {
  const wanted = requested?.toLowerCase();
  if (wanted === undefined) return null;
  const codes = channelUrlLanguages(channel).map((language) => language.languageCode);
  const primary = (code: string): string => code.toLowerCase().split('-')[0]!;
  return codes.find((code) => code.toLowerCase() === wanted) ?? codes.find((code) => primary(code) === primary(wanted)) ?? null;
}
