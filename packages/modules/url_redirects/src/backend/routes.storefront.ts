import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  SESSION_COOKIE_NAME,
  URL_REDIRECT_RESOLVE_BODY_LIMIT,
  urlRedirectResolveRequestSchema,
} from '@endora-commerce/contracts';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
// The `request.actor` augmentation is the platform's; this side-effect import brings its
// `declare module 'fastify'` block into this package's program.
import '@endora-commerce/platform/http';
import type { RedirectCompileService } from './services/compile-service.js';
import { URL_REDIRECT_RESOLVE_FLOOR_MS, type RedirectResolveService, type ResolveVisitor } from './services/resolve.service.js';

export interface UrlRedirectStorefrontRoutesDeps {
  readonly compile: Pick<RedirectCompileService, 'publicMap'>;
  readonly resolve: Pick<RedirectResolveService, 'resolve'>;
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
    reply.header('ETag', etag).header('Cache-Control', 'no-cache').header('Vary', 'X-Sales-Channel');
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    return { data: map };
  });

  /**
   * §7 — the lazy tier, for the storefront's not-found branch. Ordinary channel access: on a
   * closed channel an anonymous caller is refused before this handler runs. Every answer is `200`,
   * private, and sent no earlier than the floor after the request was received.
   */
  app.post(`${BASE}/resolve`, { bodyLimit: URL_REDIRECT_RESOLVE_BODY_LIMIT }, async (request, reply) => {
    const body = urlRedirectResolveRequestSchema.parse(request.body);
    const channel = getResolvedChannel(request);
    const answer = await deps.resolve.resolve(visitorOf(request, channel.id), body);
    await holdUntilFloor(reply, URL_REDIRECT_RESOLVE_FLOOR_MS);
    reply.header('Cache-Control', 'private, no-store');
    return answer;
  });
}

/** The signed-in customer behind the request, or `null` — an anonymous caller reads nothing. */
function visitorOf(request: FastifyRequest, salesChannelId: string): ResolveVisitor | null {
  const actor = request.actor;
  if (actor.kind !== 'customer') return null;
  const cookie = (request as { cookies?: Record<string, string | undefined> }).cookies?.[SESSION_COOKIE_NAME];
  return {
    salesChannelId,
    customerAccountId: actor.customerAccountId,
    organizationId: actor.organizationId === '' ? null : actor.organizationId,
    sessionKey: cookie ?? `account:${actor.customerAccountId}`,
    // `request.ip` differs from the socket peer only when the platform's trusted-proxy resolution
    // took it from a forwarded hop of a configured proxy (`TRUSTED_PROXY_*`).
    forwardedAddress: request.ip !== request.socket.remoteAddress ? request.ip : null,
  };
}

async function holdUntilFloor(reply: FastifyReply, floorMs: number): Promise<void> {
  const wait = floorMs - reply.elapsedTime;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, Math.ceil(wait)));
}
