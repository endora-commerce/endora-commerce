import { LockMode } from '@mikro-orm/core';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { erasureAuditState, type SubscriberErasureArchive } from '../services/subscriber-consent-proofs.js';

export interface EraseSubscribersForAccountResult {
  readonly deletedSubscribers: number;
  readonly deletedConsentRecords: number;
  /** The notices this erasure queued, one per address told, sent once it has committed (issue #3755). */
  readonly noticeIds: readonly string[];
}

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION = 'newsletter_subscriber.erase_for_account';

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
 *
 * Issue #3755 — before they go, every consent of those subscribers is handed
 * to the archive of e-mail consents (`archive`), on this transaction, ending
 * `anonymized` unless it was withdrawn, and each address that is due one has
 * its notice queued. The entry adds what the archive answered — counts and the
 * reason code. Without a usable key nothing is kept and the erasure goes ahead.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13, FR-066):
 * the manifest lists it in `erasureActions`, since no field set carries it, and
 * it carries `erasure`, the grant this module received from
 * `ctx.erasureGrant`. The bus runs it only with that grant, and only then past
 * a deployment's catch-all or prefix `admit` (D-296.11, D-296.12).
 */
export function makeEraseSubscribersForAccountCommand(input: {
  customerAccountId: string;
  /** Subscribers whose address another account has verified since: they stay (issue #3413). */
  readonly keep?: ReadonlySet<string>;
  /** The module's erasure grant for this action; without it the composed bus refuses the erasure. */
  readonly erasure: ErasureGrant;
  /** The archive the subscribers' consents go to before the delete. */
  readonly archive: SubscriberErasureArchive;
}): Command<EraseSubscribersForAccountResult> {
  return {
    action: NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    erasure: input.erasure,
    run: async ({ em }) => {
      // Locked, in id order: an operator's delete of one of them beside this waits, or is waited for, and the
      // second finds it gone (issue #3755).
      const owned = await em.find(
        NewsletterSubscriber,
        { customerAccountId: input.customerAccountId },
        { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      const subscribers = owned.filter((subscriber) => !input.keep?.has(subscriber.id));
      if (subscribers.length === 0) {
        return { result: { deletedSubscribers: 0, deletedConsentRecords: 0, noticeIds: [] }, skipAudit: true };
      }
      const deletedConsentRecords = await em.count(NewsletterSubscriberConsent, {
        subscriberId: { $in: subscribers.map((subscriber) => subscriber.id) },
      });
      const archived = await input.archive.archiveBeforeDelete(em, subscribers, 'anonymized', new Date());
      for (const subscriber of subscribers) {
        const suppressed = await em.findOne(NewsletterSuppression, { email: subscriber.email });
        if (!suppressed) {
          em.create(NewsletterSuppression, { email: subscriber.email, reason: 'unsubscribe', detail: 'erased' });
        }
        em.remove(subscriber);
      }
      await em.flush();
      const counts = { deletedSubscribers: subscribers.length, deletedConsentRecords };
      return {
        result: { ...counts, noticeIds: archived.noticeIds },
        before: null,
        after: { ...counts, ...erasureAuditState(archived) },
      };
    },
  };
}
