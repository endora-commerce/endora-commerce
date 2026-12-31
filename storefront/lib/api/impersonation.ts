import {
  IMPERSONATION_HANDOFF_EXCHANGE_PATH,
  type ImpersonationEndResponse,
  type ImpersonationHandoffExchangeResponse,
} from '@endora-commerce/contracts';
import { apiMutate, extractSessionCookieValue } from './mutations';

/**
 * Issue #3912 — the support session on the storefront's own host.
 *
 * A start in the Admin UI sets the session's cookie on the API host, which a
 * storefront served from another host never reads. So the start also answers a
 * link to `/auth/impersonation/complete?code=…` here; this redeems the code
 * server-to-server and answers the session cookie for the storefront to set on
 * its own host (the federated sign-in's pattern, issue #1279).
 */

/** What the browser's request forwards: the channel it resolved, its address and its browser. */
export interface ForwardedRequest {
  salesChannelCode?: string | undefined;
  forwardedFor?: string | null;
  userAgent?: string | null;
}

function forwardedHeaders(forwarded: ForwardedRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  if (forwarded.forwardedFor) headers['x-forwarded-for'] = forwarded.forwardedFor;
  if (forwarded.userAgent) headers['user-agent'] = forwarded.userAgent;
  return headers;
}

/**
 * Redeem a support-session code (`POST /api/v1/auth/impersonation/exchange`) on
 * the request's sales channel. Answers the session cookie value, or `null` when
 * the backend set none. Throws `StorefrontApiError` for a refusal (`400
 * IMPERSONATION_HANDOFF_INVALID`) and whatever `fetch` throws on a network failure.
 * No cookie of the browser's is sent: the code is the whole credential.
 */
export async function exchangeImpersonationHandoff(
  code: string,
  forwarded: ForwardedRequest,
): Promise<{ sessionCookieValue: string | null; redirectPath: string }> {
  const result = await apiMutate<ImpersonationHandoffExchangeResponse['data']>({
    method: 'POST',
    path: IMPERSONATION_HANDOFF_EXCHANGE_PATH,
    body: { code },
    headers: forwardedHeaders(forwarded),
    ...(forwarded.salesChannelCode ? { ctx: { salesChannelCode: forwarded.salesChannelCode } } : {}),
  });
  return {
    sessionCookieValue: extractSessionCookieValue(result.setCookie),
    redirectPath: result.data?.redirectPath ?? '/account',
  };
}

/**
 * End the support session the browser's `b2b_session` names
 * (`POST /api/v1/admin/impersonation/end`) with that cookie alone: the
 * administrator's own session lives on the API host and is not touched.
 */
export async function endImpersonation(sessionCookie: string, forwarded: ForwardedRequest): Promise<void> {
  await apiMutate<ImpersonationEndResponse['data']>({
    method: 'POST',
    path: '/api/v1/admin/impersonation/end',
    sessionCookie,
    headers: forwardedHeaders(forwarded),
    ...(forwarded.salesChannelCode ? { ctx: { salesChannelCode: forwarded.salesChannelCode } } : {}),
  });
}
