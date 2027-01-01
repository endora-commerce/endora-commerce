import type { EntityManager } from '@mikro-orm/postgresql';
import type { AuditPort } from '../kernel/ports/audit.js';
import { actorFromContext, NO_KEPT_NETWORK_DETAILS, recordsNetworkDetails } from './actor.js';
import { currentRequestIdentifiesNobody, currentRequestMeta, currentRequestSession } from '../kernel/scope.js';
import { getTenantContext } from '../tenancy/index.js';

/** The mutation-shape half of an audit entry (actor is server-derived here). */
export interface AuditFromContextInput {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly stateBefore?: Record<string, unknown> | null;
  readonly stateAfter?: Record<string, unknown> | null;
  /**
   * The address the request came from, when the caller records one. Dropped
   * when the entry is customer-caused (issue #2502) or written in a request
   * that identifies nobody (issue #2574, `audit-state.md` §7).
   */
  readonly ipAddress?: string | undefined;
  /** The request id. Defaults to the id of the request in flight, if any. */
  readonly requestId?: string | null | undefined;
}

/**
 * Record a co-transactional audit entry on `em`, deriving the actor from the
 * ambient {@link getTenantContext} (feature 050) — never from a request body.
 *
 * This is the lightweight companion to {@link CommandBus.run}: where a write
 * already runs inside its own `em.persist(...).flush()` (and therefore cannot be
 * wrapped in the bus's own transaction without restructuring), a service calls
 * this immediately before its flush so the audit row commits with the write. The
 * actor is best-effort: with no ambient context (e.g. a system/worker path that
 * did not open one) the entry records null actor ids rather than throwing, so a
 * background write still audits. Callers that MUST have an actor use the bus.
 *
 * The network columns follow the Command Bus's rule (issues #2502, #2574): the
 * entry carries the request id of the request in flight, and an entry a
 * customer caused — a customer acting for themselves, or a system actor inside
 * a customer's request — or one written in a request that identifies nobody
 * leaves the IP address and user agent null.
 */
export function recordAuditFromContext(
  auditLog: AuditPort,
  em: EntityManager,
  input: AuditFromContextInput,
): void {
  const ctx = getTenantContext();
  const actor = ctx ? actorFromContext(ctx) : null;
  const requestId = input.requestId !== undefined ? input.requestId : currentRequestMeta()?.requestId;
  // With no ambient context the writer is a system actor (issue #2502).
  // Issue #2574 — this writer has no keep-list: it is handed no composed
  // manifests, so in a request that identifies nobody, or outside a request,
  // every entry leaves both columns empty, and a "no" here drops an address the
  // caller passes. A hand-written anonymous `admin_user` entry would therefore
  // lose its IP address and user agent; write such an entry through the
  // Command Bus, which reads the composed `keepNetworkDetailsObjectTypes`.
  const network = recordsNetworkDetails(
    actor ?? { kind: 'system', actorAdminUserId: null },
    input.objectType,
    NO_KEPT_NETWORK_DETAILS,
    { session: currentRequestSession(), identifiesNobody: currentRequestIdentifiesNobody() },
  );
  auditLog.recordWithin(em, {
    action: input.action,
    objectType: input.objectType,
    objectId: input.objectId,
    actorAdminUserId: actor?.actorAdminUserId ?? null,
    impersonatedCustomerAccountId: actor?.impersonatedCustomerAccountId ?? null,
    actorCustomerAccountId: actor?.actorCustomerAccountId ?? null,
    stateBefore: input.stateBefore ?? null,
    stateAfter: input.stateAfter ?? null,
    ...(network
      ? input.ipAddress !== undefined
        ? { ipAddress: input.ipAddress }
        : {}
      : { ipAddress: null, userAgent: null }),
    ...(requestId !== undefined ? { requestId } : {}),
  });
}
