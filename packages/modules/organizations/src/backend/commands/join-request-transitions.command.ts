import { JOIN_REQUEST_REJECTION_REASON_MAX, ORGANIZATION_JOIN_REQUEST_OPEN_STATES } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { Organization } from '../entities/organization.entity.js';
import { joinRequestAuditState } from '../services/organization-audit-state.js';
import { routeJoinRequest } from '../services/join-request-routing.js';
import {
  JOIN_REQUEST_OBJECT_TYPE,
  cleanText,
  deciderOf,
  joinRequestDecided,
  joinRequestDecidedEvent,
  joinRequestHookData,
  joinRequestNotFound,
  joinRequestOutbox,
  lockJoinRequest,
  outcomeOf,
  transitionAudit,
  type JoinRequestOutcome,
} from './join-request-support.js';

/**
 * The join-request transitions that move no account
 * (`specs/191-membership-join-requests/contracts/join-requests.md` §1,
 * data-model §1 *State transitions*): `submit`, `withdraw`, `reject`,
 * `expire`, and the anonymisation's `erase_texts`. Each locks the row
 * `for update`, checks the state and the caller's version, bumps `version`
 * and records one entry of names and codes (research R-14, R-22). None is
 * reversible. `approve` is `join-request-approve.command.ts`; `create`
 * `join-request-create.command.ts`.
 */

type JoinRequestCommand = Command<JoinRequestOutcome> & { readonly action: string };

const hookable = {
  hookData: (outcome: JoinRequestOutcome) => joinRequestHookData(outcome.view, outcome.salesChannelId),
  outboxData: (outcome: JoinRequestOutcome) => joinRequestOutbox(outcome.view),
};

export interface SubmitJoinRequestDeps {
  /** `organizations.join_requests.decided_by`, read per call. */
  readonly decidedBy: () => Promise<'organization_administrators' | 'operator'>;
  /** How many live, unblocked Administrators the target has (through `customer_accounts`' ports). */
  readonly activeAdministratorCount: (organizationId: string) => Promise<number>;
}

/** Captures the routing of R-12 on `row`, from the target's current facts. */
export async function captureRouting(
  em: Parameters<JoinRequestCommand['run']>[0]['em'],
  deps: SubmitJoinRequestDeps,
  row: OrganizationJoinRequest,
): Promise<void> {
  const target = await em.findOne(Organization, { id: row.organizationId });
  const decidedBy = await deps.decidedBy();
  const live = target !== null && !target.deletedAt && !target.mergedIntoOrganizationId;
  const route = routeJoinRequest({
    decidedBy,
    targetStatus: live ? target.status : 'deleted',
    activeAdministratorCount: live && decidedBy !== 'operator' ? await deps.activeAdministratorCount(row.organizationId) : 0,
  });
  row.routing = route.routing;
  row.operatorReason = route.operatorReason;
  row.submittedAt = new Date();
}

/** `awaiting_email_confirmation` → `pending`, once the registrant confirmed their address (R-11). */
export function makeSubmitJoinRequestCommand(deps: SubmitJoinRequestDeps, input: { readonly requestId: string }): JoinRequestCommand {
  return {
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: input.requestId,
    action: 'organization.join_request.submit',
    ...hookable,
    run: async ({ em }) => {
      const row = await lockJoinRequest(em, input.requestId, { states: ['awaiting_email_confirmation'] });
      const before = joinRequestAuditState(row);
      row.state = 'pending';
      await captureRouting(em, deps, row);
      row.version += 1;
      await em.flush();
      const audit = transitionAudit(before, row);
      return { result: outcomeOf(row), before: audit.before, after: audit.after };
    },
  };
}

/** The named hatch of the registrant's own withdrawal (research R-13). */
export const REGISTRANT_JOIN_REQUEST_SCOPE_REASON = 'organizations: a registrant withdraws their own join request';

/**
 * Either open state → `withdrawn`: the registrant, or the system on a move by
 * another path (R-19). With `registrantAccountId` — the storefront route — the
 * request is the target's record, outside the registrant's tenant reach, so
 * the run widens to one named system scope and holds the read to that account
 * in its `where` clause, so the widened read never loads or locks another
 * account's request: that is `404`, as an unknown id is (R-13). The actor stays
 * the registrant, resolved by the bus before the widening.
 */
export function makeWithdrawJoinRequestCommand(input: {
  readonly requestId: string;
  readonly expectedVersion?: number;
  readonly registrantAccountId?: string;
}): JoinRequestCommand {
  return {
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: input.requestId,
    action: 'organization.join_request.withdraw',
    ...hookable,
    event: (outcome) => joinRequestDecidedEvent(outcome.view),
    run: async ({ em, actor }) => {
      const withdraw = async () => {
        const row = await lockJoinRequest(em, input.requestId, {
          states: ORGANIZATION_JOIN_REQUEST_OPEN_STATES,
          expectedVersion: input.expectedVersion,
          ...(input.registrantAccountId === undefined ? {} : { customerAccountId: input.registrantAccountId }),
        });
        const before = joinRequestAuditState(row);
        const decider = deciderOf(actor, 'registrant');
        row.state = 'withdrawn';
        row.decidedAt = new Date();
        row.decidedByKind = decider.kind;
        row.decidedById = decider.id;
        row.version += 1;
        await em.flush();
        const audit = transitionAudit(before, row);
        return { result: outcomeOf(row), before: audit.before, after: audit.after };
      };
      return input.registrantAccountId === undefined ? withdraw() : withSystemScope(REGISTRANT_JOIN_REQUEST_SCOPE_REASON, withdraw);
    },
  };
}

/** `pending` → `rejected`, with an optional reason of at most 500 characters. */
export function makeRejectJoinRequestCommand(input: {
  readonly requestId: string;
  readonly reason?: string | null;
  readonly expectedVersion?: number;
  /** A company administrator's route: the request must be this Organization's and routed to its administrators, else `404`. */
  readonly decidingOrganizationId?: string;
}): JoinRequestCommand {
  const reason = cleanText(input.reason, JOIN_REQUEST_REJECTION_REASON_MAX);
  return {
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: input.requestId,
    action: 'organization.join_request.reject',
    ...hookable,
    event: (outcome) => joinRequestDecidedEvent(outcome.view),
    run: async ({ em, actor }) => {
      const row = await lockJoinRequest(em, input.requestId, {
        states: ['pending'],
        expectedVersion: input.expectedVersion,
        ...(input.decidingOrganizationId === undefined ? {} : { companyAdministratorsOf: input.decidingOrganizationId }),
      });
      const before = joinRequestAuditState(row);
      const decider = deciderOf(actor, 'organization_administrator');
      row.state = 'rejected';
      row.rejectionReason = reason;
      row.decidedAt = new Date();
      row.decidedByKind = decider.kind;
      row.decidedById = decider.id;
      row.version += 1;
      await em.flush();
      const audit = transitionAudit(before, row);
      return { result: outcomeOf(row), before: audit.before, after: audit.after };
    },
  };
}

/** Either open state past `expires_at` → `expired`, by the sweep (R-18). Not yet due is `409 …_DECIDED`. */
export function makeExpireJoinRequestCommand(input: { readonly requestId: string; readonly now?: Date }): JoinRequestCommand {
  return {
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: input.requestId,
    action: 'organization.join_request.expire',
    ...hookable,
    event: (outcome) => joinRequestDecidedEvent(outcome.view),
    run: async ({ em }) => {
      const row = await lockJoinRequest(em, input.requestId, { states: ORGANIZATION_JOIN_REQUEST_OPEN_STATES });
      const now = input.now ?? new Date();
      if (row.expiresAt.getTime() > now.getTime()) throw joinRequestDecided();
      const before = joinRequestAuditState(row);
      row.state = 'expired';
      row.decidedAt = now;
      row.decidedByKind = 'system';
      row.decidedById = null;
      row.version += 1;
      await em.flush();
      const audit = transitionAudit(before, row);
      return { result: outcomeOf(row), before: audit.before, after: audit.after };
    },
  };
}

/** The action of the join request's text erasure (R-19), a declared erasure (189 D-296.13). */
export const ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION = 'organization.join_request.erase_texts';

/**
 * `organization.join_request.erase_texts` (R-19): the note, the typed company
 * name and the rejection reason of one request, erased with the person who
 * typed them (#843). Not hookable; nothing set → nothing written or recorded.
 * One Command per request, so each entry names its own record.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13, issue
 * #2189): the manifest lists it in `erasureActions`, since no field set
 * carries it, and it carries `erasure`, the grant this module received from
 * `ctx.erasureGrant`. The bus runs it only with that grant, and only then past
 * a deployment's catch-all or prefix `admit` (D-296.11, D-296.12).
 */
export function makeEraseJoinRequestTextsCommand(input: {
  readonly requestId: string;
  /** The module's erasure grant for this action; without it the composed bus refuses the erasure. */
  readonly erasure: ErasureGrant;
}): Command<{ readonly erased: boolean }> & {
  readonly action: string;
} {
  return {
    action: ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION,
    erasure: input.erasure,
    objectType: JOIN_REQUEST_OBJECT_TYPE,
    objectId: input.requestId,
    run: async ({ em }) => {
      const row = await em.findOne(OrganizationJoinRequest, { id: input.requestId }, { refresh: true });
      if (row === null) throw joinRequestNotFound();
      const changedFields = (['note', 'rejectionReason', 'requestedName'] as const).filter((key) => (row[key] ?? null) !== null);
      if (changedFields.length === 0) return { result: { erased: false }, skipAudit: true };
      const before = joinRequestAuditState(row);
      row.note = null;
      row.rejectionReason = null;
      row.requestedName = null;
      await em.flush();
      return { result: { erased: true }, before, after: { ...joinRequestAuditState(row), changedFields: [...changedFields].sort() } };
    },
  };
}
