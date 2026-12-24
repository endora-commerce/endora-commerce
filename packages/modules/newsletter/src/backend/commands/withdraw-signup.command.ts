import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';

/**
 * `newsletter_subscriber.withdraw_signup` — a customer account takes back a
 * sign-up it made with an address it has not shown to be its own. What the
 * sign-up asked goes, and its link with it; the subscriber, its status, its
 * consents and somebody else's waiting sign-up stay.
 */
export function makeWithdrawSignupCommand(input: {
  subscriberId: string;
  customerAccountId: string;
}): Command<void> {
  return {
    action: 'newsletter_subscriber.withdraw_signup',
    objectType: 'newsletter_subscriber',
    objectId: input.subscriberId,
    run: async ({ em }) => {
      const subscriber = await em.findOne(
        NewsletterSubscriber,
        { id: input.subscriberId },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      const waiting = subscriber?.pendingSignup;
      if (!subscriber || !waiting || waiting.account?.id !== input.customerAccountId) {
        return { result: undefined, skipAudit: true };
      }
      const { account, ...other } = waiting;
      subscriber.pendingSignup = {
        ...(account.byLink ? { id: randomUUID() } : other),
        account: { ...account, answered: 'unsubscribed', byLink: false },
      };
      await em.flush();
      return { result: undefined, after: { status: subscriber.status } };
    },
  };
}
