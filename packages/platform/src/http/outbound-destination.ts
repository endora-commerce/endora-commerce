import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupAddress, LookupOneOptions } from 'node:dns';
import { Readable } from 'node:stream';
import { ERROR_CODES, type SettingWriteValidationInput, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError } from './error-envelope.js';

/**
 * The outbound-destination guard: one rule for every address an operator
 * configures and the server later sends to or fetches from — a webhook target,
 * a feed delivery host, a feedback relay, a server-side tag container.
 *
 * ## The rule
 *
 * A destination is an `http(s)` URL (a caller may name other schemes, such as
 * `sftp:`) with no credentials in it, whose host resolves **only** to public
 * addresses. Loopback, private (RFC 1918 and IPv6 unique-local), link-local
 * (the cloud metadata endpoint at `169.254.169.254` among them), carrier-grade
 * NAT, multicast, unspecified and reserved addresses are refused, and so is an
 * IPv6 address that carries one of those inside it (IPv4-mapped, IPv4-compatible,
 * NAT64, 6to4). **Every** resolved address must pass, not the first: a name
 * answering one public and one private address is refused.
 *
 * ## When it is applied
 *
 * Twice, because the two moments answer different questions:
 *
 *  - **At save time** — {@link checkOutboundDestination} — so the operator is
 *    told while still editing the field.
 *  - **At request time** — {@link outboundFetch}, {@link resolveOutboundHost} —
 *    because a name that resolved to a public address when it was saved can
 *    resolve to an internal one later, and because a destination can also be
 *    written by a seed, an import or an overlay.
 *
 * `outboundFetch` checks the addresses **inside the connection's own lookup**
 * and connects to exactly the address it checked, so there is no second
 * resolution between the check and the connection for an answer to change in.
 * Every redirect hop is a new request through the same lookup; only `GET` and
 * `HEAD` follow one, at most {@link OUTBOUND_LIMITS.maxRedirects} times, and a
 * hop to another origin carries none of the caller's headers.
 *
 * ## The deployment's allow-list
 *
 * A development or test instance, or one whose partner really is on an
 * internal network, lists the networks it may reach in
 * {@link OUTBOUND_ALLOW_LIST_ENV}: CIDR blocks or single addresses, separated
 * by commas or whitespace (`127.0.0.1/32,10.20.0.0/16,fd00::/8`). It is empty
 * unless set, and it is an environment input rather than a setting on purpose:
 * the person who can widen it is the one who runs the deployment, not an
 * administrator of the shop.
 */

/** The environment variable carrying the deployment's allow-list. */
export const OUTBOUND_ALLOW_LIST_ENV = 'OUTBOUND_ALLOWED_CIDRS';

/** The bounds every outbound request is held to unless the caller narrows them. */
export const OUTBOUND_LIMITS = Object.freeze({
  /** Redirect hops a `GET` / `HEAD` follows, each re-validated. */
  maxRedirects: 3,
  /** Whole-request time: connect, send, and read the answer. */
  timeoutMs: 10_000,
  /** The largest answer read into memory. */
  maxResponseBytes: 1024 * 1024,
});

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

export type OutboundAddressClass =
  | 'public'
  | 'unspecified'
  | 'loopback'
  | 'private'
  | 'link_local'
  | 'cgnat'
  | 'multicast'
  | 'reserved'
  | 'unknown';

/** Strips the brackets a URL hostname carries and an IPv6 zone id. */
function normaliseAddress(raw: string): string {
  return (raw.trim().replace(/^\[/, '').replace(/\]$/, '').split('%')[0] ?? '').toLowerCase();
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/** Sixteen bytes, or `null` when the string is not an IPv6 address. */
function parseIpv6(address: string): number[] | null {
  if (!address.includes(':')) return null;
  let head = address;
  let tailV4: number[] | null = null;
  // A dotted IPv4 tail (`::ffff:127.0.0.1`) stands for the last two groups.
  const lastColon = head.lastIndexOf(':');
  const tail = head.slice(lastColon + 1);
  if (tail.includes('.')) {
    tailV4 = parseIpv4(tail);
    if (!tailV4) return null;
    head = `${head.slice(0, lastColon + 1)}0:0`;
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const groupsOf = (part: string | undefined): string[] | null => {
    if (part === undefined || part === '') return [];
    const groups = part.split(':');
    return groups.every((group) => /^[0-9a-f]{1,4}$/.test(group)) ? groups : null;
  };
  const left = groupsOf(halves[0]);
  const right = halves.length === 2 ? groupsOf(halves[1]) : [];
  if (!left || !right) return null;
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    const value = Number.parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  if (tailV4) bytes.splice(12, 4, ...tailV4);
  return bytes;
}

function classifyIpv4([a = 0, b = 0, c = 0]: number[]): OutboundAddressClass {
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  // IETF protocol assignments, the documentation networks and the
  // benchmarking range: nothing a partner's endpoint is ever on.
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return 'reserved';
  if (a === 198 && (b === 18 || b === 19)) return 'reserved';
  if (a === 198 && b === 51 && c === 100) return 'reserved';
  if (a === 203 && b === 0 && c === 113) return 'reserved';
  return 'public';
}

function classifyIpv6(bytes: number[]): OutboundAddressClass {
  const zeroUpTo = (end: number): boolean => bytes.slice(0, end).every((byte) => byte === 0);
  const embedded = (from: number): number[] => bytes.slice(from, from + 4);
  if (zeroUpTo(16)) return 'unspecified';
  if (zeroUpTo(15) && bytes[15] === 1) return 'loopback';
  // ::ffff:a.b.c.d — IPv4-mapped.
  if (zeroUpTo(10) && bytes[10] === 0xff && bytes[11] === 0xff) return classifyIpv4(embedded(12));
  // ::a.b.c.d — IPv4-compatible (deprecated, still routed by some stacks).
  if (zeroUpTo(12)) return classifyIpv4(embedded(12));
  // 64:ff9b::/96 — NAT64.
  if (
    bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0)
  ) {
    return classifyIpv4(embedded(12));
  }
  // 2002::/16 — 6to4, the IPv4 address in bytes 2–5.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return classifyIpv4(embedded(2));
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  if (first === 0xff) return 'multicast';
  if (first === 0xfe && (second & 0xc0) === 0x80) return 'link_local';
  // fec0::/10 — site-local, deprecated and private in every deployment that has it.
  if (first === 0xfe && (second & 0xc0) === 0xc0) return 'private';
  if ((first & 0xfe) === 0xfc) return 'private';
  // 2001:db8::/32 documentation, 2001::/32 Teredo (an IPv4 address in disguise).
  if (first === 0x20 && second === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return 'reserved';
  if (first === 0x20 && second === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return 'reserved';
  // Global unicast is 2000::/3; everything else is unallocated or special.
  if ((first & 0xe0) === 0x20) return 'public';
  return 'reserved';
}

/** The class of one IP address. A string that is not an address is `unknown`. */
export function classifyOutboundAddress(raw: string): OutboundAddressClass {
  const address = normaliseAddress(raw);
  const v4 = parseIpv4(address);
  if (v4) return classifyIpv4(v4);
  const v6 = parseIpv6(address);
  if (v6) return classifyIpv6(v6);
  return 'unknown';
}

/** True when the string is an IPv4 or IPv6 literal. */
function isIpLiteral(raw: string): boolean {
  const address = normaliseAddress(raw);
  return parseIpv4(address) !== null || parseIpv6(address) !== null;
}

// ---------------------------------------------------------------------------
// The allow-list
// ---------------------------------------------------------------------------

interface AddressRange {
  readonly bytes: readonly number[];
  readonly prefix: number;
}

/** The deployment's networks a destination may resolve to besides public ones. */
export interface OutboundAllowList {
  readonly ranges: readonly AddressRange[];
}

/** An address as 16 bytes; an IPv4 address in its IPv4-mapped form. */
function toSixteenBytes(raw: string): number[] | null {
  const address = normaliseAddress(raw);
  const v4 = parseIpv4(address);
  if (v4) return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...v4];
  return parseIpv6(address);
}

/**
 * Parses the allow-list. A malformed entry is refused with its text and the
 * variable's name — an entry silently dropped is a network the operator
 * believes reachable and is not, or the reverse.
 */
export function parseOutboundAllowList(raw: string | undefined): OutboundAllowList {
  const entries = (raw ?? '').split(/[\s,]+/).filter((entry) => entry !== '');
  const ranges: AddressRange[] = [];
  for (const entry of entries) {
    const [addressPart = '', prefixPart, extra] = entry.split('/');
    const bytes = toSixteenBytes(addressPart);
    const isV4 = parseIpv4(normaliseAddress(addressPart)) !== null;
    const maxPrefix = isV4 ? 32 : 128;
    const prefix = prefixPart === undefined ? maxPrefix : /^\d{1,3}$/.test(prefixPart) ? Number(prefixPart) : NaN;
    if (!bytes || extra !== undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
      throw new Error(
        `${OUTBOUND_ALLOW_LIST_ENV}: "${entry}" is not an IP address or a CIDR block (for example 10.20.0.0/16 or fd00::/8).`,
      );
    }
    ranges.push({ bytes, prefix: isV4 ? prefix + 96 : prefix });
  }
  return { ranges };
}

/** The allow-list the environment declares; empty when the variable is unset. */
export function outboundAllowListFromEnv(
  env?: Readonly<Record<string, string | undefined>>,
): OutboundAllowList {
  // Spelled out rather than indexed by the constant, so `check:env-inputs`
  // sees the read it reconciles against the platform's declaration.
  return parseOutboundAllowList(env ? env[OUTBOUND_ALLOW_LIST_ENV] : process.env['OUTBOUND_ALLOWED_CIDRS']);
}

function inRange(bytes: readonly number[], range: AddressRange): boolean {
  let remaining = range.prefix;
  for (let index = 0; index < 16 && remaining > 0; index += 1) {
    const bits = Math.min(8, remaining);
    const mask = (0xff << (8 - bits)) & 0xff;
    if (((bytes[index] ?? 0) & mask) !== ((range.bytes[index] ?? 0) & mask)) return false;
    remaining -= bits;
  }
  return true;
}

/** True when the address is public, or inside a network the allow-list names. */
export function isOutboundAddressAllowed(
  address: string,
  allowList: OutboundAllowList = outboundAllowListFromEnv(),
): boolean {
  const verdict = classifyOutboundAddress(address);
  if (verdict === 'public') return true;
  if (verdict === 'unknown') return false;
  const bytes = toSixteenBytes(address);
  if (!bytes) return false;
  return allowList.ranges.some((range) => inRange(bytes, range));
}

// ---------------------------------------------------------------------------
// The URL
// ---------------------------------------------------------------------------

export type OutboundRefusalReason =
  | 'malformed'
  | 'scheme'
  | 'credentials'
  | 'host'
  | 'address'
  | 'unresolved'
  | 'redirects';

export type OutboundUrlVerdict =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: OutboundRefusalReason; readonly detail: string };

export interface OutboundGuardOptions {
  /** URL schemes the destination may use, with the colon. Default `['https:', 'http:']`. */
  readonly schemes?: readonly string[];
  /** Default: {@link outboundAllowListFromEnv}. */
  readonly allowList?: OutboundAllowList;
  /** Injected so a test resolves from a table; default `dns.lookup` with every answer. */
  readonly resolve?: OutboundResolver;
}

export interface OutboundResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type OutboundResolver = (hostname: string) => Promise<readonly OutboundResolvedAddress[]>;

const DEFAULT_SCHEMES: readonly string[] = ['https:', 'http:'];

/**
 * The URL's shape, and its host when the host is a literal address. Pure — no
 * resolver — so it can run anywhere a URL is accepted; a host name still
 * needs {@link checkOutboundDestination} or a request through this module.
 */
export function validateOutboundUrl(raw: string, options: OutboundGuardOptions = {}): OutboundUrlVerdict {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'malformed', detail: 'The address could not be parsed.' };
  }
  const schemes = options.schemes ?? DEFAULT_SCHEMES;
  if (!schemes.includes(url.protocol)) {
    return {
      ok: false,
      reason: 'scheme',
      detail: `The address must start with ${schemes.map((scheme) => `${scheme}//`).join(' or ')}.`,
    };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'credentials', detail: 'The address may not carry a user name or a password.' };
  }
  if (url.hostname.trim() === '') {
    return { ok: false, reason: 'host', detail: 'The address carries no host.' };
  }
  if (isIpLiteral(url.hostname)) {
    const allowList = options.allowList ?? outboundAllowListFromEnv();
    if (!isOutboundAddressAllowed(url.hostname, allowList)) {
      return { ok: false, reason: 'address', detail: `${normaliseAddress(url.hostname)} is not a public address.` };
    }
  }
  return { ok: true, url };
}

/**
 * The verdict for a set of resolved addresses: **every** one must be allowed.
 */
export function refuseForbiddenOutboundAddresses(
  hostname: string,
  addresses: readonly string[],
  allowList: OutboundAllowList = outboundAllowListFromEnv(),
): { readonly ok: true } | { readonly ok: false; readonly reason: 'address' | 'unresolved'; readonly detail: string } {
  if (addresses.length === 0) {
    return { ok: false, reason: 'unresolved', detail: `The host "${hostname}" resolved to no address.` };
  }
  const forbidden = addresses.find((address) => !isOutboundAddressAllowed(address, allowList));
  if (forbidden !== undefined) {
    return {
      ok: false,
      reason: 'address',
      detail: `The host "${hostname}" resolves to ${normaliseAddress(forbidden)}, which is not a public address.`,
    };
  }
  return { ok: true };
}

/** A destination refused by the rule above. `reason` is a code; `message` is for the operator's log. */
export class OutboundDestinationRefusedError extends Error {
  override readonly name = 'OutboundDestinationRefusedError';
  constructor(
    readonly reason: OutboundRefusalReason,
    detail: string,
  ) {
    super(detail);
  }
}

/** A permitted destination that did not answer in time, or answered too much. */
export class OutboundTransferError extends Error {
  override readonly name = 'OutboundTransferError';
  constructor(
    readonly kind: 'timeout' | 'response_too_large',
    detail: string,
  ) {
    super(detail);
  }
}

async function defaultResolve(hostname: string): Promise<readonly OutboundResolvedAddress[]> {
  const answers = await dnsLookup(hostname, { all: true, verbatim: true });
  return answers.map((answer) => ({ address: answer.address, family: answer.family === 6 ? 6 : 4 }));
}

/**
 * The addresses a host may be connected to, every one checked; refuses with
 * {@link OutboundDestinationRefusedError}. A literal address is checked as it
 * stands. For a connection that is not HTTP (FTP, SFTP): connect to one of the
 * returned addresses, never to the host name, so the connection goes where the
 * check looked.
 */
export async function resolveOutboundHost(
  hostname: string,
  options: Omit<OutboundGuardOptions, 'schemes'> = {},
): Promise<readonly OutboundResolvedAddress[]> {
  const allowList = options.allowList ?? outboundAllowListFromEnv();
  const host = normaliseAddress(hostname);
  if (isIpLiteral(host)) {
    if (!isOutboundAddressAllowed(host, allowList)) {
      throw new OutboundDestinationRefusedError('address', `${host} is not a public address.`);
    }
    return [{ address: host, family: parseIpv4(host) ? 4 : 6 }];
  }
  let answers: readonly OutboundResolvedAddress[];
  try {
    answers = await (options.resolve ?? defaultResolve)(host);
  } catch {
    throw new OutboundDestinationRefusedError('unresolved', `The host "${host}" could not be resolved.`);
  }
  const verdict = refuseForbiddenOutboundAddresses(
    host,
    answers.map((answer) => answer.address),
    allowList,
  );
  if (!verdict.ok) throw new OutboundDestinationRefusedError(verdict.reason, verdict.detail);
  return answers;
}

/**
 * What a save runs: the URL's shape, then its host resolved and every address
 * checked. Answers a verdict rather than throwing, so the caller words the
 * refusal for its own field.
 */
export async function checkOutboundDestination(
  raw: string,
  options: OutboundGuardOptions = {},
): Promise<OutboundUrlVerdict> {
  const allowList = options.allowList ?? outboundAllowListFromEnv();
  const shape = validateOutboundUrl(raw, { ...options, allowList });
  if (!shape.ok) return shape;
  try {
    await resolveOutboundHost(shape.url.hostname, { allowList, ...(options.resolve ? { resolve: options.resolve } : {}) });
  } catch (error) {
    if (error instanceof OutboundDestinationRefusedError) {
      return { ok: false, reason: error.reason, detail: error.message };
    }
    throw error;
  }
  return shape;
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

export interface OutboundRequestInit {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * A stream is sent as it is read, chunked, and only once: a request with a
   * stream body never follows a redirect.
   */
  readonly body?: string | Uint8Array | Readable | ReadableStream<Uint8Array> | null;
  readonly signal?: AbortSignal;
  /** `manual` (or `error`) answers a redirect instead of following it. Default `follow`. */
  readonly redirect?: 'follow' | 'manual' | 'error';
}

export interface OutboundFetchOptions extends OutboundGuardOptions {
  /** Default {@link OUTBOUND_LIMITS.timeoutMs}. */
  readonly timeoutMs?: number;
  /** Default {@link OUTBOUND_LIMITS.maxResponseBytes}. */
  readonly maxResponseBytes?: number;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * One request to an operator-configured destination, answered as a `Response`.
 *
 * Refuses with {@link OutboundDestinationRefusedError} before anything is sent
 * when the destination breaks the rule; times out and caps the answer with
 * {@link OutboundTransferError}. Any other failure — a refused connection, a
 * TLS error — is the transport's own error.
 */
export async function outboundFetch(
  input: string | URL,
  init: OutboundRequestInit = {},
  options: OutboundFetchOptions = {},
): Promise<Response> {
  const allowList = options.allowList ?? outboundAllowListFromEnv();
  const guard: OutboundGuardOptions = { ...options, allowList };
  const method = (init.method ?? 'GET').toUpperCase();
  const streamed = isStreamBody(init.body);
  const followsRedirects =
    (method === 'GET' || method === 'HEAD') && !streamed && (init.redirect ?? 'follow') === 'follow';
  const deadline = Date.now() + (options.timeoutMs ?? OUTBOUND_LIMITS.timeoutMs);

  let target = String(input);
  let headers: Readonly<Record<string, string>> = init.headers ?? {};
  let origin: string | null = null;
  for (let hop = 0; ; hop += 1) {
    const shape = validateOutboundUrl(target, guard);
    if (!shape.ok) throw new OutboundDestinationRefusedError(shape.reason, shape.detail);
    if (origin !== null && shape.url.origin !== origin) headers = {};
    origin = shape.url.origin;

    const answer = await requestOnce(shape.url, { ...init, method, headers }, guard, {
      deadline,
      maxResponseBytes: options.maxResponseBytes ?? OUTBOUND_LIMITS.maxResponseBytes,
    });
    const location = answer.headers.get('location');
    const isRedirect = answer.status >= 300 && answer.status < 400 && location !== null;
    if (!isRedirect || !followsRedirects) return answer;
    if (hop >= OUTBOUND_LIMITS.maxRedirects) {
      throw new OutboundDestinationRefusedError(
        'redirects',
        `The destination redirected more than ${OUTBOUND_LIMITS.maxRedirects} times.`,
      );
    }
    try {
      target = new URL(location, shape.url).toString();
    } catch {
      throw new OutboundDestinationRefusedError('malformed', 'The destination redirected to an address that could not be parsed.');
    }
  }
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * The connection's own lookup: resolve, check every answer, hand the checked
 * answers to the socket. Nothing else resolves the name for this request.
 */
function guardedLookup(guard: OutboundGuardOptions, onRefusal: (error: OutboundDestinationRefusedError) => void) {
  return (hostname: string, options: LookupOneOptions & { all?: boolean }, callback: LookupCallback): void => {
    resolveOutboundHost(hostname, guard).then(
      (answers) => {
        const family = typeof options.family === 'number' ? options.family : 0;
        const usable = family === 4 || family === 6 ? answers.filter((answer) => answer.family === family) : answers;
        if (usable.length === 0) {
          callback(Object.assign(new Error(`No IPv${family} address for ${hostname}.`), { code: 'ENOTFOUND' }), '');
          return;
        }
        if (options.all) {
          callback(null, usable.map((answer) => ({ address: answer.address, family: answer.family })));
        } else {
          callback(null, usable[0]!.address, usable[0]!.family);
        }
      },
      (error: unknown) => {
        if (error instanceof OutboundDestinationRefusedError) onRefusal(error);
        callback(error as NodeJS.ErrnoException, '');
      },
    );
  };
}

function toHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  return headers;
}

function requestOnce(
  url: URL,
  init: OutboundRequestInit & { method: string; headers: Readonly<Record<string, string>> },
  guard: OutboundGuardOptions,
  limits: { deadline: number; maxResponseBytes: number },
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    let refusal: OutboundDestinationRefusedError | null = null;
    let settled = false;
    const finish = (error: unknown, response?: Response): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', onAbort);
      if (response) resolve(response);
      else reject(refusal ?? error);
    };

    const stream = isStreamBody(init.body) ? toNodeReadable(init.body) : null;
    const body =
      stream !== null || init.body === undefined || init.body === null
        ? null
        : typeof init.body === 'string'
          ? Buffer.from(init.body, 'utf8')
          : Buffer.from(init.body as Uint8Array);
    const headers: Record<string, string> = { ...init.headers };
    if (body !== null && !Object.keys(headers).some((name) => name.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(body.length);
    }

    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, {
      method: init.method,
      headers,
      // A pooled socket could have been opened by a request that did not
      // pass through this lookup; this one never shares a connection.
      agent: false,
      lookup: guardedLookup(guard, (error) => {
        refusal = error;
      }) as never,
    });

    const remaining = Math.max(0, limits.deadline - Date.now());
    const timer = setTimeout(() => {
      const error = new OutboundTransferError('timeout', `The destination did not answer within ${Math.round(remaining / 1000)} seconds.`);
      req.destroy(error);
      finish(error);
    }, remaining);
    const onAbort = (): void => {
      const reason: unknown = init.signal?.reason;
      const error = reason instanceof Error ? reason : new Error('The request was aborted.');
      req.destroy(error);
      finish(error);
    };
    if (init.signal?.aborted) {
      onAbort();
      return;
    }
    init.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (error) => finish(error));
    req.on('response', (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limits.maxResponseBytes) {
          const error = new OutboundTransferError(
            'response_too_large',
            `The destination answered more than ${limits.maxResponseBytes} bytes.`,
          );
          res.destroy(error);
          req.destroy(error);
          finish(error);
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', (error) => finish(error));
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 599) {
          finish(new Error(`The destination answered an unusable status ${status}.`));
          return;
        }
        const payload = NULL_BODY_STATUSES.has(status) || init.method === 'HEAD' ? null : Buffer.concat(chunks);
        finish(null, new Response(payload, { status, statusText: res.statusMessage ?? '', headers: toHeaders(res.headers) }));
      });
    });
    if (stream !== null) {
      stream.on('error', (error) => {
        req.destroy(error);
        finish(error);
      });
      stream.pipe(req);
    } else {
      req.end(body ?? undefined);
    }
  });
}

function isStreamBody(body: OutboundRequestInit['body']): body is Readable | ReadableStream<Uint8Array> {
  return body instanceof Readable || (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream);
}

function toNodeReadable(body: Readable | ReadableStream<Uint8Array>): Readable {
  return body instanceof Readable ? body : Readable.fromWeb(body as never);
}

// ---------------------------------------------------------------------------
// A library that takes a `fetch`
// ---------------------------------------------------------------------------

function headerRecord(raw: ConstructorParameters<typeof Headers>[0]): Record<string, string> {
  const record: Record<string, string> = {};
  if (raw === undefined) return record;
  new Headers(raw).forEach((value, name) => {
    record[name] = value;
  });
  return record;
}

function requestBody(raw: unknown): Exclude<OutboundRequestInit['body'], undefined> {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string' || raw instanceof Uint8Array || raw instanceof Readable) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw instanceof URLSearchParams) return raw.toString();
  if (typeof ReadableStream !== 'undefined' && raw instanceof ReadableStream) return raw as ReadableStream<Uint8Array>;
  throw new TypeError('This request body is not supported for an outbound destination.');
}

/**
 * {@link outboundFetch} in the shape of `fetch`, for a library or a
 * dependency that takes one: every request it makes passes the same guard.
 */
export function outboundFetchLike(options: OutboundFetchOptions = {}): typeof fetch {
  const fetchLike = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const request = typeof input === 'string' || input instanceof URL ? null : input;
    const url = request ? request.url : String(input);
    const signal = init.signal ?? request?.signal ?? undefined;
    const redirect = init.redirect ?? request?.redirect;
    return outboundFetch(
      url,
      {
        method: init.method ?? request?.method ?? 'GET',
        headers: headerRecord(init.headers ?? request?.headers),
        body: requestBody(init.body),
        ...(signal ? { signal } : {}),
        ...(redirect ? { redirect } : {}),
      },
      options,
    );
  };
  return fetchLike as typeof fetch;
}

// ---------------------------------------------------------------------------
// On save
// ---------------------------------------------------------------------------

/** How long a save waits for a name to resolve before accepting it unresolved. */
const SAVE_RESOLVE_TIMEOUT_MS = 3_000;

export interface OutboundFieldOptions extends OutboundGuardOptions {
  /** The field the destination was submitted in — `details.field` of the refusal. */
  readonly field: string;
}

const SAVE_REFUSALS: Readonly<Record<OutboundRefusalReason, string>> = {
  malformed: 'is not a valid address.',
  scheme: 'uses a scheme this destination does not take.',
  credentials: 'may not carry a user name or a password.',
  host: 'is not a host name.',
  address: 'must point at a public address; this one is on an internal network.',
  unresolved: 'could not be resolved.',
  redirects: 'redirects too many times.',
};

function refusedOnSave(field: string, reason: OutboundRefusalReason): HttpError {
  // The message names the field and the reason, never an address the name
  // resolved to: what an internal name resolves to is not the operator's to read.
  return new HttpError(
    422,
    ERROR_CODES.OUTBOUND_DESTINATION_NOT_ALLOWED,
    `"${field}" ${SAVE_REFUSALS[reason]} A destination must be a public address unless the deployment lists its network in ${OUTBOUND_ALLOW_LIST_ENV}.`,
    { field, reason },
  );
}

function withResolveTimeout(resolve: OutboundResolver | undefined): OutboundResolver {
  const inner = resolve ?? defaultResolve;
  return (hostname) =>
    new Promise((settle, fail) => {
      const timer = setTimeout(
        () => fail(Object.assign(new Error(`Resolving ${hostname} took too long.`), { code: 'ETIMEOUT' })),
        SAVE_RESOLVE_TIMEOUT_MS,
      );
      inner(hostname).then(
        (answers) => {
          clearTimeout(timer);
          settle(answers);
        },
        (error: unknown) => {
          clearTimeout(timer);
          fail(error);
        },
      );
    });
}

async function judgeHostOnSave(host: string, options: OutboundFieldOptions, allowList: OutboundAllowList): Promise<void> {
  try {
    await resolveOutboundHost(host, { allowList, resolve: withResolveTimeout(options.resolve) });
  } catch (error) {
    if (!(error instanceof OutboundDestinationRefusedError)) throw error;
    // A name that does not resolve yet is accepted: the partner may not have
    // published it, and every request checks it again before connecting.
    if (error.reason === 'unresolved') return;
    throw refusedOnSave(options.field, error.reason);
  }
}

/**
 * What a save of a destination URL runs: the shape, then the host resolved
 * and every address checked. Refuses with a 422
 * `OUTBOUND_DESTINATION_NOT_ALLOWED` naming `field`; answers the parsed URL.
 */
export async function assertOutboundDestination(raw: string, options: OutboundFieldOptions): Promise<URL> {
  const allowList = options.allowList ?? outboundAllowListFromEnv();
  const shape = validateOutboundUrl(raw, { ...options, allowList });
  if (!shape.ok) throw refusedOnSave(options.field, shape.reason);
  await judgeHostOnSave(shape.url.hostname, options, allowList);
  return shape.url;
}

const HOST_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;

/**
 * The same for a bare host — an FTP, SFTP or SMTP server — which is a name or
 * a literal address, never a URL.
 */
export async function assertOutboundHost(raw: string, options: OutboundFieldOptions): Promise<void> {
  const allowList = options.allowList ?? outboundAllowListFromEnv();
  const host = normaliseAddress(raw.trim());
  if (!isIpLiteral(host) && !HOST_NAME.test(host)) throw refusedOnSave(options.field, 'host');
  await judgeHostOnSave(host, options, allowList);
}

/**
 * A setting write validator for settings that hold a destination URL. A blank
 * value is accepted — it is how an operator switches the destination off.
 * Register it on the settings module's `settingWriteValidatorRegistry`.
 */
export function outboundDestinationSettingValidator(input: {
  readonly contributorModuleId: string;
  readonly codes: readonly string[];
  readonly destination?: OutboundGuardOptions;
}): SettingWriteValidator {
  return {
    contributorModuleId: input.contributorModuleId,
    codes: input.codes,
    async validate(write: SettingWriteValidationInput): Promise<void> {
      const value = write.proposedValue;
      if (typeof value !== 'string' || value.trim() === '') return;
      await assertOutboundDestination(value, { ...input.destination, field: write.code });
    },
  };
}
