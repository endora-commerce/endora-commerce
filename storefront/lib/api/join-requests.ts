import {
  companyJoinRequestListResponseSchema,
  companyJoinRequestViewSchema,
  joinRequestPlacementListSchema,
  organizationMemberListResponseSchema,
  registrantJoinRequestResponseSchema,
  registrantJoinRequestViewSchema,
  type ApproveJoinRequestBody,
  type CompanyJoinRequestListResponse,
  type CompanyJoinRequestView,
  type JoinRequestPlacementList,
  type OrganizationMember,
  type RegistrantJoinRequestView,
  type RejectJoinRequestBody,
} from '@endora-commerce/contracts';
import type { RequestContext } from './client';
import { apiGetAuthedEnvelope, apiMutate } from './mutations';

/**
 * `specs/191-membership-join-requests/` (`contracts/storefront-api.md` §2 – §3)
 * — the join-request calls of the reference storefront: the registrant's own
 * request and its withdrawal, and a company administrator's list, placements,
 * approval and rejection. Every answer is parsed with the contracts' schema; a
 * refusal is the client's `StorefrontApiError`. All are `no-store` reads: the
 * account context is never cached across requests (research R-6).
 */

export type { CompanyJoinRequestView, JoinRequestPlacementList, RegistrantJoinRequestView };

/** The registrant's latest request — open, or decided in the last 30 days — or `null`. */
export async function getMyJoinRequest(sessionCookie: string, ctx?: RequestContext): Promise<RegistrantJoinRequestView | null> {
  const body = await apiGetAuthedEnvelope<{ data: unknown }>({ path: '/api/v1/me/join-request', sessionCookie, ...(ctx ? { ctx } : {}) });
  return registrantJoinRequestResponseSchema.parse(body).data;
}

export async function withdrawMyJoinRequest(
  sessionCookie: string,
  input: { id: string; expectedVersion: number },
  ctx?: RequestContext,
): Promise<RegistrantJoinRequestView> {
  const result = await apiMutate<unknown>({
    method: 'POST',
    path: `/api/v1/me/join-request/${encodeURIComponent(input.id)}/withdraw`,
    body: { expectedVersion: input.expectedVersion },
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
  return registrantJoinRequestViewSchema.parse(result.data);
}

/** A page of the caller's company's requests: `pending` oldest first, `decided` the last 90 days. */
export async function listCompanyJoinRequests(
  sessionCookie: string,
  query: { state: 'pending' | 'decided'; page?: number; pageSize?: number },
  ctx?: RequestContext,
): Promise<CompanyJoinRequestListResponse> {
  const params = new URLSearchParams({ state: query.state });
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  const body = await apiGetAuthedEnvelope<{ data: unknown }>({
    path: `/api/v1/organizations/mine/join-requests?${params.toString()}`,
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
  return companyJoinRequestListResponseSchema.parse(body);
}

/** Where an approval of one request may place the person, for this administrator (R-27, R-30). */
export async function getJoinRequestPlacements(
  sessionCookie: string,
  input: { id: string; q?: string },
  ctx?: RequestContext,
): Promise<JoinRequestPlacementList> {
  const params = new URLSearchParams();
  if (input.q) params.set('q', input.q);
  const query = params.toString();
  const body = await apiGetAuthedEnvelope<{ data: unknown }>({
    path: `/api/v1/organizations/mine/join-requests/${encodeURIComponent(input.id)}/placements${query ? `?${query}` : ''}`,
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
  return joinRequestPlacementListSchema.parse(body.data);
}

export async function approveJoinRequest(
  sessionCookie: string,
  id: string,
  body: ApproveJoinRequestBody,
  ctx?: RequestContext,
): Promise<CompanyJoinRequestView> {
  const result = await apiMutate<unknown>({
    method: 'POST',
    path: `/api/v1/organizations/mine/join-requests/${encodeURIComponent(id)}/approve`,
    body,
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
  return companyJoinRequestViewSchema.parse(result.data);
}

export async function rejectJoinRequest(
  sessionCookie: string,
  id: string,
  body: RejectJoinRequestBody,
  ctx?: RequestContext,
): Promise<CompanyJoinRequestView> {
  const result = await apiMutate<unknown>({
    method: 'POST',
    path: `/api/v1/organizations/mine/join-requests/${encodeURIComponent(id)}/reject`,
    body,
    sessionCookie,
    ...(ctx ? { ctx } : {}),
  });
  return companyJoinRequestViewSchema.parse(result.data);
}

/**
 * The members list with its `pendingJoinRequestCount` (§3), in one request: the
 * members screen shows its *Join requests* tab from it. `0` from a server that
 * does not send the count.
 */
export async function listMembersWithJoinRequestCount(
  sessionCookie: string,
  ctx?: RequestContext,
): Promise<{ members: OrganizationMember[]; pendingJoinRequestCount: number }> {
  const body = organizationMemberListResponseSchema.parse(
    await apiGetAuthedEnvelope<{ data: unknown }>({ path: '/api/v1/organizations/mine/members', sessionCookie, ...(ctx ? { ctx } : {}) }),
  );
  return { members: body.data, pendingJoinRequestCount: body.pendingJoinRequestCount ?? 0 };
}
