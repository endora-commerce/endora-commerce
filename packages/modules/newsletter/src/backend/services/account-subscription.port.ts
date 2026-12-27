import type { NewsletterAccountSubscriptionPort, RunningNewsletterSubscription } from '@endora-commerce/contracts';
import type { NewsletterAccountLinkService } from './account-link.service.js';

export interface NewsletterAccountSubscriptionDeps {
  readonly links: Pick<NewsletterAccountLinkService, 'runningOf'>;
  readonly unsubscribeUrl: (subscriberId: string, language: string) => string;
}

/** `newsletterAccountSubscriptionPort` (issue #3115). */
export class NewsletterAccountSubscriptions implements NewsletterAccountSubscriptionPort {
  constructor(private readonly deps: NewsletterAccountSubscriptionDeps) {}

  async runningSubscriptionOf(
    account: { readonly id: string; readonly email: string },
    language: string,
  ): Promise<RunningNewsletterSubscription | null> {
    const { owned: own } = await this.deps.links.runningOf(account);
    const row = own.find((candidate) => candidate.email === account.email.toLowerCase()) ?? own[0];
    return row ? { email: row.email, unsubscribeUrl: this.deps.unsubscribeUrl(row.id, language) } : null;
  }
}
