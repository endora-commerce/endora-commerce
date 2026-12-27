import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { CONFIRMATION_SEND_WINDOW_MS } from './subscribe-subscriber.command.js';

/** Clear expired send times and proposals on one subscriber, under the Command Bus's row lock and audit. */
export function makeCleanupConfirmationSendsCommand(subscriberId: string, now: Date): Command<number> {
  return {
    action: 'newsletter_subscriber.cleanup_confirmation_sends',
    objectType: 'newsletter_subscriber',
    objectId: subscriberId,
    run: async ({ em }) => {
      const subscriber = await em.findOne(NewsletterSubscriber, { id: subscriberId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!subscriber) return { result: 0, skipAudit: true };
      const recent = subscriber.confirmationSends.filter(
        (sent) => now.getTime() - new Date(sent).getTime() < CONFIRMATION_SEND_WINDOW_MS,
      );
      const removed = subscriber.confirmationSends.length - recent.length;
      const waiting = subscriber.pendingSignup;
      const expiresAt = waiting?.proposal?.expiresAt;
      const expiredProposal =
        expiresAt !== undefined &&
        expiresAt < Math.floor(now.getTime() / 1000) &&
        waiting?.proposal?.confirmationExpiryPending !== true;
      if (removed === 0 && !expiredProposal) return { result: 0, skipAudit: true };
      if (removed > 0) subscriber.confirmationSends = recent;
      if (expiredProposal && waiting) {
        subscriber.pendingSignup = subscriber.status === 'active' ? null : { id: waiting.id };
      }
      await em.flush();
      return {
        result: removed,
        after: {
          changedFields: [
            ...(removed > 0 ? ['confirmationSends'] : []),
            ...(expiredProposal ? ['pendingSignup'] : []),
          ],
          removed,
        },
      };
    },
  };
}
