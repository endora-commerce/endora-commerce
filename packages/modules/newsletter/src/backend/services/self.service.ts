import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CustomerAccountReadPort,
  type SelfNewsletterStatus,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import { NewsletterSubscriberTag } from '../entities/newsletter-subscriber-tag.entity.js';
import type { NewsletterAccountLinkService } from './account-link.service.js';
import { inSystemScope, type NewsletterSubscriberService } from './subscriber.service.js';

export const NEWSLETTER_SELF_REASON = "newsletter: the subscriber of an account's verified address";

interface Self {
  readonly id: string;
  readonly email: string;
  /** Whether the account has verified the address it has now. */
  readonly verified: boolean;
}

/**
 * Customer self-service newsletter view (feature 048, US9).
 *
 * An account that has verified its address manages the subscriber of that
 * address. One that has not is told nothing about it, and its sign-up is a
 * public form's: the link in the e-mail does the rest. Either way, a subscriber
 * the account owns can be ended here: under an address it used before, without
 * the address being shown, and under one it has to verify.
 */
export class NewsletterSelfService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly subscribers: NewsletterSubscriberService,
    private readonly links: Pick<NewsletterAccountLinkService, 'linkAddress' | 'heldByAnother'>,
    private readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById'>,
  ) {}

  async getStatus(customerAccountId: string): Promise<SelfNewsletterStatus> {
    const self = await this.#self(customerAccountId);
    const earlierAddress = (await this.#earlier(self)).some((subscriber) => subscriber.status === 'active');
    if (!self.verified) {
      const unverifiedAddress = (await this.#own(self))?.status === 'active';
      return { subscribed: false, status: null, tags: [], canManage: false, earlierAddress, unverifiedAddress };
    }
    const others = { canManage: true, earlierAddress, unverifiedAddress: false };
    return this.#onSubscriber(self, async (sub) => {
      if (!sub) return { subscribed: false, status: null, tags: [], ...others };
      const em = this.emFactory();
      const links = await em.find(NewsletterSubscriberTag, { subscriberId: sub.id });
      const tags = await em.find(NewsletterTag, { id: { $in: links.map((l) => l.tagId) } });
      return {
        subscribed: sub.status === 'active',
        status: sub.status,
        tags: tags.map((t) => ({ code: t.code, name: t.name })),
        ...others,
      };
    });
  }

  /**
   * Feature 196 — the signed-in customer's subscribe is held to the required
   * consents of `channelId`, the request's resolved channel (FR-008), and its
   * records carry source `account`. The subscriber itself keeps no origin
   * channel, as before.
   */
  async subscribe(
    customerAccountId: string,
    input: {
      tags?: string[];
      customFields?: Record<string, string | number | boolean | null>;
      consents: readonly string[];
      language?: string | undefined;
      channelId: string;
    },
  ): Promise<{ status: 'pending' | 'active' }> {
    const self = await this.#self(customerAccountId);
    const signUp = {
      email: self.email,
      salesChannelId: null,
      source: 'account',
      ...(input.tags ? { tags: input.tags } : {}),
      ...(input.customFields ? { customFields: input.customFields } : {}),
      consents: {
        codes: input.consents,
        language: input.language,
        source: 'account' as const,
        channelId: input.channelId,
        enforce: true,
      },
    };
    if (!self.verified) return this.subscribers.signUp(signUp);
    await this.#link(self);
    return this.#onSubscriber(self, (_sub, byAddressHolder) => this.subscribers.subscribe({ ...signUp, entry: 'account', byAddressHolder }));
  }

  async unsubscribe(
    customerAccountId: string,
    options: { readonly reason?: string | undefined; readonly earlierAddress?: boolean | undefined } = {},
  ): Promise<{ ok: boolean }> {
    const self = await this.#self(customerAccountId);
    if (options.earlierAddress) {
      for (const { id } of await this.#earlier(self)) {
        await this.subscribers.unsubscribe(id, options.reason, { ownedBy: self.id });
      }
      return { ok: true };
    }
    if (!self.verified) {
      // The same answer as for an address with no subscriber.
      const own = await this.#own(self);
      if (own) await this.subscribers.unsubscribe(own.id, options.reason, { ownedBy: self.id });
      return { ok: true };
    }
    await this.#link(self);
    return this.#onSubscriber(self, async (sub, byAddressHolder) =>
      sub ? this.subscribers.unsubscribe(sub.id, options.reason, { byAddressHolder }) : { ok: true },
    );
  }

  async #self(customerAccountId: string): Promise<Self> {
    const account = await this.customerAccounts.findById(customerAccountId);
    if (!account) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer not found.');
    return { id: account.id, email: account.email.toLowerCase(), verified: account.emailVerifiedAt !== null };
  }

  /** What the account owns under an address it used before, unless another account has verified that address since. */
  async #earlier(self: Self): Promise<NewsletterSubscriber[]> {
    const rows = await this.emFactory().find(NewsletterSubscriber, {
      customerAccountId: self.id,
      status: { $in: ['active', 'pending'] },
      email: { $ne: self.email },
    });
    const held = await this.links.heldByAnother(self.id, rows);
    return rows.filter((row) => !held.has(row.id));
  }

  /** Before the account acts on it, the subscriber of its verified address becomes its own. */
  async #link(self: Self): Promise<void> {
    if (await this.#own(self)) return;
    await inSystemScope(NEWSLETTER_SELF_REASON, () => this.links.linkAddress(self.email));
  }

  #own(self: Self): Promise<NewsletterSubscriber | null> {
    return this.emFactory().findOne(NewsletterSubscriber, { email: self.email, customerAccountId: self.id });
  }

  /**
   * Runs `fn` on the subscriber of the account's verified address, in the
   * customer's own scope, so that an audit entry names the customer. Only a
   * subscriber the account does not own needs the system scope: one not linked
   * yet, or whose link was refused. The entry names nobody then, so `fn` is told
   * to have it say that the holder of the address acts (issue #3511).
   */
  async #onSubscriber<T>(
    self: Self,
    fn: (subscriber: NewsletterSubscriber | null, byAddressHolder: boolean) => Promise<T>,
  ): Promise<T> {
    const own = await this.#own(self);
    if (own) return fn(own, false);
    const other = await inSystemScope(NEWSLETTER_SELF_REASON, () =>
      this.emFactory().findOne(NewsletterSubscriber, { email: self.email }),
    );
    return other ? inSystemScope(NEWSLETTER_SELF_REASON, () => fn(other, true)) : fn(null, false);
  }
}
