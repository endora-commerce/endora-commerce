import type { EntityManager } from '@mikro-orm/postgresql';
import type { SelfNewsletterStatus } from '@endora-commerce/contracts';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import { NewsletterSubscriberTag } from '../entities/newsletter-subscriber-tag.entity.js';
import type { NewsletterSubscriberService } from './subscriber.service.js';

/** Customer self-service newsletter view (feature 048, US9). */
export class NewsletterSelfService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly subscribers: NewsletterSubscriberService,
  ) {}

  /**
   * The account's own subscription. Of a subscriber that is not the account's,
   * it answers what the account's own sign-up was answered, or nothing.
   */
  async getStatus(email: string, customerAccountId: string): Promise<SelfNewsletterStatus> {
    const { subscriber: sub, own } = await this.subscribers.forAccount(email, customerAccountId);
    if (!sub) return { subscribed: false, status: null, tags: [], canManage: true };
    if (!own) {
      const claim = sub.pendingSignup?.account;
      const status = claim?.id === customerAccountId ? claim.answered : null;
      return { subscribed: status === 'active', status, tags: [], canManage: true };
    }
    const em = this.emFactory();
    const links = await em.find(NewsletterSubscriberTag, { subscriberId: sub.id });
    const tags = await em.find(NewsletterTag, { id: { $in: links.map((l) => l.tagId) } });
    return {
      subscribed: sub.status === 'active',
      status: sub.status,
      tags: tags.map((t) => ({ code: t.code, name: t.name })),
      canManage: true,
    };
  }

  /**
   * Feature 196 — the signed-in customer's subscribe is held to the required
   * consents of `channelId`, the request's resolved channel (FR-008). Its
   * records carry source `account`, and the subscriber keeps no origin channel;
   * a sign-up made while registering carries `registration` and that channel.
   *
   * An account that has not shown the address to be its own is answered as a
   * public form is (`NewsletterSubscriberService.signUp`).
   */
  async subscribe(
    email: string,
    customerAccountId: string,
    input: {
      tags?: string[];
      customFields?: Record<string, string | number | boolean | null>;
      consents: readonly string[];
      language?: string | undefined;
      channelId: string;
      source?: 'account' | 'registration' | undefined;
    },
  ): Promise<{ status: 'pending' | 'active' }> {
    const source = input.source ?? 'account';
    const { own } = await this.subscribers.forAccount(email, customerAccountId);
    return this.subscribers[own ? 'subscribe' : 'signUp']({
      email,
      salesChannelId: source === 'registration' ? input.channelId : null,
      source,
      entry: 'account',
      customerAccountId,
      ...(input.tags ? { tags: input.tags } : {}),
      ...(input.customFields ? { customFields: input.customFields } : {}),
      consents: {
        codes: input.consents,
        language: input.language,
        source,
        channelId: input.channelId,
        enforce: true,
      },
    });
  }

  /** Ends the account's own subscription; of a subscriber that is not its own, only its sign-up. */
  async unsubscribe(email: string, customerAccountId: string, reason?: string): Promise<{ ok: boolean }> {
    const { subscriber: sub, own } = await this.subscribers.forAccount(email, customerAccountId);
    if (!sub) return { ok: true };
    if (!own) {
      const claim = sub.pendingSignup?.account;
      // The subscriber waits because of this account's sign-up alone, so it ends with it.
      if (sub.status === 'pending' && claim?.id === customerAccountId && claim.byLink) {
        await this.subscribers.unsubscribe(sub.id, reason);
      }
      return this.subscribers.withdrawSignup(sub.id, customerAccountId);
    }
    return this.subscribers.unsubscribe(sub.id, reason);
  }
}
