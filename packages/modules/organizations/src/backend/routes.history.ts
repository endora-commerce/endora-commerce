import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance } from 'fastify';
import {
  RecordHistoryQuerySchema,
  type AdminUserReadPort,
  type PermissionReadPort,
  type RecordHistoryPage,
} from '@endora-commerce/contracts';
import type { AuditPort, RequireAdminAnyFactory } from '@endora-commerce/platform/kernel';
import { adminActorOf, organizationInReach } from './organization-reach.js';
import { createCustomFieldsReadCheck, readOrganizationHistory } from './services/organization-history.js';
import type { SalesRepAssignmentPort } from './services/sales-rep-assignment-service.js';

export interface OrganizationHistoryRoutesDeps {
  readonly emFactory: () => EntityManager;
  readonly requireAdminAny: RequireAdminAnyFactory;
  readonly salesRepScope: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  readonly auditLog: Pick<AuditPort, 'query'>;
  /** `admin_users`' read port — lazy, resolved per call. */
  readonly adminUsers: Pick<AdminUserReadPort, 'findByIds'>;
  /** `admin_roles`' read port — lazy, resolved per call. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
}

/**
 * The change history of an Organization (issue #1031). Under the codes and the
 * reach of the Organization's page, deliberately not `audit_log:read`: whoever
 * may open the page may read what happened to the record. Like the page, it
 * answers an archived (merged) Organization, whose rows stayed with it.
 */
export async function registerOrganizationHistoryRoutes(
  app: FastifyInstance,
  deps: OrganizationHistoryRoutesDeps,
): Promise<void> {
  const inReach = organizationInReach({
    emFactory: deps.emFactory,
    salesRepScope: deps.salesRepScope,
    param: 'id',
    allowMerged: true,
  });
  const mayReadCustomFields = createCustomFieldsReadCheck(deps.permissions);

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/history',
    { preHandler: [deps.requireAdminAny(['customers:read', 'customers:manage']), inReach], config: { request: { query: RecordHistoryQuerySchema } } },
    async (request): Promise<RecordHistoryPage> => {
      const query = RecordHistoryQuerySchema.parse(request.query ?? {});
      const actor = adminActorOf(request);
      return readOrganizationHistory(
        deps.emFactory(),
        {
          auditLog: deps.auditLog,
          adminUsers: deps.adminUsers,
          mayReadCustomFields: async () => actor !== null && (await mayReadCustomFields(actor.adminUserId)),
        },
        request.params.id,
        query,
      );
    },
  );
}
