'use server';

import { withdrawMyJoinRequest } from '../../../lib/api/join-requests';
import { getSessionCookie } from '../../../lib/session';
import { getServerContext } from '../../../lib/server-context';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { JOIN_REQUEST_NOTICE_ERRORS } from '../../../lib/account/join-request-errors';

/**
 * `specs/191-membership-join-requests/` FR-051 — the registrant withdraws their
 * own request from the account home. Back to `/account` with
 * `?joinRequest=withdrawn`, or `?joinRequestError=<code>` — a code, never the
 * API's sentence (issue #740). Whose request it is, is the API's to check.
 */
export async function withdrawJoinRequestAction(formData: FormData): Promise<void> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const requestId = String(formData.get('requestId') ?? '');
  const expectedVersion = Number(formData.get('expectedVersion'));
  const { ctx } = await getServerContext();
  try {
    await withdrawMyJoinRequest(session, { id: requestId, expectedVersion }, ctx);
  } catch (err) {
    return await localeRedirect(`/account?joinRequestError=${JOIN_REQUEST_NOTICE_ERRORS.failureCode(err, 'FAILED')}`);
  }
  // Outside the `try`: `redirect` throws by design.
  return await localeRedirect('/account?joinRequest=withdrawn');
}
