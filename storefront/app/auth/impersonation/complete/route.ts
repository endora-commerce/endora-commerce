/**
 * `GET /auth/impersonation/complete?code=` — issue #3912.
 *
 * Where the Admin UI's "Open storefront" link lands after an administrator
 * started a support session, on the storefront of the channel the start was
 * made on (`sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`). The
 * start's cookie belongs to the API host, which this storefront may not share,
 * so this redeems the single-use code server-to-server and sets the session's
 * cookie on this host, then opens the account.
 *
 * A refused code (expired, used, for another store, or its administrator no
 * longer allowed) lands on the sign-in page with its own notice; anything else
 * (the backend unreachable) with the generic failure.
 */
import type { NextRequest } from 'next/server';
import { StorefrontApiError } from '../../../../lib/api/client';
import { exchangeImpersonationHandoff } from '../../../../lib/api/impersonation';
import { SALES_CHANNEL_REQUEST_HEADER } from '../../../../lib/channel/channel-header';
import { setSessionCookie } from '../../../../lib/session';
import { privateRedirect, storefrontPathOrDefault } from '../../../../lib/auth/federated-sign-in-routes';

export const dynamic = 'force-dynamic';

const CODE = /^[A-Za-z0-9_-]{43}$/;

export async function GET(request: NextRequest): Promise<Response> {
  const signInPage = (error: 'IMPERSONATION_LINK_INVALID' | 'LOGIN_FAILED') =>
    privateRedirect(new URL(`/login?error=${error}`, request.url));
  const code = request.nextUrl.searchParams.get('code');
  if (!code || !CODE.test(code)) return signInPage('IMPERSONATION_LINK_INVALID');

  let redeemed: Awaited<ReturnType<typeof exchangeImpersonationHandoff>>;
  try {
    redeemed = await exchangeImpersonationHandoff(code, {
      salesChannelCode: request.headers.get(SALES_CHANNEL_REQUEST_HEADER) ?? undefined,
      forwardedFor: request.headers.get('x-forwarded-for'),
      userAgent: request.headers.get('user-agent'),
    });
  } catch (err) {
    return signInPage(err instanceof StorefrontApiError && err.status === 400 ? 'IMPERSONATION_LINK_INVALID' : 'LOGIN_FAILED');
  }
  if (!redeemed.sessionCookieValue) return signInPage('LOGIN_FAILED');
  await setSessionCookie(redeemed.sessionCookieValue);
  return privateRedirect(new URL(storefrontPathOrDefault(redeemed.redirectPath), request.url));
}
