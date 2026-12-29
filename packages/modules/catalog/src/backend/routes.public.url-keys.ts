import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError, markPersonalisedPricing } from '@endora-commerce/platform/http';
import type { UrlKeyResolutionService } from './services/url-key-resolution.service.js';
import type { CategoryUrlKeyResolutionService } from './services/category-url-key-resolution.service.js';
import type { CatalogQueryContext } from './services/catalog-query.service.js';

/**
 * Feature 163 (`specs/163-product-data-scopes/contracts/url-keys-and-redirects.md`
 * §4) — `GET /api/v1/catalog/products/resolve/:key`: which product a storefront
 * key names at the request's (channel, language), or where it redirects.
 *
 * The channel is the one the canonical middleware resolved (Constitution XII) and
 * the audience comes from the session (`productAudienceOf`), never from the
 * client; both reach this route through the catalogue's own request context
 * reader. The answer depends on the audience — an unavailable product is not
 * found, for a redirect too — so a signed-in caller's answer is stamped
 * `private, no-store`.
 *
 * A redirect is answered as `200` with `kind: 'redirect'` rather than a `301`: the
 * storefront's server fetch would follow a `301` silently and render the target
 * under the old URL (research R12).
 */
export interface CatalogUrlKeyPublicDeps {
  resolutionService: UrlKeyResolutionService;
  /** `routes.public.ts`'s reader — the one place a catalogue request's channel, language and audience are read. */
  readContext: (request: FastifyRequest) => CatalogQueryContext | Promise<CatalogQueryContext>;
  /** Feature 214 — the category twin; absent in a composition that serves no category page. */
  categoryResolutionService?: CategoryUrlKeyResolutionService;
}

/**
 * Feature 214 (review S5, re-review N-A) — the category resolve's cache discriminators. The
 * storefront's Data Cache keys a `fetch` by its URL, so the reference storefront names the channel
 * and the language in it; neither decides anything the request does not: `channel` must be the
 * resolved channel's code, `language` is the requested tag `resolveScopeLanguage` reads.
 */
const categoryResolveQuerySchema = z.object({
  channel: z.string().min(1).max(200).optional(),
  language: z.string().min(1).max(200).optional(),
});

/** A key longer than the column holds names no product (the `products.slug` width). */
const KEY_MAX_LENGTH = 160;

export async function registerCatalogUrlKeyPublicRoutes(
  app: FastifyInstance,
  deps: CatalogUrlKeyPublicDeps,
): Promise<void> {
  const { resolutionService, readContext } = deps;

  app.get<{ Params: { key: string } }>('/api/v1/catalog/products/resolve/:key', async (request, reply) => {
    const ctx = await readContext(request);
    markPersonalisedPricing(reply, ctx.audience);
    const key = request.params.key;
    if (key.length === 0 || key.length > KEY_MAX_LENGTH) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    return { data: await resolutionService.resolve(key, ctx) };
  });

  const { categoryResolutionService } = deps;
  if (!categoryResolutionService) return;

  /**
   * Feature 214 (`specs/214-category-url-keys/contracts/storefront-api.md` §2) — which category a
   * storefront key names at the request's (channel, language), or where it redirects. The answer
   * holds nothing personal (categories have no audience), so it stays shared-cacheable.
   *
   * `:key` is one path segment, decoded once by the router; an encoded `/` in it is no key
   * (`/c/<one segment>`). The router passes a parameter of up to 320 UTF-16 code units (issue
   * #2741), so a 160-character key reaches the route in any script; a longer one is answered
   * `414` before it.
   */
  app.get<{ Params: { key: string }; Querystring: Record<string, unknown> }>(
    '/api/v1/catalog/categories/resolve/:key',
    { config: { request: { query: categoryResolveQuerySchema } } },
    async (request) => {
      const ctx = await readContext(request);
      const query = categoryResolveQuerySchema.safeParse(request.query ?? {});
      if (!query.success) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          query.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(' '),
          query.error.issues.map((issue) => ({ path: issue.path.join('.'), issue: issue.message })),
        );
      }
      const { channel, language } = query.data;
      if (channel !== undefined && channel.toLowerCase() !== ctx.resolvedChannel.code.toLowerCase()) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'channel: must be the sales channel the request resolved to.', [
          { path: 'channel', issue: 'must be the sales channel the request resolved to' },
        ]);
      }
      return { data: await categoryResolutionService.resolve(request.params.key, ctx, language) };
    },
  );
}
