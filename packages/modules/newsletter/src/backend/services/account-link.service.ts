import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort, VerifiedCustomerAddress } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeLinkSubscriberAccountCommand } from '../commands/link-subscriber-account.command.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';

/** How many ownerless subscribers one read of the pass takes. */
export const NEWSLETTER_LINK_PAGE = 500;
/** How many pages one run of the pass reads before it leaves the rest to a run of its own. */
export const NEWSLETTER_LINK_MAX_PAGES = 100;

export const NEWSLETTER_LINK_ACCOUNT_REASON = 'newsletter: link a subscriber to the account that verified its address';

export interface NewsletterAccountLinkServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById' | 'findVerifiedByEmails'>;
}

/**
 * Gives a subscriber nobody owns to the account that has verified its address.
 * One Command, `newsletter_subscriber.link_account`, two triggers:
 *
 * - **the event** — an account verified its address, or was created with a
 *   verified one ({@link linkForAccount});
 * - **the pass** — the daily maintenance tick asks `customer_accounts` for the
 *   addresses of the ownerless subscribers, a page at a time ({@link linkOwnerless}).
 *   It finds what happened while the newsletter was off or an event was lost,
 *   and, on upgrade, the subscribers from before.
 *
 * A link that is refused — the account's organization is being merged, or a
 * deployment rule forbids the write — is logged and left to the next pass: it
 * stops neither the other subscribers of the pass nor what the customer does.
 *
 * A subscriber of another account is never moved, and one that is linked stays
 * with its account when the account's address changes.
 */
export class NewsletterAccountLinkService {
  constructor(private readonly deps: NewsletterAccountLinkServiceDeps) {}

  /** The event subscriber's body. The account is read as it is now, whatever the event said. */
  async linkForAccount(customerAccountId: string): Promise<boolean> {
    return withSystemScope(NEWSLETTER_LINK_ACCOUNT_REASON, async () => {
      const account = await this.deps.customerAccounts.findById(customerAccountId, { activeOnly: true });
      return account ? this.linkAddress(account.email) : false;
    });
  }

  /** Links the ownerless subscriber of one address, in the scope the caller entered. Answers whether it did. */
  async linkAddress(address: string): Promise<boolean> {
    const [holder] = await this.deps.customerAccounts.findVerifiedByEmails([address]);
    if (!holder) return false;
    const subscriber = await this.deps
      .emFactory()
      .findOne(NewsletterSubscriber, { email: holder.email, customerAccountId: null });
    return subscriber ? this.#link(subscriber.id, holder) : false;
  }

  /**
   * One bounded run of the pass, in the system scope the tick entered, from the
   * subscriber after `after` in id order. Answers how many it linked, and where
   * the next run begins; `null` when it reached the end. `isPresent` is asked
   * before every page, so a module switched off stops it.
   */
  async linkOwnerless(
    after: string | null,
    isPresent: () => boolean = () => true,
  ): Promise<{ readonly linked: number; readonly next: string | null }> {
    let linked = 0;
    let last = after;
    for (let pages = 0; pages < NEWSLETTER_LINK_MAX_PAGES; pages += 1) {
      if (!isPresent()) return { linked, next: null };
      const page = await this.#ownerless(last);
      if (page.length > 0) {
        const holders = new Map(
          (await this.deps.customerAccounts.findVerifiedByEmails(page.map((row) => row.email))).map((holder) => [holder.email, holder]),
        );
        for (const { id, email } of page) {
          const holder = holders.get(email);
          if (holder && (await this.#link(id, holder))) linked += 1;
        }
        last = page[page.length - 1]!.id;
      }
      if (page.length < NEWSLETTER_LINK_PAGE) return { linked, next: null };
    }
    return { linked, next: last };
  }

  async #link(subscriberId: string, { email, customerAccountId, organizationId }: VerifiedCustomerAddress): Promise<boolean> {
    try {
      return await this.deps.commandBus.run(
        makeLinkSubscriberAccountCommand({
          subscriberId,
          email,
          owner: { kind: 'customer', customerAccountId, organizationId },
        }),
      );
    } catch (err) {
      console.warn('[newsletter] a subscriber was not linked to its account; the daily check tries again', {
        subscriberId,
        err: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /** The next page of ownerless subscribers after `after`, in id order (keyset paging). */
  async #ownerless(after: string | null): Promise<Array<{ id: string; email: string }>> {
    return this.deps.emFactory().find(
      NewsletterSubscriber,
      { customerAccountId: null, ...(after === null ? {} : { id: { $gt: after } }) },
      { fields: ['id', 'email'], orderBy: { id: 'asc' }, limit: NEWSLETTER_LINK_PAGE, disableIdentityMap: true },
    );
  }
}
