import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from '@fastify/type-provider-zod';

import { attachPlatformLogger } from '../kernel/logging.js';
import { makeAdminRouteGuardOnRoute } from './admin-route-guard.js';
import { makeGuardsBeforeValidationOnRoute } from './guards-before-validation.js';
import { registerErrorEnvelope } from './error-envelope.js';
import {
  attachOpenApiAutoRegistration,
  provideApiDescription,
  type OpenApiMetadata,
} from './openapi.js';
import type { ErrorEnvelopeOptions } from './error-envelope.js';
import { LOG_REDACT_CENSOR, LOG_REDACT_PATHS, LOG_SERIALIZERS } from './log-redaction.js';
import { prettyTransport } from './pretty-transport.js';
import { DEFAULT_REQUEST_LIMIT, parseRequestLimit } from './request-limit.js';
import { parseTrustedProxy, toFastifyTrustProxy, type TrustedProxy } from './trusted-proxy.js';
import { makeRequestOriginHook, normaliseBrowserOrigins } from './request-origin.js';
import {
  makePostDispatchPreSerialization,
  makePreDispatchOnRoute,
  RouteTable,
  validateRegistrations,
  type ApiInterceptorRegistry,
} from './interceptors/index.js';

/**
 * Module registration hook — each backend module exposes a plugin that takes
 * the composed Fastify app and wires its own routes. Modules receive the
 * composition root's dependency container via a separate mechanism (services
 * are constructed once at boot and passed in explicitly). This keeps the
 * server.ts bootstrap decoupled from any specific module.
 */
export type ModulePlugin = (app: FastifyInstance) => Promise<void> | void;

/**
 * Issue #2741 — the longest named path parameter the router passes to a route.
 * Longer ones are answered `414 FST_ERR_MAX_PARAM_LENGTH` before any hook or
 * handler runs; Fastify's default of 100 refused catalogue URL keys, which may
 * be 160 characters long (`products.slug`, `varchar(160)`).
 *
 * The router measures the parameter after percent-decoding it, in UTF-16 code
 * units, so the length of the encoded form does not count: a 160-character
 * Cyrillic key is 960 characters on the wire and 160 here. A character outside
 * the Basic Multilingual Plane is two code units, so 160 × 2 covers any
 * 160-character key whatever its script. A route still checks its own bound;
 * this only decides whether the request reaches it.
 */
export const MAX_PARAM_LENGTH = 320;

/**
 * Fastify bootstrap — the single entry point used by `src/index.ts` (production) and by
 * test/helpers/test-server.ts (contract tests). All cross-cutting concerns (helmet, cookie
 * parsing, rate limiting, Zod validation, error envelope, request id, OpenAPI) are wired
 * here so individual module routes only deal with domain logic.
 */

export interface BuildServerOptions {
  /** Secret used to sign session cookies (required in production). */
  sessionCookieSecret: string;
  /** Visible in the generated OpenAPI document. */
  openApi: OpenApiMetadata;
  /**
   * Switches the request limiter off (`true`) or keeps it on (`false`). For tests
   * and harnesses: **with this and `rateLimitMax` both omitted, the server reads
   * `BACKEND_RATE_LIMIT_DISABLED` / `BACKEND_RATE_LIMIT_MAX` itself**, so an entry
   * point has nothing to wire. With either given, neither variable is read.
   */
  disableRateLimit?: boolean;
  /**
   * Requests one client address may make a minute, over both variables above.
   * 1000 when neither an option nor a variable names it. Every page the
   * storefront renders is read from its server's one address.
   */
  rateLimitMax?: number;
  /** Business-module route registrations, invoked after cross-cutting hooks are installed. */
  modules?: ModulePlugin[];
  /** Optional i18n bridge for translating standardized error envelopes. */
  errorEnvelope?: ErrorEnvelopeOptions;
  /**
   * Feature 060 — API interceptor registry. When present, buildServer installs
   * the pre/post dispatch hooks and seals the registry (after fail-closed
   * target validation) in an onReady hook. When absent, the server is
   * byte-for-byte identical to the pre-060 behavior.
   */
  apiInterceptors?: ApiInterceptorRegistry;
  /**
   * Issue #220 — which upstream proxy may be believed about the client address.
   * Behind a reverse proxy the socket's peer is the proxy, so a deployment that
   * terminates TLS on a host nginx names the hop count or the proxy's address,
   * and gets the real client on rate-limit buckets and stored addresses.
   *
   * **Omitted, the server reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES`
   * itself**, through `parseTrustedProxy`, and trusts no proxy when neither is
   * set. It used to be every entry point's job to read them and pass the
   * result, and an entry that did not — the one `endora new instance` rendered —
   * left the proxy as every request's client while the deploy examples set the
   * variables and documented them. Read here, no entry can drop them.
   *
   * A value passed here wins over the environment; `0` trusts nothing. That is
   * for tests and harnesses: an application entry passing one replaces what the
   * operator wrote, and `check:trusted-proxy-entries` reports it. The type has
   * no `true` to pass.
   */
  trustedProxy?: TrustedProxy;
}

export async function buildServer(options: BuildServerOptions): Promise<FastifyInstance> {
  // Fastify configures pino internally from these options. We don't pass a pre-built
  // Logger instance because pino 10's `msgPrefix: string | undefined` conflicts with
  // Fastify's stricter `FastifyBaseLogger` under exactOptionalPropertyTypes.
  // Resolved before anything is built: a value the parser refuses throws
  // `TrustedProxyConfigError`, and an operator who mistyped the variable gets a
  // server that does not start rather than one that silently trusts nothing.
  const trustedProxy =
    options.trustedProxy ??
    parseTrustedProxy({
      hops: process.env['TRUSTED_PROXY_HOPS'],
      addresses: process.env['TRUSTED_PROXY_ADDRESSES'],
    });
  const isDev = process.env['NODE_ENV'] !== 'production';
  const transport = isDev ? prettyTransport() : undefined;
  const app = Fastify({
    logger: {
      level: process.env['LOG_LEVEL'] ?? 'info',
      redact: {
        paths: [...LOG_REDACT_PATHS],
        censor: LOG_REDACT_CENSOR,
      },
      // Masks token path and query parameters on every request line
      // (`./log-redaction.ts`); Fastify's own `res` and `err` serializers stay.
      serializers: LOG_SERIALIZERS,
      // Development only, and only when it resolves: a missing `pino-pretty`
      // means JSON lines, never a server that will not start.
      ...(transport === undefined ? {} : { transport }),
    },
    genReqId: () => `req_${randomHex(16)}`,
    requestIdHeader: 'x-request-id',
    // See BuildServerOptions.trustedProxy — `false` unless a deployment names
    // the hop it trusts.
    trustProxy: trustedProxy === undefined ? false : toFastifyTrustProxy(trustedProxy),
    // Under `routerOptions`: the top-level `maxParamLength` emits FSTDEP022.
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
    // Request logging stays on through Fastify's default. Do not pass
    // `disableRequestLogging` (issue #2329): Fastify 5 emits FSTDEP023 whenever
    // it is set, even to the default; use `logController` if it ever needs to
    // be configurable.
  });

  // Issue #269 — this is the moment the log the platform actually collects
  // comes into existence, so it is where every module's `ctx.log` is pointed at
  // it. Doing it here rather than in a composition root is what stops the two
  // roots from drifting on it (they already had: `composition.ts` passed the
  // global `console` and the harness passed a no-op) and covers all four entry
  // points with one call — `index.ts`, `worker.ts`, the test harness and the
  // overlay runtime all reach the platform's logger through `buildServer`.
  //
  // Detached on close, and the detach is a no-op once a later server has
  // attached, so a suite that closes an earlier app does not silence the
  // current one. See `kernel/logging.ts` for what a line emitted while nothing
  // is attached does instead.
  const detachPlatformLogger = attachPlatformLogger(app.log);
  app.addHook('onClose', () => {
    detachPlatformLogger();
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, { contentSecurityPolicy: false });
  // Allow the storefront (Next.js) and admin panel (Vite) to call the API
  // cross-origin in dev. CORS_ALLOWED_ORIGINS is a comma-separated allow-list;
  // the default covers the local dev ports for both apps. `credentials: true`
  // pairs with the api-client's `credentials: 'include'` so b2b_session
  // cookies survive the round-trip.
  const corsOrigins = (
    process.env['CORS_ALLOWED_ORIGINS'] ?? 'http://localhost:3000,http://localhost:3002'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  await app.register(cors, {
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept', 'Authorization', 'X-Sales-Channel', 'Accept-Language', 'If-Match', 'X-Request-Id'],
    // `Content-Language` carries the language the error envelope answered in
    // (feature 083, D-139 § 8.2). Without it here, a cross-origin storefront or
    // admin build cannot read the header at all, which is the whole point of
    // echoing it. `Retry-After` is the pause a `429` or a `503 MODULE_DISABLED`
    // asks for (issue #3742): not CORS-safelisted, so a cross-origin client that
    // retries could only guess it.
    exposedHeaders: ['X-Request-Id', 'ETag', 'Content-Language', 'Retry-After'],
  });
  await app.register(cookie, { secret: options.sessionCookieSecret });
  // A state-changing request that carries cookies is answered only from this
  // deployment's own pages — the API's own origin, or one of the same browser
  // origins the CORS answer above is given to (`request-origin.ts`). Installed
  // here, on the root instance and before the module loop, so no route a module
  // registers is outside it.
  app.addHook('onRequest', makeRequestOriginHook(normaliseBrowserOrigins(corsOrigins)));

  let requestLimit = options.disableRateLimit === true ? null : (options.rateLimitMax ?? DEFAULT_REQUEST_LIMIT);
  if (options.disableRateLimit === undefined && options.rateLimitMax === undefined) {
    const fromEnv = parseRequestLimit({
      max: process.env['BACKEND_RATE_LIMIT_MAX'],
      disabled: process.env['BACKEND_RATE_LIMIT_DISABLED'],
    });
    requestLimit = fromEnv.max;
    for (const warning of fromEnv.warnings) app.log.warn(warning);
  }
  if (requestLimit !== null) {
    await app.register(rateLimit, { max: requestLimit, timeWindow: '1 minute' });
  }

  // Stamp X-Request-Id on every response so clients and the audit log can correlate.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // Every `/api/v1/admin/*` route carries an admin guard or declares
  // `config: { adminGuard: 'none' }`; anything else throws as it is registered,
  // so the server does not start (`admin-route-guard.ts`). Installed first, so
  // it reads the hooks exactly as the route declared them, and unconditionally:
  // no composition root may leave it out.
  app.addHook('onRoute', makeAdminRouteGuardOnRoute());

  // A route's guards run before its schema (`guards-before-validation.ts`):
  // the `preHandler` chain a route declares moves to its `preValidation`, so a
  // caller the route refuses is answered 401/403 and not by the validator.
  // Installed BEFORE the module loop so it observes every route, BEFORE the
  // interceptor listener below so the dispatch that one appends stays after
  // validation, and unconditionally — it is not a feature a composition root
  // may leave out.
  app.addHook('onRoute', makeGuardsBeforeValidationOnRoute());

  // Feature 060 — API interceptors. Installed BEFORE the module loop so the
  // onRoute hooks observe every route (including those mounted in encapsulated
  // defineModuleRoutes child contexts, which inherit onRoute).
  if (options.apiInterceptors) {
    const registry = options.apiInterceptors;
    const routeTable = new RouteTable();
    app.addHook('onRoute', routeTable.onRouteListener);
    app.addHook('onRoute', makePreDispatchOnRoute(registry));
    app.addHook('preSerialization', makePostDispatchPreSerialization(registry));
    app.addHook('onReady', async () => {
      validateRegistrations(registry, routeTable);
      registry.seal();
    });
  }

  registerErrorEnvelope(app, options.errorEnvelope);
  attachOpenApiAutoRegistration(app);
  // The document is provided here; the routes that serve it are gated and are
  // mounted by `_lifecycle`, where the admin guard exists
  // (`lifecycle/routes.api-description.ts`).
  provideApiDescription(app, options.openApi);

  for (const modulePlugin of options.modules ?? []) {
    await modulePlugin(app);
  }

  return app.withTypeProvider<ZodTypeProvider>();
}

function randomHex(len: number): string {
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
