import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  JOIN_REQUEST_PLACEMENTS_LIMIT_DEFAULT,
  JOIN_REQUEST_PLACEMENTS_LIMIT_MAX,
  isUuidShape,
  type JoinRequestPlacementList,
  type OrganizationRoleKind,
  type OrganizationRoleRef,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { orgConstraintFor, orgInScope } from '@endora-commerce/platform/tenancy';
import { OrganizationRole } from '../entities/organization-role.entity.js';
import { Organization } from '../entities/organization.entity.js';
import { isReadableTreePath } from './organization-tree-service.js';

/**
 * Where an approval may place the registrant (`specs/191-membership-join-requests/`
 * research R-27, R-28, R-30, FR-100 – FR-102): the target and its descendants
 * (the Organizations whose materialized `path` begins with the target's),
 * narrowed by the decider —
 *
 * | Decider | Eligible |
 * | --- | --- |
 * | company administrator (a customer actor) | the target; each descendant iff it is in the request's tenant reach (`orgInScope`) — the roll-up allowed set |
 * | operator (an admin actor) | the target; each descendant the operator can see (`canSeeOrganization`), every one under a platform-wide scope |
 * | server-side caller (no actor) | the target and every descendant |
 *
 * `list` answers the eligible, live, `active` ones, in `path` order, the target
 * first; `assertEligible` is what `approve` calls, so what is offered and what
 * is accepted cannot disagree. Anything else — above, beside, another tree,
 * deleted, merged, a malformed id, an unreadable path — is `404`, never
 * distinguishable. The decider is derived from the request's tenant context
 * and actor, never from a body (Principle XI).
 */
export type JoinRequestDecider =
  | { readonly kind: 'organization_administrator' }
  | { readonly kind: 'operator'; readonly adminUserId: string }
  | { readonly kind: 'server' };

export interface JoinRequestPlacementDeps {
  /** An operator's visibility of one Organization (`SalesRepAssignmentPort.canSeeOrganization`). */
  readonly canSeeOrganization: (adminUserId: string, organizationId: string) => Promise<boolean>;
  /** A predefined role's name in the reader's language; a custom role keeps its stored name. */
  readonly roleName: (kind: OrganizationRoleKind, storedName: string | null) => string;
  /** The request's tenant reach of one Organization; the platform's `orgInScope` unless a test says otherwise. */
  readonly inTenantReach?: (organizationId: string) => Promise<boolean>;
  /** Whether the request's scope is platform-wide; the platform's `orgConstraintFor` unless a test says otherwise. */
  readonly platformWide?: () => boolean;
}

const KIND_ORDER: Readonly<Record<OrganizationRoleKind, number>> = { administrator: 0, member: 1, custom: 2 };

function placementNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
}

/** The decider of a bus actor or a request's actor: an operator, a customer, or nobody. */
export function joinRequestDeciderOf(actor: {
  readonly actorAdminUserId: string | null;
  readonly actorCustomerAccountId?: string | null;
}): JoinRequestDecider {
  if (actor.actorAdminUserId) return { kind: 'operator', adminUserId: actor.actorAdminUserId };
  if (actor.actorCustomerAccountId) return { kind: 'organization_administrator' };
  return { kind: 'server' };
}

export class JoinRequestPlacementService {
  constructor(private readonly deps: JoinRequestPlacementDeps) {}

  /** The live target and its live descendants with a readable path, in `path` order; `null` when the target is gone. */
  async #subtree(em: EntityManager, targetId: string): Promise<{ target: Organization; rows: Organization[] } | null> {
    const target = await em.findOne(Organization, { id: targetId, deletedAt: null, mergedIntoOrganizationId: null });
    if (target === null || !isReadableTreePath(target.path, target.id)) return null;
    const rows = await em.find(
      Organization,
      { path: { $like: `${target.path}%` }, deletedAt: null, mergedIntoOrganizationId: null },
      { orderBy: { path: 'asc' } },
    );
    return { target, rows: rows.filter((row) => isReadableTreePath(row.path, row.id)) };
  }

  async #reaches(decider: JoinRequestDecider, target: Organization, row: Organization): Promise<boolean> {
    if (row.id === target.id || decider.kind === 'server') return true;
    if (decider.kind === 'organization_administrator') return (this.deps.inTenantReach ?? orgInScope)(row.id);
    if ((this.deps.platformWide ?? (() => orgConstraintFor().kind === 'all'))()) return true;
    return this.deps.canSeeOrganization(decider.adminUserId, row.id);
  }

  /**
   * The placement an approval names, if this decider may choose it: absent =
   * the target. Not eligible → `404`. The status is the approval's to check,
   * under its `for share` lock (R-28 step 3).
   */
  async assertEligible(
    em: EntityManager,
    request: { readonly organizationId: string },
    decider: JoinRequestDecider,
    placementOrganizationId: string | undefined,
  ): Promise<Organization> {
    const placementId = placementOrganizationId ?? request.organizationId;
    if (!isUuidShape(placementId)) throw placementNotFound();
    const tree = await this.#subtree(em, request.organizationId);
    const placement = tree?.rows.find((row) => row.id === placementId);
    if (!tree || !placement || !(await this.#reaches(decider, tree.target, placement))) throw placementNotFound();
    return placement;
  }

  /** The eligible, live, `active` placements, with their roles (R-30). */
  async list(
    em: EntityManager,
    request: { readonly organizationId: string },
    decider: JoinRequestDecider,
    options: { readonly q?: string | undefined; readonly limit?: number | undefined } = {},
  ): Promise<JoinRequestPlacementList> {
    const tree = await this.#subtree(em, request.organizationId);
    if (!tree) return { items: [], total: 0 };
    const q = options.q?.trim().toLowerCase() ?? '';
    const limit = Math.min(Math.max(options.limit ?? JOIN_REQUEST_PLACEMENTS_LIMIT_DEFAULT, 1), JOIN_REQUEST_PLACEMENTS_LIMIT_MAX);
    const eligible: Organization[] = [];
    for (const row of tree.rows) {
      if (row.status !== 'active') continue;
      if (q && row.id !== tree.target.id && !row.name.toLowerCase().includes(q)) continue;
      if (await this.#reaches(decider, tree.target, row)) eligible.push(row);
    }
    const page = eligible.slice(0, limit);
    const roles = page.length === 0 ? [] : await em.find(OrganizationRole, { organizationId: { $in: page.map((row) => row.id) } });
    const targetDepth = tree.target.path.split('/').filter(Boolean).length;
    return {
      items: page.map((row) => {
        const own = roles
          .filter((role) => role.organizationId === row.id)
          .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.name ?? '').localeCompare(b.name ?? ''));
        const refs: OrganizationRoleRef[] = own.map((role) => ({ id: role.id, kind: role.kind, name: this.deps.roleName(role.kind, role.name ?? null) }));
        return {
          organizationId: row.id,
          name: row.name,
          isTarget: row.id === tree.target.id,
          parentOrganizationId: row.parentId ?? null,
          depth: row.path.split('/').filter(Boolean).length - targetDepth,
          roles: refs,
          defaultOrganizationRoleId: own.find((role) => role.kind === 'member')?.id ?? refs[0]?.id ?? row.id,
        };
      }),
      total: eligible.length,
    };
  }
}
