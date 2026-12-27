import type { EntityManager } from '@mikro-orm/postgresql';
import type { EmailMailerPort, LanguageRecord } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import { DefaultChannelReconciler } from '@endora-commerce/platform/composition';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { SalesChannelMembershipService } from '../../src/kernel/sales-channels/sales-channel-membership.service.js';
// `dist`, as the services these deps are handed: one copy of the module's classes per process.
import { NewsletterConsentCatalog } from '../../../packages/modules/newsletter/dist/backend/services/consent-catalog.service.js';
import { NewsletterConfirmationEmail } from '../../../packages/modules/newsletter/dist/backend/services/confirmation-email.js';
import type { NewsletterOptInService } from '../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterTokenHelper } from '../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { newsletterTestCommandBus } from './newsletter-command-bus.js';
import type { BackendServerHandle } from './test-server.js';

/**
 * Follows the link of the sign-up that waits at `email`, as its owner would from
 * the confirmation e-mail: what a sign-up form asked is recorded only then.
 */
export async function followConfirmationLink(
  h: Pick<BackendServerHandle, 'app' | 'em'>,
  email: string,
  cookies: Record<string, string> = {},
): Promise<void> {
  const [row] = (await h.em().getConnection().execute(
    `select id, pending_signup ->> 'id' as signup from newsletter_subscribers where email = ?`,
    [email],
  )) as Array<{ id: string; signup: string | null }>;
  if (!row?.signup) throw new Error('no sign-up waits at this address');
  // The key the test harness pins newsletter links to (`newsletterTokenSecret` in `test-server.ts`).
  const token = new NewsletterTokenHelper('test-newsletter-secret').mint('confirm', { id: row.id, signupId: row.signup }, 3600);
  const res = await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/confirm?token=${encodeURIComponent(token)}`, cookies });
  if (res.statusCode !== 302 || !res.headers.location?.includes('status=ok')) throw new Error(`the link did not confirm: ${res.headers.location}`);
}

/** The confirmation e-mail of a `setupTestDb` suite; without a mailer it sends nothing. */
export function newsletterConfirmationEmail(
  em: () => EntityManager,
  optIn: Pick<NewsletterOptInService, 'confirmTokenWithExpiry'>,
  mailer?: EmailMailerPort,
): NewsletterConfirmationEmail {
  return new NewsletterConfirmationEmail({
    emFactory: em,
    commandBus: newsletterTestCommandBus(em),
    optIn,
    links: { confirm: (token) => `http://x/confirm?token=${token}` },
    ...(mailer ? { mailer } : {}),
  });
}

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
