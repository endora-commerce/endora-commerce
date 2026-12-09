/**
 * What the request logger never writes out.
 *
 * One module for the two places a logger is configured — `buildServer` and
 * `createLogger` — because they carried the same literal twice, and a path
 * added to one and not the other is a secret in a log.
 *
 * ## Redaction paths
 *
 * A `*.name` path covers `name` on any object logged one level down, which is
 * the shape a handler produces when it logs a request body or a command
 * input: `log.info({ body })`; a `*.*.name` path covers one level further in,
 * where a nested object — a credentials block, a provider configuration —
 * carries it. Every spelling a password travels under in an API body is
 * listed — `password` (sign-in, account creation, the admin self-service
 * change and the peer reset), `currentPassword` (both change-password routes)
 * and `newPassword` (the buyer-side change and the reset confirmation) —
 * beside the hash, the generic `secret`, and the token, API key and client
 * secret a body carries when a link or an integration is redeemed.
 *
 * ## The request line
 *
 * Fastify writes `req.url` on every `incoming request` line, verbatim. A link
 * that carries its token in the path (`/invitations/:token`) or in the query
 * (`?token=`) therefore put that token into the log of every request that
 * used it. {@link LOG_SERIALIZERS} replaces Fastify's `req` serializer with
 * one that masks:
 *
 * - a **path parameter** whose name is on {@link LOG_MASKED_PARAMETERS}, or
 *   is declared by the route — the segment holding its value is replaced;
 * - a **query parameter** under the same rule.
 *
 * A route extends the list for itself with `config.logMaskedParameters`
 * (`./log-masked-parameters-option.ts`): an OAuth callback declares `code` and
 * `state`, which on any other route are ordinary words and stay readable.
 */
import type { IncomingHttpHeaders } from 'node:http';

export const LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.passwordHash',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.clientSecret',
  '*.*.password',
  '*.*.currentPassword',
  '*.*.newPassword',
  '*.*.passwordHash',
  '*.*.secret',
  '*.*.token',
  '*.*.apiKey',
  '*.*.clientSecret',
];

export const LOG_REDACT_CENSOR = '[REDACTED]';

/**
 * The parameter names a request line never shows a value for, on any route.
 *
 * Matched case-insensitively. A leading `*` matches any prefix, so `*token`
 * covers `accessToken`, `sessionToken` and `refresh_token` as well as
 * `token`. The list is deliberately about names that carry a credential
 * everywhere they appear: `code`, `state` or `key` mean a credential on one
 * route and a catalogue code on the next, so a route that needs them masked
 * declares them itself.
 */
export const LOG_MASKED_PARAMETERS: readonly string[] = [
  '*token',
  '*secret',
  'signature',
  'sig',
  'apikey',
  'api_key',
  'password',
];

/** Whether a parameter name is masked by the platform list or by `extra`. */
function isMaskedName(name: string, extra: readonly string[]): boolean {
  const lower = name.toLowerCase();
  for (const declared of extra) {
    if (declared.toLowerCase() === lower) return true;
  }
  for (const pattern of LOG_MASKED_PARAMETERS) {
    if (pattern.startsWith('*') ? lower.endsWith(pattern.slice(1)) : lower === pattern) return true;
  }
  return false;
}

/** Percent-decoding that never throws. A query string also reads `+` as a space; a path does not. */
function safeDecode(value: string, plusIsSpace: boolean): string {
  try {
    return decodeURIComponent(plusIsSpace ? value.replace(/\+/g, ' ') : value);
  } catch {
    return value;
  }
}

export interface MaskUrlOptions {
  /** The route's matched parameters; a masked one's value is replaced where it appears as a path segment. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Names the route declares in addition to {@link LOG_MASKED_PARAMETERS}. */
  readonly extra?: readonly string[];
}

/**
 * A request URL as a log line may show it: every masked path parameter's
 * segment and every masked query parameter's value replaced by
 * {@link LOG_REDACT_CENSOR}, everything else byte for byte.
 */
export function maskUrlForLog(url: string, options: MaskUrlOptions = {}): string {
  const extra = options.extra ?? [];
  const queryAt = url.indexOf('?');
  const path = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? undefined : url.slice(queryAt + 1);

  const maskedValues = new Set<string>();
  for (const [name, value] of Object.entries(options.params ?? {})) {
    if (typeof value === 'string' && value !== '' && isMaskedName(name, extra)) maskedValues.add(value);
  }
  const maskedPath =
    maskedValues.size === 0
      ? path
      : path
          .split('/')
          .map((segment) =>
            segment !== '' && (maskedValues.has(segment) || maskedValues.has(safeDecode(segment, false)))
              ? LOG_REDACT_CENSOR
              : segment,
          )
          .join('/');

  if (query === undefined) return maskedPath;
  const maskedQuery = query
    .split('&')
    .map((pair) => {
      const equals = pair.indexOf('=');
      if (equals === -1) return pair;
      return isMaskedName(safeDecode(pair.slice(0, equals), true), extra)
        ? `${pair.slice(0, equals + 1)}${LOG_REDACT_CENSOR}`
        : pair;
    })
    .join('&');
  return `${maskedPath}?${maskedQuery}`;
}

/** What a request line carries: Fastify's own fields, with the URL masked. */
export type LoggedRequest = {
  method: string;
  url: string;
  version?: string;
  host?: string;
  remoteAddress?: string;
  remotePort?: number;
};

/**
 * The fields the serializer reads. Fastify passes its own request (with
 * `params`, `routeOptions`, `host` and `ip`), although its types name the raw
 * `IncomingMessage`; a logger outside Fastify may pass the raw one. Both fit.
 */
export interface LoggableRequest {
  readonly method?: string | undefined;
  readonly url?: string | undefined;
  readonly headers?: IncomingHttpHeaders;
  readonly host?: string;
  readonly ip?: string;
  readonly socket?: { readonly remotePort?: number | undefined } | null;
  readonly params?: unknown;
  readonly routeOptions?: { readonly config?: unknown };
}

/**
 * The `req` serializer. It takes Fastify's request when Fastify logs one — the
 * route's parameters and options are then known — and degrades to the query
 * rule alone for a bare `IncomingMessage` or a request no route matched.
 */
export function serializeRequestForLog(req: LoggableRequest): LoggedRequest {
  const config = req.routeOptions?.config as { logMaskedParameters?: readonly string[] } | undefined;
  const params = req.params !== null && typeof req.params === 'object' ? (req.params as Record<string, unknown>) : {};
  const version = req.headers?.['accept-version'];
  const remotePort = req.socket?.remotePort;
  return {
    method: req.method ?? '',
    url: maskUrlForLog(req.url ?? '', { params, extra: config?.logMaskedParameters ?? [] }),
    ...(typeof version === 'string' ? { version } : {}),
    ...(req.host === undefined ? {} : { host: req.host }),
    ...(req.ip === undefined ? {} : { remoteAddress: req.ip }),
    ...(remotePort === undefined ? {} : { remotePort }),
  };
}

/** The serializers both loggers are configured with. */
export const LOG_SERIALIZERS = { req: serializeRequestForLog } as const;
