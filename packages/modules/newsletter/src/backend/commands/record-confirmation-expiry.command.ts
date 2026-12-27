import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';

/** Record only a link belonging to the still-waiting proposal, under the bus's transaction and row lock. */
export function makeRecordConfirmationExpiryCommand(subscriberId: string, signupId: string, exp: number): Command<boolean> {
  return {
    action: 'newsletter_subscriber.record_confirmation_expiry',
    objectType: 'newsletter_subscriber',
    objectId: subscriberId,
    run: async ({ em }) => {
      const subscriber = await em.findOne(NewsletterSubscriber, { id: subscriberId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      const waiting = subscriber?.pendingSignup;
      if (
        !subscriber ||
        (subscriber.status !== 'pending' && subscriber.status !== 'active') ||
        waiting?.id !== signupId ||
        exp * 1000 <= Date.now()
      ) return { result: false, skipAudit: true };
      // Operator-created pending entries have an id but no proposal to time-box.
      if (!waiting.proposal) return { result: true, skipAudit: true };
      const expiryIsMonotonic = waiting.proposal.expiresAt !== undefined && waiting.proposal.expiresAt >= exp;
      if (expiryIsMonotonic && waiting.proposal.confirmationExpiryPending !== true) {
        return { result: true, skipAudit: true };
      }
      subscriber.pendingSignup = {
        ...waiting,
        proposal: {
          ...waiting.proposal,
          ...(expiryIsMonotonic ? {} : { expiresAt: exp }),
          confirmationExpiryPending: false,
        },
      };
      await em.flush();
      return {
        result: true,
        after: {
          changedFields: [
            ...(!expiryIsMonotonic ? ['pendingSignup.proposal.expiresAt'] : []),
            'pendingSignup.proposal.confirmationExpiryPending',
          ],
        },
      };
    },
  };
}
