import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort, VerifiedCustomerAddress } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeLinkSubscriberAccountCommand } from '../commands/link-subscriber-account.command.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { inSystemScope } from './subscriber.service.js';

/** How many subscribers one read of the pass takes. */
export const NEWSLETTER_LINK_PAGE = 500;
/** How many pages one run of the pass reads before it leaves the rest to a run of its own. */
export const NEWSLETTER_LINK_MAX_PAGES = 100;

export const NEWSLETTER_HELD_REASON = 'newsletter: whether another account has verified the address of a subscriber';
export const NEWSLETTER_LINK_ACCOUNT_REASON = 'newsletter: link a subscriber to the account that verified its address';

export interface NewsletterAccountLinkServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById' | 'findVerifiedByEmails'>;
}

/**
 * Gives a subscriber to the account that has verified its address.
 * One Command, `newsletter_subscriber.link_account`, two triggers:
 *
 * - **the event** — an account verified its address, or was created with a
 *   verified one ({@link linkForAccount});
 * - **the pass** — the daily maintenance tick asks `customer_accounts` for the
 *   subscribers' addresses, a page at a time ({@link linkAll}).
 *   It finds what happened while the newsletter was off or an event was lost,
 *   and, on upgrade, the subscribers from before.
 *
 * A link that is refused — the account's organization is being merged, or a
 * deployment rule forbids the write — is logged and left to the next pass: it
 * stops neither the other subscribers of the pass nor what the customer does.
 *
 * A linked subscriber stays with its account when the account's address changes,
 * until another account verifies the address; it goes to that one then (issue
 * #3413). Until it has, {@link heldByAnother} tells the former account's
 * operations to leave it alone.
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

  /** Links the subscriber of one address, in the scope the caller entered. Answers whether it did. */
  async linkAddress(address: string): Promise<boolean> {
    const [holder] = await this.deps.customerAccounts.findVerifiedByEmails([address]);
    if (!holder) return false;
    const subscriber = await this.deps.emFactory().findOne(NewsletterSubscriber, { email: holder.email });
    return subscriber && subscriber.customerAccountId !== holder.customerAccountId ? this.#link(subscriber.id, holder) : false;
  }

  /**
   * Which of an account's subscribers have an address that another account has
   * verified since: the account may neither end nor erase them. Their ids. It
   * reads in the system scope: the other account may be of an organisation that
   * the caller does not see.
   */
  async heldByAnother(
    customerAccountId: string,
    subscribers: ReadonlyArray<{ readonly id: string; readonly email: string }>,
  ): Promise<ReadonlySet<string>> {
    if (subscribers.length === 0) return new Set();
    const holders = await this.holders(subscribers.map((row) => row.email));
    const others = new Set(holders.filter((holder) => holder.customerAccountId !== customerAccountId).map((holder) => holder.email));
    return new Set(subscribers.filter((row) => others.has(row.email)).map((row) => row.id));
  }

  /**
   * The other account that has verified the subscriber's address, `null` when
   * none has. Its id only where the caller's own scope reaches it.
   */
  async verifiedBy(subscriber: {
    readonly email: string;
    readonly customerAccountId?: string | null;
  }): Promise<{ readonly customerAccountId: string | null } | null> {
    const [holder] = await this.holders([subscriber.email]);
    if (!holder || holder.customerAccountId === subscriber.customerAccountId) return null;
    const reached = await this.deps.customerAccounts.findById(holder.customerAccountId);
    return { customerAccountId: reached?.id ?? null };
  }

  private holders(emails: readonly string[]): Promise<readonly VerifiedCustomerAddress[]> {
    return inSystemScope(NEWSLETTER_HELD_REASON, () => this.deps.customerAccounts.findVerifiedByEmails(emails));
  }

  /**
   * The active and waiting subscribers of one account, the newest first, and the
   * one that has only its address. The account that has verified an address has
   * its subscriber from that moment, also until the row is given to it; the
   * account the row still names has it no longer.
   */
  async runningOf(account: {
    readonly id: string;
    readonly email: string;
  }): Promise<{ readonly owned: NewsletterSubscriber[]; readonly sameAddress: NewsletterSubscriber | null }> {
    const rows = await this.deps.emFactory().find(
      NewsletterSubscriber,
      {
        status: { $in: ['active', 'pending'] },
        $or: [{ customerAccountId: account.id }, { email: account.email.toLowerCase() }],
      },
      { orderBy: { createdAt: 'desc', id: 'desc' } },
    );
    const own = rows.filter((row) => row.customerAccountId === account.id);
    const lost = await this.heldByAnother(account.id, own);
    // At most one row: a subscriber's address is unique.
    const other = rows.find((row) => row.customerAccountId && row.customerAccountId !== account.id);
    const gained = other && (await this.holders([other.email])).some((holder) => holder.customerAccountId === account.id) ? other : null;
    return {
      owned: rows.filter((row) => (row.customerAccountId === account.id ? !lost.has(row.id) : row === gained)),
      sameAddress: rows.find((row) => !row.customerAccountId) ?? null,
    };
  }

  /**
   * Before an account's subscribers are erased: gives those that another account
   * holds to it. Answers the ones that are not to be erased, also where giving
   * them was refused, in the system scope the caller entered.
   */
  async releaseHeldByAnother(customerAccountId: string): Promise<ReadonlySet<string>> {
    const held = await this.#heldOf(customerAccountId);
    for (const email of held.values()) await this.linkAddress(email);
    return new Set(held.keys());
  }

  /** The same without giving them: while the newsletter is off they stay as they are, and its own pass links them later. */
  async keepHeldByAnother(customerAccountId: string): Promise<ReadonlySet<string>> {
    return new Set((await this.#heldOf(customerAccountId)).keys());
  }

  /** The addresses of an account's subscribers that another account holds, by the subscriber's id. */
  async #heldOf(customerAccountId: string): Promise<ReadonlyMap<string, string>> {
    const owned = await this.deps.emFactory().find(NewsletterSubscriber, { customerAccountId }, { fields: ['id', 'email'], disableIdentityMap: true });
    const held = await this.heldByAnother(customerAccountId, owned);
    return new Map(owned.filter((row) => held.has(row.id)).map((row) => [row.id, row.email]));
  }

  /**
   * One bounded run of the pass, in the system scope the tick entered, from the
   * subscriber after `after` in id order. Answers how many it linked, and where
   * the next run begins; `null` when it reached the end. `isPresent` is asked
   * before every page, so a module switched off stops it.
   */
  async linkAll(
    after: string | null,
    isPresent: () => boolean = () => true,
  ): Promise<{ readonly linked: number; readonly next: string | null }> {
    let linked = 0;
    let last = after;
    for (let pages = 0; pages < NEWSLETTER_LINK_MAX_PAGES; pages += 1) {
      if (!isPresent()) return { linked, next: null };
      const page = await this.#page(last);
      if (page.length > 0) {
        const holders = new Map(
          (await this.deps.customerAccounts.findVerifiedByEmails(page.map((row) => row.email))).map((holder) => [holder.email, holder]),
        );
        for (const { id, email, customerAccountId } of page) {
          const holder = holders.get(email);
          if (holder && holder.customerAccountId !== customerAccountId && (await this.#link(id, holder))) linked += 1;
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

  /** The next page of subscribers after `after`, in id order (keyset paging). */
  async #page(after: string | null): Promise<Array<{ id: string; email: string; customerAccountId?: string | null }>> {
    return this.deps
      .emFactory()
      .find(
        NewsletterSubscriber,
        after === null ? {} : { id: { $gt: after } },
        { fields: ['id', 'email', 'customerAccountId'], orderBy: { id: 'asc' }, limit: NEWSLETTER_LINK_PAGE, disableIdentityMap: true },
      );
  }
}
