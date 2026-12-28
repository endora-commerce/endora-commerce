import { channelHeaders } from '../channel/channel-header';

/**
 * A question the middleware asks before it sends an address to a language: has the page this
 * address names moved to another key there? Products (`product-key-hop.ts`) and blog posts and
 * categories (`blog-key-hop.ts`) keep their former URL keys themselves, and a catalogue category has
 * its keys of other languages (`category-key-hop.ts`), so the channel's public redirect map does not
 * know them, and their own page would answer only after the language redirect.
 *
 * It is the one backend read of the middleware made after the others, so it is kept cheap
 * (issue #3205):
 *
 * - **An anonymous visitor's "no"** — a live key above all — is remembered for
 *   {@link KEY_HOP_NEGATIVE_TTL_MS} per channel, language and key. A signed-in buyer is always asked
 *   about: the answer may depend on who they are. A redirect is never remembered, as a former key
 *   can be taken again.
 * - **A slow or failing backend** costs a wait of {@link KEY_HOP_TIMEOUT_MS} at most. After
 *   {@link KEY_HOP_FAILURES_BEFORE_PAUSE} failures in a row nobody asks for {@link KEY_HOP_BACKOFF_MS}
 *   and the language redirect is sent at once; then one question decides whether the pause goes on. A
 *   single failure pauses nobody.
 * - **The visitor's `x-forwarded-for`** goes along as received, so the backend's request limit counts
 *   the visitor and not this server.
 */

/** How long the middleware waits for the answer before it sends the language redirect as before. */
export const KEY_HOP_TIMEOUT_MS = 500;

/** How many timeouts, connection errors or 5xx answers in a row make everybody stop asking. */
export const KEY_HOP_FAILURES_BEFORE_PAUSE = 3;

/** How long nobody asks then. */
export const KEY_HOP_BACKOFF_MS = 5_000;

/** How long an anonymous visitor's "no" is remembered. */
export const KEY_HOP_NEGATIVE_TTL_MS = 60_000;

/** How many of them are remembered at once. */
export const KEY_HOP_CACHE_MAX = 5_000;

/** Who asks, and on which channel and language. */
export interface KeyHopVisitor {
  /** The channel the backend is to answer on; `undefined` = its default. */
  readonly channelCode: string | undefined;
  /** The language the visitor is about to be sent to. */
  readonly languageCode: string;
  /** The visitor's session cookie value, or `null`: a page may be open to some buyers only. */
  readonly sessionCookie: string | null;
  /** The visitor's `x-forwarded-for` exactly as it reached this server, or `null`. */
  readonly forwardedFor: string | null;
}

export interface KeyHopDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly baseUrl: () => string;
  readonly now: () => number;
}

export interface KeyHopSource {
  /** The backend route the key is appended to. */
  readonly resolvePath: string;
  /** Whether a path the backend answered is a page of this kind; any other is not followed. */
  readonly isPagePath: (path: string) => boolean;
  /** Whether a temporary redirect is followed too; without it only a permanent one is. */
  readonly followsTemporary?: boolean;
}

/** Where the page is, and whether for good. */
export interface KeyHopAnswer {
  readonly path: string;
  readonly permanent: boolean;
}

/** The redirect in the resolve's body, when `source` follows it, or `null`. */
function answerOf(body: unknown, source: KeyHopSource): KeyHopAnswer | null {
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return null;
  const { kind, path, permanent } = data as { kind?: unknown; path?: unknown; permanent?: unknown };
  if (kind !== 'redirect' || typeof permanent !== 'boolean' || typeof path !== 'string') return null;
  if (!permanent && source.followsTemporary !== true) return null;
  return source.isPagePath(path) ? { path, permanent } : null;
}

/**
 * Where the resolve redirects `key`, when `source` follows that redirect, else `null`. Never
 * rejects. The caller asks only about a key the grammar of its kind allows.
 */
export function createKeyHop(deps: KeyHopDeps, source: KeyHopSource): (key: string, visitor: KeyHopVisitor) => Promise<KeyHopAnswer | null> {
  /** Question → when its "no" stops counting. Insertion order is age order. */
  const negatives = new Map<string, number>();
  let pausedUntil = 0;
  let failuresInARow = 0;

  function remember(question: string): void {
    negatives.delete(question);
    const oldest = negatives.keys().next().value;
    if (negatives.size >= KEY_HOP_CACHE_MAX && oldest !== undefined) negatives.delete(oldest);
    negatives.set(question, deps.now() + KEY_HOP_NEGATIVE_TTL_MS);
  }

  function failed(): null {
    failuresInARow += 1;
    if (failuresInARow >= KEY_HOP_FAILURES_BEFORE_PAUSE) pausedUntil = deps.now() + KEY_HOP_BACKOFF_MS;
    return null;
  }

  return async (key, visitor) => {
    if (deps.now() < pausedUntil) return null;
    const anonymous = !visitor.sessionCookie;
    const question = JSON.stringify([visitor.channelCode ?? null, visitor.languageCode, key]);
    if (anonymous && deps.now() < (negatives.get(question) ?? 0)) return null;
    try {
      const response = await deps.fetch(`${deps.baseUrl()}${source.resolvePath}${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'accept-language': visitor.languageCode,
          ...channelHeaders(visitor.channelCode),
          ...(visitor.sessionCookie ? { cookie: `b2b_session=${visitor.sessionCookie}` } : {}),
          ...(visitor.forwardedFor ? { 'x-forwarded-for': visitor.forwardedFor } : {}),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(KEY_HOP_TIMEOUT_MS),
      });
      if (response.status >= 500) return failed();
      const moved = response.status === 200 ? answerOf(await response.json(), source) : null;
      failuresInARow = 0;
      if (moved === null && anonymous && [200, 404, 410].includes(response.status)) remember(question);
      return moved;
    } catch {
      return failed();
    }
  };
}
