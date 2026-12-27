import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { ownerColumns, type ResolvedSubscriberOwner } from '../services/subscriber-fields.js';

/**
 * `newsletter_subscriber.link_account` — gives a subscriber to the account that
 * has verified its address: one that nobody owns, or one of an account that had
 * the address before (issue #3413). An address has one live account, so the
 * other one no longer holds it. Nothing else changes: not the status, not a
 * consent, not a sign-up that waits.
 *
 * Idempotent. Under the lock, a subscriber that is gone, has another address or
 * is the account's by now is left as it is, and nothing is recorded. Answers
 * whether it linked.
 */
export function makeLinkSubscriberAccountCommand(input: {
  readonly subscriberId: string;
  /** The verified address the owner was found by, folded. */
  readonly email: string;
  readonly owner: Extract<ResolvedSubscriberOwner, { kind: 'customer' }>;
}): Command<boolean> {
  return {
    action: 'newsletter_subscriber.link_account',
    objectType: 'newsletter_subscriber',
    objectId: input.subscriberId,
    run: async ({ em }) => {
      const subscriber = await em.findOne(
        NewsletterSubscriber,
        { id: input.subscriberId },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!subscriber || subscriber.customerAccountId === input.owner.customerAccountId || subscriber.email !== input.email) {
        return { result: false, skipAudit: true };
      }
      const fromAnotherAccount = Boolean(subscriber.customerAccountId);
      em.assign(subscriber, ownerColumns(input.owner));
      await em.flush();
      // Which account it is stays out of the entry (`audit-state.md` §2): it is the subscriber's own anchor.
      return { result: true, before: null, after: { changedFields: ['customerAccountId', 'organizationId'], fromAnotherAccount } };
    },
  };
}
