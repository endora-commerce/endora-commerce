import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ERROR_CODES,
  ORGANIZATION_JOIN_REQUEST_OPEN_STATES,
  approveJoinRequestBodySchema,
  companyJoinRequestListQuerySchema,
  isUuidShape,
  joinRequestPlacementsQuerySchema,
  rejectJoinRequestBodySchema,
  withdrawJoinRequestBodySchema,
  type CompanyJoinRequestListResponse,
  type CompanyJoinRequestView,
  type JoinRequestPlacementList,
  type OrganizationPermissionPort,
  type RegistrantJoinRequestResponse,
  type RegistrantJoinRequestView,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { orgInScope, withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeApproveJoinRequestCommand, type ApproveJoinRequestDeps } from './commands/join-request-approve.command.js';
import { joinRequestNotFound, type JoinRequestOutcome } from './commands/join-request-support.js';
import { makeRejectJoinRequestCommand, makeWithdrawJoinRequestCommand } from './commands/join-request-transitions.command.js';
import { OrganizationJoinRequest } from './entities/organization-join-request.entity.js';
import type { JoinRequestPlacementService } from './services/join-request-placement.js';
import { toRegistrantJoinRequestView, type JoinRequestViews } from './services/join-request-views.js';
import { subjectOf } from './routes.roles.js';

/**
 * The storefront join-request routes (`specs/191-membership-join-requests/`
 * `contracts/storefront-api.md` §2 – §3; FR-051, FR-052, FR-060 – FR-063,
 * FR-100 – FR-106).
 *
 * - **The registrant** (`requireCustomer`): their own latest request and its
 *   withdrawal. The request is the target's record, so the read is one named
 *   hatch constrained to the session's account (research R-13).
 * - **Company administrators** (`requireCustomer` + the reserved
 *   *Administrator* capability, `403 FORBIDDEN` as `routes.members.ts`): the
 *   requests addressed to the caller's own Organization and routed to its
 *   administrators. Every route constrains that explicitly — roll-up widens
 *   where a person may be placed, never which requests are decided. The
 *   Commands hold the same rule under their lock.
 */
export interface JoinRequestRoutesDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => { run<T>(command: Command<T>): Promise<T> };
  readonly approve: ApproveJoinRequestDeps;
  readonly placements: JoinRequestPlacementService;
  readonly views: JoinRequestViews;
  readonly organizationPermissions: () => OrganizationPermissionPort;
  readonly requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  readonly resolveCustomerContext: (req: FastifyRequest) => { customerAccountId: string; organizationId: string };
}

/** The registrant sees a decided request for 30 days (`storefront-api.md` §2). */
const REGISTRANT_DECIDED_DAYS = 30;
/** The company's `decided` list covers 90 days (§3). */
const COMPANY_DECIDED_DAYS = 90;
const DAY_MS = 86_400_000;
const DECIDED_STATES = ['approved', 'rejected', 'withdrawn', 'expired'] as const;

export const REGISTRANT_JOIN_REQUEST_READ_SCOPE_REASON = 'organizations: a registrant reads their own join request';

const idParamSchema = z.object({ id: z.string() });

function noStore(reply: FastifyReply): void {
  reply.header('cache-control', 'no-store');
}

export async function registerJoinRequestRoutes(app: FastifyInstance, deps: JoinRequestRoutesDeps): Promise<void> {
  const { requireCustomer, resolveCustomerContext } = deps;

  const requireOrganizationAdministrator = async (request: FastifyRequest): Promise<void> => {
    if (!(await deps.organizationPermissions().isAdministrator(subjectOf(request, resolveCustomerContext)))) {
      throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'Organization administrator required.');
    }
  };
  const administrator = [requireCustomer, requireOrganizationAdministrator];

  const run = async (command: Command<JoinRequestOutcome>): Promise<JoinRequestOutcome> => deps.commandBus().run(command);

  /** One of the caller's company's requests routed to its administrators, or `404`. */
  const companyRequest = async (request: FastifyRequest): Promise<OrganizationJoinRequest> => {
    const { id } = idParamSchema.parse(request.params);
    if (!isUuidShape(id)) throw joinRequestNotFound();
    const row = await deps.emFactory().findOne(OrganizationJoinRequest, {
      id,
      organizationId: resolveCustomerContext(request).organizationId,
      routing: 'organization_administrators',
    });
    if (!row) throw joinRequestNotFound();
    return row;
  };

  const companyView = async (request: FastifyRequest, row: OrganizationJoinRequest): Promise<CompanyJoinRequestView> => {
    const [view] = await deps.views.company([row], { language: await request.responseLanguage(), reaches: (id) => orgInScope(id) });
    return view!;
  };

  // --- the registrant (§2) ---------------------------------------------------------

  app.get('/api/v1/me/join-request', { preHandler: requireCustomer }, async (request, reply): Promise<RegistrantJoinRequestResponse> => {
    noStore(reply);
    const { customerAccountId } = resolveCustomerContext(request);
    const since = new Date(Date.now() - REGISTRANT_DECIDED_DAYS * DAY_MS);
    const row = await withSystemScope(REGISTRANT_JOIN_REQUEST_READ_SCOPE_REASON, () =>
      deps.emFactory().findOne(
        OrganizationJoinRequest,
        {
          customerAccountId,
          $or: [{ state: { $in: [...ORGANIZATION_JOIN_REQUEST_OPEN_STATES] } }, { decidedAt: { $gte: since } }],
        },
        { orderBy: { createdAt: 'desc', id: 'desc' } },
      ),
    );
    return { data: row ? toRegistrantJoinRequestView(row) : null };
  });

  app.post(
    '/api/v1/me/join-request/:id/withdraw',
    { preHandler: requireCustomer, schema: { body: withdrawJoinRequestBodySchema } },
    async (request): Promise<{ data: RegistrantJoinRequestView }> => {
      const { id } = idParamSchema.parse(request.params);
      const body = withdrawJoinRequestBodySchema.parse(request.body);
      const { customerAccountId } = resolveCustomerContext(request);
      await run(makeWithdrawJoinRequestCommand({ requestId: id, expectedVersion: body.expectedVersion, registrantAccountId: customerAccountId }));
      const row = await withSystemScope(REGISTRANT_JOIN_REQUEST_READ_SCOPE_REASON, () =>
        deps.emFactory().findOne(OrganizationJoinRequest, { id, customerAccountId }),
      );
      if (!row) throw joinRequestNotFound();
      return { data: toRegistrantJoinRequestView(row) };
    },
  );

  // --- company administrators (§3) -------------------------------------------------

  app.get(
    '/api/v1/organizations/mine/join-requests',
    { preHandler: administrator, config: { request: { query: companyJoinRequestListQuerySchema } } },
    async (request, reply): Promise<CompanyJoinRequestListResponse> => {
      noStore(reply);
      const query = companyJoinRequestListQuerySchema.parse(request.query ?? {});
      const organizationId = resolveCustomerContext(request).organizationId;
      const where =
        query.state === 'pending'
          ? { organizationId, routing: 'organization_administrators' as const, state: 'pending' as const }
          : {
              organizationId,
              routing: 'organization_administrators' as const,
              state: { $in: [...DECIDED_STATES] },
              decidedAt: { $gte: new Date(Date.now() - COMPANY_DECIDED_DAYS * DAY_MS) },
            };
      const page = { limit: query.pageSize, offset: (query.page - 1) * query.pageSize };
      const [rows, total] =
        query.state === 'pending'
          ? await deps.emFactory().findAndCount(OrganizationJoinRequest, where, { ...page, orderBy: { createdAt: 'asc', id: 'asc' } })
          : await deps.emFactory().findAndCount(OrganizationJoinRequest, where, { ...page, orderBy: { decidedAt: 'desc', id: 'asc' } });
      const data = await deps.views.company(rows, { language: await request.responseLanguage(), reaches: (id) => orgInScope(id) });
      return { data, meta: { page: query.page, pageSize: query.pageSize, total } };
    },
  );

  app.get(
    '/api/v1/organizations/mine/join-requests/:id/placements',
    { preHandler: administrator, config: { request: { query: joinRequestPlacementsQuerySchema } } },
    async (request, reply): Promise<{ data: JoinRequestPlacementList }> => {
      noStore(reply);
      const row = await companyRequest(request);
      const query = joinRequestPlacementsQuerySchema.parse(request.query ?? {});
      return {
        data: await deps.placements.list(deps.emFactory(), row, { kind: 'organization_administrator' }, { q: query.q, limit: query.limit }),
      };
    },
  );

  app.post(
    '/api/v1/organizations/mine/join-requests/:id/approve',
    { preHandler: administrator, schema: { body: approveJoinRequestBodySchema } },
    async (request): Promise<{ data: CompanyJoinRequestView }> => {
      const { id } = idParamSchema.parse(request.params);
      const body = approveJoinRequestBodySchema.parse(request.body);
      await run(
        makeApproveJoinRequestCommand(deps.approve, {
          requestId: id,
          placementOrganizationId: body.placementOrganizationId,
          organizationRoleId: body.organizationRoleId,
          expectedVersion: body.expectedVersion,
          decidingOrganizationId: resolveCustomerContext(request).organizationId,
        }),
      );
      return { data: await companyView(request, await companyRequest(request)) };
    },
  );

  app.post(
    '/api/v1/organizations/mine/join-requests/:id/reject',
    { preHandler: administrator, schema: { body: rejectJoinRequestBodySchema } },
    async (request): Promise<{ data: CompanyJoinRequestView }> => {
      const { id } = idParamSchema.parse(request.params);
      const body = rejectJoinRequestBodySchema.parse(request.body);
      await run(
        makeRejectJoinRequestCommand({
          requestId: id,
          reason: body.reason ?? null,
          expectedVersion: body.expectedVersion,
          decidingOrganizationId: resolveCustomerContext(request).organizationId,
        }),
      );
      return { data: await companyView(request, await companyRequest(request)) };
    },
  );
}

/** `pendingJoinRequestCount` on the members list (§3): the company's pending requests routed to its administrators. */
export function pendingJoinRequestCount(em: EntityManager, organizationId: string): Promise<number> {
  return em.count(OrganizationJoinRequest, { organizationId, routing: 'organization_administrators', state: 'pending' });
}
