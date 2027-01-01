/**
 * The whole of an error, as a log line can carry it (spec 202, research R-22 item 7).
 *
 * `JSON.stringify(error)` answers `{}`, and `error.message` alone drops what an operator needs:
 * Meilisearch's own `error` object of a failed task (`message`, `code`, `type`, `link`), the index
 * and the task, the HTTP response of a refused request (`MeilisearchApiError.cause` is the
 * response body), the request a timed-out call sent, the network error under an unreachable host,
 * and every member of an `AggregateError`. This keeps **every own property** of an error,
 * recursively — not an allowlist, so a field a later client adds is logged without a change here.
 *
 * What it does not pass through unchanged, and only this (user rule: never reduce logged error
 * detail except redacting real secrets and capping absurd sizes with an explicit marker):
 *
 *  - **secrets** — the value under a key named `authorization`, `proxy-authorization`,
 *    `x-api-key`, `api-key`, `api_key`, `apikey`, `cookie`, `set-cookie`, `token`, `password`,
 *    `secret` or `access_token` (any case), in a plain object, a `Headers` or a header tuple list;
 *    and in **every string** (a message, a stack, a URL), the userinfo of a URL, the value of an
 *    `apiKey`, `api_key`, `token`, `access_token`, `password` or `secret` query parameter, and the
 *    token after `Bearer `;
 *  - **a request's body** (`requestInit.body` of a timed-out request: up to 500 product documents)
 *    — replaced by its length;
 *  - **size** — a string longer than 8 KB is cut there, ending `…[truncated N chars]`; a structure
 *    deeper than 8 levels ends in `[nested too deep]`, never in `String(value)`, which could print
 *    a secret this function did not get to redact. The string patterns run over the first 8 KB
 *    and a {@link SEARCH_ERROR_SCRUB_MARGIN} past it only, so describing a string costs the same
 *    however long it is (issue #2705), and a URL or token that straddles the cut is still matched.
 *
 * Matched by property, never by class: the module holds no value import of the client's error
 * types, and a second copy of a class would make `instanceof` answer wrong.
 */

export const SEARCH_ERROR_MAX_DEPTH = 8;
export const SEARCH_ERROR_MAX_STRING = 8_192;
/**
 * How far past {@link SEARCH_ERROR_MAX_STRING} the string patterns still read, so a value that
 * straddles the cut (a URL whose `@` lies past it) is matched before the string is cut.
 */
export const SEARCH_ERROR_SCRUB_MARGIN = 1_024;

const SECRET_KEYS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'api_key',
  'apikey',
  'cookie',
  'set-cookie',
  'token',
  'password',
  'secret',
  'access_token',
]);
const REDACTED = '[redacted]';

const isSecretKey = (key: string): boolean => SECRET_KEYS.has(key.toLowerCase());

/**
 * `scheme://user:password@host` → `scheme://[redacted]@host`. The scheme is at most 32 chars
 * (issue #2705): unbounded, a long run of letters made the pattern retry from every start to the
 * end of the run, which grows with the square of its length.
 */
const URL_USERINFO = /([a-z][a-z0-9+.-]{0,31}:\/\/)[^/\s@?#]+@/gi;
/** `?apiKey=…`, `&api_key=…`, `&token=…`, `&access_token=…`, `&password=…`, `&secret=…` → the value redacted. */
const URL_SECRET_PARAM = /([?&](?:api[-_]?key|access_token|token|password|secret)=)[^&#\s"'<>]*/gi;
/** `Bearer <token>` anywhere in a string (a header echoed into a message). */
const BEARER = /\b(bearer\s+)[A-Za-z0-9\-._~+/]*[A-Za-z0-9\-_~+/]=*/gi;

function scrub(text: string): string {
  // Only the part that can be kept is matched (issue #2705); the rest is cut unread.
  const window = text.length > SEARCH_ERROR_MAX_STRING + SEARCH_ERROR_SCRUB_MARGIN
    ? text.slice(0, SEARCH_ERROR_MAX_STRING + SEARCH_ERROR_SCRUB_MARGIN)
    : text;
  const clean = window
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(URL_SECRET_PARAM, `$1${REDACTED}`)
    .replace(BEARER, `$1${REDACTED}`);
  const length = clean.length + (text.length - window.length);
  if (length <= SEARCH_ERROR_MAX_STRING) return clean;
  return `${clean.slice(0, SEARCH_ERROR_MAX_STRING)}…[truncated ${length - SEARCH_ERROR_MAX_STRING} chars]`;
}

export type ErrorDetail = Record<string, unknown>;

interface Walk {
  readonly seen: WeakSet<object>;
}

export function describeSearchError(error: unknown): unknown {
  return describe(error, 0, { seen: new WeakSet() });
}

function describe(value: unknown, depth: number, walk: Walk, key?: string): unknown {
  if (key !== undefined && isSecretKey(key) && value !== undefined && value !== null) return REDACTED;
  if (typeof value === 'string') return scrub(value);
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  if (typeof value === 'symbol') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (depth > SEARCH_ERROR_MAX_DEPTH) return '[nested too deep]';
  // The ancestors of this value, not every object met: one shared twice is described twice.
  if (walk.seen.has(value)) return '[circular]';
  walk.seen.add(value);
  try {
    return describeObjectValue(value, depth, walk);
  } finally {
    walk.seen.delete(value);
  }
}

function describeObjectValue(value: object, depth: number, walk: Walk): unknown {
  if (value instanceof Error) return describeError(value, depth, walk);
  if (Array.isArray(value)) return describeArray(value, depth, walk);
  if (isHeaders(value)) return describeHeaders(value);
  if (isResponse(value)) {
    return {
      status: value.status,
      statusText: scrub(value.statusText),
      url: scrub(value.url),
      headers: describeHeaders(value.headers),
    };
  }
  if (value instanceof URL) return scrub(value.href);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return `[${value.constructor.name} of ${value.byteLength} bytes]`;
  }
  if (value instanceof Map) {
    return describeObject(Object.fromEntries([...value].map(([k, v]) => [String(k), v])), depth, walk);
  }
  if (value instanceof Set) return describeArray([...value], depth, walk);

  const out = describeObject(value as Record<string, unknown>, depth, walk);
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    // Not plain data (an `AbortSignal`, a client's own class): its type, then what it holds.
    return { $type: (value as { constructor?: { name?: string } }).constructor?.name ?? 'object', ...out };
  }
  return out;
}

function describeError(error: Error, depth: number, walk: Walk): ErrorDetail {
  const out: ErrorDetail = {
    name: scrub(String(error.name)),
    message: scrub(String(error.message)),
    stack: typeof error.stack === 'string' ? scrub(error.stack) : error.stack,
  };
  const fields = error as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(error)) {
    if (key === 'name' || key === 'message' || key === 'stack') continue;
    out[key] = describeField(key, fields[key], depth, walk);
  }
  return out;
}

function describeArray(list: readonly unknown[], depth: number, walk: Walk): unknown[] {
  // A header tuple list (`[['Authorization', 'Bearer …'], …]`) redacts like a header record.
  return list.map((item) =>
    Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' && isSecretKey(item[0])
      ? [item[0], REDACTED]
      : describe(item, depth + 1, walk),
  );
}

function describeObject(value: Record<string, unknown>, depth: number, walk: Walk): ErrorDetail {
  const out: ErrorDetail = {};
  for (const key of Object.keys(value)) out[key] = describeField(key, value[key], depth, walk);
  return out;
}

function describeField(key: string, value: unknown, depth: number, walk: Walk): unknown {
  if (key === 'requestInit' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    // A request's init: everything as usual but the body, a batch of documents — its length.
    const { body, ...rest } = value as Record<string, unknown>;
    const out = describe(rest, depth + 1, walk) as ErrorDetail;
    if (body !== undefined) out['body'] = bodyLength(body);
    return out;
  }
  return describe(value, depth + 1, walk, key);
}

function bodyLength(body: unknown): string {
  if (body === null) return '[no body]';
  if (typeof body === 'string') return `[body of ${body.length} chars]`;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return `[body of ${body.byteLength} bytes]`;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return `[body of ${body.size} bytes]`;
  return `[body: ${(body as { constructor?: { name?: string } }).constructor?.name ?? typeof body}]`;
}

function isHeaders(value: object): value is Headers {
  return typeof Headers !== 'undefined' && value instanceof Headers;
}

function isResponse(value: object): value is Response {
  return typeof Response !== 'undefined' && value instanceof Response;
}

function describeHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    out[k] = isSecretKey(k) ? REDACTED : scrub(v);
  });
  return out;
}

/**
 * The fields every failure line of the index sync carries at its top level, from the error (or,
 * for a batch of several failed tasks, its first member): where it happened and what Meilisearch
 * said, beside the full {@link describeSearchError} under `error`. What Meilisearch said is the
 * failed task's `error` object, or — for a request it refused over HTTP (`MeilisearchApiError`) —
 * the response body, which has the same shape (`message`, `code`, `type`, `link`). The error's
 * `cause` is logged once, inside `error`.
 */
export function searchErrorFields(error: unknown): {
  indexUid: unknown;
  taskUid: unknown;
  meilisearchError: unknown;
  error: unknown;
} {
  const first =
    error instanceof AggregateError && error.errors.length > 0 ? (error.errors[0] as unknown) : error;
  const fields = (first !== null && typeof first === 'object' ? first : {}) as Record<string, unknown>;
  const taskError = fields['meilisearchError'];
  const apiBody = first instanceof Error && first.name === 'MeilisearchApiError' ? first.cause : undefined;
  const said = taskError ?? apiBody;
  return {
    indexUid: fields['indexUid'] ?? null,
    taskUid: fields['taskUid'] ?? null,
    meilisearchError: said === undefined || said === null ? null : describeSearchError(said),
    error: describeSearchError(error),
  };
}
