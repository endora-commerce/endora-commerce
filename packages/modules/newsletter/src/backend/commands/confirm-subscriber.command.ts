import { isDeepStrictEqual } from 'node:util';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, NEWSLETTER_HOOKABLE_ACTIONS, type NewsletterSubscriberHookData } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber, type NewsletterPendingSignup } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { applyLanguage, consentChannel, mergeCustomFields, mergeTags, recordConsents } from './subscribe-subscriber.command.js';
import { subscriberHookData, subscriberOutboxData } from './subscriber-hook-data.js';
import { subscriberPlanConflict } from './subscriber-plan.js';

export interface ConfirmSubscriberResult {
  /** What the write's hooks are handed (issue #1843): ids and codes only. */
  readonly subscriber: NewsletterSubscriberHookData;
  /** `false` when the sign-up no longer waited: a second click that lost the race. */
  readonly applied: boolean;
}

/**
 * `newsletter_subscriber.confirm` (feature 048 US1, issue #1381, Principle
 * XIII; `newsletter_confirm` before issue #1843).
 *
 * Activates a double opt-in subscriber from a verified confirmation token, and
 * records what the sign-up the link belongs to asked: its tags and custom
 * fields, and the consents. An address that was subscribed already gives again
 * only a consent whose text differs from the one it last gave in that sales
 * channel; any other one
 * gives them all, whatever was recorded before. The caller runs it only for a sign-up it found waiting
 * (`NewsletterSubscriberService.confirm`), so an unknown, malformed or already
 * confirmed link is answered there and runs nothing. Inside the transaction the
 * row it was planned against may have gone — deleted in between — which
 * refuses `409` as the subscribe plan does; or may no longer be waiting — a
 * second click that won the race — which writes and records nothing, and
 * hands the hooks `previousStatus` equal to `status`. The one entry holds the
 * new status, and the source and codes of the consents it recorded.
 *
 * Hookable (issue #1843): a `beforeCommit` hook runs on this transaction after
 * the activation is flushed and may veto it; an `afterCommit` handler is
 * delivered through the outbox.
 */
export function makeConfirmSubscriberCommand(input: {
  subscriberId: string;
  /** The sign-up the link belongs to; none for a first one. */
  signupId?: string | null;
}): Command<ConfirmSubscriberResult> {
  const ref = NEWSLETTER_HOOKABLE_ACTIONS.confirm;
  return {
    action: ref.action,
    objectType: ref.objectType,
    objectId: input.subscriberId,
    hookData: (result) => result.subscriber,
    outboxData: (result) => subscriberOutboxData(result.subscriber),
    run: async ({ em }) => {
      const subscriber = isUuidShape(input.subscriberId)
        ? await em.findOne(
            NewsletterSubscriber,
            { id: input.subscriberId },
            // Locked, so a link opened twice at once is applied once.
            { lockMode: LockMode.PESSIMISTIC_WRITE },
          )
        : null;
      if (!subscriber) throw subscriberPlanConflict();
      const previousStatus = subscriber.status;
      const waiting = subscriber.pendingSignup;
      const proposal = waiting?.proposal;
      const waits = subscriber.status === 'pending' || (subscriber.status === 'active' && proposal !== undefined);
      if (!waits || waiting?.expired === true || (waiting?.id ?? null) !== (input.signupId ?? null)) {
        return {
          result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: false },
          skipAudit: true,
        };
      }
      subscriber.pendingSignup = null;
      if (previousStatus === 'active') {
        const recorded = await applyProposal(em, subscriber, proposal!, await changedGrants(em, subscriber.id, proposal!));
        return {
          result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: true },
          after: { status: 'active', ...recorded },
        };
      }
      subscriber.status = 'active';
      subscriber.confirmedAt = new Date();
      // The confirmed sign-up lifts the suppression an unsubscribe left; a bounce
      // or complaint one stays.
      const suppressed = await em.findOne(NewsletterSuppression, { email: subscriber.email });
      if (suppressed?.reason === 'unsubscribe') em.remove(suppressed);
      await em.flush();
      // Feature 196 (FR-013) — `confirmedAt` is the click and `consentAt` stays
      // the time of the sign-up, which the proposal carries. A sign-up without
      // one had its consents recorded when it was entered.
      const recorded = proposal ? await applyProposal(em, subscriber, proposal, proposal.grants) : {};
      return {
        result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: true },
        after: { status: 'active', ...recorded },
      };
    },
  };
}

type Proposal = NonNullable<NewsletterPendingSignup['proposal']>;

/**
 * The grants whose text differs from the one in force for a subscribed address
 * in the same sales channel. A consent is given per channel, so the same text on
 * another one is a consent of its own.
 */
async function changedGrants(em: EntityManager, subscriberId: string, proposal: Proposal): Promise<Proposal['grants']> {
  const salesChannelId = proposal.salesChannelId ?? null;
  const given = await em.find(NewsletterSubscriberConsent, { subscriberId, salesChannelId, withdrawnAt: null });
  const latest = new Map<string, NewsletterSubscriberConsent>();
  for (const record of given) {
    const known = latest.get(record.code);
    if (!known || known.grantedAt < record.grantedAt) latest.set(record.code, record);
  }
  return proposal.grants.filter((grant) => !isDeepStrictEqual(latest.get(grant.code)?.text, grant.text));
}

/** Applies a confirmed proposal, recording `grants`; answers what the audit entry says of it. */
async function applyProposal(
  em: EntityManager,
  subscriber: NewsletterSubscriber,
  proposal: Proposal,
  grants: Proposal['grants'],
): Promise<Record<string, unknown>> {
  const grantedAt = new Date(proposal.grantedAt);
  if (grants.length > 0) subscriber.consentAt = grantedAt;
  const language = applyLanguage(subscriber, proposal.subscriberLanguage);
  await mergeCustomFields(em, subscriber, proposal.customFields);
  await em.flush();
  await mergeTags(em, subscriber.id, proposal.tags);
  const consents = { source: proposal.source, grantedAt, grants, salesChannelId: proposal.salesChannelId ?? null };
  await recordConsents(em, subscriber.id, consents);
  return {
    consentSource: proposal.source,
    consentCodes: grants.map((grant) => grant.code).sort(),
    ...consentChannel(consents),
    ...language,
  };
}
