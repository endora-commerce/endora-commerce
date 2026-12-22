import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ERROR_CODES,
  productReviewCreateInputSchema,
  productReviewUpdateInputSchema,
  requestScopeLanguage,
} from '@endora-commerce/contracts';
import { HttpError, productAudienceOf } from '@endora-commerce/platform/http';
import { getResolvedChannel, type RequireCustomerGuard } from '@endora-commerce/platform/kernel';
import type { AuthorRequest, AuthorReviewService } from './services/author-review.service.js';

/**
 * The signed-in customer's routes (`specs/215-product-reviews/` contracts/storefront-api.md §2).
 * `requireCustomer` answers `401` before anything else — there is no anonymous submission — and every
 * answer is `private, no-store`. The author, the organisation, the channel and the language are the
 * request's; a body naming one is refused by its strict schema. Registered through `ctx.routes`.
 */

export interface CustomerReviewRoutesDeps {
  readonly service: () => AuthorReviewService;
  readonly requireCustomer: RequireCustomerGuard;
}

const PRIVATE = 'private, no-store';
const uuid = z.string().uuid();
const ownPageQuerySchema = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) }).strict();

function privately(reply: FastifyReply): FastifyReply {
  return reply.header('Cache-Control', PRIVATE);
}

/** Whether an administrator opened this session on the customer's behalf. */
function isOnBehalf(request: FastifyRequest): boolean {
  return request.actor?.kind === 'customer' && request.actor.impersonatorAdminUserId != null;
}

/**
 * A review is its author's own opinion, so nobody writes, edits or deletes one from a session opened
 * on the customer's behalf (FR-010a). Refused before the body is read and before anything is written
 * or counted; staff act on a review through moderation, under their own name.
 */
async function refuseOnBehalf(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!isOnBehalf(request)) return;
  privately(reply);
  throw new HttpError(
    403,
    ERROR_CODES.PRODUCT_REVIEW_ON_BEHALF_REFUSED,
    'Only the customer can write, edit or delete their reviews. It cannot be done from a session opened on their behalf.',
  );
}

/** The request a guarded route serves: `requireCustomer` has admitted a customer actor. */
function authorRequestOf(request: FastifyRequest): AuthorRequest {
  const actor = request.actor;
  if (actor?.kind !== 'customer') throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign in to review products.');
  const channel = getResolvedChannel(request);
  return {
    actor: { customerAccountId: actor.customerAccountId, organizationId: actor.organizationId },
    channel,
    language: requestScopeLanguage(channel, request.headers['accept-language']),
    audience: productAudienceOf(request),
    onBehalf: isOnBehalf(request),
  };
}

/** A review id that is not one answers as a review that is not the caller's. */
function reviewIdOf(value: string): string {
  const id = uuid.safeParse(value);
  if (!id.success) throw new HttpError(404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND, 'Product review not found.');
  return id.data;
}

export async function registerCustomerReviewRoutes(app: FastifyInstance, deps: CustomerReviewRoutesDeps): Promise<void> {
  const guarded = { preHandler: deps.requireCustomer };
  const authorOnly = { preHandler: [deps.requireCustomer, refuseOnBehalf] };

  app.get<{ Params: { productId: string } }>(
    '/api/v1/product-reviews/products/:productId/eligibility',
    guarded,
    async (request, reply) => {
      const productId = uuid.safeParse(request.params.productId);
      if (!productId.success) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
      const data = await deps.service().eligibility(authorRequestOf(request), productId.data);
      return privately(reply).send({ data });
    },
  );

  app.post('/api/v1/product-reviews', authorOnly, async (request, reply) => {
    const input = productReviewCreateInputSchema.parse(request.body ?? {});
    const data = await deps.service().submit(authorRequestOf(request), input);
    return privately(reply).code(201).send({ data });
  });

  app.get('/api/v1/me/product-reviews', guarded, async (request, reply) => {
    const query = ownPageQuerySchema.parse(request.query ?? {});
    const data = await deps.service().listOwn(authorRequestOf(request), query.page);
    return privately(reply).send({ data });
  });

  app.patch<{ Params: { id: string } }>('/api/v1/me/product-reviews/:id', authorOnly, async (request, reply) => {
    const id = reviewIdOf(request.params.id);
    const input = productReviewUpdateInputSchema.parse(request.body ?? {});
    const data = await deps.service().update(authorRequestOf(request), id, input);
    return privately(reply).send({ data });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/me/product-reviews/:id', authorOnly, async (request, reply) => {
    await deps.service().delete(authorRequestOf(request), reviewIdOf(request.params.id));
    return privately(reply).code(204).send();
  });
}
