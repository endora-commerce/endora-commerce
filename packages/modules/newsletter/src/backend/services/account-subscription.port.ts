import type { EntityManager } from '@mikro-orm/postgresql';
import type { NewsletterAccountSubscriptionPort, RunningNewsletterSubscription } from '@endora-commerce/contracts';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import type { NewsletterAccountLinkService } from './account-link.service.js';

export interface NewsletterAccountSubscriptionDeps {
  readonly emFactory: () => EntityManager;
  readonly links: Pick<NewsletterAccountLinkService, 'heldByAnother'>;
  readonly unsubscribeUrl: (subscriberId: string, language: string) => string;
}

/** `newsletterAccountSubscriptionPort` (issue #3115). */
export class NewsletterAccountSubscriptions implements NewsletterAccountSubscriptionPort {
  constructor(private readonly deps: NewsletterAccountSubscriptionDeps) {}

  async runningSubscriptionOf(
    account: { readonly id: string; readonly email: string },
    language: string,
  ): Promise<RunningNewsletterSubscription | null> {
    const rows = await this.deps
      .emFactory()
      .find(
        NewsletterSubscriber,
        { customerAccountId: account.id, status: { $in: ['active', 'pending'] } },
        { orderBy: { createdAt: 'desc', id: 'desc' } },
      );
    const held = await this.deps.links.heldByAnother(account.id, rows);
    const own = rows.filter((row) => !held.has(row.id));
    const row = own.find((candidate) => candidate.email === account.email.toLowerCase()) ?? own[0];
    return row ? { email: row.email, unsubscribeUrl: this.deps.unsubscribeUrl(row.id, language) } : null;
  }
}
