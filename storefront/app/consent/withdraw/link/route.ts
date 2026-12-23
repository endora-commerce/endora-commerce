import { checkConsentLink } from '../../../../lib/api/communication-consents';
import {
  CONSENT_LINK_INVALID_PATH,
  CONSENT_TOKEN_COOKIE,
  CONSENT_TOKEN_MAX_AGE,
  CONSENT_WITHDRAW_PATH,
  consentLinkToken,
} from '../../../../lib/consent/withdraw-landing';
import { localizePath } from '../../../../lib/i18n/locale-path';
import { getServerContext } from '../../../../lib/server-context';
import { secureCookie } from '../../../../lib/session';

export const dynamic = 'force-dynamic';

/**
 * `GET /consent/withdraw/link?token=…`: the link in an e-mail sent on a consent
 * (`specs/215-product-reviews/` contracts/communication-consents.md §7).
 *
 * A route handler and not a page, so no analytics tag is ever loaded at the address that holds the
 * token. It withdraws nothing: a mail program that follows links must not. It hands the token over in a
 * cookie and leads to the page with the button; a link that cannot be used leads to *This link no longer
 * works*. While the backend cannot say, the visitor gets the button, which is also the retry.
 */
export async function GET(request: Request): Promise<Response> {
  const { ctx, urlState } = await getServerContext();
  const token = consentLinkToken(new URL(request.url).searchParams.get('token'));
  const usable =
    token !== null && (await checkConsentLink(token, { ctx, forwardedFor: request.headers.get('x-forwarded-for') })) !== 'invalid';

  const headers = new Headers({
    Location: localizePath(usable ? CONSENT_WITHDRAW_PATH : CONSENT_LINK_INVALID_PATH, urlState),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  if (usable) {
    const secure = (await secureCookie()) ? '; Secure' : '';
    headers.append(
      'Set-Cookie',
      `${CONSENT_TOKEN_COOKIE}=${token}; Path=/; Max-Age=${CONSENT_TOKEN_MAX_AGE}; HttpOnly; SameSite=Strict${secure}`,
    );
  }
  return new Response(null, { status: 303, headers });
}
