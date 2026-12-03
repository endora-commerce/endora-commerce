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
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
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
  readonly owner: ResolvedSubscriberOwner;
  readonly source: string | null;
  readonly tags?: readonly string[] | undefined;
  readonly customFields?: Readonly<Record<string, CustomFieldValue>> | undefined;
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
  };
}

/**
 * The write's outcome, which is also what its hooks are handed (issue #1843):
 * ids and codes only.
 */
export type SubscribeSubscriberResult = NewsletterSubscriberHookData;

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
 * address (FR-011). Hook and outbox data are unchanged.
 */
export function makeSubscribeSubscriberCommand(
  plan: SubscribeSubscriberPlan,
): Command<SubscribeSubscriberResult> {
  const ref = plan.isNew ? NEWSLETTER_HOOKABLE_ACTIONS.subscribe : NEWSLETTER_HOOKABLE_ACTIONS.resubscribe;
  return {
    action: ref.action,
    objectType: ref.objectType,
    objectId: plan.subscriberId,
    hookData: (result) => result,
    outboxData: subscriberOutboxData,
    run: async ({ em }) => {
      const suppressed = await em.findOne(NewsletterSuppression, { email: plan.email });
      let subscriber = await em.findOne(NewsletterSubscriber, { email: plan.email });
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
      if (plan.owner.kind === 'customer' && !subscriber.customerAccountId) {
        // The adoption: a subscriber who signed up anonymously and has now
        // signed in. D-187 — the account and the organisation move together.
        em.assign(subscriber, ownerColumns(plan.owner));
      }

      // Activation policy: single opt-in (or already confirmed) → active now;
      // double opt-in → pending until the email link is followed.
      const wasActive = subscriber.status === 'active';
      if (plan.mode === 'single' || subscriber.confirmedAt) {
        subscriber.status = 'active';
        if (plan.mode === 'single') subscriber.confirmedAt ??= new Date();
      } else if (!wasActive) {
        subscriber.status = 'pending';
      }
      // FR-012 — the grant time of the latest submission that recorded a
      // consent; a submission that records none leaves it as it was. Double
      // opt-in writes it here, while pending, and confirming leaves it (FR-013).
      const grants = plan.consents.grants;
      if (grants.length > 0) subscriber.consentAt = plan.consents.grantedAt;
      // An explicit re-subscribe lifts a prior self-unsubscribe suppression; a
      // bounce or complaint suppression stays.
      if (suppressed && subscriber.status === 'active' && suppressed.reason === 'unsubscribe') {
        em.remove(suppressed);
      }

      await mergeCustomFields(em, subscriber, plan.customFields);
      // The subscriber first: the tag bridge references it by a plain column,
      // so the unit of work has no relation to order the two inserts by.
      await em.flush();
      await mergeTags(em, subscriber.id, plan.tags);
      await recordConsents(em, subscriber.id, plan.consents);

      return {
        result: await subscriberHookData(em, subscriber, previousStatus),
        // No address (#470, D-288): the subscriber is the customer's, and the
        // audit log is read without that reach. The entry names it by id.
        // Feature 196 — the codes granted, never their text or language.
        after: {
          status: subscriber.status,
          source: plan.source,
          consentSource: plan.consents.source,
          consentCodes: grants.map((grant) => grant.code).sort(),
        },
      };
    },
  };
}

async function mergeCustomFields(
  em: EntityManager,
  subscriber: NewsletterSubscriber,
  incoming: Readonly<Record<string, CustomFieldValue>> | undefined,
): Promise<void> {
  if (!incoming || Object.keys(incoming).length === 0) return;
  const defined = await em.find(NewsletterCustomField, {});
  subscriber.customFields = mergeTypedCustomFields(defined, subscriber.customFields, incoming);
}

async function mergeTags(em: EntityManager, subscriberId: string, codes: readonly string[] | undefined): Promise<void> {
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
async function recordConsents(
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
