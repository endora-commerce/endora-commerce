import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ERROR_CODES,
  productReviewAdminListQuerySchema,
  productReviewAdminSummariesQuerySchema,
  productReviewApproveInputSchema,
  productReviewBulkModerateInputSchema,
  productReviewRedactInputSchema,
  productReviewRejectInputSchema,
  productReviewReplyInputSchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { AdminCaller, AdminReviewService } from './services/admin-review.service.js';

/**
 * The admin API (`specs/215-product-reviews/` contracts/admin-api.md). Each route is gated by
 * `requireAdmin('<code>')` as its `preHandler`, which the platform runs before validation, so a caller
 * without the code is answered 401/403 whatever the body. Registered through `ctx.routes`: 503
 * `MODULE_DISABLED` while the module is off, on either axis.
 */

export interface AdminReviewRoutesDeps {
  readonly service: () => AdminReviewService;
  readonly requireAdmin: RequireAdminFactory;
}

const BASE = '/api/v1/admin/product-reviews';
const uuid = z.string().uuid();

function callerOf(request: FastifyRequest): AdminCaller {
  const actor = request.actor;
  if (actor?.kind !== 'admin') throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign in as an administrator.');
  return { adminUserId: actor.adminUserId };
}

/** A path id that is not one answers as a review that does not exist. */
function reviewIdOf(value: string): string {
  const id = uuid.safeParse(value);
  if (!id.success) throw new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');
  return id.data;
}

export async function registerAdminReviewRoutes(app: FastifyInstance, deps: AdminReviewRoutesDeps): Promise<void> {
  const read = { preHandler: deps.requireAdmin('product_reviews:read') };
  const moderate = { preHandler: deps.requireAdmin('product_reviews:moderate') };

  app.get(BASE, read, async (request) => {
    const query = productReviewAdminListQuerySchema.parse(request.query ?? {});
    return { data: await deps.service().list(callerOf(request), query) };
  });

  // Before `/:id`, which would otherwise take `summaries` for an id.
  app.get(`${BASE}/summaries`, read, async (request) => {
    const { productId } = productReviewAdminSummariesQuerySchema.parse(request.query ?? {});
    return { data: await deps.service().summaries(callerOf(request), productId) };
  });

  app.get<{ Params: { id: string } }>(`${BASE}/:id`, read, async (request) => ({
    data: await deps.service().detail(callerOf(request), reviewIdOf(request.params.id)),
  }));

  app.post(`${BASE}/bulk-moderate`, moderate, async (request) => {
    const input = productReviewBulkModerateInputSchema.parse(request.body ?? {});
    return { data: await deps.service().bulk(callerOf(request), input) };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/:id/approve`, moderate, async (request) => {
    const id = reviewIdOf(request.params.id);
    const { expectedVersion } = productReviewApproveInputSchema.parse(request.body ?? {});
    return { data: await deps.service().approve(callerOf(request), id, expectedVersion) };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/:id/reject`, moderate, async (request) => {
    const id = reviewIdOf(request.params.id);
    const input = productReviewRejectInputSchema.parse(request.body ?? {});
    return { data: await deps.service().reject(callerOf(request), id, input) };
  });

  app.put<{ Params: { id: string } }>(`${BASE}/:id/content`, moderate, async (request) => {
    const id = reviewIdOf(request.params.id);
    const input = productReviewRedactInputSchema.parse(request.body ?? {});
    return { data: await deps.service().redact(callerOf(request), id, input) };
  });

  app.put<{ Params: { id: string } }>(`${BASE}/:id/reply`, moderate, async (request) => {
    const id = reviewIdOf(request.params.id);
    const { body } = productReviewReplyInputSchema.parse(request.body ?? {});
    return { data: await deps.service().setReply(callerOf(request), id, body) };
  });

  app.delete<{ Params: { id: string } }>(`${BASE}/:id/reply`, moderate, async (request) => ({
    data: await deps.service().removeReply(callerOf(request), reviewIdOf(request.params.id)),
  }));

  app.post<{ Params: { id: string } }>(`${BASE}/:id/reports/dismiss`, moderate, async (request) => ({
    data: await deps.service().dismissReports(callerOf(request), reviewIdOf(request.params.id)),
  }));

  app.delete<{ Params: { id: string } }>(`${BASE}/:id`, moderate, async (request, reply) => {
    await deps.service().remove(callerOf(request), reviewIdOf(request.params.id));
    return reply.code(204).send();
  });
}
