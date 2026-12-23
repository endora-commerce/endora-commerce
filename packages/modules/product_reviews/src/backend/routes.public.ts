import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ERROR_CODES,
  productReviewSummariesQuerySchema,
  productReviewsPageQuerySchema,
  requestScopeLanguage,
} from '@endora-commerce/contracts';
import { HttpError, productAudienceOf } from '@endora-commerce/platform/http';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { PublicReadRequest, PublicReviewReadService } from './services/public-review-read.service.js';

/**
 * The public reads (`specs/215-product-reviews/` contracts/storefront-api.md §1). Anonymous callers
 * are welcome; every answer is the request channel's, for the reader's audience. Registered through
 * `ctx.routes`, so each answers `503 MODULE_DISABLED` while the module is off.
 */

export interface PublicReviewRoutesDeps {
  readonly service: () => PublicReviewReadService;
}

const productIdSchema = z.string().uuid();

/** The channel, its language and the reader's audience — never anything the caller states in a body. */
export function publicReadRequestOf(request: FastifyRequest): PublicReadRequest {
  const channel = getResolvedChannel(request);
  return {
    channelId: channel.id,
    language: requestScopeLanguage(channel, request.headers['accept-language']),
    audience: productAudienceOf(request),
  };
}

export async function registerPublicReviewRoutes(app: FastifyInstance, deps: PublicReviewRoutesDeps): Promise<void> {
  app.get<{ Params: { productId: string } }>('/api/v1/product-reviews/products/:productId', async (request) => {
    const query = productReviewsPageQuerySchema.parse(request.query ?? {});
    // A malformed id is an unknown product, and answers as one.
    const productId = productIdSchema.safeParse(request.params.productId);
    if (!productId.success) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    return { data: await deps.service().readProduct(publicReadRequestOf(request), productId.data, query.page) };
  });

  app.get('/api/v1/product-reviews/summaries', async (request) => {
    const query = productReviewSummariesQuerySchema.parse(request.query ?? {});
    return { data: await deps.service().readSummaries(publicReadRequestOf(request), query.productIds) };
  });
}
