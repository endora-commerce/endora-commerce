'use server';

import { ERROR_CODES } from '@endora-commerce/contracts';
import { approveJoinRequest, getJoinRequestPlacements, rejectJoinRequest } from '../../../../lib/api/join-requests';
import { StorefrontApiError } from '../../../../lib/api/client';
import { getSessionCookie } from '../../../../lib/session';
import { getServerContext } from '../../../../lib/server-context';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { JOIN_REQUEST_ERRORS } from '../../../../components/account/JoinRequestsTab';
import type {
  ApproveJoinRequestInput,
  ApproveJoinRequestRefusal,
  PlacementsAnswer,
} from '../../../../components/account/DecideJoinRequestDialog';

/**
 * `specs/191-membership-join-requests/` (`contracts/storefront-api.md` §3 – §4)
 * — the *Join requests* tab's server actions. The placements are read for the
 * approve dialog when it opens; an approval either redirects back to the tab
 * (success) or answers the refusal for the dialog to say while it stays open
 * (a branch gone or blocked, the request decided meanwhile). A rejection
 * redirects with `?status=` or `?error=<code>` — a code, never the API's
 * sentence (issue #740). Who may decide, and where, is the API's to check.
 */

const TAB = '/organization/members?tab=join-requests';

export async function loadJoinRequestPlacementsAction(requestId: string, q?: string): Promise<PlacementsAnswer> {
  const session = await getSessionCookie();
  if (!session) return { ok: false };
  const { ctx } = await getServerContext();
  try {
    return { ok: true, list: await getJoinRequestPlacements(session, { id: requestId, ...(q ? { q } : {}) }, ctx) };
  } catch {
    return { ok: false };
  }
}

/** The refusal the dialog says, from the API's answer. */
function refusalOf(err: unknown): ApproveJoinRequestRefusal {
  if (!(err instanceof StorefrontApiError)) return 'failed';
  if (err.code === ERROR_CODES.NOT_FOUND) return 'placementUnavailable';
  if (err.code === ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED) return 'decided';
  if (err.code === ERROR_CODES.ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE) {
    const issues = Array.isArray(err.details) ? (err.details as Array<{ issue?: unknown }>) : [];
    return issues.some((detail) => detail.issue === 'placement_not_active') ? 'placementUnavailable' : 'notApprovable';
  }
  return 'failed';
}

export async function approveJoinRequestAction(input: ApproveJoinRequestInput): Promise<{ refusal: ApproveJoinRequestRefusal } | void> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const { ctx } = await getServerContext();
  try {
    await approveJoinRequest(
      session,
      input.requestId,
      {
        expectedVersion: input.expectedVersion,
        ...(input.placementOrganizationId ? { placementOrganizationId: input.placementOrganizationId } : {}),
        ...(input.organizationRoleId ? { organizationRoleId: input.organizationRoleId } : {}),
      },
      ctx,
    );
  } catch (err) {
    return { refusal: refusalOf(err) };
  }
  // Outside the `try`: `redirect` throws by design.
  return await localeRedirect(`${TAB}&status=approved`);
}

export async function rejectJoinRequestAction(formData: FormData): Promise<void> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const { ctx } = await getServerContext();
  const reason = String(formData.get('reason') ?? '').trim();
  try {
    await rejectJoinRequest(
      session,
      String(formData.get('requestId') ?? ''),
      { expectedVersion: Number(formData.get('expectedVersion')), ...(reason !== '' ? { reason } : {}) },
      ctx,
    );
  } catch (err) {
    return await localeRedirect(`${TAB}&error=${JOIN_REQUEST_ERRORS.failureCode(err, 'FAILED')}`);
  }
  return await localeRedirect(`${TAB}&status=rejected`);
}
