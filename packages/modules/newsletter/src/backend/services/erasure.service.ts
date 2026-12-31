import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeEraseSubscribersForAccountCommand } from '../commands/erase-subscribers-for-account.command.js';
import type { NewsletterAccountLinkService } from './account-link.service.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { erasureFailureReason, type NewsletterErasureNotices } from './erasure-notice.service.js';
import type { SubscriberErasureArchive } from './subscriber-consent-proofs.js';

/** How many distinct account ids one reconciliation read pages over. */
export const NEWSLETTER_RECONCILE_PAGE = 500;

export const NEWSLETTER_ERASE_FOR_ACCOUNT_REASON = 'newsletter: erase the subscribers of an anonymised customer account';

export interface NewsletterErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findByIds'>;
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
  readonly notices: Pick<NewsletterErasureNotices, 'dispatch'>;
  /** Where an account the reconciliation could not erase is logged, by its id and a reason code. */
  readonly log?: { warn(context: Record<string, unknown>, message: string): void };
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
 * - **the reconciliation** — the daily maintenance tick pages through the
 *   distinct owning account ids of `newsletter_subscribers`, asks
 *   `customer_accounts` for them through its read port, and erases the
 *   subscribers of every account that is anonymised or no longer resolves
 *   ({@link reconcile}). It is state-based, so an anonymisation that happened
 *   while the newsletter was off is caught on the first tick after its return —
 *   and, on upgrade, so are the accounts anonymised before this feature.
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
    return withSystemScope(NEWSLETTER_ERASE_FOR_ACCOUNT_REASON, () => this.#erase(customerAccountId));
  }

  /**
   * Whether the reconciliation could find anything — one yes-or-no read,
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
   * One reconciliation pass, in the system scope the tick entered. An account whose erasure fails is logged
   * by its id and a reason code, never an address, and the pass goes on to the next: one that fails every
   * day would otherwise stop every account after it, every day. It is tried again on the next pass. Answers
   * how many subscribers went, as every module's erasure pass does; how many accounts failed is logged once
   * at the end of a pass that had any.
   */
  async reconcile(): Promise<number> {
    let erased = 0;
    let failed = 0;
    let after: string | null = null;
    for (;;) {
      const page = await this.#owningAccounts(after);
      if (page.length === 0) break;
      after = page[page.length - 1]!;
      const known = await this.deps.customerAccounts.findByIds(page);
      const live = new Set(known.filter((account) => account.anonymizedAt === null).map((account) => account.id));
      for (const id of page) {
        if (live.has(id)) continue;
        try {
          erased += await this.#erase(id);
        } catch (error) {
          rethrowIfModuleDisabled(error);
          failed += 1;
          this.deps.log?.warn({ customerAccountId: id, reason: erasureFailureReason(error) }, 'newsletter: the subscribers of an anonymised account were not erased; the next pass tries again');
        }
      }
      if (page.length < NEWSLETTER_RECONCILE_PAGE) break;
    }
    if (failed > 0) this.deps.log?.warn({ failed, erased }, 'newsletter: the erasure pass left accounts for the next pass');
    return erased;
  }

  async #erase(customerAccountId: string): Promise<number> {
    const keep = await this.deps.links.releaseHeldByAnother(customerAccountId);
    const result = await this.deps.commandBus.run(
      makeEraseSubscribersForAccountCommand({ customerAccountId, keep, erasure: this.deps.erasure, archive: this.deps.proofs }),
    );
    await this.deps.notices.dispatch(result.noticeIds);
    return result.deletedSubscribers;
  }

  /** The next page of distinct owning account ids after `after`, in id order (keyset paging). */
  async #owningAccounts(after: string | null): Promise<string[]> {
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
      .limit(NEWSLETTER_RECONCILE_PAGE)
      .execute('all')) as Array<{ customerAccountId: string }>;
    return rows.map((row) => row.customerAccountId);
  }
}
