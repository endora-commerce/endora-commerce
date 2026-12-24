import { isDeepStrictEqual } from 'node:util';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, NEWSLETTER_HOOKABLE_ACTIONS, type NewsletterSubscriberHookData } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber, type NewsletterPendingSignup } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { mergeCustomFields, mergeTags, recordConsents } from './subscribe-subscriber.command.js';
import { subscriberHookData, subscriberOutboxData } from './subscriber-hook-data.js';
import { ownerColumns, type ResolvedSubscriberOwner } from '../services/subscriber-fields.js';
import { keptClaim } from './signup-claim.js';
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
 * Activates a double opt-in subscriber from a verified confirmation token. For
 * an address that was active all along it records what the sign-up asked: its
 * tags and custom fields, and each consent whose text differs from the one the
 * address last gave. The caller runs it only for a sign-up it found waiting
 * (`NewsletterSubscriberService.confirm`), so an unknown, malformed or already
 * confirmed link is answered there and runs nothing. Inside the transaction the
 * row it was planned against may have gone — deleted in between — which
 * refuses `409` as the subscribe plan does; or may no longer be waiting — a
 * second click that won the race — which writes and records nothing, and
 * hands the hooks `previousStatus` equal to `status`. The one entry holds the
 * new status only.
 *
 * Hookable (issue #1843): a `beforeCommit` hook runs on this transaction after
 * the activation is flushed and may veto it; an `afterCommit` handler is
 * delivered through the outbox.
 */
export function makeConfirmSubscriberCommand(input: {
  subscriberId: string;
  /** The sign-up the link belongs to; none for a first one. */
  signupId?: string | null;
  /** The owner to link, resolved by the caller from the account the link was sent for. */
  owner?: ResolvedSubscriberOwner;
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
      if (!waits || (waiting?.id ?? null) !== (input.signupId ?? null)) {
        return {
          result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: false },
          skipAudit: true,
        };
      }
      // The link shows that the address is the account's own. A subscriber of another account is never moved.
      if (
        input.owner?.kind === 'customer' &&
        waiting?.account?.byLink &&
        waiting.account.id === input.owner.customerAccountId &&
        !subscriber.customerAccountId
      ) {
        em.assign(subscriber, ownerColumns(input.owner));
      }
      if (subscriber.status === 'active' && proposal) {
        subscriber.pendingSignup = keptClaim(subscriber);
        const consentCodes = await applyProposal(em, subscriber, proposal);
        return {
          result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: true },
          after: { status: 'active', consentSource: proposal.source, consentCodes },
        };
      }
      subscriber.status = 'active';
      subscriber.confirmedAt = new Date();
      subscriber.pendingSignup = keptClaim(subscriber);
      // The confirmed sign-up lifts the suppression an unsubscribe left; a bounce
      // or complaint one stays.
      const suppressed = await em.findOne(NewsletterSuppression, { email: subscriber.email });
      if (suppressed?.reason === 'unsubscribe') em.remove(suppressed);
      // Feature 196 (FR-013) — confirming is `confirmedAt`; `consentAt` is the
      // grant time the subscribe Command recorded, and confirmation leaves it.
      await em.flush();
      return {
        result: { subscriber: await subscriberHookData(em, subscriber, previousStatus), applied: true },
        after: { status: 'active' },
      };
    },
  };
}

/** Applies a confirmed proposal; answers the codes it recorded. */
async function applyProposal(
  em: EntityManager,
  subscriber: NewsletterSubscriber,
  proposal: NonNullable<NewsletterPendingSignup['proposal']>,
): Promise<string[]> {
  const given = await em.find(NewsletterSubscriberConsent, { subscriberId: subscriber.id, withdrawnAt: null });
  const latest = new Map<string, NewsletterSubscriberConsent>();
  for (const record of given) {
    const known = latest.get(record.code);
    if (!known || known.grantedAt < record.grantedAt) latest.set(record.code, record);
  }
  const grants = proposal.grants.filter((grant) => !isDeepStrictEqual(latest.get(grant.code)?.text, grant.text));
  const grantedAt = new Date(proposal.grantedAt);
  if (grants.length > 0) subscriber.consentAt = grantedAt;
  await mergeCustomFields(em, subscriber, proposal.customFields);
  await em.flush();
  await mergeTags(em, subscriber.id, proposal.tags);
  await recordConsents(em, subscriber.id, { source: proposal.source, grantedAt, grants });
  return grants.map((grant) => grant.code).sort();
}
