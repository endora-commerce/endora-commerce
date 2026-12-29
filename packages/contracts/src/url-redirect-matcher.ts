/**
 * The URL redirect matcher — `specs/213-url-redirects/contracts/storefront-map.md` §2 – §4.0,
 * research R-4, R-5, R-6, R-10, R-18, R-21.
 *
 * **Pure and synchronous, and importable by the storefront middleware.** This file imports
 * nothing — no `zod`, no other contracts file, no `node:` module — and reads no `process`,
 * `fetch` or platform value (`url-redirect-matcher.purity.test.ts`). It uses only what every
 * JavaScript runtime the storefront runs in provides: `URL`, `TextEncoder`, `TextDecoder`.
 *
 * **No regular expression is ever built from map data** (ruling OQ-2). Patterns are segment
 * patterns — literal segments, `*` for exactly one segment (optionally with literal text around
 * it inside the segment) and a trailing `**` — matched segment by segment with no backtracking,
 * so a match is linear in the request's segments and nothing in it can be made super-linear by
 * whoever wrote a rule.
 *
 * One function answers for the storefront middleware, both sitemaps, the import dry run, the
 * graph check and the tester, so they cannot disagree about what a rule does.
 */

// ---------------------------------------------------------------------------
// The compiled map (format version 1)
// ---------------------------------------------------------------------------

/** The status a redirect rule answers with; `410` answers "gone". */
export type RedirectStatus = 301 | 302 | 307 | 308 | 410;
/** The statuses a redirect (not a "gone") answers with. */
export type RedirectMoveStatus = 301 | 302 | 307 | 308;
/** How a rule matches its source. */
export type RedirectMatchType = 'exact' | 'prefix' | 'pattern';
/** What a rule does with the request's query string (FR-011). */
export type RedirectQueryHandling = 'ignore' | 'pass' | 'match';

/** `rules.query` codes of the compiled map. */
export const QUERY_HANDLING_CODES: Readonly<Record<RedirectQueryHandling, 0 | 1 | 2>> = {
  ignore: 0,
  pass: 1,
  match: 2,
};

/** An entity a lazy-set rule targets; the backend asks its owner for the visitor's address. */
export interface RedirectEntityTarget {
  readonly entityType: string;
  readonly entityId: string;
}

/**
 * One channel's rules as the storefront applies them (§2). The columnar rule table is in the
 * total order of §3.1, so the rule that wins a request is the matching rule with the lowest index.
 */
export interface CompiledRedirectMap {
  readonly formatVersion: 1;
  readonly channelId: string;
  /** Changes only when the public payload's hash changes. */
  readonly revision: number;
  readonly caseSensitive: boolean;
  /** `url_redirects.not_found_log_enabled` for this channel. */
  readonly notFoundLog: boolean;
  /** Hosts an absolute target may name (research R-6). */
  readonly allowedHosts: readonly string[];
  /** The channel's languages, for language-scoped keys. */
  readonly languages: readonly string[];
  /** Distinct target templates (a path or an `https://` URL), index-addressed. */
  readonly targets: readonly string[];
  readonly rules: {
    readonly id: readonly string[];
    readonly status: readonly number[];
    /** Index into `targets`, `-1` for a 410 rule or an entity target of the lazy set. */
    readonly target: readonly number[];
    /** `null` = a rule on the address as the browser sends it. */
    readonly language: readonly (string | null)[];
    /** 0 ignore · 1 pass · 2 match. */
    readonly query: readonly number[];
    readonly keepRemainder: readonly boolean[];
  };
  /** Key → rule indexes in ascending (§3.1) order. Key = normalised path, or language-keyed. */
  readonly exact: Readonly<Record<string, readonly number[]>>;
  /** Rule index → the parameters a `match` rule requires. */
  readonly queryConditions: Readonly<Record<number, readonly (readonly [string, string])[]>>;
  /** Normalised prefix (raw or language-keyed) → rule indexes. */
  readonly prefixes: Readonly<Record<string, readonly number[]>>;
  /** First literal segment (raw or language-keyed) → rule indexes. */
  readonly patterns: Readonly<Record<string, readonly number[]>>;
  /** Rule index → normalised pattern. */
  readonly patternSources: Readonly<Record<number, string>>;
  /**
   * Indexes, ascending, of the rules the module wrote itself when a page moved. Such a rule is taken
   * back the moment a page returns to its source, so the storefront checks the map before it
   * answers one and lets no cache keep the answer. Absent when there is none.
   */
  readonly automatic?: readonly number[];
  /** Lazy set only — never in the public payload: rule index → the entity to ask about. */
  readonly entityTargets?: Readonly<Record<number, RedirectEntityTarget>>;
}

/** The request the matcher is asked about. */
export interface RedirectRequest {
  /** The pathname as received. */
  readonly rawPath: string;
  /** `'?a=b'` or `''`. */
  readonly search: string;
  /** From the storefront's locale parse; `null` when the address carries no language. */
  readonly language: { readonly code: string; readonly logicalPath: string; readonly prefix: string } | null;
}

/** What the matcher answers when a rule applies. */
export type RedirectDecision =
  | {
      readonly kind: 'redirect';
      readonly ruleId: string;
      readonly status: RedirectMoveStatus;
      readonly location: string;
      /** Present on an automatic rule's answer only ({@link CompiledRedirectMap.automatic}). */
      readonly automatic?: true;
    }
  | { readonly kind: 'gone'; readonly ruleId: string }
  | {
      readonly kind: 'entity';
      readonly ruleId: string;
      readonly status: RedirectMoveStatus;
      readonly entityType: string;
      readonly entityId: string;
      readonly languageCode: string | null;
      /** The part of the path after a `keepRemainder` prefix, without a leading `/`; `''` when none. */
      readonly remainder: string;
      /** The query to carry over, composed per the rule's query handling: `'?…'` or `''`. */
      readonly search: string;
    };

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The longest source a rule may have, as typed (FR-013). */
export const MAX_SOURCE_LENGTH = 2048;
/** The longest canonical query key a rule stores (`url_redirect_rules.source_query_key`). */
export const MAX_SOURCE_QUERY_KEY_LENGTH = 512;
/** The most wildcards one pattern may hold (FR-009). */
export const MAX_PATTERN_WILDCARDS = 8;

/**
 * Technical storefront addresses no rule may name and the matcher never matches: each address
 * and everything below it (§3).
 */
export const PROTECTED_PATHS: readonly string[] = [
  '/api',
  '/_next',
  '/robots.txt',
  '/sitemap.xml',
  // Spec 217 — the route the sitemap's files are rewritten to; the files themselves are below.
  '/seo-sitemaps',
  '/llms.txt',
  '/manifest.webmanifest',
  '/auth/federated',
  '/service-unavailable',
  '/gone',
];

/**
 * The storefront areas a buyer cannot do without, by their first path segment: no rule may start in
 * one and the matcher never matches there, whatever `cms.reserved_slug_segments` holds. That setting
 * adds the deployment's own areas; it is empty on a fresh installation.
 *
 * Deliberately not every segment the storefront serves: `catalog`, `search` or `orders` are addresses
 * a shop moving from another platform has to redirect. A storefront test holds every entry to a route
 * of the storefront.
 */
export const PROTECTED_STOREFRONT_SEGMENTS: readonly string[] = [
  'account',
  'api',
  'auth',
  'cart',
  'checkout',
  'consent',
  'invitations',
  'login',
  'newsletter',
  'organization',
  'paid-orders',
  'password-reset',
  // Spec 225 — `/q/<code>`, what a printed QR code of a file holds: a rule there would break prints.
  'q',
  'quote-request',
  'quote-requests',
  'register',
  'register-customer',
  'session-expired',
  'verify',
  'withdraw',
];

/**
 * Spec 217 — a sitemap file at the storefront's root (`/sitemap-products-3.xml`), protected like
 * `/sitemap.xml`. `SITEMAP_FILE_NAME_RE` of `seo-sitemap.ts`, spelled out because this file imports
 * nothing; a test holds the two equal.
 */
export const PROTECTED_SITEMAP_FILE_RE = /^sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\.xml$/;

/** Query parameters that survive the `ignore` handling (FR-011). `utm_*` is a prefix. */
export const TRACKING_PARAMETERS: readonly string[] = ['utm_*', 'gclid', 'fbclid', 'msclkid'];

/** The first logical segments of the storefront's entity-addressed areas, never excluded from the not-found log. */
export const ENTITY_ADDRESSED_SEGMENTS: readonly string[] = ['p', 'c'];

/**
 * What separates a language code from a logical path in a language-keyed map key. The byte is
 * built rather than written, so the source file holds no raw NUL (`check:nul-bytes`).
 */
export const LANGUAGE_KEY_SEPARATOR = String.fromCharCode(0);

// ---------------------------------------------------------------------------
// Normalisation (research R-5)
// ---------------------------------------------------------------------------

const HEX = '0123456789ABCDEF';

/**
 * UTF-8 by hand: this package compiles with no DOM and no Node types, and the matcher may not
 * depend on either runtime's globals beyond the language itself.
 */
function utf8Bytes(codePoint: number): number[] {
  if (codePoint < 0x80) return [codePoint];
  if (codePoint < 0x800) return [0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f)];
  if (codePoint < 0x10000) {
    return [0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f)];
  }
  return [
    0xf0 | (codePoint >> 18),
    0x80 | ((codePoint >> 12) & 0x3f),
    0x80 | ((codePoint >> 6) & 0x3f),
    0x80 | (codePoint & 0x3f),
  ];
}

/** Strict UTF-8 decoding: `null` on a truncated, overlong, surrogate or out-of-range sequence. */
function utf8Decode(bytes: readonly number[]): string | null {
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const first = bytes[i] ?? 0;
    let codePoint: number;
    let length: number;
    let min: number;
    if (first < 0x80) {
      out += String.fromCharCode(first);
      i++;
      continue;
    } else if ((first & 0xe0) === 0xc0) {
      codePoint = first & 0x1f;
      length = 2;
      min = 0x80;
    } else if ((first & 0xf0) === 0xe0) {
      codePoint = first & 0x0f;
      length = 3;
      min = 0x800;
    } else if ((first & 0xf8) === 0xf0) {
      codePoint = first & 0x07;
      length = 4;
      min = 0x10000;
    } else {
      return null;
    }
    if (i + length > bytes.length) return null;
    for (let k = 1; k < length; k++) {
      const next = bytes[i + k] ?? 0;
      if ((next & 0xc0) !== 0x80) return null;
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (codePoint < min || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return null;
    out += String.fromCodePoint(codePoint);
    i += length;
  }
  return out;
}

function isUnreserved(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0x5f || // _
    code === 0x7e // ~
  );
}

function hexValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

/** Percent-decodes `text` as UTF-8; `null` on a broken escape or invalid UTF-8. */
export function percentDecode(text: string): string | null {
  if (!text.includes('%')) return text;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x25) {
      if (i + 2 >= text.length) return null;
      const high = hexValue(text.charCodeAt(i + 1));
      const low = hexValue(text.charCodeAt(i + 2));
      if (high < 0 || low < 0) return null;
      bytes.push(high * 16 + low);
      i += 2;
    } else if (code < 0x80) {
      bytes.push(code);
    } else {
      // A raw non-ASCII character: take its UTF-8 bytes (surrogate pairs included); a lone
      // surrogate is not a character and does not decode.
      const codePoint = text.codePointAt(i) ?? code;
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) return null;
      for (const byte of utf8Bytes(codePoint)) bytes.push(byte);
      if (codePoint > 0xffff) i++;
    }
  }
  return utf8Decode(bytes);
}

/** Encodes a decoded segment canonically: RFC 3986 unreserved characters plain, the rest `%XX`. */
export function percentEncodeSegment(decoded: string): string {
  let out = '';
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code < 0x80) {
      out += isUnreserved(code) ? decoded[i] : `%${HEX[code >> 4]}${HEX[code & 15]}`;
      continue;
    }
    const codePoint = decoded.codePointAt(i) ?? code;
    if (codePoint > 0xffff) i++;
    for (const byte of utf8Bytes(codePoint)) {
      out += `%${HEX[byte >> 4]}${HEX[byte & 15]}`;
    }
  }
  return out;
}

/** A path split, decoded, checked and re-encoded — the matcher's view of an address. */
export interface NormalizedPath {
  /** Canonical segments, case-folded unless the channel is case-sensitive. */
  readonly folded: readonly string[];
  /** The same segments in the visitor's spelling — what a capture substitutes. */
  readonly preserved: readonly string[];
}

/** Splits a path on `/` and `\` (repeated separators collapse; ruling R1). */
function rawSegments(path: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i <= path.length; i++) {
    const code = i < path.length ? path.charCodeAt(i) : 0x2f;
    if (code === 0x2f || code === 0x5c) {
      if (i > start) out.push(path.slice(start, i));
      start = i + 1;
    }
  }
  return out;
}

/**
 * One spelling of a decoded text: a letter written as a base letter and a combining mark (`e` +
 * U+0301) becomes the composed letter (`é`), so the two ways of writing one address compare equal.
 * Case-folded unless `caseSensitive`; composed again after folding, which can leave a pair that has a
 * composed letter only in lower case (`J` + U+030C).
 */
function oneSpelling(decoded: string, caseSensitive: boolean): string {
  const composed = decoded.normalize('NFC');
  return caseSensitive ? composed : composed.toLowerCase().normalize('NFC');
}

/**
 * Normalises a request path (research R-5): path only, percent-decoded and re-encoded in one
 * canonical spelling (accented letters composed, {@link oneSpelling}), repeated slashes and backslashes collapsed, the trailing slash dropped,
 * case-folded unless `caseSensitive`. `null` — no match — on invalid encoding or a `.`/`..`
 * segment.
 */
export function normalizeRequestPath(rawPath: string, options: { readonly caseSensitive: boolean }): NormalizedPath | null {
  const cut = firstIndexOf(rawPath, '?', '#');
  const path = cut < 0 ? rawPath : rawPath.slice(0, cut);
  const folded: string[] = [];
  const preserved: string[] = [];
  for (const raw of rawSegments(path)) {
    const decoded = percentDecode(raw);
    if (decoded === null || decoded === '.' || decoded === '..') return null;
    if (hasControlCharacter(decoded)) return null;
    const kept = percentEncodeSegment(oneSpelling(decoded, true));
    preserved.push(kept);
    folded.push(options.caseSensitive ? kept : percentEncodeSegment(oneSpelling(decoded, false)));
  }
  return { folded, preserved };
}

/** The `/`-joined form of normalised segments (`/` for none). */
export function joinSegments(segments: readonly string[]): string {
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

function firstIndexOf(text: string, a: string, b: string): number {
  const i = text.indexOf(a);
  const j = text.indexOf(b);
  if (i < 0) return j;
  if (j < 0) return i;
  return Math.min(i, j);
}

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A query parameter, canonically encoded (keys case-sensitive). */
export type QueryPair = readonly [string, string];

function normalizeQueryComponent(text: string): string | null {
  const decoded = percentDecode(text);
  return decoded === null ? null : percentEncodeSegment(oneSpelling(decoded, true));
}

/** Parses `'?a=b&c'` (or `'a=b'`) into canonically encoded pairs, in request order, keeping the raw pieces. */
function parseQuery(search: string): { pairs: QueryPair[]; raw: string[] } {
  const text = search.startsWith('?') ? search.slice(1) : search;
  const pairs: QueryPair[] = [];
  const raw: string[] = [];
  if (text === '') return { pairs, raw };
  for (const piece of text.split('&')) {
    if (piece === '') continue;
    const eq = piece.indexOf('=');
    const key = normalizeQueryComponent(eq < 0 ? piece : piece.slice(0, eq));
    const value = normalizeQueryComponent(eq < 0 ? '' : piece.slice(eq + 1));
    if (key === null || value === null || key === '') continue;
    pairs.push([key, value]);
    raw.push(piece);
  }
  return { pairs, raw };
}

/** The canonical string of a `match` source's query — part of the rule's natural key. */
export function canonicalQueryKey(pairs: readonly QueryPair[]): string {
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function comparePairs(a: QueryPair, b: QueryPair): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  return 0;
}

/** Whether a query parameter is one the `ignore` handling keeps (FR-011). */
export function isTrackingParameter(encodedKey: string): boolean {
  const key = percentDecode(encodedKey) ?? encodedKey;
  for (const entry of TRACKING_PARAMETERS) {
    if (entry.endsWith('*') ? key.startsWith(entry.slice(0, -1)) : key === entry) return true;
  }
  return false;
}

/** Why a source cannot be normalised (FR-013, R-4). */
export type SourceProblem =
  | { readonly code: 'URL_REDIRECT_SOURCE_INVALID'; readonly reason: string }
  | { readonly code: 'URL_REDIRECT_SOURCE_PROTECTED'; readonly segment: string }
  | { readonly code: 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED'; readonly token: string }
  | { readonly code: 'URL_REDIRECT_PATTERN_INVALID'; readonly reason: string };

/** A source in its normalised form: the path (or pattern) and, for `match`, its query condition. */
export interface NormalizedSource {
  readonly path: string;
  readonly segments: readonly string[];
  /** Sorted pairs of a `match` source; empty otherwise. */
  readonly query: readonly QueryPair[];
  /** `canonicalQueryKey(query)`. */
  readonly queryKey: string;
  /** Patterns only: the number of `$n` captures the pattern produces. */
  readonly captureCount: number;
}

/**
 * Normalises a source as typed or imported (FR-013, R-4, R-5). A pattern keeps `*` and `**`;
 * in an exact or prefix source a `*` is literal. A query is accepted only for `match`.
 */
export function normalizeSource(
  source: string,
  options: {
    readonly matchType: RedirectMatchType;
    readonly queryHandling: RedirectQueryHandling;
    readonly caseSensitive: boolean;
  },
): { readonly ok: true; readonly source: NormalizedSource } | { readonly ok: false; readonly problem: SourceProblem } {
  const invalid = (reason: string) => ({ ok: false as const, problem: { code: 'URL_REDIRECT_SOURCE_INVALID' as const, reason } });
  const trimmed = source.trim();
  if (trimmed === '') return invalid('empty');
  if (trimmed.length > MAX_SOURCE_LENGTH) return invalid('too_long');
  const regex = looksLikeRegex(trimmed);
  if (regex !== null) return { ok: false, problem: { code: 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED', token: regex.token } };
  if (!trimmed.startsWith('/')) return invalid('not_a_path');
  if (trimmed.includes('#')) return invalid('fragment');
  const q = trimmed.indexOf('?');
  const pathPart = q < 0 ? trimmed : trimmed.slice(0, q);
  const queryPart = q < 0 ? '' : trimmed.slice(q + 1);
  if (queryPart !== '' && options.queryHandling !== 'match') return invalid('query_without_match');
  if (options.queryHandling === 'match' && options.matchType !== 'exact') return invalid('match_requires_exact');

  const segments: string[] = [];
  let wildcards = 0;
  let captureCount = 0;
  const raws = rawSegments(pathPart);
  for (let index = 0; index < raws.length; index++) {
    const raw = raws[index] ?? '';
    if (options.matchType === 'pattern' && raw.includes('*')) {
      if (raw === '**') {
        if (index !== raws.length - 1) return patternInvalid('double_star_not_last');
        segments.push('**');
        wildcards++;
        captureCount++;
        continue;
      }
      const star = raw.indexOf('*');
      if (raw.indexOf('*', star + 1) >= 0) return patternInvalid('two_wildcards_in_segment');
      const before = normalizeLiteral(raw.slice(0, star), options.caseSensitive);
      const after = normalizeLiteral(raw.slice(star + 1), options.caseSensitive);
      if (before === null || after === null) return invalid('encoding');
      segments.push(`${before}*${after}`);
      wildcards++;
      captureCount++;
      continue;
    }
    const decoded = percentDecode(raw);
    if (decoded === null) return invalid('encoding');
    if (decoded === '.' || decoded === '..') return invalid('dot_segment');
    if (hasControlCharacter(decoded)) return invalid('control_character');
    segments.push(percentEncodeSegment(oneSpelling(decoded, options.caseSensitive)));
  }
  if (segments.length === 0) return invalid('root');
  if (options.matchType === 'pattern') {
    if (wildcards === 0) return patternInvalid('no_wildcard');
    if (wildcards > MAX_PATTERN_WILDCARDS) return patternInvalid('too_many_wildcards');
    if ((segments[0] ?? '').includes('*')) return patternInvalid('no_leading_literal');
  }
  const path = joinSegments(segments);
  if (isProtectedPath(segments) || isProtectedStorefrontArea(segments)) {
    return { ok: false, problem: { code: 'URL_REDIRECT_SOURCE_PROTECTED', segment: (segments[0] ?? '').toLowerCase() } };
  }
  let query: QueryPair[] = [];
  if (options.queryHandling === 'match') {
    query = parseQuery(queryPart).pairs.sort(comparePairs);
    if (query.length === 0) return invalid('match_without_query');
  }
  const queryKey = canonicalQueryKey(query);
  // Normalising percent-encodes, so the stored forms can outgrow the raw source (review item 2).
  if (path.length > MAX_SOURCE_LENGTH || queryKey.length > MAX_SOURCE_QUERY_KEY_LENGTH) return invalid('too_long');
  return { ok: true, source: { path, segments, query, queryKey, captureCount } };

  function patternInvalid(reason: string) {
    return { ok: false as const, problem: { code: 'URL_REDIRECT_PATTERN_INVALID' as const, reason } };
  }
}

function normalizeLiteral(text: string, caseSensitive: boolean): string | null {
  const decoded = percentDecode(text);
  if (decoded === null || hasControlCharacter(decoded)) return null;
  return percentEncodeSegment(oneSpelling(decoded, caseSensitive));
}

/** Whether normalised segments are a technical address or below one (§3). */
export function isProtectedPath(segments: readonly string[]): boolean {
  if (segments.length === 1 && PROTECTED_SITEMAP_FILE_RE.test((segments[0] ?? '').toLowerCase())) return true;
  for (const protectedPath of PROTECTED_PATHS) {
    const parts = protectedPath.slice(1).split('/');
    if (segments.length < parts.length) continue;
    let all = true;
    for (let i = 0; i < parts.length; i++) {
      if ((segments[i] ?? '').toLowerCase() !== parts[i]) {
        all = false;
        break;
      }
    }
    if (all) return true;
  }
  return false;
}

/**
 * Whether normalised segments, any language prefix removed first, are in one of
 * {@link PROTECTED_STOREFRONT_SEGMENTS}. Kept apart from {@link isProtectedPath}, which also decides
 * what a canonical address may name.
 */
export function isProtectedStorefrontArea(segments: readonly string[]): boolean {
  return PROTECTED_STOREFRONT_SEGMENTS.includes((segments[0] ?? '').toLowerCase());
}

/**
 * Whether no rule may answer a request: its raw path is a technical address, or the path or its
 * logical form is in a protected storefront area. A prefix or pattern rule can cover such an area
 * from above (`/pl/**`), so this is asked of every request and not only of a rule's source.
 */
function isProtectedRequest(raw: NormalizedPath, logical: NormalizedPath | null): boolean {
  return isProtectedPath(raw.folded) || isProtectedStorefrontArea(raw.folded) || (logical !== null && isProtectedStorefrontArea(logical.folded));
}

// ---------------------------------------------------------------------------
// Regular-expression detection (ruling OQ-2, research R-4)
// ---------------------------------------------------------------------------

/**
 * The first token of `source` that only a regular expression would write, or `null`. A literal
 * character from that set in a real address is written percent-encoded (`%28`, `%5B`, `%24`), so
 * `/a%28b%29`, `/a+b`, `/a$b` and `/price%24` are addresses while `^/a`, `/a$`, `/a/.*`, `/a\d+`,
 * `/(a|b)`, `/[a-z]`, `/a{2}` and `(?i)` are refused.
 */
export function looksLikeRegex(source: string): { readonly token: string } | null {
  if (source.startsWith('^')) return { token: '^' };
  const checks: readonly string[] = ['(?', '.*', '.+', '\\d', '\\w', '\\s', '\\.', '\\/', '\\D', '\\W', '\\S'];
  for (const token of checks) if (source.includes(token)) return { token };
  const open = source.indexOf('[');
  if (open >= 0 && source.indexOf(']', open + 1) > open) return { token: source.slice(open, source.indexOf(']', open + 1) + 1) };
  const quantifier = findQuantifier(source);
  if (quantifier !== null) return { token: quantifier };
  const group = findAlternationGroup(source);
  if (group !== null) return { token: group };
  // A `$` ends a regular expression; inside an address it is a literal character.
  const pathEnd = source.indexOf('?') < 0 ? source.length : source.indexOf('?');
  if (pathEnd > 0 && source[pathEnd - 1] === '$' && source[pathEnd - 2] !== '\\') return { token: '$' };
  return null;
}

function findQuantifier(source: string): string | null {
  for (let i = source.indexOf('{'); i >= 0; i = source.indexOf('{', i + 1)) {
    let j = i + 1;
    let digits = 0;
    while (j < source.length && isDigit(source.charCodeAt(j))) {
      j++;
      digits++;
    }
    if (digits === 0) continue;
    if (source[j] === ',') {
      j++;
      while (j < source.length && isDigit(source.charCodeAt(j))) j++;
    }
    if (source[j] === '}') return source.slice(i, j + 1);
  }
  return null;
}

function findAlternationGroup(source: string): string | null {
  for (let i = source.indexOf('('); i >= 0; i = source.indexOf('(', i + 1)) {
    const close = source.indexOf(')', i + 1);
    if (close < 0) return null;
    const inner = source.slice(i + 1, close);
    if (inner.includes('|')) return source.slice(i, close + 1);
  }
  return null;
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

// ---------------------------------------------------------------------------
// Target validation (research R-6, FR-019 – FR-021)
// ---------------------------------------------------------------------------

/**
 * Whether `target` may be sent in a `Location` header: a path starting with `/` and not `//` or
 * `/\`, with no `.` or `..` segment (see {@link pathHasDotSegment}), no backslash and no control
 * character; or an `https://` address on port 443, with no user-info, no IP literal, no such
 * segment and no path starting with `//`, whose host is in `allowedHosts`.
 *
 * Parsed by hand rather than with `URL`, which this package's type-check does not have. The host
 * must be IDNA ASCII already (the backend stores targets that way, through
 * `url.domainToASCII`): a host with any character outside `[a-z0-9.-]` — a Unicode spelling, a
 * percent-escape — is refused, so a homograph spelling can never equal an allowed host.
 */
export function validateTarget(target: string, allowedHosts: readonly string[]): boolean {
  return httpsTargetHost(target, allowedHosts) !== false;
}

/**
 * `null` for a valid path target, the host for a valid absolute target, `false` for anything
 * that may not be sent (see {@link validateTarget}).
 */
export function httpsTargetHost(target: string, allowedHosts: readonly string[]): string | null | false {
  if (target === '' || hasControlCharacter(target) || target.includes('\\')) return false;
  if (target.startsWith('/')) {
    if (target[1] === '/' || target[1] === '\\' || pathHasDotSegment(target)) return false;
    return null;
  }
  if (target.slice(0, 8).toLowerCase() !== 'https://') return false;
  const rest = target.slice(8);
  let end = rest.length;
  for (const stop of ['/', '?', '#']) {
    const at = rest.indexOf(stop);
    if (at >= 0 && at < end) end = at;
  }
  const authority = rest.slice(0, end);
  if (authority === '' || authority.includes('@') || authority.startsWith('[')) return false;
  const colon = authority.lastIndexOf(':');
  const host = (colon < 0 ? authority : authority.slice(0, colon)).toLowerCase();
  const port = colon < 0 ? '' : authority.slice(colon + 1);
  if (port !== '' && port !== '443') return false;
  // On the storefront's own host Next sends such a location as its bare path, where a dot segment
  // or a path starting with `//` names another site: neither is sent on any host.
  if (targetPath(target).startsWith('//') || pathHasDotSegment(target)) return false;
  if (host === '' || isIpLiteral(host)) return false;
  for (let i = 0; i < host.length; i++) {
    const code = host.charCodeAt(i);
    const ok = (code >= 0x61 && code <= 0x7a) || isDigit(code) || code === 0x2d || code === 0x2e;
    if (!ok) return false;
  }
  for (const allowed of allowedHosts) if (allowed.toLowerCase() === host) return host;
  return false;
}

/**
 * Whether the path of `target` has a `.` or `..` segment, plain or percent-encoded in either case
 * (`%2e`, `%2E`). The path is what comes before the `?` or `#` — of an `https://` address, what
 * follows its host. A browser resolves such a segment against the request's URL, so `/..//host/x`,
 * `/.//host`, `/%2e%2e//host` and `/a/..//host` all become `//host…`, which names another site.
 */
export function pathHasDotSegment(target: string): boolean {
  for (const segment of targetPath(target).split('/')) {
    const plain = segment.replace(/%2e/gi, '.');
    if (plain === '.' || plain === '..') return true;
  }
  return false;
}

/** The path of a path target or of an `https://` address: no authority, no query, no fragment. */
function targetPath(target: string): string {
  let rest = target;
  if (target.slice(0, 8).toLowerCase() === 'https://') {
    const authorityEnd = firstIndexOf(target.slice(8), '/', '?');
    const hash = target.indexOf('#', 8);
    const end = authorityEnd < 0 ? -1 : authorityEnd + 8;
    if (end < 0 || (hash >= 0 && hash < end)) return '';
    rest = target.slice(end);
  }
  const cut = firstIndexOf(rest, '?', '#');
  return cut < 0 ? rest : rest.slice(0, cut);
}

/** Whether a host name is an IPv4 or IPv6 literal. */
export function isIpLiteral(host: string): boolean {
  if (host.startsWith('[') || host.includes(':')) return true;
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => part !== '' && part.length <= 3 && [...part].every((c) => isDigit(c.charCodeAt(0))));
}

/** The number of the highest `$n` a target template names (`0` for none). */
export function highestCaptureReference(target: string): number {
  let highest = 0;
  for (let i = target.indexOf('$'); i >= 0; i = target.indexOf('$', i + 1)) {
    const code = target.charCodeAt(i + 1);
    if (code >= 0x31 && code <= 0x39) highest = Math.max(highest, code - 0x30);
  }
  return highest;
}

// ---------------------------------------------------------------------------
// The total order (§3.1)
// ---------------------------------------------------------------------------

/** A rule as the map builder reads it: its source already normalised for the channel. */
export interface RedirectRuleDescriptor {
  readonly id: string;
  /** `channel` — the rule names the request's channel; `all` — an all-channels rule. */
  readonly scope: 'channel' | 'all';
  readonly matchType: RedirectMatchType;
  /** Normalised path or pattern, case-folded unless the channel is case-sensitive. */
  readonly sourcePath: string;
  /** `match` only: the required parameters. */
  readonly sourceQuery: readonly QueryPair[];
  readonly languageCode: string | null;
  readonly status: RedirectStatus;
  readonly queryHandling: RedirectQueryHandling;
  readonly keepRemainder: boolean;
  /** ISO 8601. */
  readonly createdAt: string;
  /** The module wrote the rule itself when a page moved. */
  readonly automatic?: boolean;
  readonly target:
    | { readonly kind: 'path'; readonly path: string }
    | { readonly kind: 'url'; readonly url: string }
    | { readonly kind: 'entity'; readonly entityType: string; readonly entityId: string }
    | { readonly kind: 'none' };
}

function matchTypeRank(rule: RedirectRuleDescriptor): number {
  if (rule.matchType === 'exact') return rule.queryHandling === 'match' && rule.sourceQuery.length > 0 ? 0 : 1;
  return rule.matchType === 'pattern' ? 2 : 3;
}

/** Literal segments, wildcards and whether the pattern ends in `**`. */
export function patternShape(pattern: string): { literalSegments: number; wildcards: number; trailingDoubleStar: boolean } {
  const segments = pattern === '/' ? [] : pattern.slice(1).split('/');
  let literalSegments = 0;
  let wildcards = 0;
  for (const segment of segments) {
    if (segment.includes('*')) wildcards++;
    else literalSegments++;
  }
  return { literalSegments, wildcards, trailingDoubleStar: segments[segments.length - 1] === '**' };
}

function segmentCount(path: string): number {
  return path === '/' ? 0 : path.slice(1).split('/').length;
}

/**
 * The one total order of §3.1, steps 1 – 6 (step 0, the tier, is structural: the lazy set is
 * a separate map consulted only after the public one missed). Negative ⇒ `a` wins over `b`.
 */
export function compareRedirectRules(a: RedirectRuleDescriptor, b: RedirectRuleDescriptor): number {
  // 1. Scope.
  const scope = (a.scope === 'channel' ? 0 : 1) - (b.scope === 'channel' ? 0 : 1);
  if (scope !== 0) return scope;
  // 2. Match type.
  const type = matchTypeRank(a) - matchTypeRank(b);
  if (type !== 0) return type;
  // 3. Specificity within the type.
  const rank = matchTypeRank(a);
  if (rank === 0) {
    const params = b.sourceQuery.length - a.sourceQuery.length;
    if (params !== 0) return params;
  } else if (rank === 2) {
    const sa = patternShape(a.sourcePath);
    const sb = patternShape(b.sourcePath);
    if (sa.literalSegments !== sb.literalSegments) return sb.literalSegments - sa.literalSegments;
    if (sa.wildcards !== sb.wildcards) return sa.wildcards - sb.wildcards;
    if (sa.trailingDoubleStar !== sb.trailingDoubleStar) return sa.trailingDoubleStar ? 1 : -1;
    if (a.sourcePath.length !== b.sourcePath.length) return b.sourcePath.length - a.sourcePath.length;
  } else if (rank === 3) {
    const segments = segmentCount(b.sourcePath) - segmentCount(a.sourcePath);
    if (segments !== 0) return segments;
  }
  // 4. Addressing: a raw-path rule before a language rule.
  const addressing = (a.languageCode === null ? 0 : 1) - (b.languageCode === null ? 0 : 1);
  if (addressing !== 0) return addressing;
  // 5. Age.
  if (a.createdAt !== b.createdAt) return Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.createdAt < b.createdAt ? -1 : 1);
  // 6. Identity.
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Building a map
// ---------------------------------------------------------------------------

/** What a map is built from, beyond its rules. */
export interface RedirectMapHeader {
  readonly channelId: string;
  readonly revision: number;
  readonly caseSensitive: boolean;
  readonly notFoundLog: boolean;
  readonly allowedHosts: readonly string[];
  readonly languages: readonly string[];
}

/** The key a rule (or a request) is filed under: the path itself, or language-keyed. */
export function redirectMapKey(languageCode: string | null, path: string): string {
  return languageCode === null ? path : `${languageCode}${LANGUAGE_KEY_SEPARATOR}${path}`;
}

/** A stored source as {@link normalizeSource} spells it now: one stored in another spelling matches too. */
function composedSource(rule: RedirectRuleDescriptor): RedirectRuleDescriptor {
  const sourcePath = composed(rule.sourcePath);
  const sourceQuery = rule.sourceQuery.map(([key, value]) => [composed(key), composed(value)] as const);
  return { ...rule, sourcePath, sourceQuery };
}

/** An encoded path, pattern or query component with its accented letters composed; `/`, `*` and case as they are. */
function composed(encoded: string): string {
  if (!encoded.includes('%')) return encoded;
  return encoded
    .split('/')
    .map((segment) =>
      segment
        .split('*')
        .map((part) => {
          const decoded = percentDecode(part);
          return decoded === null ? part : percentEncodeSegment(oneSpelling(decoded, true));
        })
        .join('*'),
    )
    .join('/');
}

/**
 * Builds a compiled map from rule descriptors, in the total order of §3.1 whatever order they
 * arrive in. An `entity` target becomes an `entityTargets` entry (the lazy set); the caller
 * resolves the public map's entity targets to paths before it calls this.
 */
export function buildRedirectMap(header: RedirectMapHeader, rules: readonly RedirectRuleDescriptor[]): CompiledRedirectMap {
  const ordered = rules.map(composedSource).sort(compareRedirectRules);
  const targets: string[] = [];
  const targetIndex = new Map<string, number>();
  const id: string[] = [];
  const status: number[] = [];
  const target: number[] = [];
  const language: (string | null)[] = [];
  const query: number[] = [];
  const keepRemainder: boolean[] = [];
  const exact: Record<string, number[]> = {};
  const prefixes: Record<string, number[]> = {};
  const patterns: Record<string, number[]> = {};
  const patternSources: Record<number, string> = {};
  const queryConditions: Record<number, (readonly [string, string])[]> = {};
  const entityTargets: Record<number, RedirectEntityTarget> = {};
  const automatic: number[] = [];
  let hasEntity = false;

  ordered.forEach((rule, index) => {
    id.push(rule.id);
    status.push(rule.status);
    language.push(rule.languageCode);
    query.push(QUERY_HANDLING_CODES[rule.queryHandling]);
    keepRemainder.push(rule.matchType === 'prefix' && rule.keepRemainder);
    if (rule.automatic === true) automatic.push(index);
    let t = -1;
    if (rule.target.kind === 'path' || rule.target.kind === 'url') {
      const value = rule.target.kind === 'path' ? rule.target.path : rule.target.url;
      t = targetIndex.get(value) ?? -1;
      if (t < 0) {
        t = targets.length;
        targets.push(value);
        targetIndex.set(value, t);
      }
    } else if (rule.target.kind === 'entity') {
      entityTargets[index] = { entityType: rule.target.entityType, entityId: rule.target.entityId };
      hasEntity = true;
    }
    target.push(t);
    const file = (bucket: Record<string, number[]>, key: string) => {
      (bucket[key] ??= []).push(index);
    };
    if (rule.matchType === 'exact') {
      file(exact, redirectMapKey(rule.languageCode, rule.sourcePath));
      if (rule.queryHandling === 'match' && rule.sourceQuery.length > 0) {
        queryConditions[index] = rule.sourceQuery.map(([k, v]) => [k, v] as const);
      }
    } else if (rule.matchType === 'prefix') {
      file(prefixes, redirectMapKey(rule.languageCode, rule.sourcePath));
    } else {
      const first = rule.sourcePath.slice(1).split('/')[0] ?? '';
      file(patterns, redirectMapKey(rule.languageCode, first));
      patternSources[index] = rule.sourcePath;
    }
  });

  return {
    formatVersion: 1,
    channelId: header.channelId,
    revision: header.revision,
    caseSensitive: header.caseSensitive,
    notFoundLog: header.notFoundLog,
    allowedHosts: [...header.allowedHosts],
    languages: [...header.languages],
    targets,
    rules: { id, status, target, language, query, keepRemainder },
    exact,
    queryConditions,
    prefixes,
    patterns,
    patternSources,
    ...(automatic.length > 0 ? { automatic } : {}),
    ...(hasEntity ? { entityTargets } : {}),
  };
}

// ---------------------------------------------------------------------------
// Matching (§3.2)
// ---------------------------------------------------------------------------

const longestPrefixKey = new WeakMap<CompiledRedirectMap, number>();

function maxPrefixKeyLength(map: CompiledRedirectMap): number {
  let known = longestPrefixKey.get(map);
  if (known === undefined) {
    known = 0;
    for (const key of Object.keys(map.prefixes)) known = Math.max(known, key.length);
    longestPrefixKey.set(map, known);
  }
  return known;
}

interface Candidate {
  readonly index: number;
  readonly captures: readonly string[];
  /** Preserved segments after the prefix (prefix rules only). */
  readonly remainder: readonly string[];
  readonly languageRule: boolean;
}

/**
 * The decision for `request` under `map`, or `null` when no rule applies (§3.2). The winner is
 * the matching rule with the lowest index; its location is composed and re-checked with
 * {@link validateTarget} — a failing location answers `null`, never a redirect.
 */
export function matchRedirect(map: CompiledRedirectMap, request: RedirectRequest): RedirectDecision | null {
  if (map.formatVersion !== 1 || map.rules.id.length === 0) return null;
  const caseSensitive = map.caseSensitive;
  const raw = normalizeRequestPath(request.rawPath, { caseSensitive });
  if (raw === null) return null;
  const logical = request.language === null ? null : normalizeRequestPath(request.language.logicalPath, { caseSensitive });
  if (isProtectedRequest(raw, logical)) return null;
  const { pairs } = parseQuery(request.search);

  let best: Candidate | null = null;
  const consider = (candidate: Candidate | null) => {
    if (candidate !== null && (best === null || candidate.index < best.index)) best = candidate;
  };

  consider(probe(map, null, raw, pairs));
  if (request.language !== null && logical !== null) consider(probe(map, request.language.code, logical, pairs));
  const winner: Candidate | null = best;
  if (winner === null) return null;
  return decide(map, request, winner);
}

/**
 * Every rule of `map` that, alone in a map of its own, would answer `request` — not only the one
 * {@link matchRedirect} picks: each rule whose source matches and whose answer the map allows.
 * The graph check asks this of one map of every rule a change touches, where it would otherwise
 * build one map per rule (`specs/213-url-redirects/` T082). In map order.
 */
export function answeringRuleIds(map: CompiledRedirectMap, request: RedirectRequest): string[] {
  if (map.formatVersion !== 1 || map.rules.id.length === 0) return [];
  const caseSensitive = map.caseSensitive;
  const raw = normalizeRequestPath(request.rawPath, { caseSensitive });
  if (raw === null) return [];
  const logical = request.language === null ? null : normalizeRequestPath(request.language.logicalPath, { caseSensitive });
  if (isProtectedRequest(raw, logical)) return [];
  const { pairs } = parseQuery(request.search);
  const candidates = probeAll(map, null, raw, pairs);
  if (request.language !== null && logical !== null) candidates.push(...probeAll(map, request.language.code, logical, pairs));
  // A rule may match both the raw and the logical path; alone, the earlier candidate is its answer.
  const first = new Map<number, Candidate>();
  for (const candidate of candidates) if (!first.has(candidate.index)) first.set(candidate.index, candidate);
  return [...first.values()]
    .sort((a, b) => a.index - b.index)
    .filter((candidate) => decide(map, request, candidate) !== null)
    .map((candidate) => map.rules.id[candidate.index] ?? '');
}

/** Every rule whose source matches `path`, not only the first (see {@link probe}). */
function probeAll(map: CompiledRedirectMap, languageCode: string | null, path: NormalizedPath, pairs: readonly QueryPair[]): Candidate[] {
  const out: Candidate[] = [];
  const languageRule = languageCode !== null;
  for (const index of map.exact[redirectMapKey(languageCode, joinSegments(path.folded))] ?? []) {
    const conditions = map.queryConditions[index];
    if (conditions !== undefined && !conditionsHold(conditions, pairs)) continue;
    out.push({ index, captures: [], remainder: [], languageRule });
  }
  const head = path.folded[0];
  if (head !== undefined) {
    for (const index of map.patterns[redirectMapKey(languageCode, head)] ?? []) {
      const pattern = map.patternSources[index];
      if (pattern === undefined) continue;
      const captures = matchPattern(pattern, path);
      if (captures !== null) out.push({ index, captures, remainder: [], languageRule });
    }
  }
  const limit = maxPrefixKeyLength(map);
  if (limit > 0) {
    let key = '';
    for (let i = 0; i < path.folded.length; i++) {
      key += `/${path.folded[i]}`;
      const full = redirectMapKey(languageCode, key);
      if (full.length > limit) break;
      for (const index of map.prefixes[full] ?? []) out.push({ index, captures: [], remainder: path.preserved.slice(i + 1), languageRule });
    }
  }
  return out;
}

/** Whether `request` would be redirected or answered "gone" by `map` (the sitemap filter). */
export function isRedirectSource(map: CompiledRedirectMap, request: RedirectRequest): boolean {
  return matchRedirect(map, request) !== null;
}

function probe(map: CompiledRedirectMap, languageCode: string | null, path: NormalizedPath, pairs: readonly QueryPair[]): Candidate | null {
  let best: Candidate | null = null;
  const languageRule = languageCode !== null;
  // Exact (with and without a query condition).
  const exact = map.exact[redirectMapKey(languageCode, joinSegments(path.folded))];
  if (exact !== undefined) {
    for (const index of exact) {
      const conditions = map.queryConditions[index];
      if (conditions !== undefined && !conditionsHold(conditions, pairs)) continue;
      best = { index, captures: [], remainder: [], languageRule };
      break;
    }
  }
  // Patterns, in the bucket of the first segment.
  const first = path.folded[0];
  if (first !== undefined) {
    const bucket = map.patterns[redirectMapKey(languageCode, first)];
    if (bucket !== undefined) {
      for (const index of bucket) {
        if (best !== null && index > best.index) break;
        const pattern = map.patternSources[index];
        if (pattern === undefined) continue;
        const captures = matchPattern(pattern, path);
        if (captures !== null) {
          best = { index, captures, remainder: [], languageRule };
          break;
        }
      }
    }
  }
  // Prefixes, at every segment boundary up to the longest prefix key in the map.
  const limit = maxPrefixKeyLength(map);
  if (limit > 0) {
    let key = '';
    for (let i = 0; i < path.folded.length; i++) {
      key += `/${path.folded[i]}`;
      const full = redirectMapKey(languageCode, key);
      if (full.length > limit) break;
      const bucket = map.prefixes[full];
      if (bucket === undefined) continue;
      const index = bucket[0];
      if (index !== undefined && (best === null || index < best.index)) {
        best = { index, captures: [], remainder: path.preserved.slice(i + 1), languageRule };
      }
    }
  }
  return best;
}

function conditionsHold(conditions: readonly (readonly [string, string])[], pairs: readonly QueryPair[]): boolean {
  for (const [key, value] of conditions) {
    if (!pairs.some(([k, v]) => k === key && v === value)) return false;
  }
  return true;
}

/** Segment-by-segment pattern match: the captures in the visitor's spelling, or `null`. */
function matchPattern(pattern: string, path: NormalizedPath): string[] | null {
  const parts = pattern.slice(1).split('/');
  const last = parts[parts.length - 1];
  const doubleStar = last === '**';
  const fixed = doubleStar ? parts.length - 1 : parts.length;
  if (doubleStar ? path.folded.length <= fixed : path.folded.length !== fixed) return null;
  const captures: string[] = [];
  for (let i = 0; i < fixed; i++) {
    const part = parts[i] ?? '';
    const folded = path.folded[i] ?? '';
    const preserved = path.preserved[i] ?? '';
    const star = part.indexOf('*');
    if (star < 0) {
      if (folded !== part) return null;
      continue;
    }
    const capture = captureSegment(part.slice(0, star), part.slice(star + 1), folded, preserved);
    if (capture === null) return null;
    captures.push(capture);
  }
  if (doubleStar) captures.push(path.preserved.slice(fixed).join('/'));
  return captures;
}

/**
 * One `*` of a pattern segment: `before` and `after` are its literal neighbours. Compared on the
 * decoded text, so a literal never matches half of a percent-escape; the capture holds at least one
 * character (review nit) and is cut at code-point boundaries of the visitor's spelling — mapped
 * through each code point's own case folding — or, where that mapping does not reproduce the
 * folded segment, of the folded spelling. It is never cut inside a percent-escape.
 */
function captureSegment(before: string, after: string, folded: string, preserved: string): string | null {
  const foldedText = percentDecode(folded);
  const beforeText = percentDecode(before);
  const afterText = percentDecode(after);
  if (foldedText === null || beforeText === null || afterText === null) return null;
  const end = foldedText.length - afterText.length;
  if (end - beforeText.length < 1 || !foldedText.startsWith(beforeText) || !foldedText.endsWith(afterText)) return null;
  const preservedText = percentDecode(preserved);
  if (preservedText !== null) {
    let mapped = '';
    let from = -1;
    let to = -1;
    let index = 0;
    if (beforeText.length === 0) from = 0;
    for (const cp of preservedText) {
      mapped += folded === preserved ? cp : cp.toLowerCase();
      index += cp.length;
      if (mapped.length === beforeText.length && from < 0) from = index;
      if (mapped.length === end && to < 0) to = index;
    }
    if (mapped === foldedText && from >= 0 && to > from) return percentEncodeSegment(preservedText.slice(from, to));
  }
  return percentEncodeSegment(foldedText.slice(beforeText.length, end));
}

function decide(map: CompiledRedirectMap, request: RedirectRequest, winner: Candidate): RedirectDecision | null {
  const index = winner.index;
  const ruleId = map.rules.id[index] ?? '';
  const status = (map.rules.status[index] ?? 0) as RedirectStatus;
  if (status === 410) return { kind: 'gone', ruleId };
  const queryCode = map.rules.query[index] ?? 0;
  const remainder = map.rules.keepRemainder[index] === true ? winner.remainder.join('/') : '';
  const entity = map.entityTargets?.[index];
  if (entity !== undefined) {
    return {
      kind: 'entity',
      ruleId,
      status,
      entityType: entity.entityType,
      entityId: entity.entityId,
      languageCode: map.rules.language[index] ?? null,
      remainder,
      search: composeSearch('', request.search, queryCode),
    };
  }
  const template = map.targets[map.rules.target[index] ?? -1];
  if (template === undefined) return null;
  const substituted = substituteCaptures(template, winner.captures);
  const hash = substituted.indexOf('#');
  const fragment = hash < 0 ? '' : substituted.slice(hash);
  const withoutFragment = hash < 0 ? substituted : substituted.slice(0, hash);
  const queryStart = withoutFragment.indexOf('?');
  const targetQuery = queryStart < 0 ? '' : withoutFragment.slice(queryStart + 1);
  let base = queryStart < 0 ? withoutFragment : withoutFragment.slice(0, queryStart);
  if (remainder !== '') base = `${base.endsWith('/') ? base.slice(0, -1) : base}/${remainder}`;
  if (winner.languageRule && base.startsWith('/') && request.language !== null) {
    const prefix = request.language.prefix.endsWith('/') ? request.language.prefix.slice(0, -1) : request.language.prefix;
    if (prefix !== '') base = base === '/' ? prefix : `${prefix}${base}`;
  }
  const location = `${base}${composeSearch(targetQuery, request.search, queryCode)}${fragment}`;
  if (!validateTarget(location, map.allowedHosts)) return null;
  return {
    kind: 'redirect',
    ruleId,
    status: status as RedirectMoveStatus,
    location,
    ...(map.automatic?.includes(index) === true ? { automatic: true as const } : {}),
  };
}

function substituteCaptures(template: string, captures: readonly string[]): string {
  if (!template.includes('$')) return template;
  let out = '';
  for (let i = 0; i < template.length; i++) {
    const char = template[i];
    const code = template.charCodeAt(i + 1);
    if (char === '$' && code >= 0x31 && code <= 0x39) {
      out += captures[code - 0x31] ?? '';
      i++;
    } else {
      out += char;
    }
  }
  return out;
}

/**
 * The query a redirect carries (FR-011): the target's own parameters, then the request's —
 * all of them under `pass`, only the tracking parameters under `ignore` and `match` — a request
 * parameter the target already names is dropped (the target's own win).
 */
function composeSearch(targetQuery: string, requestSearch: string, queryCode: number): string {
  const target = parseQuery(targetQuery);
  const request = parseQuery(requestSearch);
  const pieces = [...target.raw];
  const taken = new Set(target.pairs.map(([k]) => k));
  request.pairs.forEach(([key], i) => {
    if (taken.has(key)) return;
    if (queryCode !== 1 && !isTrackingParameter(key)) return;
    pieces.push(request.raw[i] ?? '');
  });
  return pieces.length === 0 ? '' : `?${pieces.join('&')}`;
}

// ---------------------------------------------------------------------------
// Trailing slash (§4.0, research R-21)
// ---------------------------------------------------------------------------

/** Next's own trailing-slash redirect, reproduced: what `next@15.5.29` answered before the middleware. */
export interface TrailingSlashRedirect {
  readonly status: 308;
  readonly location: string;
  /** Next sends `Refresh: 0;url=<location>` beside a 308. */
  readonly refresh: string;
}

/**
 * `next@15.5.29`'s internal redirect `/:path+/` → `/:path+` for `trailingSlash: false`:
 * permanent (`308`), the query kept, every path but `/`. `null` when the path has no trailing
 * slash to remove.
 */
export function trailingSlashRedirect(pathname: string, search: string): TrailingSlashRedirect | null {
  if (pathname.length < 2 || !pathname.endsWith('/')) return null;
  // A location starting `//` or `/\\` is protocol-relative to a browser (review): never answered here.
  if (pathname.startsWith('//') || pathname.startsWith('/\\')) return null;
  const location = `${pathname.slice(0, -1)}${search}`;
  return { status: 308, location, refresh: `0;url=${location}` };
}

// ---------------------------------------------------------------------------
// The not-found log's exclusions (research R-10)
// ---------------------------------------------------------------------------

function isHex(code: number): boolean {
  return hexValue(code) >= 0;
}

/**
 * Whether a path segment looks like a token or an identifier rather than a slug: a UUID; 32 or
 * more hex characters; or 20 or more characters from `[A-Za-z0-9_-]` that hold a digit and both
 * an upper- and a lower-case letter (slugs are lower case, base64url tokens are mixed), or a
 * letter and a digit and no `-` (a slug that long has hyphens).
 */
export function looksLikeSecretSegment(segment: string): boolean {
  const text = percentDecode(segment) ?? segment;
  if (
    text.length === 36 &&
    text[8] === '-' &&
    text[13] === '-' &&
    text[18] === '-' &&
    text[23] === '-' &&
    [...text].every((c, i) => (i === 8 || i === 13 || i === 18 || i === 23 ? true : isHex(c.charCodeAt(0))))
  ) {
    return true;
  }
  if (text.length >= 32 && [...text].every((c) => isHex(c.charCodeAt(0)))) return true;
  if (text.length < 20) return false;
  let digit = false;
  let upper = false;
  let lower = false;
  let hyphen = false;
  for (const c of text) {
    const code = c.charCodeAt(0);
    if (isDigit(code)) digit = true;
    else if (code >= 0x41 && code <= 0x5a) upper = true;
    else if (code >= 0x61 && code <= 0x7a) lower = true;
    else if (code === 0x2d) hyphen = true;
    else if (code !== 0x5f) return false;
  }
  if (digit && upper && lower) return true;
  return digit && (upper || lower) && !hyphen;
}

/**
 * Whether a not-found path may be logged (research R-10), decided on the **logical** path — any
 * language prefix removed first: not a technical address, not under a reserved storefront area
 * (except the entity-addressed ones), no `@` after decoding, and no secret-looking segment. Run by
 * the storefront before it reports and again by the backend before it stores.
 */
export function notFoundPathAdmissible(
  path: string,
  options: {
    readonly reservedSegments: readonly string[];
    readonly languagePrefixes: readonly string[];
    readonly entityAddressedSegments?: readonly string[];
  },
): boolean {
  const normalized = normalizeRequestPath(path, { caseSensitive: true });
  if (normalized === null) return false;
  const decodedPath = percentDecode(path.split('?')[0] ?? '') ?? '';
  if (decodedPath.includes('@')) return false;
  let segments = normalized.preserved;
  const prefixes = new Set(options.languagePrefixes.map((p) => p.replace(/^\/+|\/+$/g, '').toLowerCase()).filter((p) => p !== ''));
  if (segments.length > 0 && prefixes.has((segments[0] ?? '').toLowerCase())) segments = segments.slice(1);
  if (isProtectedPath(segments.map((s) => s.toLowerCase()))) return false;
  const first = (segments[0] ?? '').toLowerCase();
  const entityAreas = new Set((options.entityAddressedSegments ?? ENTITY_ADDRESSED_SEGMENTS).map((s) => s.toLowerCase()));
  if (first !== '' && !entityAreas.has(first) && options.reservedSegments.some((s) => s.toLowerCase() === first)) return false;
  for (const segment of segments) if (looksLikeSecretSegment(segment)) return false;
  return true;
}
