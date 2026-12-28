// `config: { rateLimit }` is a declaration-merging augmentation of `@fastify/rate-limit`, which the
// host registers globally; the type-only import loads the declarations and emits nothing (the
// `analytics` precedent).
import type {} from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  SESSION_COOKIE_NAME,
  URL_REDIRECT_RESOLVE_BODY_LIMIT,
  URL_REDIRECT_TELEMETRY_BODY_LIMIT,
  urlRedirectResolveRequestSchema,
  urlRedirectTelemetryBodySchema,
} from '@endora-commerce/contracts';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
// The `request.actor` augmentation is the platform's; this side-effect import brings its
// `declare module 'fastify'` block into this package's program.
import '@endora-commerce/platform/http';
import type { RedirectCompileService } from './services/compile-service.js';
import { URL_REDIRECT_RESOLVE_FLOOR_MS, type RedirectResolveService, type ResolveVisitor } from './services/resolve.service.js';
import type { TelemetryCaller, TelemetryService } from './services/telemetry.service.js';

export interface UrlRedirectStorefrontRoutesDeps {
  readonly compile: Pick<RedirectCompileService, 'publicMap'>;
  readonly resolve: Pick<RedirectResolveService, 'resolve'>;
  readonly telemetry: Pick<TelemetryService, 'ingest'>;
}

const BASE = '/api/v1/storefront/url-redirects';

/**
 * The ordinary per-address limit of a public write, on top of the quotas (§5). A storefront process
 * flushes at most once a minute per runtime and channel, in parts of at most 64 KB.
 */
export const URL_REDIRECT_TELEMETRY_RATE_LIMIT = {
  max: 120,
  timeWindow: '1 minute',
  keyGenerator: (request: FastifyRequest): string => `url-redirects-telemetry:${request.ip}`,
};

/** A documentation address (RFC 5737) no proxy list names: asked through as a forwarded hop. */
const PROBE_ADDRESS = '192.0.2.0';

/**
 * Whether the request's socket peer is a proxy the deployment trusts (`TRUSTED_PROXY_*`). Fastify
 * answers that only through the address it resolves, so the question is asked of the request as it
 * would be with one forwarded hop: Fastify takes that hop as the address exactly when it trusts the
 * peer. With no proxy configured, nothing is trusted.
 */
export function peerIsTrustedProxy(request: FastifyRequest): boolean {
  const probe = Object.create(request, {
    raw: { value: { headers: { 'x-forwarded-for': PROBE_ADDRESS }, socket: request.raw.socket } },
  }) as FastifyRequest;
  return probe.ip === PROBE_ADDRESS;
}

/**
 * Who sent a telemetry flush (§5; review 5): the storefront when the peer is a trusted proxy and
 * the request carries no forwarded address; anyone else is a direct caller, by the address the
 * platform resolved.
 */
export function telemetryCallerOf(request: FastifyRequest): TelemetryCaller {
  const forwarded = request.ip !== request.socket.remoteAddress;
  if (!forwarded && peerIsTrustedProxy(request)) return { kind: 'trusted' };
  return { kind: 'direct', address: request.ip };
}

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

  /**
   * §5 — the storefront's rule hits and not-found paths for the request's channel. `open`, because
   * the storefront flushes with no session; the channel is the request's, never the body's. `202`
   * with no body: the counts are approximate and nothing in the answer depends on them.
   */
  app.post(
    `${BASE}/telemetry`,
    { bodyLimit: URL_REDIRECT_TELEMETRY_BODY_LIMIT, config: { salesChannelAccess: 'open', rateLimit: URL_REDIRECT_TELEMETRY_RATE_LIMIT } },
    async (request, reply) => {
      const body = urlRedirectTelemetryBodySchema.parse(request.body);
      const channel = getResolvedChannel(request);
      await deps.telemetry.ingest(channel.id, telemetryCallerOf(request), body);
      return reply.code(202).send();
    },
  );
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
  // A timer counts whole milliseconds and can fire a fraction early, so the time is read again.
  for (let wait = floorMs - reply.elapsedTime; wait > 0; wait = floorMs - reply.elapsedTime) {
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(wait)));
  }
}
