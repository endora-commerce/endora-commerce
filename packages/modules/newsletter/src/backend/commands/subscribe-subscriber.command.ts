import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  NEWSLETTER_HOOKABLE_ACTIONS,
  type NewsletterConsentSource,
  type NewsletterSubscriberHookData,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { NewsletterCustomField } from '../entities/newsletter-custom-field.entity.js';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriberTag } from '../entities/newsletter-subscriber-tag.entity.js';
import { NewsletterSubscriber, type NewsletterPendingSignup } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import {
  mergeTypedCustomFields,
  ownerColumns,
  type CustomFieldValue,
  type ResolvedSubscriberOwner,
} from '../services/subscriber-fields.js';
import type { ConsentGrant } from '../services/consent-catalog.service.js';
import { subscriberHookData, subscriberOutboxData } from './subscriber-hook-data.js';
import { subscriberPlanConflict } from './subscriber-plan.js';

/**
 * Confirmation e-mails one address is sent within {@link CONFIRMATION_SEND_WINDOW_MS}
 * from the forms and the account; an operator's entry neither counts nor is limited.
 */
export const CONFIRMATION_SEND_LIMIT = 5;
export const CONFIRMATION_SEND_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Who enters the address, which decides what double opt-in asks of one that has
 * a subscriber already.
 *
 * - `public` — a form anybody may fill in, and the account of a customer who has
 *   not verified the address. Only the link in the e-mail changes a
 *   subscription: an active one is left as it is until then.
 * - `account` — the signed-in customer whose verified address it is. An active
 *   subscription takes the tags and consents at once.
 * - `operator` — the admin API. An address confirmed once needs no second
 *   confirmation, also after an unsubscribe.
 */
export type SubscribeEntry = 'public' | 'account' | 'operator';

/**
 * What the service resolved before the write (issue #1381): everything that
 * reads another module or the settings, and whether the address already has a
 * subscriber — which decides the action and the `objectId` the entry carries.
 */
export interface SubscribeSubscriberPlan {
  /** The existing subscriber's id, or the id a new one is created with. */
  readonly subscriberId: string;
  readonly isNew: boolean;
  /** Trimmed and lower-cased. */
  readonly email: string;
  readonly salesChannelId: string | null;
  readonly mode: 'single' | 'double';
  /** Exact expiry epoch second handed to the confirmation job, when double opt-in is due. */
  readonly confirmationExpiresAt?: number | undefined;
  readonly entry: SubscribeEntry;
  /** The account that has verified the address, whoever enters it; `anonymous` when none has. */
  readonly owner: ResolvedSubscriberOwner;
  /** The customer who verified the address signs up, and the subscriber is not theirs yet: the entry says so. */
  readonly byAddressHolder?: boolean | undefined;
  readonly source: string | null;
  readonly tags?: readonly string[] | undefined;
  readonly customFields?: Readonly<Record<string, CustomFieldValue>> | undefined;
  /** The subscriber's language, `null` when the submission does not say it. */
  readonly language: string | null;
  /**
   * Feature 196 — the consents this submission gave, resolved by
   * `NewsletterConsentCatalog.resolveSubmission` before the write: the given
   * applicable codes, each with the text and language it was shown in. Empty
   * `grants` records nothing and leaves `consentAt` alone (FR-012).
   */
  readonly consents: {
    readonly source: NewsletterConsentSource;
    /** The submission time (D8): every record's `grantedAt`, and `consentAt` when one is written. */
    readonly grantedAt: Date;
    readonly grants: readonly ConsentGrant[];
    /** The channel whose consents were asked; `null` when nobody named one. */
    readonly salesChannelId: string | null;
  };
}

export interface SubscribeSubscriberResult {
  /** What the write's hooks are handed (issue #1843): ids and codes only. */
  readonly subscriber: NewsletterSubscriberHookData;
  /**
   * Whether the sign-up reached the subscriber. `false` for one that waits for its
   * link, and for one refused because the address bounced or complained.
   */
  readonly applied: boolean;
  /** The confirmation e-mail to send, `null` when none is due, may be sent, or is left of the address's share. */
  readonly confirmation: { readonly signupId: string | null; readonly expiresAt: number } | null;
}

/**
 * `newsletter_subscriber.subscribe` / `newsletter_subscriber.resubscribe`
 * (feature 048 US1, issue #1381, Principle XIII).
 *
 * Creates or updates the subscriber for an address, lifts a self-unsubscribe
 * suppression on an explicit re-subscribe that ends active, merges the typed
 * custom fields and the known tags, and stamps the owner (D-187). The bus
 * records the one entry in the write's transaction. It names the subscriber by
 * id and holds the status and the source only, never the address (#470,
 * D-288). The confirmation e-mail and the observability event are the
 * caller's, after the commit.
 *
 * Both actions are hookable (issue #1843, `NEWSLETTER_HOOKABLE_ACTIONS`): a
 * `beforeCommit` hook runs on this transaction once the subscriber and its tags
 * are flushed, and may veto the whole write; an `afterCommit` handler is
 * delivered through the outbox. Before that issue the two actions were
 * `newsletter_subscribe` and `newsletter_resubscribe`, which the hook
 * mechanism's dotted action grammar refuses; entries recorded before keep them.
 *
 * Feature 196 (FR-010 – FR-013) — the submission's consent records are written
 * here, in the same transaction as the subscriber: one row per grant, the text
 * snapshot and language as shown. `consentAt` becomes the grant time iff at
 * least one record is written, and each granted definition's
 * `first_granted_at` is stamped once (FR-002, research R-5). The entry adds the
 * consent source and the granted codes — never a text, a language or the
 * address (FR-011) — and the channel they were given in, and the subscriber's
 * language when it changed: both are codes. Hook and outbox data are unchanged.
 *
 * A form's sign-up that waits for its link records none of that yet: what it
 * asked is kept as `pendingSignup.proposal`, and the confirm Command writes it.
 */
export function makeSubscribeSubscriberCommand(
  plan: SubscribeSubscriberPlan,
): Command<SubscribeSubscriberResult> {
  const ref = plan.isNew ? NEWSLETTER_HOOKABLE_ACTIONS.subscribe : NEWSLETTER_HOOKABLE_ACTIONS.resubscribe;
  return {
    action: ref.action,
    objectType: ref.objectType,
    objectId: plan.subscriberId,
    hookData: (result) => result.subscriber,
    outboxData: (result) => subscriberOutboxData(result.subscriber),
    run: async ({ em }) => {
      const suppressed = await em.findOne(NewsletterSuppression, { email: plan.email });
      // Locked, so two sign-ups at once count each other's confirmation e-mail.
      let subscriber = await em.findOne(
        NewsletterSubscriber,
        { email: plan.email },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (plan.isNew ? subscriber !== null : subscriber?.id !== plan.subscriberId) {
        throw subscriberPlanConflict();
      }
      const previousStatus = subscriber?.status ?? null;
      if (!subscriber) {
        subscriber = em.create(NewsletterSubscriber, {
          id: plan.subscriberId,
          email: plan.email,
          status: 'pending',
          source: plan.source,
          salesChannelId: plan.salesChannelId,
          // D-187 — the only place a subscriber is inserted, and the
          // organisation goes in with the account. `ownerColumns` takes a
          // *resolved* owner, so the customer branch has no shape in which the
          // organisation could be omitted; the anonymous branch has none to
          // carry (FR-011).
          ...ownerColumns(plan.owner),
        });
      }
      // An address that bounced or complained gets no e-mail: it cannot confirm, and
      // no form or account makes it active again.
      const undeliverable = suppressed !== null && suppressed.reason !== 'unsubscribe';
      const mayConfirm = plan.mode === 'double' && !undeliverable;
      if (
        undeliverable &&
        plan.entry !== 'operator' &&
        previousStatus !== null &&
        previousStatus !== 'active'
      ) {
        return {
          result: {
            subscriber: await subscriberHookData(em, subscriber, previousStatus),
            applied: false,
            confirmation: null,
          },
          skipAudit: true,
        };
      }
      const grants = plan.consents.grants;
      const consentCodes = grants.map((grant) => grant.code).sort();
      if (plan.owner.kind === 'customer' && subscriber.customerAccountId !== plan.owner.customerAccountId) {
        // The adoption: an account has verified the address since, and nobody
        // owned the subscriber, or one that had the address before (#3413).
        // D-187 — the account and the organisation move together.
        em.assign(subscriber, ownerColumns(plan.owner));
      }
      if (
        plan.mode === 'double' &&
        (plan.entry === 'public' ||
          (plan.entry === 'account' && subscriber.status !== 'active'))
      ) {
        // Nothing is recorded until the link is followed
        // (`confirm-subscriber.command.ts`): an active subscription stays as it
        // is, any other one waits. Where no e-mail may go out, the sign-up its
        // last link belongs to stays.
        const sends = mayConfirm && takeConfirmationSend(subscriber, plan.consents.grantedAt);
        if (subscriber.status !== 'active') {
          // Ended: a link sent before the unsubscribe confirms nothing.
          if (subscriber.status !== 'pending') subscriber.pendingSignup = { id: randomUUID() };
          subscriber.status = 'pending';
        }
        if (sends) {
          const waiting = waitingSignup(subscriber.pendingSignup, plan);
          subscriber.pendingSignup = {
            ...waiting,
            proposal: {
              ...waiting.proposal!,
              expiresAt: Math.max(waiting.proposal?.expiresAt ?? 0, confirmationExpiry(plan)),
            },
          };
        }
        const confirmation = sends ? { signupId: subscriber.pendingSignup!.id, expiresAt: confirmationExpiry(plan) } : null;
        await em.flush();
        return {
          result: {
            subscriber: await subscriberHookData(em, subscriber, previousStatus),
            // An address that was not subscribed is on the list now, waiting.
            applied: subscriber.status === 'pending',
            confirmation,
          },
          after: {
            status: subscriber.status,
            source: plan.source,
            consentSource: plan.consents.source,
            consentCodes,
            awaitingConfirmation: true,
            ...(plan.byAddressHolder ? { byAddressHolder: true } : {}),
          },
        };
      }

      // Activation policy: single opt-in → active now; double opt-in → pending
      // until the e-mail link is followed. An unsubscribe ended the earlier
      // confirmation, so the address is asked again; `confirmedAt` keeps the
      // earlier time until then. Only an operator's entry relies on it.
      const wasActive = subscriber.status === 'active';
      if (plan.mode === 'single' || (plan.entry === 'operator' && subscriber.confirmedAt)) {
        subscriber.status = 'active';
        subscriber.pendingSignup = null;
        if (plan.mode === 'single') subscriber.confirmedAt ??= new Date();
      } else if (!wasActive) {
        // An operator's entry, recorded below at once. A first one needs no id, and
        // one still waiting keeps the id its links carry — but not one a form
        // began: this link must not confirm what the form asked.
        if (subscriber.status !== 'pending' || subscriber.pendingSignup?.proposal || subscriber.pendingSignup?.expired) {
          subscriber.pendingSignup = { id: randomUUID() };
        }
        subscriber.status = 'pending';
      }
      const confirmation =
        subscriber.status === 'pending' && mayConfirm
          ? { signupId: subscriber.pendingSignup?.id ?? null, expiresAt: confirmationExpiry(plan) }
          : null;
      // FR-012 — the grant time of the latest submission that recorded a
      // consent; a submission that records none leaves it as it was.
      if (grants.length > 0) subscriber.consentAt = plan.consents.grantedAt;
      // An explicit re-subscribe lifts a prior self-unsubscribe suppression; a
      // bounce or complaint suppression stays.
      if (suppressed && subscriber.status === 'active' && suppressed.reason === 'unsubscribe') {
        em.remove(suppressed);
      }

      // A public form does not say who fills it in: it names a language where none
      // is known, and changes a known one only through a confirmation link.
      const language =
        plan.entry === 'public' && subscriber.language ? {} : applyLanguage(subscriber, plan.language);
      await mergeCustomFields(em, subscriber, plan.customFields);
      // The subscriber first: the tag bridge references it by a plain column,
      // so the unit of work has no relation to order the two inserts by.
      await em.flush();
      await mergeTags(em, subscriber.id, plan.tags);
      await recordConsents(em, subscriber.id, plan.consents);

      return {
        result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: true, confirmation },
        // No address (#470, D-288): the subscriber is the customer's, and the
        // audit log is read without that reach. The entry names it by id.
        // Feature 196 — the codes granted, never their text or language.
        after: {
          status: subscriber.status,
          source: plan.source,
          consentSource: plan.consents.source,
          consentCodes,
          ...consentChannel(plan.consents),
          ...language,
          ...(plan.byAddressHolder ? { byAddressHolder: true } : {}),
        },
      };
    },
  };
}

/**
 * The sign-up that waits from now on. The same one sent again keeps its id, so
 * the link of either e-mail confirms it; another one takes its place.
 */
function waitingSignup(waiting: NewsletterPendingSignup | null, plan: SubscribeSubscriberPlan): NewsletterPendingSignup {
  const proposal: NonNullable<NewsletterPendingSignup['proposal']> = {
    source: plan.consents.source,
    grantedAt: plan.consents.grantedAt.toISOString(),
    grants: plan.consents.grants.map(({ code, type, text, language }) => ({ code, type, text, language })),
    tags: [...(plan.tags ?? [])],
    customFields: { ...(plan.customFields ?? {}) },
    salesChannelId: plan.consents.salesChannelId,
    subscriberLanguage: plan.language,
  };
  // Delivery metadata does not change what the address asked or invalidate its signup ID.
  const previous = waiting?.proposal && { ...waiting.proposal };
  if (previous) {
    delete previous.expiresAt;
  }
  const same = previous && isDeepStrictEqual({ ...previous, grantedAt: proposal.grantedAt }, proposal);
  return same && !waiting?.expired ? waiting! : { id: randomUUID(), proposal };
}

function confirmationExpiry(plan: SubscribeSubscriberPlan): number {
  if (plan.confirmationExpiresAt === undefined) throw new Error('newsletter confirmation expiry was not resolved before the write');
  return plan.confirmationExpiresAt;
}

/** Counts one confirmation e-mail against the address's limit; `false` when it had its share. */
function takeConfirmationSend(subscriber: NewsletterSubscriber, at: Date): boolean {
  const recent = subscriber.confirmationSends.filter(
    (sent) => at.getTime() - new Date(sent).getTime() < CONFIRMATION_SEND_WINDOW_MS,
  );
  if (recent.length >= CONFIRMATION_SEND_LIMIT) return false;
  subscriber.confirmationSends = [...recent, at.toISOString()];
  return true;
}

/** Sets a language that is known and new; answers what the audit entry says of it. */
export function applyLanguage(
  subscriber: NewsletterSubscriber,
  language: string | null | undefined,
): { language?: string; previousLanguage?: string | null } {
  const previous = subscriber.language ?? null;
  if (!language || language === previous) return {};
  subscriber.language = language;
  return { language, previousLanguage: previous };
}

/** The channel of the consents a write recorded, for its audit entry. */
export function consentChannel(consents: {
  readonly grants: readonly unknown[];
  readonly salesChannelId: string | null;
}): { consentSalesChannelId?: string | null } {
  return consents.grants.length > 0 ? { consentSalesChannelId: consents.salesChannelId } : {};
}

export async function mergeCustomFields(
  em: EntityManager,
  subscriber: NewsletterSubscriber,
  incoming: Readonly<Record<string, CustomFieldValue>> | undefined,
): Promise<void> {
  if (!incoming || Object.keys(incoming).length === 0) return;
  const defined = await em.find(NewsletterCustomField, {});
  subscriber.customFields = mergeTypedCustomFields(defined, subscriber.customFields, incoming);
}

export async function mergeTags(em: EntityManager, subscriberId: string, codes: readonly string[] | undefined): Promise<void> {
  if (!codes || codes.length === 0) return;
  const tags = await em.find(NewsletterTag, { code: { $in: [...codes] } });
  for (const tag of tags) {
    const existing = await em.findOne(NewsletterSubscriberTag, { subscriberId, tagId: tag.id });
    if (!existing) em.create(NewsletterSubscriberTag, { subscriberId, tagId: tag.id });
  }
  await em.flush();
}

/**
 * One record per grant — appended, never replacing an earlier one (a
 * re-subscribe keeps its history) — and `first_granted_at` stamped on each
 * granted definition that has none yet. After the subscriber's own flush: the
 * record references it by a plain column, so the unit of work has no relation
 * to order the inserts by.
 */
export async function recordConsents(
  em: EntityManager,
  subscriberId: string,
  consents: SubscribeSubscriberPlan['consents'],
): Promise<void> {
  if (consents.grants.length === 0) return;
  for (const grant of consents.grants) {
    em.create(NewsletterSubscriberConsent, {
      subscriberId,
      code: grant.code,
      type: grant.type,
      text: grant.text,
      language: grant.language,
      salesChannelId: consents.salesChannelId,
      grantedAt: consents.grantedAt,
      source: consents.source,
    });
  }
  const firstGrants = await em.find(NewsletterConsentDefinition, {
    code: { $in: consents.grants.map((grant) => grant.code) },
    firstGrantedAt: null,
  });
  for (const definition of firstGrants) definition.firstGrantedAt = consents.grantedAt;
  await em.flush();
}
