import type { FastifyInstance } from 'fastify';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { RedirectCompileService } from './services/compile-service.js';

export interface UrlRedirectStorefrontRoutesDeps {
  readonly compile: Pick<RedirectCompileService, 'publicMap'>;
}

const BASE = '/api/v1/storefront/url-redirects';

/**
 * The storefront routes of `specs/213-url-redirects/contracts/storefront-map.md`. Registered
 * through `ctx.routes`, so with the module absent each answers `503 MODULE_DISABLED` — the one
 * status on which the storefront drops its copy of the map.
 */
export async function registerUrlRedirectStorefrontRoutes(app: FastifyInstance, deps: UrlRedirectStorefrontRoutesDeps): Promise<void> {
  /**
   * §1 — the request channel's **public** map. `open` because the middleware reads it before any
   * session exists; a channel closed to anonymous visitors answers the empty map, which its
   * compile already is (every rule of a closed channel is in the lazy set).
   */
  app.get(`${BASE}/map`, { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const channel = getResolvedChannel(request);
    const map = await deps.compile.publicMap(channel.id);
    const etag = `"${map.channelId}.${map.revision}"`;
    reply.header('ETag', etag).header('Cache-Control', 'no-cache').header('Vary', 'x-sales-channel');
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    return { data: map };
  });
}
