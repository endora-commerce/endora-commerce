import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  adminJoinRequestListQuerySchema,
  approveJoinRequestBodySchema,
  isUuidShape,
  joinRequestPlacementsQuerySchema,
  rejectJoinRequestBodySchema,
  type AdminJoinRequestListResponse,
  type AdminJoinRequestView,
  type JoinRequestPlacementList,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { orgConstraintFor } from '@endora-commerce/platform/tenancy';
import { makeApproveJoinRequestCommand, type ApproveJoinRequestDeps } from './commands/join-request-approve.command.js';
import { joinRequestNotFound, type JoinRequestOutcome } from './commands/join-request-support.js';
import { makeRejectJoinRequestCommand } from './commands/join-request-transitions.command.js';
import { OrganizationJoinRequest } from './entities/organization-join-request.entity.js';
import { adminActorOf } from './organization-reach.js';
import type { JoinRequestPlacementService } from './services/join-request-placement.js';
import type { JoinRequestViews } from './services/join-request-views.js';

/**
 * The operator's join-request queue (`specs/191-membership-join-requests/`
 * `contracts/admin-api.md` §1 – §2; FR-070 – FR-074, FR-100 – FR-102).
 *
 * Every route is gated by a `requireAdmin` preHandler — reading by
 * `organizations:read-join-requests`, deciding and the placements by
 * `organizations:decide-join-requests` — and reached through the admin tenant
 * scope: the request is `@OrgScoped` on its target, so the ambient filter
 * answers a request whose target is out of the operator's reach as missing
 * (`404`, indistinguishable from an unknown id; Principle XI). An operator
 * decides whatever the routing (FR-073). A branch placement is named only when
 * the operator sees that branch (`canSeeOrganization`, every one under a
 * platform-wide scope).
 */
export interface AdminJoinRequestRoutesDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => { run<T>(command: Command<T>): Promise<T> };
  readonly approve: ApproveJoinRequestDeps;
  readonly placements: JoinRequestPlacementService;
  readonly views: JoinRequestViews;
  readonly canSeeOrganization: (adminUserId: string, organizationId: string) => Promise<boolean>;
  readonly requireAdmin: RequireAdminFactory;
}

export const READ_JOIN_REQUESTS = 'organizations:read-join-requests';
export const DECIDE_JOIN_REQUESTS = 'organizations:decide-join-requests';

const BASE = '/api/v1/admin/organization-join-requests';
const DECIDED_STATES = ['approved', 'rejected', 'withdrawn', 'expired'] as const;
const idParamSchema = z.object({ id: z.string() });

export async function registerAdminJoinRequestRoutes(app: FastifyInstance, deps: AdminJoinRequestRoutesDeps): Promise<void> {
  const read = { preHandler: deps.requireAdmin(READ_JOIN_REQUESTS) };
  const decide = { preHandler: deps.requireAdmin(DECIDE_JOIN_REQUESTS) };

  /** Whether the operator of `request` reaches one Organization (a placement). */
  const reachesOf = (request: FastifyRequest) => {
    const adminUserId = adminActorOf(request)?.adminUserId ?? null;
    return async (organizationId: string): Promise<boolean> =>
      orgConstraintFor().kind === 'all' || (adminUserId !== null && (await deps.canSeeOrganization(adminUserId, organizationId)));
  };

  const views = async (request: FastifyRequest, rows: readonly OrganizationJoinRequest[]): Promise<AdminJoinRequestView[]> =>
    deps.views.admin(rows, { language: await request.responseLanguage(), reaches: reachesOf(request) });

  /** One request in the operator's reach, or `404`. */
  const reached = async (request: FastifyRequest): Promise<OrganizationJoinRequest> => {
    const { id } = idParamSchema.parse(request.params);
    if (!isUuidShape(id)) throw joinRequestNotFound();
    const row = await deps.emFactory().findOne(OrganizationJoinRequest, { id });
    if (!row) throw joinRequestNotFound();
    return row;
  };

  const run = (command: Command<JoinRequestOutcome>): Promise<JoinRequestOutcome> => deps.commandBus().run(command);

  app.get(BASE, { ...read, config: { request: { query: adminJoinRequestListQuerySchema } } }, async (request): Promise<AdminJoinRequestListResponse> => {
    const query = adminJoinRequestListQuerySchema.parse(request.query ?? {});
    const state =
      query.state === 'all' ? {} : query.state === 'decided' ? { state: { $in: [...DECIDED_STATES] } } : { state: query.state };
    const [rows, total] = await deps.emFactory().findAndCount(
      OrganizationJoinRequest,
      {
        ...state,
        ...(query.routing ? { routing: query.routing } : {}),
        ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      },
      {
        orderBy: { createdAt: query.sort === '-createdAt' ? 'desc' : 'asc', id: 'asc' },
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
      },
    );
    return { data: await views(request, rows), meta: { page: query.page, pageSize: query.pageSize, total } };
  });

  app.get(`${BASE}/:id`, read, async (request): Promise<{ data: AdminJoinRequestView }> => {
    const [view] = await views(request, [await reached(request)]);
    return { data: view! };
  });

  app.get(`${BASE}/:id/placements`, { ...decide, config: { request: { query: joinRequestPlacementsQuerySchema } } }, async (request, reply): Promise<{ data: JoinRequestPlacementList }> => {
    reply.header('cache-control', 'no-store');
    const row = await reached(request);
    const query = joinRequestPlacementsQuerySchema.parse(request.query ?? {});
    const adminUserId = adminActorOf(request)?.adminUserId;
    if (!adminUserId) throw joinRequestNotFound();
    return {
      data: await deps.placements.list(deps.emFactory(), row, { kind: 'operator', adminUserId }, { q: query.q, limit: query.limit }),
    };
  });

  app.post(
    `${BASE}/:id/approve`,
    { ...decide, schema: { body: approveJoinRequestBodySchema } },
    async (request): Promise<{ data: AdminJoinRequestView }> => {
      const row = await reached(request);
      const body = approveJoinRequestBodySchema.parse(request.body);
      await run(
        makeApproveJoinRequestCommand(deps.approve, {
          requestId: row.id,
          placementOrganizationId: body.placementOrganizationId,
          organizationRoleId: body.organizationRoleId,
          expectedVersion: body.expectedVersion,
        }),
      );
      const [view] = await views(request, [await reached(request)]);
      return { data: view! };
    },
  );

  app.post(
    `${BASE}/:id/reject`,
    { ...decide, schema: { body: rejectJoinRequestBodySchema } },
    async (request): Promise<{ data: AdminJoinRequestView }> => {
      const row = await reached(request);
      const body = rejectJoinRequestBodySchema.parse(request.body);
      await run(makeRejectJoinRequestCommand({ requestId: row.id, reason: body.reason ?? null, expectedVersion: body.expectedVersion }));
      const [view] = await views(request, [await reached(request)]);
      return { data: view! };
    },
  );
}
