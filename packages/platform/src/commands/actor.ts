import { getTenantContext, MissingTenantContextError, type TenantContext } from '../tenancy/index.js';
import type { CommandActor } from './command.js';

/**
 * Derive a {@link CommandActor} from the ambient TenantContext (feature 050).
 *
 * The actor is ALWAYS server-derived — a Command never accepts an actor from a
 * request body (Constitution Principle XI/XIII). Mapping:
 *  - impersonation present → real admin id + impersonated customer id;
 *  - admin actor           → admin id;
 *  - system actor          → null admin id (worker/escape-hatch);
 *  - customer (no impersonation) → null admin id, and the customer's own id on
 *    `actorCustomerAccountId` (a customer acting on their own; feature 170, R-21).
 *
 * Fail-closed: with no ambient context this throws {@link MissingTenantContextError},
 * so a Command can never run unscoped.
 */
export function resolveCommandActor(): CommandActor {
  const ctx = getTenantContext();
  if (!ctx) {
    throw new MissingTenantContextError('CommandBus.run requires an ambient TenantContext');
  }
  return actorFromContext(ctx);
}

/** Pure mapping, split out so it is trivially unit-testable without ALS. */
export function actorFromContext(ctx: TenantContext): CommandActor {
  if (ctx.impersonation) {
    return {
      actorAdminUserId: ctx.impersonation.realAdminUserId,
      impersonatedCustomerAccountId: ctx.impersonation.impersonatedCustomerAccountId,
      actorCustomerAccountId: null,
      kind: ctx.actor.kind,
    };
  }
  if (ctx.actor.kind === 'admin') {
    return {
      actorAdminUserId: ctx.actor.id ?? null,
      impersonatedCustomerAccountId: null,
      actorCustomerAccountId: null,
      kind: 'admin',
    };
  }
  if (ctx.actor.kind === 'customer') {
    // A customer acting for themselves — no acting admin id, and the account
    // is the actor.
    return {
      actorAdminUserId: null,
      impersonatedCustomerAccountId: null,
      actorCustomerAccountId: ctx.actor.id ?? ctx.customerAccountId ?? null,
      kind: 'customer',
    };
  }
  // system or api key — no acting admin id and no acting customer.
  return {
    actorAdminUserId: null,
    impersonatedCustomerAccountId: null,
    actorCustomerAccountId: null,
    kind: ctx.actor.kind,
  };
}

/** What an audit writer knows of the request its entry is written in. */
export interface NetworkDetailsRequest {
  /** The request's session (`currentRequestSession()`); `undefined` outside a request. */
  readonly session: TenantContext | undefined;
  /** The request identifies nobody (`currentRequestIdentifiesNobody()`). */
  readonly identifiesNobody: boolean;
}

/** No object type keeps its network details: the answer of a writer that has no declarations. */
export const NO_KEPT_NETWORK_DETAILS: ReadonlySet<string> = new Set();

/**
 * Whether an audit entry written for `actor` about `objectType` records the
 * request's IP address and user agent (issues #2502 and #2574,
 * `specs/conventions/audit-state.md` §7). The one decision, for the Command
 * Bus and `recordAuditFromContext` alike.
 *
 * They are recorded for a platform-global principal — an administrator, also
 * while impersonating a customer, or an API key — and not for an entry a
 * customer caused, whose network details are found in the request log through
 * its request id instead. With a system actor (a Command run under
 * `withSystemScope` or `withOrgScope`, a request's own system context, or a
 * write with no ambient context) the request decides:
 *  - a request that identifies nobody, or no request at all, records them
 *    only when `objectType` is in `keep` — the object types the composed
 *    manifests declare in `keepNetworkDetailsObjectTypes`;
 *  - a customer's session, not impersonated, does not record them;
 *  - any other session — an administrator's, an impersonation, an unbound API
 *    key's — keeps what the request gives.
 */
export function recordsNetworkDetails(
  actor: Pick<CommandActor, 'kind' | 'actorAdminUserId'>,
  objectType: string,
  keep: ReadonlySet<string>,
  request: NetworkDetailsRequest,
): boolean {
  if (actor.actorAdminUserId !== null) return true;
  if (actor.kind === 'customer') return false;
  if (actor.kind === 'system') {
    const session = request.session;
    if (session === undefined || request.identifiesNobody) return keep.has(objectType);
    return !(session.actor.kind === 'customer' && session.impersonation === undefined);
  }
  return true;
}
