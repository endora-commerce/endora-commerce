import type { EntityManager } from '@mikro-orm/postgresql';
import type { LanguageRecord } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import { DefaultChannelReconciler } from '@endora-commerce/platform/composition';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { SalesChannelMembershipService } from '../../src/kernel/sales-channels/sales-channel-membership.service.js';
// `dist`, as the services these deps are handed: one copy of the module's classes per process.
import { NewsletterConsentCatalog } from '../../../packages/modules/newsletter/dist/backend/services/consent-catalog.service.js';

/**
 * What a `setupTestDb` newsletter suite hands `NewsletterSubscriberService`
 * since `specs/196-newsletter-consents/` MR C: the consent catalog over the
 * real definitions and the platform's membership accessor (the migration's
 * required `newsletter_marketing` is in every database), and the system-default
 * channel the consents are resolved for when a subscriber names none (FR-003).
 *
 * Spread **after** the suite's own deps, so it replaces their
 * `resolveDefaultChannelId: async () => null` — a subscribe with no concrete
 * channel cannot say which consents apply, and is refused.
 */
export function newsletterConsentDeps(em: () => EntityManager): {
  consentCatalog: NewsletterConsentCatalog;
  resolveDefaultChannelId: () => Promise<string>;
} {
  const languages = { getDefault: async () => ({ code: 'en-US' }) as LanguageRecord };
  return {
    consentCatalog: new NewsletterConsentCatalog({
      emFactory: em,
      membership: new SalesChannelMembershipService(em, new EventBus()),
      languages,
      privacyPolicyUrl: async () => null,
    }),
    resolveDefaultChannelId: async () => {
      const existing = await em().findOne(SalesChannel, { systemDefault: true });
      if (existing) return existing.id;
      await new DefaultChannelReconciler(em).run();
      return (await em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    },
  };
}

/** The consents a storefront signup gives in these suites: the seeded required default. */
export const GIVES_MARKETING_CONSENT = {
  codes: ['newsletter_marketing'],
  source: 'storefront',
  enforce: true,
} as const;
