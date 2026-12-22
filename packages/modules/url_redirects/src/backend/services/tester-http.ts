import { storefrontOriginOf, type StorefrontAddress } from '@endora-commerce/contracts';
import {
  OUTBOUND_LIMITS,
  OutboundDestinationRefusedError,
  OutboundTransferError,
  outboundFetch,
  type OutboundFetchOptions,
} from '@endora-commerce/platform/http';
import { refusalError } from './issues.js';

/**
 * `specs/213-url-redirects/` T102, T105 (ruling OQ-5 as amended 2026-12-17; research R-9) — where
 * a live tester run may send a request, and what it sends.
 *
 * **Two kinds of destination.**
 * - The run channel's **own origin**: the origin of the storefront address from the channel's
 *   `sales_channels.storefront_url` or the instance's `STOREFRONT_BASE_URL`, never from the
 *   fallback rung nobody configured, and never from an address with credentials. It needs no
 *   setup, and, as the crawler-file preview does, it is requested at whatever address it names —
 *   `localhost`, a container name or a cluster address included. Both inputs are writable only
 *   with `settings:write`.
 * - A host on **`url_redirects.tester_allowed_hosts`** (exact host names, writable only with
 *   `settings:write`). Every request to one goes through the platform's `outboundFetch`, which
 *   refuses private, loopback, link-local and CGNAT addresses inside the connection's own lookup
 *   unless the deployment lists the network in `OUTBOUND_ALLOWED_CIDRS`.
 *
 * **Every hop is re-checked.** Requests are made with `redirect: 'manual'`; each `Location` is
 * resolved against the address that answered it and must be the own origin or an allowed host,
 * else the row ends `left_allowed_hosts` and nothing is requested there.
 *
 * **What a request carries.** `GET` with `User-Agent: EndoraRedirectTester/1` and nothing else —
 * no cookie, no caller header, no `Authorization` — except the tester's basic credentials, sent to
 * the run's **starting** origin only. They are never part of what a row records.
 *
 * **Request bounds.** {@link TESTER_REQUEST_TIMEOUT_MS} per request, the body included, and
 * {@link TESTER_MAX_BODY_BYTES} of an own-origin body, counted while reading by {@link readBodyCapped}
 * and never taken from `Content-Length`. The tester needs a status and a `Location`, not the page.
 *
 * For an allowed host the body is read by `outboundFetch` itself, which holds a whole answer in
 * memory and refuses one over its `maxResponseBytes` instead of cutting it. The tester hands it the
 * platform's own bound, `OUTBOUND_LIMITS.maxResponseBytes` (1 MiB), so an ordinary page from an
 * allowed host keeps its status; an answer over 1 MiB from an allowed host still ends its row
 * `error` with `response_too_large`. An own-origin answer is cut at {@link TESTER_MAX_BODY_BYTES}
 * and keeps its status.
 */

export const TESTER_USER_AGENT = 'EndoraRedirectTester/1';
/** Connection, headers and body together. */
export const TESTER_REQUEST_TIMEOUT_MS = 10_000;
/** The most read of one own-origin answer's body: 64 KiB. An allowed host's answer is bounded by `OUTBOUND_LIMITS.maxResponseBytes`. */
export const TESTER_MAX_BODY_BYTES = 64 * 1024;

/** Which guard a destination goes through. */
export type TesterDestination = 'own_origin' | 'allow_listed';

/** Where a run may send requests. */
export interface TesterOrigins {
  /** The run channel's own storefront origin, or `null` when none is configured. */
  readonly ownOrigin: string | null;
  /** Lower-case host names from `url_redirects.tester_allowed_hosts`. */
  readonly allowedHosts: readonly string[];
}

/** The run's starting point, as the run records it. */
export interface TesterBase {
  readonly origin: string;
  readonly kind: TesterDestination;
}

/** The own origin from a resolved storefront address: the setting and env rungs only, never one with credentials. */
export function ownOriginOf(address: StorefrontAddress): string | null {
  if (address.source === 'fallback') return null;
  return storefrontOriginOf(address.url);
}

/** `url_redirects.tester_allowed_hosts`: one exact host name per line, lower-cased. */
export function parseAllowedHosts(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line !== '');
}

/** The guard `url` goes through, or `null` when it may not be requested. */
export function destinationOf(url: URL, origins: TesterOrigins): TesterDestination | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (origins.ownOrigin !== null && url.origin === origins.ownOrigin) return 'own_origin';
  if (origins.allowedHosts.includes(url.hostname.toLowerCase())) return 'allow_listed';
  return null;
}

/**
 * The origin a run starts from, or `URL_REDIRECT_TEST_HOST_NOT_ALLOWED`: the base address must be
 * an `http(s)` origin without credentials; the own origin needs nothing more, and an allowed host
 * must pass `check` — the platform's outbound check of every address its name resolves to.
 */
export async function resolveTesterBase(
  baseUrl: string,
  origins: TesterOrigins,
  check: (origin: string) => Promise<{ readonly ok: boolean }>,
): Promise<TesterBase> {
  const origin = storefrontOriginOf(baseUrl);
  const refuse = (host: string | null) => refusalError({ code: 'URL_REDIRECT_TEST_HOST_NOT_ALLOWED', details: { host } });
  if (origin === null) throw refuse(null);
  const url = new URL(origin);
  const kind = destinationOf(url, origins);
  if (kind === null) throw refuse(url.hostname);
  if (kind === 'allow_listed' && !(await check(origin)).ok) throw refuse(url.hostname);
  return { origin, kind };
}

/**
 * Reads at most `maxBytes` of a body, counting what arrives, and cancels the read past it. The
 * count is of bytes received; `Content-Length` is not consulted.
 */
export async function readBodyCapped(response: Response, maxBytes: number): Promise<{ bytes: number; truncated: boolean }> {
  const body = response.body;
  if (body === null) return { bytes: 0, truncated: false };
  const reader = body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes, truncated: false };
      bytes += value?.byteLength ?? 0;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { bytes, truncated: true };
      }
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err;
  }
}

/** One address to follow. */
export interface FollowInput {
  readonly url: URL;
  readonly origins: TesterOrigins;
  /** The run's starting origin: the only one the basic credentials are sent to. */
  readonly startOrigin: string;
  /** `user:password`, or `null`. */
  readonly basicAuth: string | null;
  readonly maxHops: number;
  /** Before every request: the run's request budget and the host's pace. `false` ⇒ no request is left. */
  readonly takeRequest: (host: string) => Promise<boolean>;
}

export interface FollowResult {
  readonly firstStatus: number | null;
  /** Redirects followed. */
  readonly hops: number;
  readonly finalUrl: string | null;
  readonly finalStatus: number | null;
  /** Each address requested and its status. */
  readonly chain: ReadonlyArray<{ readonly url: string; readonly status: number }>;
  readonly end: 'completed' | 'loop' | 'too_many_hops' | 'left_allowed_hosts' | 'error';
  readonly errorCode: string | null;
}

export interface TesterHttpOptions {
  /** The own-origin request. Default: the platform `fetch`, read per call. */
  readonly fetchOwn?: typeof fetch;
  /** The allowed-host request. Default: `outboundFetch` from `@endora-commerce/platform/http`. */
  readonly outbound?: typeof outboundFetch;
  /** Passed to `outboundFetch`: a test's resolver and allow-list. */
  readonly outboundOptions?: Pick<OutboundFetchOptions, 'resolve' | 'allowList'>;
  readonly timeoutMs?: number;
  readonly maxBodyBytes?: number;
}

class RequestFailed extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export class TesterHttp {
  constructor(private readonly options: TesterHttpOptions = {}) {}

  /** Requests the address and follows its redirects, each hop re-checked; never throws for a remote failure. */
  async follow(input: FollowInput): Promise<FollowResult> {
    const chain: Array<{ url: string; status: number }> = [];
    const seen = new Set<string>();
    let url = input.url;
    let hops = 0;
    const result = (end: FollowResult['end'], finalUrl: string | null, finalStatus: number | null, errorCode: string | null = null): FollowResult => ({
      firstStatus: chain[0]?.status ?? null,
      hops,
      finalUrl,
      finalStatus,
      chain,
      end,
      errorCode,
    });
    for (;;) {
      const destination = destinationOf(url, input.origins);
      if (destination === null) return result('left_allowed_hosts', url.href, null);
      if (!(await input.takeRequest(url.hostname))) return result('error', url.href, null, 'request_limit');
      seen.add(url.href);
      let answer: { status: number; location: string | null };
      try {
        answer = await this.request(url, destination, url.origin === input.startOrigin ? input.basicAuth : null);
      } catch (err) {
        return result('error', url.href, null, err instanceof RequestFailed ? err.code : 'network');
      }
      chain.push({ url: url.href, status: answer.status });
      const redirect = answer.status >= 300 && answer.status < 400 && answer.location !== null;
      if (!redirect) return result('completed', url.href, answer.status);
      if (hops === input.maxHops) return result('too_many_hops', url.href, answer.status);
      let next: URL;
      try {
        next = new URL(answer.location as string, url);
      } catch {
        return result('error', url.href, answer.status, 'invalid_location');
      }
      hops += 1;
      if (seen.has(next.href)) return result('loop', next.href, null);
      url = next;
    }
  }

  private async request(url: URL, destination: TesterDestination, basicAuth: string | null): Promise<{ status: number; location: string | null }> {
    const headers: Record<string, string> = { 'user-agent': TESTER_USER_AGENT };
    if (basicAuth !== null) headers['authorization'] = `Basic ${Buffer.from(basicAuth, 'utf8').toString('base64')}`;
    const timeoutMs = this.options.timeoutMs ?? TESTER_REQUEST_TIMEOUT_MS;
    const maxBytes = this.options.maxBodyBytes ?? TESTER_MAX_BODY_BYTES;
    // One clock for the connection, the headers and the body.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new RequestFailed('timeout')), timeoutMs);
    try {
      const response =
        destination === 'own_origin'
          ? await (this.options.fetchOwn ?? globalThis.fetch)(url.href, {
              method: 'GET',
              headers,
              redirect: 'manual',
              credentials: 'omit',
              signal: controller.signal,
            })
          : await (this.options.outbound ?? outboundFetch)(
              url.href,
              { method: 'GET', headers, redirect: 'manual', signal: controller.signal },
              // The whole answer is held, so the bound is the platform's, not the own-origin cap.
              { ...this.options.outboundOptions, timeoutMs, maxResponseBytes: OUTBOUND_LIMITS.maxResponseBytes },
            );
      await readBodyCapped(response, maxBytes);
      return { status: response.status, location: response.headers.get('location') };
    } catch (err) {
      if (controller.signal.aborted) throw new RequestFailed('timeout');
      if (err instanceof OutboundDestinationRefusedError) throw new RequestFailed('destination_refused');
      if (err instanceof OutboundTransferError) throw new RequestFailed(err.kind === 'timeout' ? 'timeout' : 'response_too_large');
      throw new RequestFailed('network');
    } finally {
      clearTimeout(timer);
    }
  }
}
