import {
  ENTITY_ADDRESSED_SEGMENTS,
  MAX_SOURCE_LENGTH,
  notFoundPathAdmissible,
} from '@endora-commerce/contracts/url-redirect-matcher';
import { RESERVED_TOP_LEVEL_SEGMENTS } from '../../app/reserved-segments';
import { SALES_CHANNEL_REQUEST_HEADER, channelHeaders } from '../channel/channel-header';
import { LANGUAGE_PREFIX_REQUEST_HEADER } from '../i18n/locale-path';
import { backendBaseUrl } from '../env.mjs';
import { NOT_FOUND_LOG_REQUEST_HEADER } from './internal-headers';

/**
 * The storefront's URL-redirect telemetry (`specs/213-url-redirects/contracts/storefront-map.md`
 * §5; FR-035; research R-10): the middleware's count of rule hits, the render's count of
 * addresses nobody found, and the flush of both to
 * `POST /api/v1/storefront/url-redirects/telemetry`.
 *
 * One of each per runtime, in module scope: the middleware's runtime counts hits and flushes them
 * through `event.waitUntil` ({@link scheduleTelemetryFlush}); the render runtime counts not-found
 * paths and flushes them through `after()` ({@link reportNotFound}). Neither reads a map — the
 * render holds none (review 13); it reports only behind the header the middleware
 * stamps from its map. A flush runs at most every {@link TELEMETRY_FLUSH_EVERY_MS}, drains both
 * counters, and posts one body per channel, split so no body exceeds the route's 64 KB. A failed
 * post drops its batch: counts are operational telemetry, approximate by design, and a process that
 * stops loses what it had not sent.
 *
 * Bounded, because the channel code is a request header and paths are what visitors typed: at most
 * {@link MAX_HIT_CHANNELS} channels, {@link MAX_HIT_RULES_PER_CHANNEL} rules per channel and
 * {@link MAX_NOT_FOUND_PATHS} paths per window. A hit or a path past a bound is counted as dropped;
 * one on a channel past the bound is not kept.
 */

/** The telemetry route's bound on hit entries per flush. */
export const MAX_HIT_RULES_PER_CHANNEL = 2_000;

/** How many channels are counted at once (the bound the map reader holds too). */
export const MAX_HIT_CHANNELS = 256;

export interface RedirectHitBatch {
  /** The channel the hits were counted on, as the request named it; `undefined` = the default. */
  readonly channelCode: string | undefined;
  readonly hits: readonly { readonly ruleId: string; readonly count: number; readonly lastAt: string }[];
  /** Hits on rules past the per-channel bound. */
  readonly dropped: number;
}

export interface RedirectHitAggregator {
  record(channelCode: string | undefined, ruleId: string): void;
  /** Every channel's counts since the last drain, and nothing left behind. */
  drain(): RedirectHitBatch[];
}

interface ChannelHits {
  readonly channelCode: string | undefined;
  readonly rules: Map<string, { count: number; lastAt: number }>;
  dropped: number;
}

export function createRedirectHitAggregator(deps: { readonly now: () => number }): RedirectHitAggregator {
  let channels = new Map<string, ChannelHits>();
  const keyOf = (channelCode: string | undefined) => (channelCode === undefined ? 'default' : `code:${channelCode}`);

  return {
    record(channelCode, ruleId) {
      const key = keyOf(channelCode);
      let entry = channels.get(key);
      if (entry === undefined) {
        if (channels.size >= MAX_HIT_CHANNELS) return;
        entry = { channelCode, rules: new Map(), dropped: 0 };
        channels.set(key, entry);
      }
      const at = deps.now();
      const hit = entry.rules.get(ruleId);
      if (hit !== undefined) {
        hit.count += 1;
        hit.lastAt = at;
      } else if (entry.rules.size < MAX_HIT_RULES_PER_CHANNEL) {
        entry.rules.set(ruleId, { count: 1, lastAt: at });
      } else {
        entry.dropped += 1;
      }
    },
    drain() {
      const drained = channels;
      channels = new Map();
      return [...drained.values()].map((entry) => ({
        channelCode: entry.channelCode,
        hits: [...entry.rules].map(([ruleId, hit]) => ({ ruleId, count: hit.count, lastAt: new Date(hit.lastAt).toISOString() })),
        dropped: entry.dropped,
      }));
    },
  };
}

/** The telemetry route's bound on not-found entries per flush, held here per window. */
export const MAX_NOT_FOUND_PATHS = 1_000;

/** How often a runtime flushes, at most. */
export const TELEMETRY_FLUSH_EVERY_MS = 60_000;

/** The backend route the flush posts to. */
export const TELEMETRY_PATH = '/api/v1/storefront/url-redirects/telemetry';

/** The route's body limit (`URL_REDIRECT_TELEMETRY_BODY_LIMIT` in `@endora-commerce/contracts`). */
export const TELEMETRY_BODY_LIMIT = 65_536;

/**
 * The route's ceiling on one entry's count and on a flush's dropped count
 * (`URL_REDIRECT_TELEMETRY_COUNT_MAX` in `@endora-commerce/contracts`). A count past it is sent as
 * the ceiling, so the body stays within the contract.
 */
export const TELEMETRY_COUNT_MAX = 1_000_000;

const capped = (count: number) => Math.min(count, TELEMETRY_COUNT_MAX);

/** How long one post may take before it is given up. */
const POST_TIMEOUT_MS = 2_000;

/** Areas reserved on the storefront whose addresses are entities', and so are logged. */
const LOGGED_AREAS: readonly string[] = [...ENTITY_ADDRESSED_SEGMENTS, 'blog'];

interface KeyedEntry {
  readonly channelCode: string | undefined;
}

const keyOf = (channelCode: string | undefined) => (channelCode === undefined ? 'default' : `code:${channelCode}`);

export interface NotFoundBatch {
  readonly channelCode: string | undefined;
  readonly notFound: readonly { readonly path: string; readonly count: number; readonly firstAt: string; readonly lastAt: string }[];
  /** Paths past the per-window bound. */
  readonly dropped: number;
}

export interface NotFoundAggregator {
  record(channelCode: string | undefined, path: string): void;
  /** Every channel's paths since the last drain, and nothing left behind. */
  drain(): NotFoundBatch[];
}

interface ChannelNotFound extends KeyedEntry {
  readonly paths: Map<string, { count: number; firstAt: number; lastAt: number }>;
  dropped: number;
}

export function createNotFoundAggregator(deps: { readonly now: () => number }): NotFoundAggregator {
  let channels = new Map<string, ChannelNotFound>();
  let held = 0;

  return {
    record(channelCode, path) {
      const key = keyOf(channelCode);
      let entry = channels.get(key);
      if (entry === undefined) {
        if (channels.size >= MAX_HIT_CHANNELS) return;
        entry = { channelCode, paths: new Map(), dropped: 0 };
        channels.set(key, entry);
      }
      const at = deps.now();
      const seen = entry.paths.get(path);
      if (seen !== undefined) {
        seen.count += 1;
        seen.lastAt = at;
      } else if (held < MAX_NOT_FOUND_PATHS && path.length <= MAX_SOURCE_LENGTH) {
        entry.paths.set(path, { count: 1, firstAt: at, lastAt: at });
        held += 1;
      } else {
        entry.dropped += 1;
      }
    },
    drain() {
      const drained = channels;
      channels = new Map();
      held = 0;
      return [...drained.values()].map((entry) => ({
        channelCode: entry.channelCode,
        notFound: [...entry.paths].map(([path, seen]) => ({
          path,
          count: seen.count,
          firstAt: new Date(seen.firstAt).toISOString(),
          lastAt: new Date(seen.lastAt).toISOString(),
        })),
        dropped: entry.dropped,
      }));
    },
  };
}

/** One request body of the telemetry route, for one channel. */
export interface TelemetryPost {
  readonly channelCode: string | undefined;
  readonly body: string;
}

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).length;

/**
 * The drained counts as request bodies: one channel each, every body at most
 * {@link TELEMETRY_BODY_LIMIT} bytes, nothing lost. Each entry is added to the body being built
 * while the body still fits; then a new body starts.
 */
export function telemetryPosts(hits: readonly RedirectHitBatch[], notFound: readonly NotFoundBatch[]): TelemetryPost[] {
  const perChannel = new Map<string, { channelCode: string | undefined; hits: RedirectHitBatch['hits']; notFound: NotFoundBatch['notFound']; dropped: number }>();
  for (const batch of notFound) {
    perChannel.set(keyOf(batch.channelCode), { channelCode: batch.channelCode, hits: [], notFound: batch.notFound, dropped: batch.dropped });
  }
  for (const batch of hits) {
    const key = keyOf(batch.channelCode);
    const entry = perChannel.get(key);
    // Hits past the per-channel bound are not sent as `dropped`: that count is the not-found log's.
    if (entry === undefined) perChannel.set(key, { channelCode: batch.channelCode, hits: batch.hits, notFound: [], dropped: 0 });
    else perChannel.set(key, { ...entry, hits: batch.hits });
  }

  const posts: TelemetryPost[] = [];
  for (const entry of perChannel.values()) {
    if (entry.hits.length === 0 && entry.notFound.length === 0 && entry.dropped === 0) continue;
    const dropped = entry.dropped > 0 ? `,"dropped":${capped(entry.dropped)}` : '';
    // `{"hits":[],"notFound":[]` + dropped + `}`, before any entry.
    const frame = bytesOf(`{"hits":[],"notFound":[]${dropped}}`);
    let hitParts: string[] = [];
    let pathParts: string[] = [];
    let size = frame;
    let first = true;
    const close = () => {
      // Built from the serialised entries, so the size counted is the size sent.
      const json = `{"hits":[${hitParts.join(',')}],"notFound":[${pathParts.join(',')}]${first ? dropped : ''}}`;
      posts.push({ channelCode: entry.channelCode, body: json });
      first = false;
      hitParts = [];
      pathParts = [];
      size = frame;
    };
    const add = (parts: () => string[], item: unknown) => {
      const text = JSON.stringify(item);
      const cost = bytesOf(text) + 1;
      if (size + cost > TELEMETRY_BODY_LIMIT && hitParts.length + pathParts.length > 0) close();
      parts().push(text);
      size += cost;
    };
    for (const hit of entry.hits) add(() => hitParts, { ...hit, count: capped(hit.count) });
    for (const path of entry.notFound) add(() => pathParts, { ...path, count: capped(path.count) });
    if (first || hitParts.length + pathParts.length > 0) close();
  }
  return posts;
}

export interface TelemetryFlusherDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly now: () => number;
  /** The backend's address, host only. Read per flush, never captured. */
  readonly baseUrl: () => string;
  readonly hits: RedirectHitAggregator;
  readonly notFound: NotFoundAggregator;
}

export interface TelemetryFlusher {
  /** A flush when one is due, `null` when the last ran less than a minute ago. Never rejects. */
  flushIfDue(): Promise<void> | null;
  /** A flush now, due or not. Never rejects. */
  flush(): Promise<void>;
}

export function createTelemetryFlusher(deps: TelemetryFlusherDeps): TelemetryFlusher {
  let lastFlushAt = deps.now();

  async function post(item: TelemetryPost): Promise<void> {
    try {
      await deps.fetch(`${deps.baseUrl()}${TELEMETRY_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...channelHeaders(item.channelCode) },
        body: item.body,
        cache: 'no-store',
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
    } catch {
      // Dropped: the counts are approximate (FR-035).
    }
  }

  async function flush(): Promise<void> {
    lastFlushAt = deps.now();
    let posts: TelemetryPost[];
    try {
      posts = telemetryPosts(deps.hits.drain(), deps.notFound.drain());
    } catch {
      return;
    }
    await Promise.all(posts.map(post));
  }

  return {
    flushIfDue() {
      if (deps.now() - lastFlushAt < TELEMETRY_FLUSH_EVERY_MS) return null;
      return flush();
    },
    flush,
  };
}

/** What is reported for a request that answers not-found, or `null` when it reports nothing. */
export interface NotFoundReport {
  readonly channelCode: string | undefined;
  /** As the browser had it: the language prefix and the logical path, without the query. */
  readonly path: string;
}

interface HeaderSource {
  get(name: string): string | null;
}

/**
 * The address a not-found answer reports, read from the headers the middleware stamps: only behind
 * `x-endora-not-found-log: 1`, and only a path `notFoundPathAdmissible` admits on the logical path
 * (research R-10; review 4) — reserved storefront areas apart from the entity-addressed ones and the
 * blog, any `@`, any secret-looking segment are never reported.
 */
export function notFoundReportOf(headers: HeaderSource): NotFoundReport | null {
  if (headers.get(NOT_FOUND_LOG_REQUEST_HEADER) !== '1') return null;
  const logical = headers.get('x-pathname');
  if (logical === null || !logical.startsWith('/')) return null;
  const path = (logical.split('?')[0] ?? '').split('#')[0] ?? '';
  const admissible = notFoundPathAdmissible(path, {
    reservedSegments: RESERVED_TOP_LEVEL_SEGMENTS,
    languagePrefixes: [],
    entityAddressedSegments: LOGGED_AREAS,
  });
  if (!admissible) return null;
  const prefix = (headers.get(LANGUAGE_PREFIX_REQUEST_HEADER) ?? '').replace(/^\/+|\/+$/g, '');
  return {
    channelCode: headers.get(SALES_CHANNEL_REQUEST_HEADER) || undefined,
    path: prefix === '' ? path : `/${prefix}${path === '/' ? '' : path}`,
  };
}

const hitCounter = createRedirectHitAggregator({ now: () => Date.now() });
const notFoundCounter = createNotFoundAggregator({ now: () => Date.now() });
const flusher = createTelemetryFlusher({
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  baseUrl: backendBaseUrl,
  hits: hitCounter,
  notFound: notFoundCounter,
});

/** Count one answer of `ruleId` on `channelCode` in this runtime's counter. */
export function recordRedirectHit(channelCode: string | undefined, ruleId: string): void {
  hitCounter.record(channelCode, ruleId);
}

/** The middleware's flush: handed to the request's `event.waitUntil` when one is due. */
export function scheduleTelemetryFlush(event: { waitUntil(promise: Promise<unknown>): void } | undefined): void {
  if (event === undefined) return;
  const due = flusher.flushIfDue();
  if (due !== null) event.waitUntil(due);
}

let pendingFlush: ReturnType<typeof setTimeout> | null = null;

/** One flush a minute from now, unless one is waiting. It never keeps the process alive. */
function flushWithinTheMinute(): void {
  if (pendingFlush !== null) return;
  pendingFlush = setTimeout(() => {
    pendingFlush = null;
    void flusher.flush();
  }, TELEMETRY_FLUSH_EVERY_MS);
  pendingFlush.unref?.();
}

/** The requests already reported, by the headers object Next hands every reader of one request. */
const reportedRequests = new WeakSet<HeaderSource>();

/**
 * The report of a request that answers not-found, called where a route has decided on the 404
 * (`notFoundOrRedirect`), never from `app/not-found.tsx`, which Next renders for found pages too.
 * Counts the request's address when {@link notFoundReportOf} admits one, once however often the
 * request's metadata and page ask, and hands `after` the flush: at once when due, otherwise when
 * the minute is up, since no later not-found may come to carry it.
 */
export function reportNotFound(headers: HeaderSource, after: (task: () => Promise<void>) => void): void {
  const report = notFoundReportOf(headers);
  if (report === null || reportedRequests.has(headers)) return;
  reportedRequests.add(headers);
  notFoundCounter.record(report.channelCode, report.path);
  after(async () => {
    const due = flusher.flushIfDue();
    if (due === null) flushWithinTheMinute();
    else await due;
  });
}

/** A flush of this runtime's counts now, due or not. For tests. */
export function flushTelemetry(): Promise<void> {
  return flusher.flush();
}
