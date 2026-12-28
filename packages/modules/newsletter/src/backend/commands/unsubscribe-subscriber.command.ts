import { LockMode } from '@mikro-orm/core';
import { isUuidShape } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';

export interface UnsubscribeSubscriberResult {
  readonly ok: boolean;
  /** The subscriber that was unsubscribed by this call; `null` when nothing changed. */
  readonly unsubscribed: { readonly subscriberId: string; readonly email: string } | null;
}

/**
 * `newsletter_subscriber.unsubscribe` (feature 048 US3/US9, issue #1381, Principle XIII).
 *
 * Unsubscribes with an optional reason and keeps the address unmailable with an
 * `unsubscribe` suppression. Idempotent: an unknown or malformed id answers
 * `{ ok: false }`, an already-unsubscribed subscriber `{ ok: true }`, and
 * neither writes or records anything. The one entry holds the status and
 * whether a reason was given, never its text (#470): that is on the subscriber.
 *
 * Feature 196 (FR-027) — every consent record of the subscriber that is not yet
 * withdrawn is withdrawn at the unsubscribe time, in this transaction; the rows
 * stay as history. Every unsubscribe path — the e-mail link, the account page,
 * the admin — runs this Command, so all three withdraw. The entry counts them.
 */
export function makeUnsubscribeSubscriberCommand(input: {
  subscriberId: string;
  reason?: string | undefined;
  /** Only while this account owns the subscriber, checked under the lock; otherwise nothing changes. */
  ownedBy?: string | undefined;
  /** The customer who verified the address does it, and the subscriber is not theirs yet: the entry says so. */
  byAddressHolder?: boolean | undefined;
}): Command<UnsubscribeSubscriberResult> {
  return {
    action: 'newsletter_subscriber.unsubscribe',
    objectType: 'newsletter_subscriber',
    objectId: input.subscriberId,
    run: async ({ em }) => {
      if (!isUuidShape(input.subscriberId)) return { result: { ok: false, unsubscribed: null }, skipAudit: true };
      const subscriber = await em.findOne(
        NewsletterSubscriber,
        { id: input.subscriberId },
        // Locked, so a confirmation link followed at the same moment waits for this write, or this for it.
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!subscriber || (input.ownedBy !== undefined && subscriber.customerAccountId !== input.ownedBy)) {
        return { result: { ok: false, unsubscribed: null }, skipAudit: true };
      }
      if (subscriber.status === 'unsubscribed') return { result: { ok: true, unsubscribed: null }, skipAudit: true };
      const unsubscribedAt = new Date();
      subscriber.status = 'unsubscribed';
      subscriber.unsubscribedAt = unsubscribedAt;
      subscriber.unsubscribeReason = input.reason ?? null;
      // A sign-up that still waits for its link ends with the subscription.
      subscriber.pendingSignup = null;
      const existing = await em.findOne(NewsletterSuppression, { email: subscriber.email });
      if (!existing) {
        em.create(NewsletterSuppression, {
          email: subscriber.email,
          reason: 'unsubscribe',
          detail: input.reason ?? null,
        });
      }
      const open = await em.find(NewsletterSubscriberConsent, { subscriberId: subscriber.id, withdrawnAt: null });
      for (const record of open) record.withdrawnAt = unsubscribedAt;
      await em.flush();
      return {
        result: { ok: true, unsubscribed: { subscriberId: subscriber.id, email: subscriber.email } },
        after: {
          status: 'unsubscribed',
          hasReason: Boolean(input.reason),
          withdrawnConsentCount: open.length,
          ...(input.byAddressHolder ? { byAddressHolder: true } : {}),
        },
      };
    },
  };
}
