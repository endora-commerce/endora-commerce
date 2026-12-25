import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import {
  PROCESS_READER_DEPS,
  createChannelCache,
  type CrawlerPolicyReaderDeps,
  type KnownRead,
} from '../seo/crawler-policy';
import { redirectMapAnswer } from './map-answer';

/**
 * The middleware's copy of each sales channel's **public** redirect map
 * (`specs/213-url-redirects/contracts/storefront-map.md` §1; research R-2, R-7).
 *
 * One entry per channel on `createChannelCache`'s terms (`lib/seo/crawler-policy.ts`): it never
 * rejects, concurrent requests share one read, a process that knows nothing waits for its first
 * read once (within the two-second read limit), a stale copy is refreshed within a small budget and
 * served meanwhile, and the number of channels held is bounded. Two differences, both from the
 * contract:
 *
 * - **15 s freshness and a conditional GET.** A stale copy is checked with `If-None-Match` and the
 *   backend's `ETag`, so a check that finds nothing new costs one `304`. A rule saved on the backend
 *   is in force here within the window plus the compile (SC-002's 60 s).
 * - **What drops the copy.** Only a `503` with code `MODULE_DISABLED` — and a map of a format
 *   version this storefront cannot apply — drops it (off means absent). A `404` over a known map, a `5xx`, a `503`
 *   without the code, a timeout or an unreadable body keeps it, so a proxy's outage page does not
 *   switch every redirect off while it lasts (review item 1). The classification is
 *   `redirectMapAnswer`, shared with the sitemap's reader.
 *
 * Per process and per runtime, in the middleware's module scope (review item 13). The render
 * runtime holds one copy of its own since issue #3041, for the page head's `hreflang` alternates
 * and to tell whether a page may redirect to an address of its own (`lib/seo/hreflang-redirects.ts`).
 */

/** The backend route the map is read from. */
export const REDIRECT_MAP_PATH = '/api/v1/storefront/url-redirects/map';

/** How long a map is served without asking again (research R-2). */
export const REDIRECT_MAP_FRESH_FOR_MS = 15_000;

/**
 * How old a map may be when an **automatic** rule is about to answer from it. The backend drops such
 * a rule as soon as a page is back at the rule's source, so the copy is checked first: at most one
 * conditional GET per channel in this time, and only while such addresses are asked for.
 */
export const REDIRECT_MAP_RECENT_FOR_MS = 2_000;

interface HeldMap {
  readonly map: CompiledRedirectMap;
  /** The backend's `ETag` for it, sent back as `If-None-Match`; `null` when it sent none. */
  readonly etag: string | null;
}

export type RedirectMapRead =
  | { readonly kind: 'map'; readonly map: CompiledRedirectMap }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown' };

export interface RedirectMapReader {
  /** `channelCode`'s public map, or `null` when there is none to apply. Never rejects. */
  read(channelCode: string | undefined): Promise<CompiledRedirectMap | null>;
  /** The same, from a copy no older than {@link REDIRECT_MAP_RECENT_FOR_MS} when the backend answers in time. */
  readRecent(channelCode: string | undefined): Promise<CompiledRedirectMap | null>;
  /** The same as `read`, telling "no redirects here" (`none`) from "could not be read" (`unknown`). Never rejects. */
  readKnown(channelCode: string | undefined): Promise<RedirectMapRead>;
  /** How many channels are held. For tests. */
  size(): number;
}

async function jsonOrNull(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function classify(response: Response, known: KnownRead<HeldMap> | null): Promise<KnownRead<HeldMap> | null> {
  // No such route and no map ever read: an installation without the redirects module has no rule.
  // With a map in hand a `404` is a proxy's or an outage's, and keeps it.
  if (response.status === 404 && known?.kind !== 'value') return { kind: 'none' };
  const answer = redirectMapAnswer(response.status, response.status === 304 ? null : await jsonOrNull(response));
  switch (answer.kind) {
    case 'map':
      return { kind: 'value', value: { map: answer.map, etag: response.headers.get('etag') } };
    case 'unchanged':
      // Only ever asked conditionally about a map that is known; anything else is unreadable.
      return known !== null && known.kind === 'value' ? known : null;
    case 'absent':
      return { kind: 'none' };
    case 'unreadable':
      return null;
  }
}

export function createRedirectMapReader(deps: CrawlerPolicyReaderDeps): RedirectMapReader {
  const cache = createChannelCache<HeldMap>(deps, {
    path: REDIRECT_MAP_PATH,
    // Unused: `classify` reads every answer.
    parse: () => null,
    freshForMs: REDIRECT_MAP_FRESH_FOR_MS,
    requestHeaders: (known) =>
      known !== null && known.kind === 'value' && known.value.etag !== null ? { 'if-none-match': known.value.etag } : {},
    classify,
  });
  const mapOf = async (channelCode: string | undefined, freshForMs: number): Promise<CompiledRedirectMap | null> => {
    const read = await cache.read(channelCode, freshForMs);
    return read.kind === 'value' ? read.value.map : null;
  };
  return {
    read: (channelCode) => mapOf(channelCode, REDIRECT_MAP_FRESH_FOR_MS),
    readRecent: (channelCode) => mapOf(channelCode, REDIRECT_MAP_RECENT_FOR_MS),
    readKnown: async (channelCode) => {
      const read = await cache.read(channelCode, REDIRECT_MAP_FRESH_FOR_MS);
      return read.kind === 'value' ? { kind: 'map', map: read.value.map } : read;
    },
    size: () => cache.size(),
  };
}

const reader = createRedirectMapReader(PROCESS_READER_DEPS);

/** This process's copy of `channelCode`'s public redirect map, or `null`. Never rejects. */
export function readRedirectMap(channelCode: string | undefined): Promise<CompiledRedirectMap | null> {
  return reader.read(channelCode);
}

/** The same from a copy read within the last seconds: asked before an automatic rule answers. Never rejects. */
export function readRecentRedirectMap(channelCode: string | undefined): Promise<CompiledRedirectMap | null> {
  return reader.readRecent(channelCode);
}
