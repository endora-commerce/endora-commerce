import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';

/**
 * What one answer of `GET /api/v1/storefront/url-redirects/map` means
 * (`specs/213-url-redirects/contracts/storefront-map.md` §1, research R-7), as the middleware's map
 * reader (`redirect-map.ts`) reads it. The storefront's own sitemap, which read the map too, is gone:
 * the backend builds the sitemap and filters it itself (`specs/217-sitemap-index/`).
 *
 * | The backend said | Kind | The middleware |
 * | --- | --- | --- |
 * | `200` and a format-1 map | `map` | replaces its copy |
 * | `304` | `unchanged` | keeps its copy |
 * | `503` with code `MODULE_DISABLED` | `absent` | drops its copy: off means absent |
 * | `200` and a map of another format version | `absent` | drops its copy |
 * | anything else — `404`, `5xx`, a `503` without the code, an unreadable body | `unreadable` | keeps its copy |
 *
 * The map is checked with {@link isCompiledRedirectMap}, a hand-written guard held equal to the
 * contract's `compiledRedirectMapSchema` by `test/redirects/redirect-map.test.ts`, because this file is
 * in the middleware bundle and carries no validation library (research R-2).
 */
export type RedirectMapAnswer =
  | { readonly kind: 'map'; readonly map: CompiledRedirectMap }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'absent'; readonly reason: 'module_disabled' | 'format_version' }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** The answer `status` and the parsed `body` (or `null` when it did not parse) mean. */
export function redirectMapAnswer(status: number, body: unknown): RedirectMapAnswer {
  if (status === 304) return { kind: 'unchanged' };
  if (status === 503 && errorCode(body) === 'MODULE_DISABLED') return { kind: 'absent', reason: 'module_disabled' };
  if (status !== 200) return { kind: 'unreadable', reason: `HTTP ${status}` };
  const data = isRecord(body) ? body['data'] : undefined;
  if (isRecord(data) && 'formatVersion' in data && data['formatVersion'] !== 1) {
    return { kind: 'absent', reason: 'format_version' };
  }
  if (!isCompiledRedirectMap(data)) return { kind: 'unreadable', reason: 'the answer is not a redirect map' };
  return { kind: 'map', map: data };
}

function errorCode(body: unknown): unknown {
  if (!isRecord(body)) return undefined;
  const error = body['error'];
  return isRecord(error) ? error['code'] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => key in value);
}

const arrayOf =
  <T>(item: (v: unknown) => v is T) =>
  (value: unknown): value is T[] =>
    Array.isArray(value) && value.every(item);

const isString = (v: unknown): v is string => typeof v === 'string';
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isTargetIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= -1;
const isStatus = (v: unknown): v is number => v === 301 || v === 302 || v === 307 || v === 308 || v === 410;
const isQueryCode = (v: unknown): v is number => v === 0 || v === 1 || v === 2;
const isLanguage = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isPair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && isString(v[0]) && isString(v[1]);

function recordOf<T>(value: unknown, item: (v: unknown) => v is T): boolean {
  if (!isRecord(value)) return false;
  for (const key in value) {
    if (!item(value[key])) return false;
  }
  return true;
}

const MAP_KEYS = [
  'formatVersion',
  'channelId',
  'revision',
  'caseSensitive',
  'notFoundLog',
  'allowedHosts',
  'languages',
  'targets',
  'rules',
  'exact',
  'queryConditions',
  'prefixes',
  'patterns',
  'patternSources',
] as const;
const RULE_KEYS = ['id', 'status', 'target', 'language', 'query', 'keepRemainder'] as const;

/**
 * Whether `value` is a public map exactly as `compiledRedirectMapSchema` accepts it: strict about
 * every member — no unknown member, so a map carrying the lazy set's `entityTargets` is refused.
 */
export function isCompiledRedirectMap(value: unknown): value is CompiledRedirectMap {
  if (!isRecord(value) || !hasExactly(value, 'automatic' in value ? [...MAP_KEYS, 'automatic'] : MAP_KEYS)) return false;
  if (value['formatVersion'] !== 1 || !isString(value['channelId']) || !isIndex(value['revision'])) return false;
  if (!isBoolean(value['caseSensitive']) || !isBoolean(value['notFoundLog'])) return false;
  if (!arrayOf(isString)(value['allowedHosts']) || !arrayOf(isString)(value['languages'])) return false;
  if (!arrayOf(isString)(value['targets'])) return false;
  const rules = value['rules'];
  if (!isRecord(rules) || !hasExactly(rules, RULE_KEYS)) return false;
  if (
    !arrayOf(isString)(rules['id']) ||
    !arrayOf(isStatus)(rules['status']) ||
    !arrayOf(isTargetIndex)(rules['target']) ||
    !arrayOf(isLanguage)(rules['language']) ||
    !arrayOf(isQueryCode)(rules['query']) ||
    !arrayOf(isBoolean)(rules['keepRemainder'])
  ) {
    return false;
  }
  const indexes = arrayOf(isIndex);
  return (
    (value['automatic'] === undefined || indexes(value['automatic'])) &&
    recordOf(value['exact'], indexes) &&
    recordOf(value['queryConditions'], arrayOf(isPair)) &&
    recordOf(value['prefixes'], indexes) &&
    recordOf(value['patterns'], indexes) &&
    recordOf(value['patternSources'], isString)
  );
}
