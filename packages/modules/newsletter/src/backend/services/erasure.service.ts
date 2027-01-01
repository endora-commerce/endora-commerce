import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeEraseSubscribersForAccountCommand, type EraseSubscribersForAccountResult } from '../commands/erase-subscribers-for-account.command.js';
import type { NewsletterAccountLinkService } from './account-link.service.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { erasureFailureReason, type NewsletterErasureNotices } from './erasure-notice.service.js';
import type { SubscriberErasureArchive } from './subscriber-consent-proofs.js';

export const NEWSLETTER_ERASE_FOR_ACCOUNT_REASON = 'newsletter: erase the subscribers of an anonymised customer account';

export interface NewsletterErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly links: Pick<NewsletterAccountLinkService, 'releaseHeldByAnother'>;
  /**
   * The erasure grant of `newsletter_subscriber.erase_for_account`
   * (`specs/189-command-middleware/` D-296.13), which this module's
   * `registerModule` received from `ctx.erasureGrant`. Both triggers' Command
   * carries it; without it the composed bus refuses it `COMMAND_ERASURE_UNBOUND`.
   */
  readonly erasure: ErasureGrant;
  /** Issue #3755 — the archive of e-mail consents the erased subscribers' consents go to. */
  readonly proofs: SubscriberErasureArchive;
  /** Issue #3755 — the notices the erasure queued, sent after its commit. */
  readonly notices: Pick<NewsletterErasureNotices, 'dispatch' | 'queue'>;
}

/**
 * FR-029 — the subscribers a customer account owns are erased, with their
 * consent records, when the account is anonymised (`specs/196-newsletter-consents/`
 * research R-10, the `forms` precedent). One Command,
 * `newsletter_subscriber.erase_for_account`, two triggers:
 *
 * - **the event** — `customer_account.anonymized.v1`, heard within the sweep
 *   step that anonymised the account ({@link eraseForAccount}, in the system
 *   scope: the subscribers belong to the account's organisation, whoever runs
 *   the sweep);
 * - **the pass** — once a day the platform asks for the distinct owning
 *   account ids of `newsletter_subscribers` ({@link accounts}) and hands back
 *   those that are anonymised or have no record ({@link eraseInPass}), also while the
 *   newsletter is off (`ctx.erasurePass`, issue #3915). It is state-based, so an
 *   anonymisation whose event nobody heard here is caught.
 *
 * Every consent of the erased subscribers is kept as proof in the archive of
 * e-mail consents first, and each address that is due one is told once after
 * the commit (issue #3755).
 *
 * Subscribers are matched by owner only, never by address: an anonymous
 * subscriber with the same address is not the account's. One whose address
 * another account has verified since goes to that account and is not erased
 * (issue #3413).
 */
export class NewsletterErasureService {
  constructor(private readonly deps: NewsletterErasureServiceDeps) {}

  /** The event subscriber's body. Answers how many subscribers went. */
  async eraseForAccount(customerAccountId: string): Promise<number> {
    return withSystemScope(NEWSLETTER_ERASE_FOR_ACCOUNT_REASON, async () => {
      const result = await this.#run(customerAccountId, this.deps);
      await this.deps.notices.dispatch(result.noticeIds);
      return result.deletedSubscribers;
    });
  }

  /**
   * Whether the pass could find anything — one yes-or-no read,
   * outside any scope: does any subscriber have an owning account. The ids
   * themselves are tenant data and are read only inside the scope.
   */
  async hasWork(): Promise<boolean> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(
        `select exists (select 1 from "newsletter_subscribers" where "customer_account_id" is not null) as "any"`,
      )) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  /**
   * One account's subscribers, as the pass asks for it, with the ports it was handed. Its error says why by a
   * code only: the platform logs it, and the error itself can quote the address. Notices are left to their
   * queue, never sent here: a pass writes its own module's data, and a message writes the delivery log.
   */
  async eraseInPass(
    customerAccountId: string,
    pass: Pick<NewsletterErasureServiceDeps, 'links' | 'proofs'> & { readonly sendsNotices: boolean },
  ): Promise<number> {
    try {
      const result = await this.#run(customerAccountId, pass);
      if (pass.sendsNotices) await this.deps.notices.queue(result.noticeIds);
      return result.deletedSubscribers;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      throw new Error(`newsletter: the subscribers of an anonymised account were not erased: ${erasureFailureReason(error)}`);
    }
  }

  async #run(customerAccountId: string, { links, proofs }: Pick<NewsletterErasureServiceDeps, 'links' | 'proofs'>): Promise<EraseSubscribersForAccountResult> {
    const keep = await links.releaseHeldByAnother(customerAccountId);
    return this.deps.commandBus.run(
      makeEraseSubscribersForAccountCommand({ customerAccountId, keep, erasure: this.deps.erasure, archive: proofs }),
    );
  }

  /** The next page of distinct owning account ids after `after`, in id order (keyset paging). */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    // unfiltered-query-builder: the erasure sweep goes through the accounts of every
    // Organization, to erase the subscriptions of those that were deleted or anonymised.
    const rows = (await this.deps
      .emFactory()
      .createQueryBuilder(NewsletterSubscriber, 's')
      .select('s.customerAccountId', true)
      .where(
        after === null ? { customerAccountId: { $ne: null } } : { customerAccountId: { $ne: null, $gt: after } },
      )
      .orderBy({ customerAccountId: 'asc' })
      .limit(limit)
      .execute('all')) as Array<{ customerAccountId: string }>;
    return rows.map((row) => row.customerAccountId);
  }
}
