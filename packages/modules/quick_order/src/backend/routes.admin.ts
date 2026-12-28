import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  quickOrderBuildRequestSchema,
  quickOrderImportRequestSchema,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { orgInScope } from '@endora-commerce/platform/tenancy';
import type { QuickOrderImportPipeline } from './services/import-pipeline.js';
import type { QuickOrderBuildService } from './services/quick-order-build-service.js';
import type { QuickOrderProductVisibility } from './services/admin-product-visibility.js';
import { parseImportRequest } from './services/import-from-request.js';
import { withBuildReportMessages } from './services/build-report-messages.js';
import { getResolvedChannel, type RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Admin quick-order routes (feature 039, FR-008). An operator imports a file
 * and builds a Cart / Quote Request on behalf of a specific customer +
 * organization (`onBehalfOf`), priced under that organization's price list.
 * Guarded by the `orders:write` permission.
 *
 * **Not judged by organization permissions** (`specs/170-organization-roles/`
 * research R-26): an operator is not a member and holds no organization role.
 * The build is marked `actor: 'operator'`, which is what skips the buyer's
 * `carts.create` / `quote_requests.create` judgement; what it produces is still
 * judged when the member acts on it — placing the basket needs approval as for
 * any basket of theirs.
 *
 * **A permission is not a tenant gate.** `onBehalfOf` names the customer
 * account and the organization the built Cart or Quote Request is written to,
 * and it arrives in the request body. No filter can reach it: MikroORM applies
 * a global filter to `SELECT`, `UPDATE` and `DELETE` and **not** to `INSERT`,
 * so a route that takes its tenant identity from its own input writes wherever
 * the input says. An assignment-scoped administrator (`allowed-set`) therefore
 * has to be refused here or nowhere — see {@link assertOnBehalfOfInScope}.
 */
export interface QuickOrderAdminRoutesDeps {
  pipeline: QuickOrderImportPipeline;
  buildService: QuickOrderBuildService;
  requireAdmin: RequireAdminFactory;
  resolveImportMaxRows: () => Promise<number>;
  /**
   * `customer_accounts`' published read model — the tenant boundary of the
   * build route and not a convenience. The account is `@OrgScoped`, so asking
   * this port whether it exists *is* asking whether this caller may act for
   * that customer. The module already declares the edge for its two preference
   * surfaces (manifest `dependencies`).
   */
  customerAccounts: CustomerAccountReadPort;
  /**
   * Spec `product-visibility-rules` FR-104 (D19) — the administrator's visibility category, read
   * through this module's `degrades-without` shell: the build's lines are checked and the import
   * is narrowed for the administrator who makes the request.
   */
  productVisibility: QuickOrderProductVisibility;
  /**
   * The administrator the request acts as — the platform's `adminContextResolver`, which refuses
   * a request with no administrator (401) rather than answering one nobody named. Never inferred,
   * and never the system scope by omission (security review 3a).
   */
  resolveAdminContext: (request: FastifyRequest) => { adminUserId: string };
}

export async function registerQuickOrderAdminRoutes(
  app: FastifyInstance,
  deps: QuickOrderAdminRoutesDeps,
): Promise<void> {
  const { pipeline, buildService, requireAdmin, resolveImportMaxRows, customerAccounts, productVisibility, resolveAdminContext } = deps;

  /** FR-104 — whom this request's lines are checked for: the administrator it acts as, by name. */
  const lineCheckOf = (request: FastifyRequest) =>
    ({ kind: 'admin', adminUserId: resolveAdminContext(request).adminUserId }) as const;

  /**
   * Refuse an `onBehalfOf` the caller's organizations do not reach.
   *
   * Two questions, because the body answers two: the organization the row is
   * stamped with must be one the caller may act in, and the customer account
   * the row hangs off must be one the caller may reach. Passing an in-scope
   * organization id beside a foreign customer account would otherwise satisfy
   * the first on its own.
   *
   * 404 rather than 403, and the code an absent customer gets: an out-of-scope
   * customer must not be distinguishable from one that is not there.
   */
  const assertOnBehalfOfInScope = async (onBehalfOf: {
    customerAccountId: string;
    organizationId: string;
  }): Promise<void> => {
    const refuse = (): never => {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
    };
    if (!(await orgInScope(onBehalfOf.organizationId))) refuse();
    const account = await customerAccounts.findById(onBehalfOf.customerAccountId);
    if (!account) refuse();
  };

  app.post(
    '/api/v1/admin/quick-order/import',
    { preHandler: requireAdmin('orders:write'), schema: { body: quickOrderImportRequestSchema } },
    async (request) => {
      const body = quickOrderImportRequestSchema.parse(request.body);
      const maxRows = await resolveImportMaxRows();
      const parse = await parseImportRequest(body);
      // Issue #227 — `'unrestricted'`, and stated rather than omitted. This
      // route is gated by `orders:write`, and the operator names the
      // organisation on the *build* call one step later, so at import time
      // there is no buyer whose allow-list this run could be scoped by.
      //
      // Spec `product-visibility-rules` FR-104 (D19, US5-16) — the operator is still answered for
      // their own visibility category: a SKU whose product or variant they may not see reads
      // exactly as an unknown SKU. With `product_visibility_rules` absent or off, or for an
      // unrestricted administrator, nothing is narrowed (the shell keeps every id).
      const lineCheck = lineCheckOf(request);
      const result = await pipeline.run(parse, {
        maxRows,
        audience: 'unrestricted',
        visibility: { filterVisible: (ids) => productVisibility.filterVisible(lineCheck, ids) },
      });
      return { data: result };
    },
  );

  app.post(
    '/api/v1/admin/quick-order/build',
    { preHandler: requireAdmin('orders:write'), schema: { body: quickOrderBuildRequestSchema } },
    async (request) => {
      const body = quickOrderBuildRequestSchema.parse(request.body);
      if (!body.onBehalfOf) {
        throw new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          'onBehalfOf is required for an admin quick-order build.',
        );
      }
      await assertOnBehalfOfInScope({
        customerAccountId: body.onBehalfOf.customerAccountId,
        organizationId: body.onBehalfOf.organizationId,
      });
      const result = await buildService.build(
        {
          customerAccountId: body.onBehalfOf.customerAccountId,
          organizationId: body.onBehalfOf.organizationId,
          // The basket of the channel this request resolves to — the system
          // default unless the operator's request names another
          // (`specs/154-sales-channel-access/`).
          salesChannelId: getResolvedChannel(request).id,
        },
        {
          target: body.target,
          items: body.items.map((item) => ({
            productId: item.productId,
            variantId: item.variantId ?? null,
            quantity: item.quantity,
          })),
        },
        {
          // Feature 155 (FR-030, threat F10) — a literal: this route is the
          // operator's, and no field of the body can say otherwise.
          actor: 'operator',
          // Spec `product-visibility-rules` FR-104 (D19, US5-14, US5-15) — every line is checked
          // against this administrator's visibility category before anything is written.
          lineCheck: lineCheckOf(request),
          language: await request.responseLanguage(),
        },
      );
      return { data: await withBuildReportMessages(request, result) };
    },
  );
}
