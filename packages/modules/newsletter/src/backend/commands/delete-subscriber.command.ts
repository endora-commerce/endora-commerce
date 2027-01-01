import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { erasureAuditState, type SubscriberErasureArchive } from '../services/subscriber-consent-proofs.js';

export interface DeleteSubscriberResult {
  /** The notice this delete queued for the address, sent once it has committed (issue #3755). */
  readonly noticeIds: readonly string[];
}

/**
 * `newsletter_subscriber.delete` (feature 048 US3, issue #1381, Principle XIII).
 *
 * An operator deletes a subscriber; its tag and campaign bridges cascade by
 * foreign key. A suppression keyed by the address is kept, so it stays
 * unmailable (R6). `404` for an unknown or malformed id, recording nothing.
 * The one entry's `stateBefore` holds the status, never the address (#470,
 * D-288).
 *
 * Feature 196 (FR-028) — the subscriber's consent records go with it, by the
 * foreign key's cascade inside this transaction; `stateBefore` counts them.
 *
 * Issue #3755 — before they go, each is handed to the archive of e-mail
 * consents (`archive`), on this transaction, ending `subscriber_deleted`
 * unless it was withdrawn; the address's notice is queued with them. The
 * consents of an account that still holds the address are the account's and
 * are not touched. Without a usable key nothing is kept and the delete goes
 * ahead. `stateAfter` records what the archive answered: counts and the reason
 * code, never the address.
 */
export function makeDeleteSubscriberCommand(input: {
  subscriberId: string;
  /** The archive the subscriber's consents go to before the delete. */
  readonly archive: SubscriberErasureArchive;
}): Command<DeleteSubscriberResult> {
  return {
    action: 'newsletter_subscriber.delete',
    objectType: 'newsletter_subscriber',
    objectId: input.subscriberId,
    run: async ({ em }) => {
      if (!isUuidShape(input.subscriberId)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
      }
      // Locked: an erasure of the same subscriber beside this one waits, then finds it gone (issue #3755).
      const subscriber = await em.findOne(NewsletterSubscriber, { id: input.subscriberId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!subscriber) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
      const consentRecordCount = await em.count(NewsletterSubscriberConsent, { subscriberId: subscriber.id });
      const before = { status: subscriber.status, consentRecordCount };
      const archived = await input.archive.archiveBeforeDelete(em, [subscriber], 'subscriber_deleted', new Date());
      const existing = await em.findOne(NewsletterSuppression, { email: subscriber.email });
      if (!existing) {
        em.create(NewsletterSuppression, { email: subscriber.email, reason: 'unsubscribe', detail: 'deleted' });
      }
      em.remove(subscriber);
      await em.flush();
      return { result: { noticeIds: archived.noticeIds }, before, after: erasureAuditState(archived) };
    },
  };
}
