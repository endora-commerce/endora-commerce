/**
 * A value logged as it arrived — an announcement that did not parse — kept whole where it is
 * small and bounded where it is not (spec 202, review checkpoint 5).
 *
 * User rule: never reduce logged detail except redacting real secrets and capping absurd sizes
 * with an explicit marker. So nothing here drops a field in silence:
 *
 *  - **secrets** — the value under a key named `authorization`, `proxy-authorization`,
 *    `x-api-key`, `api-key`, `api_key`, `apikey`, `cookie`, `set-cookie`, `token`, `password`,
 *    `secret` or `access_token` (any case) is `[redacted]`; in every string, the userinfo of a URL,
 *    the value of an `apiKey`, `api_key`, `token`, `access_token`, `password` or `secret` query
 *    parameter, and the token after `Bearer `;
 *  - **a long string** — cut at 8 KB, ending `…[truncated N chars]`;
 *  - **depth** — past 8 levels, `[nested too deep]`, never `String(value)`, which could print a
 *    secret not yet redacted;
 *  - **the whole value** — past 8 KB once serialised (50 000 short channel ids are each short),
 *    the serialised text cut at 8 KB with the same marker, in place of the structure.
 *
 * The same rules as `mod-search`'s `describeSearchError` (`search-error-detail.ts`), which
 * `catalog` may not import: a module reaches another only through `@endora-commerce/contracts`.
 * Plain data, errors, arrays, maps, sets, URLs and dates are described as such; any other object
 * as `{ $type, …its own fields }`; a header tuple list redacts like a header record.
 */

export const LOG_VALUE_MAX_STRING = 8_192;
export const LOG_VALUE_MAX_DEPTH = 8;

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

/** `scheme://user:password@host` → `scheme://[redacted]@host`. */
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@?#]+@/gi;
/** `?apiKey=…`, `&api_key=…`, `&token=…`, `&access_token=…`, `&password=…`, `&secret=…` → the value redacted. */
const URL_SECRET_PARAM = /([?&](?:api[-_]?key|access_token|token|password|secret)=)[^&#\s"'<>]*/gi;
/** `Bearer <token>` anywhere in a string. */
const BEARER = /\b(bearer\s+)[A-Za-z0-9\-._~+/]*[A-Za-z0-9\-_~+/]=*/gi;

function cap(text: string): string {
  if (text.length <= LOG_VALUE_MAX_STRING) return text;
  return `${text.slice(0, LOG_VALUE_MAX_STRING)}…[truncated ${text.length - LOG_VALUE_MAX_STRING} chars]`;
}

function scrub(text: string): string {
  return cap(
    text
      .replace(URL_USERINFO, `$1${REDACTED}@`)
      .replace(URL_SECRET_PARAM, `$1${REDACTED}`)
      .replace(BEARER, `$1${REDACTED}`),
  );
}

/** `value` described for a log line: redacted, depth-capped, and at most 8 KB serialised (else a marked string). */
export function boundedLogValue(value: unknown): unknown {
  const described = describe(value, 0, new WeakSet());
  if (described === null || typeof described !== 'object') return described;
  const text = JSON.stringify(described);
  return text.length <= LOG_VALUE_MAX_STRING ? described : cap(text);
}

function describeList(list: readonly unknown[], depth: number, ancestors: WeakSet<object>): unknown[] {
  // A header tuple list (`[['Cookie', '…'], …]`) redacts like a header record.
  return list.map((item) =>
    Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' && SECRET_KEYS.has(item[0].toLowerCase())
      ? [item[0], REDACTED]
      : describe(item, depth + 1, ancestors),
  );
}

function describe(value: unknown, depth: number, ancestors: WeakSet<object>, key?: string): unknown {
  if (key !== undefined && SECRET_KEYS.has(key.toLowerCase()) && value !== undefined && value !== null) return REDACTED;
  if (typeof value === 'string') return scrub(value);
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  if (typeof value === 'symbol') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (depth > LOG_VALUE_MAX_DEPTH) return '[nested too deep]';
  if (ancestors.has(value)) return '[circular]';
  ancestors.add(value);
  try {
    if (value instanceof Error) {
      const out: Record<string, unknown> = {
        name: scrub(String(value.name)),
        message: scrub(String(value.message)),
        stack: typeof value.stack === 'string' ? scrub(value.stack) : value.stack,
      };
      const fields = value as unknown as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(value)) {
        if (name !== 'name' && name !== 'message' && name !== 'stack') {
          out[name] = describe(fields[name], depth + 1, ancestors, name);
        }
      }
      return out;
    }
    if (Array.isArray(value)) return describeList(value, depth, ancestors);
    if (value instanceof Set) return describeList([...value], depth, ancestors);
    if (value instanceof URL) return scrub(value.href);
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
    const isMap = value instanceof Map;
    const entries: Iterable<[string, unknown]> = isMap
      ? [...value].map(([k, v]) => [String(k), v] as [string, unknown])
      : Object.entries(value);
    const out: Record<string, unknown> = {};
    for (const [name, field] of entries) out[name] = describe(field, depth + 1, ancestors, name);
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (isMap || prototype === Object.prototype || prototype === null) return out;
    // Not plain data: its type, then what it holds — never a silent `{}`.
    return { $type: (value as { constructor?: { name?: string } }).constructor?.name ?? 'object', ...out };
  } finally {
    ancestors.delete(value);
  }
}
