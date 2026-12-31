/**
 * `POST /auth/impersonation/end` — issue #3912.
 *
 * What the support-session banner's form posts to. The banner used to post to
 * `/api/v1/admin/impersonation/end` on this host, which only reached the API
 * when both were served from one origin, and then needed the API host's
 * `admin_shadow_session` as well. This ends the session server-to-server with
 * this host's own `b2b_session` and drops that cookie whatever the backend
 * answered — a session the backend no longer knows is ended either way — then
 * goes to the home page. The administrator's own Admin UI session, on the API
 * host, is not touched.
 */
import type { NextRequest } from 'next/server';
import { endImpersonation } from '../../../../lib/api/impersonation';
import { SALES_CHANNEL_REQUEST_HEADER } from '../../../../lib/channel/channel-header';
import { clearSessionCookie, getSessionCookie } from '../../../../lib/session';
import { privateRedirect } from '../../../../lib/auth/federated-sign-in-routes';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest): Promise<Response> {
  const session = await getSessionCookie();
  if (session) {
    try {
      await endImpersonation(session, {
        salesChannelCode: request.headers.get(SALES_CHANNEL_REQUEST_HEADER) ?? undefined,
        forwardedFor: request.headers.get('x-forwarded-for'),
        userAgent: request.headers.get('user-agent'),
      });
    } catch {
      // Refused (not a support session, already ended) or unreachable: the
      // cookie is dropped below all the same.
    }
    await clearSessionCookie();
  }
  return privateRedirect(new URL('/', request.url));
}
