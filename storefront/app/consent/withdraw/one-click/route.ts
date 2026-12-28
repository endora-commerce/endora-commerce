import { LIST_UNSUBSCRIBE_ONE_CLICK_BODY } from '@endora-commerce/contracts';
import { withdrawByConsentLink } from '../../../../lib/api/communication-consents';
import { CONSENT_LINK_INVALID_PATH, consentLinkToken } from '../../../../lib/consent/withdraw-landing';
import { localizePath } from '../../../../lib/i18n/locale-path';
import { getServerContext } from '../../../../lib/server-context';

export const dynamic = 'force-dynamic';

/** The link in the body of the e-mail, which asks before it withdraws. */
const CONSENT_LINK_PATH = '/consent/withdraw/link';

const [ONE_CLICK_FIELD, ONE_CLICK_VALUE] = LIST_UNSUBSCRIBE_ONE_CLICK_BODY.split('=') as [string, string];

/** The token, when the address carries exactly one of the shape the backend issues. */
function tokenOf(request: Request): string | null {
  const given = new URL(request.url).searchParams.getAll('token');
  return given.length === 1 ? consentLinkToken(given[0]) : null;
}

function answer(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * `POST /consent/withdraw/one-click?token=…`: the address of a consent e-mail's `List-Unsubscribe` header
 * (issue #3029, RFC 8058), which a mail program's own unsubscribe button posts to. It withdraws what the
 * link in the e-mail withdraws — one consent, on the sales channel it was given to — through the same
 * backend call as the link's button, with no session: the token is all it is given. It takes only the
 * one-click body; nobody reads the answer, but it says whether anything was withdrawn
 * (`COMMUNICATION_CONSENT_ONE_CLICK_PATH`). Part of no module that can be switched off.
 */
export async function POST(request: Request): Promise<Response> {
  const token = tokenOf(request);
  const form = await request.formData().catch(() => null);
  if (token === null || form?.get(ONE_CLICK_FIELD) !== ONE_CLICK_VALUE) return answer(400);
  const { ctx } = await getServerContext();
  const outcome = await withdrawByConsentLink(token, { ctx, forwardedFor: request.headers.get('x-forwarded-for') });
  return answer(outcome === 'accepted' ? 200 : outcome === 'invalid' ? 422 : 503);
}

/**
 * `GET /consent/withdraw/one-click?token=…`: what a mail scanner, or a mail program without one-click,
 * opens. It withdraws nothing and asks nothing: it leads to the e-mail's withdrawal link, whose page has
 * the button.
 */
export async function GET(request: Request): Promise<Response> {
  const { urlState } = await getServerContext();
  const token = tokenOf(request);
  const location = token === null ? CONSENT_LINK_INVALID_PATH : `${CONSENT_LINK_PATH}?token=${token}`;
  return new Response(null, {
    status: 303,
    headers: { Location: localizePath(location, urlState), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
