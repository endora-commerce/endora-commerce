import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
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
 * The public reads (`specs/215-product-reviews/` contracts/storefront-api.md §1, and the listing setting
 * of #2973). Anonymous callers
 * are welcome; every answer is the request channel's, for the reader's audience. Registered through
 * `ctx.routes`, so each answers `503 MODULE_DISABLED` while the module is off.
 */

export interface PublicReviewRoutesDeps {
  readonly service: () => PublicReviewReadService;
}

const productIdSchema = z.string().uuid();

/**
 * How long, and for whom, an answer may be kept (contracts/storefront-api.md §1, PR B3a). It depends
 * on the channel, the language and the audience. An anonymous answer is the same for every anonymous
 * reader of one channel and language, so a shared cache may keep it a minute, apart per channel, host
 * and language — and apart from any request that carries a credential, so an identified reader is never
 * answered from it. An identified reader's answer is stored nowhere, as the catalogue's are
 * (`markPersonalisedPricing`). Set on a served answer only; a refusal keeps the platform's.
 */
function markCacheable(reply: FastifyReply, read: PublicReadRequest): void {
  if (read.audience.authenticated || read.audience.organizationId !== null) {
    reply.header('Cache-Control', 'private, no-store');
    return;
  }
  reply.header('Cache-Control', 'public, max-age=60');
  // `reply.header` replaces, and `@fastify/cors` has already written `Vary: Origin` on a cross-origin
  // answer: kept, or one origin's answer would be served to another.
  const written = reply.getHeader('Vary');
  reply.header('Vary', 'X-Sales-Channel, Host, Accept-Language, Cookie, Authorization');
  if (written !== undefined) reply.header('Vary', `${String(written)}, ${String(reply.getHeader('Vary'))}`);
}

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
  app.get<{ Params: { productId: string } }>('/api/v1/product-reviews/products/:productId', async (request, reply) => {
    const query = productReviewsPageQuerySchema.parse(request.query ?? {});
    // A malformed id is an unknown product, and answers as one.
    const productId = productIdSchema.safeParse(request.params.productId);
    if (!productId.success) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    const read = publicReadRequestOf(request);
    const data = await deps.service().readProduct(read, productId.data, query.page);
    markCacheable(reply, read);
    return { data };
  });

  // Whether the channel's lists show averages at all (#2973): read before any summaries.
  app.get('/api/v1/product-reviews/listing', async (request, reply) => {
    const read = publicReadRequestOf(request);
    const data = await deps.service().readListing(read);
    markCacheable(reply, read);
    return { data };
  });

  app.get('/api/v1/product-reviews/summaries', async (request, reply) => {
    const query = productReviewSummariesQuerySchema.parse(request.query ?? {});
    const read = publicReadRequestOf(request);
    const data = await deps.service().readSummaries(read, query.productIds);
    markCacheable(reply, read);
    return { data };
  });
}
