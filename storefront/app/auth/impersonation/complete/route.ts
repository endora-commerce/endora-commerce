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
 *
 * Except when this host already holds a support session: then a refused or
 * missing code opens the account. The link stays usable for the whole session
 * — a second click, a click after the code expired, and on one host a code
 * refused because this storefront resolves another channel all land where the
 * first click did. Only a support session for the customer the link names
 * (`customer`, the account id the start put beside the code) counts: another
 * customer's support session, an ordinary customer session, or a link without
 * a well-formed `customer` still sees the notice. The parameter decides nothing
 * else; a successful exchange replaces whatever session this host held.
 */
import type { NextRequest } from 'next/server';
import { StorefrontApiError } from '../../../../lib/api/client';
import { getMe } from '../../../../lib/api/account';
import { exchangeImpersonationHandoff } from '../../../../lib/api/impersonation';
import { SALES_CHANNEL_REQUEST_HEADER } from '../../../../lib/channel/channel-header';
import { getSessionCookie, setSessionCookie } from '../../../../lib/session';
import { privateRedirect, storefrontPathOrDefault } from '../../../../lib/auth/federated-sign-in-routes';

export const dynamic = 'force-dynamic';

const CODE = /^[A-Za-z0-9_-]{43}$/;
const ACCOUNT_PATH = '/account';
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether this host's own `b2b_session` is a support session for `customerAccountId`. */
async function holdsSupportSessionFor(customerAccountId: string | null): Promise<boolean> {
  if (!customerAccountId || !ACCOUNT_ID.test(customerAccountId)) return false;
  const session = await getSessionCookie();
  if (!session) return false;
  try {
    const me = await getMe(session);
    return me.impersonation !== null && me.customerAccount.id.toLowerCase() === customerAccountId.toLowerCase();
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest): Promise<Response> {
  const signInPage = (error: 'IMPERSONATION_LINK_INVALID' | 'LOGIN_FAILED') =>
    privateRedirect(new URL(`/login?error=${error}`, request.url));
  const linkInvalid = async (): Promise<Response> =>
    (await holdsSupportSessionFor(request.nextUrl.searchParams.get('customer')))
      ? privateRedirect(new URL(ACCOUNT_PATH, request.url))
      : signInPage('IMPERSONATION_LINK_INVALID');
  const code = request.nextUrl.searchParams.get('code');
  if (!code || !CODE.test(code)) return linkInvalid();

  let redeemed: Awaited<ReturnType<typeof exchangeImpersonationHandoff>>;
  try {
    redeemed = await exchangeImpersonationHandoff(code, {
      salesChannelCode: request.headers.get(SALES_CHANNEL_REQUEST_HEADER) ?? undefined,
      forwardedFor: request.headers.get('x-forwarded-for'),
      userAgent: request.headers.get('user-agent'),
    });
  } catch (err) {
    return err instanceof StorefrontApiError && err.status === 400 ? linkInvalid() : signInPage('LOGIN_FAILED');
  }
  if (!redeemed.sessionCookieValue) return signInPage('LOGIN_FAILED');
  await setSessionCookie(redeemed.sessionCookieValue);
  return privateRedirect(new URL(storefrontPathOrDefault(redeemed.redirectPath), request.url));
}
