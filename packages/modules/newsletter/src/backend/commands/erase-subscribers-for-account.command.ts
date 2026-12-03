import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';

export interface EraseSubscribersForAccountResult {
  readonly deletedSubscribers: number;
  readonly deletedConsentRecords: number;
}

/**
 * `newsletter_subscriber.erase_for_account` (`specs/196-newsletter-consents/`
 * FR-029, `contracts/commands-and-audit.md` §3) — the subscribers a customer
 * account owns are erased when the account is anonymised.
 *
 * Every subscriber whose `customerAccountId` is the account goes, with its
 * consent records and tag links (the foreign keys cascade). The address stays
 * unmailable: an `unsubscribe` suppression is written for it first unless one
 * exists, as `newsletter_subscriber.delete` does (D6).
 *
 * Filed under the account (`objectType` `customer_account`), as
 * `forms.entries.erase_for_account` is. The entry holds counts only — no
 * address, no organisation. No subscriber, no entry (`skipAudit`). The caller
 * runs it inside a system scope: the account's subscribers belong to its
 * organisation, whoever runs the anonymisation.
 */
export function makeEraseSubscribersForAccountCommand(input: {
  customerAccountId: string;
}): Command<EraseSubscribersForAccountResult> {
  return {
    action: 'newsletter_subscriber.erase_for_account',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    run: async ({ em }) => {
      const subscribers = await em.find(NewsletterSubscriber, { customerAccountId: input.customerAccountId });
      if (subscribers.length === 0) {
        return { result: { deletedSubscribers: 0, deletedConsentRecords: 0 }, skipAudit: true };
      }
      const deletedConsentRecords = await em.count(NewsletterSubscriberConsent, {
        subscriberId: { $in: subscribers.map((subscriber) => subscriber.id) },
      });
      for (const subscriber of subscribers) {
        const suppressed = await em.findOne(NewsletterSuppression, { email: subscriber.email });
        if (!suppressed) {
          em.create(NewsletterSuppression, { email: subscriber.email, reason: 'unsubscribe', detail: 'erased' });
        }
        em.remove(subscriber);
      }
      await em.flush();
      const result = { deletedSubscribers: subscribers.length, deletedConsentRecords };
      return { result, before: null, after: { ...result } };
    },
  };
}
