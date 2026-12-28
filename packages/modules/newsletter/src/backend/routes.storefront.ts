import type { FastifyInstance } from 'fastify';
import {
  newsletterSubscribeRequestSchema,
  type NewsletterConsentSource,
  publicNewsletterConsentsQuerySchema,
  publicUnsubscribeRequestSchema,
  type PublicUnsubscribeResponse,
  ERROR_CODES,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { NewsletterConsentCatalog } from './services/consent-catalog.service.js';
import { inSystemScope, type NewsletterSubscriberService } from './services/subscriber.service.js';
import type { NewsletterOptInService } from './services/opt-in.service.js';
import { matchesClickDestination, type NewsletterTokenHelper } from './services/token.helper.js';
import type { NewsletterTrackingService } from './services/tracking.service.js';

/** 1×1 transparent GIF for open tracking. */
const TRACKING_PIXEL = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

/** The two bodies RFC 8058 (§3.2) lets a mail program send its one-click unsubscribe in. */
const ONE_CLICK_BODY_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data'] as const;

/**
 * The unsubscribe route's own ceiling, in place of the shared one: a mail provider
 * sends the clicks of all its users from a few addresses. A value rather than an
 * inline literal: `rateLimit` is an augmentation of `@fastify/rate-limit`, which
 * the host registers and this package does not depend on.
 */
const UNSUBSCRIBE_CONFIG = {
  salesChannelAccess: 'open' as const,
  rateLimit: { max: 6000, timeWindow: '1 minute' },
};

export interface NewsletterStorefrontDeps {
  subscribers: NewsletterSubscriberService;
  optIn: NewsletterOptInService;
  tokens: NewsletterTokenHelper;
  tracking: NewsletterTrackingService;
  /** Feature 196 — the consent definitions applicable to a channel. */
  consentCatalog: NewsletterConsentCatalog;
  /** Resolve a sales-channel code to its id; null when unknown. */
  resolveChannelIdByCode: (code: string) => Promise<string | null>;
  /** The channel a request with no `?channel=` belongs to; null = none. */
  resolveDefaultChannelId: () => Promise<string | null>;
  /**
   * The address of a page in the shop of the subscriber's channel (issue #3206), under its
   * language prefix (feature 167, FR-034): `language` where the link carries one, else the
   * channel's default (a subscriber records none). For no subscriber: the page on the
   * deployment's storefront, without a prefix. Never anything the request names.
   */
  subscriberPageUrl: (subscriberId: string | null, path: string, language?: string) => Promise<string>;
}

/**
 * Public storefront newsletter routes (feature 048, US1/US9). Mutating routes
 * never reveal whether an email already exists (no enumeration). Wrapped by
 * `defineModuleRoutes` in plugin.ts so they 503 when the module is disabled.
 */
export async function registerNewsletterStorefrontRoutes(
  app: FastifyInstance,
  deps: NewsletterStorefrontDeps,
): Promise<void> {
  app.get('/api/v1/newsletter/status', async (request, reply) => {
    const { channel } = request.query as { channel?: string };
    const channelId = channel ? await deps.resolveChannelIdByCode(channel) : null;
    const optInMode = await deps.optIn.resolveMode(channelId ?? (await deps.resolveDefaultChannelId()));
    return reply.send({ data: { enabled: true, optInMode } });
  });

  // Feature 196 — the consents a signup surface renders, for the request's
  // resolved channel (the explicit one, else the system default) in the page
  // language, falling back to the platform default (FR-004).
  app.get('/api/v1/newsletter/consents', async (request, reply) => {
    const query = publicNewsletterConsentsQuerySchema.parse(request.query ?? {});
    const items = await deps.consentCatalog.publicList(getResolvedChannel(request).id, query.language);
    return reply.send({ data: { items } });
  });

  app.post('/api/v1/newsletter/subscribe', async (request, reply) => {
    // Feature 196 — the ticked codes and the page language; the server holds
    // the submission to the channel's required set (FR-008) and records the
    // given ones with the text it showed. Any client-sent text was stripped
    // by the schema (FR-009). The applicable set is the resolved request
    // channel's, the one `GET /consents` answers for (Principle XII), never the
    // body's `channelCode`, which only attributes the subscriber.
    const body = newsletterSubscribeRequestSchema.parse(request.body);
    const channelId = await deps.resolveChannelIdByCode(body.channelCode);
    if (!channelId) {
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Unknown sales channel.', {
        code: 'unknown_channel',
      });
    }
    const result = await deps.subscribers.signUp({
      email: body.email,
      salesChannelId: channelId,
      source: body.source ?? 'storefront',
      ...(body.tags ? { tags: body.tags } : {}),
      ...(body.customFields ? { customFields: body.customFields } : {}),
      consents: {
        codes: body.consents ?? [],
        language: body.language,
        source: publicConsentSource(body.source),
        channelId: getResolvedChannel(request).id,
        enforce: true,
      },
    });
    return reply.send({ data: result });
  });

  // Feature 154 — the confirmation, unsubscribe and tracking links below are
  // opened from an e-mail, with no storefront channel signal, so they are
  // reachable whatever the sales-channel access rule decides. The signed token
  // is what authorizes them, not who is signed in: a customer's session reaches
  // only the customer's own subscribers, so they run in the system scope.
  app.get('/api/v1/newsletter/confirm', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const { token } = request.query as { token?: string };
    const claims = token ? deps.tokens.verify(token, 'confirm') : null;
    const confirmed = claims !== null && (await followLink(() => deps.subscribers.confirm(claims.id, claims.signupId ?? null))).ok;
    const status = confirmed ? 'ok' : 'invalid';
    return reply.redirect(
      await followLink(() => deps.subscriberPageUrl(claims?.id ?? null, `/newsletter/confirm?status=${status}`, claims?.language)),
    );
  });

  app.get('/api/v1/newsletter/unsubscribe', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const { token } = request.query as { token?: string };
    const claims = token ? deps.tokens.verify(token, 'unsubscribe') : null;
    const valid = claims !== null;
    const page = await followLink(() =>
      deps.subscriberPageUrl(
        claims?.id ?? null,
        `/newsletter/unsubscribe?token=${encodeURIComponent(token ?? '')}&valid=${valid}`,
        claims?.language,
      ),
    );
    return reply.redirect(page);
  });

  // In a scope of its own, for the form bodies only this route reads.
  await app.register(async (scope) => {
    for (const type of ONE_CLICK_BODY_TYPES) {
      if (scope.hasContentTypeParser(type)) scope.removeContentTypeParser(type);
      scope.addContentTypeParser(type, { parseAs: 'buffer' }, (_request, _body, done) => done(null, undefined));
    }
    scope.post('/api/v1/newsletter/unsubscribe', { bodyLimit: 16 * 1024, config: UNSUBSCRIBE_CONFIG }, async (request, reply) => {
      const { token } = request.query as { token?: string | string[] };
      if (token !== undefined) {
        // The mail program's own button (RFC 8058, issue #3175): the token is in the
        // address, and the body says nothing more. Nobody reads the answer, so it is
        // the same for a link that ended something and for one that did not.
        const claims = typeof token === 'string' ? deps.tokens.verify(token, 'unsubscribe') : null;
        if (claims) await followLink(() => deps.subscribers.unsubscribe(claims.id));
        return reply.header('cache-control', 'no-store').code(200).send();
      }
      const body = publicUnsubscribeRequestSchema.parse(request.body);
      const claims = deps.tokens.verify(body.token, 'unsubscribe');
      const ended = claims !== null && (await followLink(() => deps.subscribers.unsubscribe(claims.id, body.reason))).ok;
      // `false` says that the link ends nothing: its token is not valid, or its
      // subscriber was deleted. It is the same whether or not the address signed up again.
      return reply.send({ data: { ok: ended } satisfies PublicUnsubscribeResponse });
    });
  });

  // --- Engagement tracking (US6) -----------------------------------------
  // The signed token travels in the query string: it is longer than the
  // router's default path-parameter limit (`maxParamLength`, 100 characters),
  // which answers 414 before a handler runs. The URLs are minted at send time
  // by `services/engagement-tracking.ts`.
  app.get('/api/v1/newsletter/open.gif', { config: { streamingResponse: true, salesChannelAccess: 'open' } }, async (request, reply) => {
    const { token } = request.query as { token?: string };
    const claims = typeof token === 'string' && token ? deps.tokens.verify(token, 'open') : null;
    if (claims) await followLink(() => deps.tracking.recordOpen(claims.id));
    reply.header('content-type', 'image/gif');
    reply.header('cache-control', 'no-store, no-cache, must-revalidate, private');
    return reply.send(TRACKING_PIXEL);
  });

  app.get('/api/v1/newsletter/click', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const { token, u } = request.query as { token?: string; u?: string };
    const claims = typeof token === 'string' && token ? deps.tokens.verify(token, 'click') : null;
    if (!claims) {
      return reply.status(410).send({ error: { code: 'GONE', message: 'Invalid link.' } });
    }
    // Redirect only to the destination the token was minted for: `u` must be
    // an absolute http(s) URL whose digest the token carries. A valid token
    // that binds no destination, or a `u` that does not match its binding,
    // lands on the storefront home page instead.
    const dest =
      typeof u === 'string' &&
      /^https?:\/\//i.test(u) &&
      claims.urlHash !== undefined &&
      matchesClickDestination(u, claims.urlHash)
        ? u
        : null;
    const page = await followLink(async () => {
      const subscriberId = await deps.tracking.recordClick(claims.id, claims.linkId ?? null, dest);
      return dest ?? deps.subscriberPageUrl(subscriberId, '/');
    });
    return reply.redirect(page);
  });
}

/** Runs what a link in an e-mail asks for, whoever is signed in where it is opened. */
function followLink<T>(fn: () => Promise<T>): Promise<T> {
  return inSystemScope('newsletter: a signed link in an e-mail', fn);
}

/** The first-party surfaces a public signup's consent record may name; anything else is `storefront` (research R-7). */
const PUBLIC_CONSENT_SOURCES: ReadonlySet<string> = new Set<NewsletterConsentSource>(['cms-block', 'storefront', 'registration']);

/**
 * Signup sources recorded under another consent source: the contact form is a
 * CMS block, and keeps its own subscriber source so its signups stay apart.
 */
const PUBLIC_CONSENT_SOURCE_ALIASES: ReadonlyMap<string, NewsletterConsentSource> = new Map([['cms-contact-form', 'cms-block']]);

export function publicConsentSource(source: string | undefined): NewsletterConsentSource {
  if (source === undefined) return 'storefront';
  const alias = PUBLIC_CONSENT_SOURCE_ALIASES.get(source);
  if (alias !== undefined) return alias;
  return PUBLIC_CONSENT_SOURCES.has(source) ? (source as NewsletterConsentSource) : 'storefront';
}
