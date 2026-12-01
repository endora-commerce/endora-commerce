import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  ORGANIZATION_JOIN_REQUEST_DECIDED_EVENT,
  isUuidShape,
  type OrganizationJoinRequestDecidedByKind,
  type OrganizationJoinRequestDecidedEvent,
  type OrganizationJoinRequestHookData,
  type OrganizationJoinRequestNotApprovableIssue,
  type OrganizationJoinRequestOutbox,
  type OrganizationJoinRequestState,
  type OrganizationJoinRequestView,
} from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { joinRequestAuditState } from '../services/organization-audit-state.js';

/**
 * What every `organization.join_request.*` Command shares
 * (`specs/191-membership-join-requests/contracts/join-requests.md` §1,
 * research R-14, R-22, R-29): the lock-and-check, the refusals, the view, the
 * hook data, the outbox and the decided event.
 */

export const JOIN_REQUEST_OBJECT_TYPE = 'organization_join_request' as const;

export function joinRequestNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Join request not found.');
}

export function joinRequestDecided(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED,
    'This request has already been decided or has changed. Reload it and try again.',
  );
}

export function joinRequestOpen(): HttpError {
  return new HttpError(409, ERROR_CODES.ORGANIZATION_JOIN_REQUEST_OPEN, 'This account already has an open request to join a company.');
}

export function joinRequestNotApprovable(issue: OrganizationJoinRequestNotApprovableIssue): HttpError {
  return new HttpError(409, ERROR_CODES.ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE, 'This request cannot be approved.', [
    { path: 'request', issue },
  ]);
}

/**
 * Loads the request `for update` on the Command's transaction and checks it is
 * in one of `states` and, when the caller sent one, at `expectedVersion`. A
 * malformed or unknown id is `404`; a request in another state or at another
 * version is `409 ORGANIZATION_JOIN_REQUEST_DECIDED` (R-14).
 */
export async function lockJoinRequest(
  em: EntityManager,
  requestId: string,
  options: {
    readonly states: readonly OrganizationJoinRequestState[];
    readonly expectedVersion?: number | undefined;
    /** The registrant's own route: another account's request is `404` (R-13). */
    readonly customerAccountId?: string | undefined;
    /**
     * A company administrator's route (`storefront-api.md` §3): the request must
     * be addressed to this Organization and routed to its administrators, else
     * `404` — roll-up widens where a person may be placed, never which requests
     * an administrator decides.
     */
    readonly companyAdministratorsOf?: string | undefined;
  },
): Promise<OrganizationJoinRequest> {
  if (!isUuidShape(requestId)) throw joinRequestNotFound();
  // The registrant's account goes into the `where` clause, not a check after
  // the read: the registrant's withdraw runs under a widened scope, and a
  // lookup by `{ id }` alone would load and lock another account's request
  // before refusing it. Held to the account, the read can only return the
  // caller's own row, and a miss is the same `404` as an unknown id (R-13).
  const where =
    options.customerAccountId === undefined ? { id: requestId } : { id: requestId, customerAccountId: options.customerAccountId };
  const request = await em.findOne(OrganizationJoinRequest, where, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
  if (request === null) throw joinRequestNotFound();
  if (
    options.companyAdministratorsOf !== undefined &&
    (request.organizationId !== options.companyAdministratorsOf || request.routing !== 'organization_administrators')
  ) {
    throw joinRequestNotFound();
  }
  if (!options.states.includes(request.state)) throw joinRequestDecided();
  if (options.expectedVersion !== undefined && options.expectedVersion !== request.version) throw joinRequestDecided();
  return request;
}

/** Who decided, from the bus's actor (R-3): an operator, a customer, or the system. */
export function deciderOf(
  actor: CommandActor,
  customerKind: Extract<OrganizationJoinRequestDecidedByKind, 'organization_administrator' | 'registrant'>,
): { readonly kind: OrganizationJoinRequestDecidedByKind; readonly id: string | null } {
  if (actor.actorAdminUserId) return { kind: 'operator', id: actor.actorAdminUserId };
  const customer = actor.actorCustomerAccountId ?? null;
  if (customer) return { kind: customerKind, id: customer };
  return { kind: 'system', id: null };
}

/** Trimmed; empty → `null` (data-model §1 *Validation*). */
export function cleanText(value: string | null | undefined, max: number): string | null {
  const trimmed = (value ?? '').trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `The text may be at most ${max} characters.`);
  }
  return trimmed;
}

export function toJoinRequestView(row: OrganizationJoinRequest): OrganizationJoinRequestView {
  return {
    id: row.id,
    organizationId: row.organizationId,
    customerAccountId: row.customerAccountId,
    state: row.state,
    origin: row.origin,
    routing: row.routing ?? null,
    operatorReason: row.operatorReason ?? null,
    requestedName: row.requestedName ?? null,
    note: row.note ?? null,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decidedByKind: row.decidedByKind ?? null,
    rejectionReason: row.rejectionReason ?? null,
    placementOrganizationId: row.placementOrganizationId ?? null,
    grantedOrganizationRoleId: row.grantedOrganizationRoleId ?? null,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    expiresAt: row.expiresAt.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The hook data of every join-request action (ids and codes only). */
export function joinRequestHookData(view: OrganizationJoinRequestView, salesChannelId: string | null): OrganizationJoinRequestHookData {
  const approved = view.state === 'approved';
  return {
    requestId: view.id,
    organizationId: view.organizationId,
    customerAccountId: view.customerAccountId,
    state: view.state,
    origin: view.origin,
    routing: view.routing,
    operatorReason: view.operatorReason,
    salesChannelId,
    grantedOrganizationRoleId: approved ? view.grantedOrganizationRoleId : null,
    placementOrganizationId: approved ? view.placementOrganizationId : null,
    placementIsTarget: approved ? view.placementOrganizationId === view.organizationId : null,
  };
}

/** The outbox row: `organizationId` stays the target, which pins the drain to the request's tenant. */
export function joinRequestOutbox(view: OrganizationJoinRequestView): OrganizationJoinRequestOutbox {
  return {
    requestId: view.id,
    organizationId: view.organizationId,
    customerAccountId: view.customerAccountId,
    state: view.state,
    routing: view.routing,
    operatorReason: view.operatorReason,
    placementOrganizationId: view.state === 'approved' ? view.placementOrganizationId : null,
  };
}

export function joinRequestDecidedEvent(
  view: OrganizationJoinRequestView,
): { eventName: string; payload: OrganizationJoinRequestDecidedEvent } | undefined {
  if (view.state !== 'approved' && view.state !== 'rejected' && view.state !== 'withdrawn' && view.state !== 'expired') return undefined;
  return {
    eventName: ORGANIZATION_JOIN_REQUEST_DECIDED_EVENT,
    payload: {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      requestId: view.id,
      organizationId: view.organizationId,
      customerAccountId: view.customerAccountId,
      outcome: view.state,
      decidedByKind: view.decidedByKind ?? 'system',
      placementOrganizationId: view.state === 'approved' ? view.placementOrganizationId : null,
    },
  };
}

/** A transition's audit pair: the snapshot before and after, names and codes only (R-22). */
export function transitionAudit(
  before: Record<string, unknown>,
  after: OrganizationJoinRequest,
  extra: Record<string, unknown> = {},
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  return { before, after: { ...joinRequestAuditState(after), ...extra } };
}

/** The result every join-request Command answers: the view, and the channel the hook data carries. */
export interface JoinRequestOutcome {
  readonly view: OrganizationJoinRequestView;
  readonly salesChannelId: string | null;
}

export function outcomeOf(row: OrganizationJoinRequest): JoinRequestOutcome {
  return { view: toJoinRequestView(row), salesChannelId: row.salesChannelId ?? null };
}
