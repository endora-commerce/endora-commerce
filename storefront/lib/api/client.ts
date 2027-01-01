/**
 * Server-side fetch wrapper for the storefront.
 *
 * Themes inherit this layer untouched and only customise `components/*`.
 * The wrapper:
 *   - reads `BACKEND_BASE_URL` through `lib/env.mjs`, which **refuses** rather
 *     than defaulting: see that module for why an invented address is worse
 *     than a refusal here.
 *   - threads the active Sales Channel + locale through every request via
 *     the `X-Sales-Channel` and `Accept-Language` headers, so server-side
 *     tenancy + i18n resolution stays in one place. A caller that passes no
 *     channel gets the request's stamped one (`activeChannelHeaders`).
 *   - opts every fetch into Next's native cache machinery; pages choose
 *     `revalidate` per route per Principle VII (SSR for catalog/PDP).
 *
 * `apiGet` asks without a credential, deliberately: its answers are public and
 * shared. A read whose answer depends on the buyer goes through
 * `apiGetForViewer`. The buyer's session is sent with `cache: 'no-store'` only,
 * by one function (`readAsViewer`), so no shared cache ever holds its answer.
 */

import { cache } from 'react';
import { backendBaseUrl } from '../env.mjs';
import { activeChannelHeaders } from './channel-headers';
import { withReadTimeout } from './read-timeout';

/**
 * The backend's origin, read per call.
 *
 * **Not a module-scope constant, and that is measured rather than stylistic.**
 * `BACKEND_BASE_URL` is a *run-time* value — `deploy/compose.prod.yml` sets it
 * on the container and `storefront/Dockerfile` deliberately does not pass it as
 * a build arg — but `next build`'s collect-page-data phase evaluates every
 * route's module scope, so a `const baseUrl = backendBaseUrl()` here made the
 * image build fail on `/sitemap.xml` and `/manifest.webmanifest` for a variable
 * that is correctly absent at that moment. Reading it inside the call is also
 * what `lib/api/backend-reachability.ts` does, for its own half of the same
 * reason: a container configured at start-up is only honoured by a read that
 * happens then.
 */

export interface RequestContext {
  /**
   * Sales-channel code. When undefined, the transport sends the channel
   * `middleware.ts` stamped on the request being served, and outside a request
   * none — the backend then resolves its system default.
   */
  salesChannelCode?: string | undefined;
  /** Effective storefront locale, e.g. `en-US`. */
  locale?: string | undefined;
  /** Buyer-selected display currency (from the `currency` cookie), e.g. `EUR`. */
  currency?: string | undefined;
  /**
   * Raw `b2b_session` cookie value of the buyer in front of the page, or
   * `undefined` for a visitor with no session (issue #265).
   *
   * **{@link apiGetForViewer} sends it, and {@link apiGet} only after a closed
   * channel refused the anonymous read.** On an open channel a public read
   * stays anonymous, which keeps the crawler's representation and the shared
   * Data Cache entry the ones that shipped before per-viewer pricing existed.
   */
  viewerSession?: string | undefined;
}

export interface FetchOptions {
  /** Next.js revalidate hint in seconds. `false` disables caching. */
  revalidate?: number | false;
  /** Tag the cache entry so it can be invalidated by name. */
  tags?: string[];
}


export class StorefrontApiError extends Error {
  readonly status: number;
  readonly code: string;
  /**
   * The backend's human-readable message *without* the `CODE: ` prefix that
   * `message` carries for logs. Use this when surfacing the error to end
   * users (e.g. the login form) so they don't see the raw error code.
   */
  readonly detail: string;
  readonly requestId?: string;
  /**
   * The envelope's `details`, as the backend sent them — what a caller acting on a refusal needs
   * beyond its code (feature 170: the refused answers of `FORM_SUBMISSION_INVALID`, the reason of
   * `FORM_NOT_ACCEPTING`). Absent when the envelope carried none.
   */
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, requestId?: string, details?: unknown) {
    super(`${code}: ${message}`);
    this.status = status;
    this.code = code;
    this.detail = message;
    if (requestId !== undefined) this.requestId = requestId;
    if (details !== undefined) this.details = details;
  }
}

/** The channels that refused an anonymous read during this page render; outside a render, none. */
const closedChannels = cache((): Set<string> => new Set());

/**
 * A GET whose answer is the same for everyone the sales channel admits.
 *
 * **First the anonymous read**, on the shared Data Cache entry; on a channel open to anonymous
 * visitors it is the only request, for a signed-in buyer too. **A channel closed to them** answers
 * it `403 SALES_CHANNEL_SIGN_IN_REQUIRED`: with the buyer's session in `ctx` the read is then
 * repeated as the buyer and stored nowhere, and the render's later reads ask as the buyer at once.
 * Without a session the refusal is thrown.
 */
export async function apiGet<T>(
  path: string,
  ctx: RequestContext = {},
  options: FetchOptions = {},
): Promise<T> {
  const session = ctx.viewerSession;
  if (!session) return await readShared<T>(path, ctx, options);
  const channel = ctx.salesChannelCode ?? '';
  if (!closedChannels().has(channel)) {
    try {
      return await readShared<T>(path, ctx, options);
    } catch (err) {
      if (!isSignInRequired(err)) throw err;
      closedChannels().add(channel);
    }
  }
  return await readAsViewer<T>(path, ctx, session);
}

/** Whether a read was refused because the channel is closed to anonymous visitors. */
export function isSignInRequired(err: unknown): boolean {
  return err instanceof StorefrontApiError && err.code === 'SALES_CHANNEL_SIGN_IN_REQUIRED';
}

/**
 * Whether a closed channel refused a visitor with no session. The middleware sends such a visitor to
 * sign in from every document path, so what is left is a file-like address (`/c/x.jpg`), and a page
 * answers it as not found: the answer it gets on an open channel, and one that reveals nothing.
 */
export function isClosedToVisitor(err: unknown, ctx: RequestContext): boolean {
  return isSignInRequired(err) && !ctx.viewerSession;
}

async function readShared<T>(path: string, ctx: RequestContext, options: FetchOptions): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (ctx.locale) headers['Accept-Language'] = ctx.locale;

  const init: RequestInit & {
    headers: Record<string, string>;
    next?: { revalidate?: number | false; tags?: string[] };
  } = {
    method: 'GET',
    headers,
  };
  if (options.revalidate !== undefined || options.tags) {
    init.next = {};
    if (options.revalidate !== undefined) init.next.revalidate = options.revalidate;
    if (options.tags) init.next.tags = options.tags;
  } else {
    init.cache = 'no-store';
  }

  return await send<T>(path, init, ctx);
}

/**
 * A GET whose answer depends on **who is asking** — today, every read that
 * carries a price (issue #265).
 *
 * Two shapes, and the split is the whole point:
 *
 *  - **No session** — delegates to {@link apiGet} verbatim. Same headers, same
 *    `next.revalidate`, same `tags`, so the anonymous request lands on exactly
 *    the shared Data Cache entry it landed on before this function existed.
 *    That entry is the crawler's representation and the storefront's 60 s
 *    window (Principle VII), and nothing here may move it.
 *  - **A session** — forwards the buyer's `b2b_session` cookie and sets
 *    `cache: 'no-store'`, with **no** `next` options at all. A negotiated
 *    figure resolved for one organisation must never enter a cache another
 *    caller can read, and Next's Data Cache is keyed on the URL, not on the
 *    credential: leaving `revalidate` set here would store one buyer's price
 *    under a key every other buyer's request also computes. The backend closes
 *    the same direction independently with `Cache-Control: private, no-store`
 *    (`markPersonalisedPricing`), so neither side is the only guard.
 *
 * Called from the server, not the browser: every storefront route is rendered
 * dynamically (`export const dynamic = 'force-dynamic'` in the root layout), so
 * there is no static or revalidated **page** to lose by resolving the price
 * during the render — and resolving it there is what keeps the buyer from
 * seeing the public figure first and their own a moment later.
 */
export async function apiGetForViewer<T>(
  path: string,
  ctx: RequestContext = {},
  options: FetchOptions = {},
): Promise<T> {
  if (!ctx.viewerSession) return await apiGet<T>(path, ctx, options);
  return await readAsViewer<T>(path, ctx, ctx.viewerSession);
}

async function readAsViewer<T>(path: string, ctx: RequestContext, session: string): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Cookie: `b2b_session=${session}`,
  };
  if (ctx.locale) headers['Accept-Language'] = ctx.locale;

  return await send<T>(path, { method: 'GET', headers, cache: 'no-store' }, ctx);
}

/**
 * The same context with the buyer's credential dropped.
 *
 * For the reader that must stay the canonical public answer even on a page a
 * buyer is signed in to — `generateMetadata`, whose output is the crawler's and
 * the social card's, and which carries no price to personalise.
 */
export function withoutViewer(ctx: RequestContext): RequestContext {
  const { viewerSession: _viewerSession, ...rest } = ctx;
  return rest;
}

/**
 * The one place a read reaches the backend, and so the one place the channel is
 * added: the caller's `ctx.salesChannelCode`, or the request's stamped channel
 * when the caller passed none (`activeChannelHeaders`). A read that names no
 * channel is answered on the system default — a different store, with its own
 * access rule and prices (`specs/154-sales-channel-access/`).
 *
 * For the same reason it is where a read stops waiting (`withReadTimeout`, issue #2916).
 */
async function send<T>(
  path: string,
  init: RequestInit & {
    headers: Record<string, string>;
    next?: { revalidate?: number | false; tags?: string[] };
  },
  ctx: RequestContext,
): Promise<T> {
  return await withReadTimeout(path, async () => {
    const response = await fetch(`${backendBaseUrl()}${path}`, {
      ...init,
      headers: { ...init.headers, ...(await activeChannelHeaders(ctx)) },
    });
    if (!response.ok) {
      const envelope = (await response.json().catch(() => null)) as
        | { error: { code: string; message: string; requestId?: string } }
        | null;
      if (envelope?.error) {
        throw new StorefrontApiError(
          response.status,
          envelope.error.code,
          envelope.error.message,
          envelope.error.requestId,
        );
      }
      throw new StorefrontApiError(response.status, 'INTERNAL', `HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  });
}
