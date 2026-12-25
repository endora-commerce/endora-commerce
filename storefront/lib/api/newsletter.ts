import {
  NEWSLETTER_STOREFRONT_CACHE_TAGS,
  newsletterConsentRequiredDetailsSchema,
  type NewsletterStatusResponse,
  type NewsletterSubscribeResponse,
  type PublicNewsletterConsent,
  type SelfNewsletterStatus,
  type SelfUnsubscribeRequest,
} from '@endora-commerce/contracts';
import { apiGet, apiGetForViewer, StorefrontApiError, type RequestContext } from './client';
import { apiMutate, apiGetAuthed } from './mutations';
import { withReadTimeout } from './read-timeout';
import { backendBaseUrl } from '../env.mjs';
import { channelHeaders } from '../channel/channel-header';

/**
 * The backend's origin, read per call.
 *
 * **Not a module-scope constant, and that is measured rather than stylistic.**
 * `BACKEND_BASE_URL` is a *run-time* value — `deploy/compose.prod.yml` sets it
 * on the container and `storefront/Dockerfile` deliberately does not pass it as
 * a build arg — but `next build`'s collect-page-data phase evaluates every
 * route's module scope, so a `const baseUrl = backendBaseUrl()` here made the
 * image build fail on `/sitemap.xml` and `/manifest.webmanifest` for a variable
 * that is correctly absent at that moment. Reading it inside the call is also
 * what `lib/api/backend-reachability.ts` does, for its own half of the same
 * reason: a container configured at start-up is only honoured by a read that
 * happens then.
 */


/**
 * Newsletter storefront API (feature 048). Public subscribe/unsubscribe plus the
 * authenticated account panel (`/me/newsletter`).
 */

/**
 * Public module status for a channel: whether the newsletter module is enabled
 * and its opt-in mode. Returns `enabled: false` on any error so callers can hide
 * newsletter UI when the module is disabled or unreachable.
 */
export async function getNewsletterStatus(channelCode: string): Promise<NewsletterStatusResponse> {
  try {
    const path = `/api/v1/newsletter/status?channel=${encodeURIComponent(channelCode)}`;
    return await withReadTimeout(path, async () => {
      const res = await fetch(`${backendBaseUrl()}${path}`, { headers: channelHeaders(channelCode), cache: 'no-store' });
      if (!res.ok) return { enabled: false, optInMode: 'double' };
      const body = (await res.json()) as { data: NewsletterStatusResponse };
      return body.data;
    });
  } catch {
    return { enabled: false, optInMode: 'double' };
  }
}

/** The public read of the consent definitions (`specs/196-newsletter-consents/` FR-004). */
export const NEWSLETTER_CONSENTS_API_PATH = '/api/v1/newsletter/consents';

/**
 * Feature 196 (`specs/196-newsletter-consents/` contracts/storefront-and-block.md §4) — the consent
 * definitions that apply to the request's channel, with their text in the page language (the
 * platform default where a language has none), ordered by position.
 *
 * The same for every viewer, so read anonymously — the channel and the language only — from the
 * shared 60 s cache entry, tagged so a definition change drops it. `[]` when the newsletter is
 * absent or the read fails: the surface then shows no consent, and the server decides.
 */
export async function getNewsletterConsents(ctx: RequestContext): Promise<PublicNewsletterConsent[]> {
  return (await readNewsletterConsents(ctx)) ?? [];
}

/**
 * {@link getNewsletterConsents} for the newsletter page of the customer account: on a channel closed
 * to anonymous visitors they are read with the customer's session, as that channel refuses any other read.
 */
export async function getAccountNewsletterConsents(
  ctx: RequestContext,
  anonymousAccess: boolean,
): Promise<PublicNewsletterConsent[]> {
  if (anonymousAccess) return getNewsletterConsents(ctx);
  try {
    const response = await apiGetForViewer<{ data: { items: PublicNewsletterConsent[] } }>(consentsPath(ctx), ctx);
    return Array.isArray(response.data?.items) ? response.data.items : [];
  } catch {
    return [];
  }
}

/** The language rides on the URL as well as `Accept-Language`, so each language has its own cache entry. */
function consentsPath(ctx: RequestContext): string {
  return `${NEWSLETTER_CONSENTS_API_PATH}${ctx.locale ? `?language=${encodeURIComponent(ctx.locale)}` : ''}`;
}

/** {@link getNewsletterConsents}, with `null` for a read that failed: `[]` is a channel that asks for no consent. */
async function readNewsletterConsents(ctx: RequestContext): Promise<PublicNewsletterConsent[] | null> {
  const anonymous: RequestContext = {
    ...(ctx.salesChannelCode !== undefined ? { salesChannelCode: ctx.salesChannelCode } : {}),
    ...(ctx.locale !== undefined ? { locale: ctx.locale } : {}),
  };
  try {
    const response = await apiGet<{ data: { items: PublicNewsletterConsent[] } }>(consentsPath(ctx), anonymous, {
      revalidate: 60,
      tags: [NEWSLETTER_STOREFRONT_CACHE_TAGS.consents],
    });
    return Array.isArray(response.data?.items) ? response.data.items : null;
  } catch {
    return null;
  }
}

/**
 * Whether a page may offer the public sign-up. Not while the newsletter is absent; not on a
 * channel closed to anonymous visitors, which refuses the sign-up to a signed-in buyer too (they
 * use the newsletter page of their account); and not when the consents cannot be read, so no form
 * stands without its consent text.
 */
export async function offersNewsletterSignup(
  ctx: RequestContext,
  { anonymousAccess, modules }: { anonymousAccess: boolean; modules: { isPresent(id: 'newsletter'): boolean } },
): Promise<boolean> {
  if (!anonymousAccess || !ctx.salesChannelCode || !modules.isPresent('newsletter')) return false;
  return (await readNewsletterConsents(ctx)) !== null;
}

/**
 * Feature 196 (FR-008, FR-017): the backend refused a subscription because required consents were
 * not given — `422 NEWSLETTER_CONSENT_REQUIRED`, with the missing codes in definition order.
 */
export class NewsletterConsentRequiredError extends Error {
  readonly missingConsentCodes: readonly string[];

  constructor(missingConsentCodes: readonly string[]) {
    super('NEWSLETTER_CONSENT_REQUIRED');
    this.name = 'NewsletterConsentRequiredError';
    this.missingConsentCodes = missingConsentCodes;
  }
}

/** `error` as a {@link NewsletterConsentRequiredError} when it is the consent refusal, else unchanged. */
function consentRefusalOf(error: unknown): unknown {
  if (!(error instanceof StorefrontApiError) || error.status !== 422 || error.code !== 'NEWSLETTER_CONSENT_REQUIRED') return error;
  const details = newsletterConsentRequiredDetailsSchema.safeParse(error.details);
  return new NewsletterConsentRequiredError(details.success ? details.data.missingConsentCodes : []);
}

export async function subscribeNewsletter(input: {
  email: string;
  channelCode: string;
  tags?: string[];
  /** Feature 169 (FR-026): the sign-up's subscriber attributes; the newsletter keeps the type-correct ones. */
  customFields?: Record<string, string | number | boolean>;
  source?: string;
  /** Feature 196 (FR-007): the codes of the consents the person ticked. */
  consents?: string[];
  /** Feature 196: the language of the page the consents were shown in. */
  language?: string;
}): Promise<NewsletterSubscribeResponse> {
  try {
    const res = await apiMutate<NewsletterSubscribeResponse>({
      method: 'POST',
      path: '/api/v1/newsletter/subscribe',
      body: input,
    });
    return res.data ?? { status: 'pending' };
  } catch (error) {
    throw consentRefusalOf(error);
  }
}

export async function publicUnsubscribe(token: string, reason?: string): Promise<void> {
  await apiMutate({
    method: 'POST',
    path: '/api/v1/newsletter/unsubscribe',
    body: { token, reason },
  });
}

export async function getSelfNewsletter(sessionCookie: string): Promise<SelfNewsletterStatus> {
  return apiGetAuthed<SelfNewsletterStatus>({ path: '/api/v1/me/newsletter', sessionCookie });
}

/**
 * Feature 196 (FR-019): the signed-in customer's subscription, with the codes they ticked and the
 * page language, on the request's channel (`ctx`). A refusal for missing required consents is a
 * {@link NewsletterConsentRequiredError}.
 */
export async function selfSubscribeNewsletter(
  sessionCookie: string,
  body: { consents?: string[]; language?: string } = {},
  ctx?: RequestContext,
): Promise<NewsletterSubscribeResponse> {
  try {
    const res = await apiMutate<NewsletterSubscribeResponse>({
      method: 'POST',
      path: '/api/v1/me/newsletter/subscribe',
      body,
      sessionCookie,
      ...(ctx !== undefined ? { ctx } : {}),
    });
    return res.data ?? { status: 'pending' };
  } catch (error) {
    throw consentRefusalOf(error);
  }
}

/** Ends the account's subscription, or with `earlierAddress` only what still goes to an address it used before. */
export async function selfUnsubscribeNewsletter(sessionCookie: string, body: SelfUnsubscribeRequest = {}): Promise<void> {
  await apiMutate({ method: 'POST', path: '/api/v1/me/newsletter/unsubscribe', body, sessionCookie });
}
