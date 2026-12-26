import {
  NEWSLETTER_STOREFRONT_CACHE_TAGS,
  newsletterConsentRequiredDetailsSchema,
  type NewsletterStatusResponse,
  type NewsletterSubscribeResponse,
  type PublicNewsletterConsent,
  type PublicUnsubscribeResponse,
  type SelfNewsletterStatus,
  type SelfUnsubscribeRequest,
} from '@endora-commerce/contracts';
import { apiGet, StorefrontApiError, type RequestContext } from './client';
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
 * The same for every viewer, so read anonymously from the shared 60 s cache entry, tagged so a
 * definition change drops it; on a channel closed to anonymous visitors `apiGet` repeats the read
 * as the signed-in buyer. `[]` is a channel that asks for no consent; `null` is a read that failed:
 * a form then says that signing up is not possible, never shows without its consents (issue #3178).
 */
export async function getNewsletterConsents(ctx: RequestContext): Promise<PublicNewsletterConsent[] | null> {
  try {
    const response = await apiGet<{ data: { items: PublicNewsletterConsent[] } }>(consentsPath(ctx), consentsContext(ctx), {
      revalidate: 60,
      tags: [NEWSLETTER_STOREFRONT_CACHE_TAGS.consents],
    });
    return Array.isArray(response.data?.items) ? response.data.items : null;
  } catch {
    return null;
  }
}

/** What the read is told: the channel, the language and the buyer's session for a closed channel. */
function consentsContext(ctx: RequestContext): RequestContext {
  return {
    ...(ctx.salesChannelCode !== undefined ? { salesChannelCode: ctx.salesChannelCode } : {}),
    ...(ctx.locale !== undefined ? { locale: ctx.locale } : {}),
    ...(ctx.viewerSession !== undefined ? { viewerSession: ctx.viewerSession } : {}),
  };
}

/** The language rides on the URL as well as `Accept-Language`, so each language has its own cache entry. */
function consentsPath(ctx: RequestContext): string {
  return `${NEWSLETTER_CONSENTS_API_PATH}${ctx.locale ? `?language=${encodeURIComponent(ctx.locale)}` : ''}`;
}

/**
 * Whether a page may offer the public sign-up. Not while the newsletter is absent; on a channel
 * closed to anonymous visitors only to a signed-in buyer, since it refuses anyone else's sign-up;
 * and not when the consents cannot be read, so no form stands without its consent text.
 */
export async function offersNewsletterSignup(
  ctx: RequestContext,
  { anonymousAccess, modules }: { anonymousAccess: boolean; modules: { isPresent(id: 'newsletter'): boolean } },
): Promise<boolean> {
  if (!ctx.salesChannelCode || !modules.isPresent('newsletter')) return false;
  if (!anonymousAccess && !ctx.viewerSession) return false;
  return (await getNewsletterConsents(ctx)) !== null;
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
}, options: {
  /** The buyer's session, on a channel closed to anonymous visitors only (issue #3178): it refuses the sign-up without one. */
  sessionCookie?: string | undefined;
} = {}): Promise<NewsletterSubscribeResponse> {
  try {
    const res = await apiMutate<NewsletterSubscribeResponse>({
      method: 'POST',
      path: '/api/v1/newsletter/subscribe',
      body: input,
      ...(options.sessionCookie ? { sessionCookie: options.sessionCookie } : {}),
    });
    return res.data ?? { status: 'pending' };
  } catch (error) {
    throw consentRefusalOf(error);
  }
}

/** Whether the link ended the subscription; `false`: it is no longer valid. */
export async function publicUnsubscribe(token: string, reason?: string): Promise<boolean> {
  const res = await apiMutate<PublicUnsubscribeResponse>({
    method: 'POST',
    path: '/api/v1/newsletter/unsubscribe',
    body: { token, reason },
  });
  return res.data?.ok === true;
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

/** Ends the account's subscription of its own address, or with `earlierAddress` only what still goes to an address it used before. */
export async function selfUnsubscribeNewsletter(sessionCookie: string, body: SelfUnsubscribeRequest = {}): Promise<void> {
  await apiMutate({ method: 'POST', path: '/api/v1/me/newsletter/unsubscribe', body, sessionCookie });
}
