import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { CONFIRMATION_SEND_WINDOW_MS } from './subscribe-subscriber.command.js';

/** Clear expired send times on one subscriber, under the Command Bus's row lock and audit. */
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
      if (removed === 0) return { result: 0, skipAudit: true };
      subscriber.confirmationSends = recent;
      await em.flush();
      return { result: removed, after: { changedFields: ['confirmationSends'], removed } };
    },
  };
}
