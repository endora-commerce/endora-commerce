import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  adminCartsListQuerySchema,
  adminRejectCartSchema,
  setCartApprovalLimitRequestSchema,
  ERROR_CODES,
  isUuidShape,
  type CartApprovalLimitView,
  type OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import { orgInScope } from '@endora-commerce/platform/tenancy';
import type { CartAdminService } from './services/cart-admin-service.js';
import type { CartApprovalLimitService } from './services/cart-approval-limit-service.js';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Admin Carts routes (feature 027 US6).
 *
 *   - GET    /api/v1/admin/carts                  carts:read
 *   - GET    /api/v1/admin/carts/:id              carts:read
 *   - GET    /api/v1/admin/carts/:id/audit        carts:read
 *   - POST   /api/v1/admin/carts/:id/reject       carts:reject
 *   - GET    /api/v1/admin/organizations/:id/cart-approval-limit   carts:approval_limit:write
 *   - PUT    /api/v1/admin/organizations/:id/cart-approval-limit   carts:approval_limit:write
 *
 * The operator's proxy for the per-Organization cart-approval policy
 * (`GET`/`PATCH /api/v1/admin/organizations/:id/cart-approval-policy`) is
 * removed with the policy (`specs/170-organization-roles/`, OR-3): approval is
 * a role's `carts.order_without_approval`, which the Organization's
 * administrator grants.
 */

export interface CartsAdminRoutesDeps {
  cartAdminService: CartAdminService;
  cartApprovalLimits: Pick<CartApprovalLimitService, 'view' | 'set'>;
  organizations: Pick<OrganizationDetailsPort, 'findById'>;
  requireAdmin: RequireAdminFactory;
  /**
   * Resolves the admin user id from the authenticated session. Used as
   * the `actor` on the audit-log row for the reject action.
   */
  resolveAdminUserId: (req: FastifyRequest) => string | null;
}

export async function registerCartsAdminRoutes(
  app: FastifyInstance,
  deps: CartsAdminRoutesDeps,
): Promise<void> {
  const { cartAdminService, cartApprovalLimits, organizations, requireAdmin, resolveAdminUserId } = deps;

  /** An Organization the operator reaches; any other is a 404, as it is on its own screen. */
  const assertOrganizationReached = async (organizationId: string): Promise<void> => {
    if (
      !isUuidShape(organizationId) ||
      !(await orgInScope(organizationId)) ||
      !(await organizations.findById(organizationId))
    ) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
    }
  };

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/cart-approval-limit',
    { preHandler: requireAdmin('carts:approval_limit:write') },
    async (request): Promise<{ data: CartApprovalLimitView }> => {
      await assertOrganizationReached(request.params.id);
      return { data: await cartApprovalLimits.view(request.params.id) };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/cart-approval-limit',
    {
      preHandler: requireAdmin('carts:approval_limit:write'),
      schema: { body: setCartApprovalLimitRequestSchema },
    },
    async (request): Promise<{ data: CartApprovalLimitView }> => {
      const adminUserId = resolveAdminUserId(request);
      if (!adminUserId) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
      }
      await assertOrganizationReached(request.params.id);
      const { limit } = setCartApprovalLimitRequestSchema.parse(request.body);
      return {
        data: await cartApprovalLimits.set({ organizationId: request.params.id, limit, by: { adminUserId } }),
      };
    },
  );

  app.get(
    '/api/v1/admin/carts',
    { preHandler: requireAdmin('carts:read') },
    async (request) => {
      const raw = (request.query ?? {}) as Record<string, unknown>;
      // Fastify query parser delivers repeated keys as arrays; explicit
      // status / approvalStatus are accepted as comma-separated strings
      // too for ergonomic curl use.
      const normalised: Record<string, unknown> = { ...raw };
      for (const arrKey of ['status', 'approvalStatus']) {
        const v = normalised[arrKey];
        if (typeof v === 'string') {
          normalised[arrKey] = v.split(',').filter((s) => s.length > 0);
        }
      }
      const parsed = adminCartsListQuerySchema.parse(normalised);
      return cartAdminService.list(parsed);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/carts/:id',
    { preHandler: requireAdmin('carts:read') },
    async (request) => {
      return cartAdminService.getById(request.params.id);
    },
  );

  app.get<{ Params: { id: string }; Querystring: { page?: string; pageSize?: string } }>(
    '/api/v1/admin/carts/:id/audit',
    { preHandler: requireAdmin('carts:read') },
    async (request) => {
      const page = request.query.page ? Math.max(1, Number.parseInt(request.query.page, 10)) : 1;
      const pageSize = request.query.pageSize
        ? Math.max(1, Math.min(200, Number.parseInt(request.query.pageSize, 10)))
        : 50;
      return cartAdminService.getAudit(request.params.id, page, pageSize);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/carts/:id/reject',
    {
      preHandler: requireAdmin('carts:reject'),
      schema: { body: adminRejectCartSchema },
    },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      if (!adminUserId) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
      }
      const body = adminRejectCartSchema.parse(request.body);
      return cartAdminService.reject(request.params.id, adminUserId, body.reason);
    },
  );
}
