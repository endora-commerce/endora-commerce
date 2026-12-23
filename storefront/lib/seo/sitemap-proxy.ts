/**
 * `/sitemap.xml` and the files it names, served from the backend
 * (`specs/217-sitemap-index/contracts/storefront-sitemap-api.md` §5, research R-15, R-21).
 *
 * The backend renders and stores every file. This module asks it, per request:
 *
 *  * the manifest (`GET /api/v1/storefront/seo/sitemap`) first, always — it says whether the
 *    channel advertises a sitemap, on which origin, and whether the host this request was served on
 *    is that origin's (`hostCheck`). The storefront compares nothing itself;
 *  * then, for a file, the file (`…/sitemap/files/:name`) or the fixed pages (`…/sitemap/pages`).
 *
 * | Manifest | `/sitemap.xml` | a file |
 * | --- | --- | --- |
 * | `ready` | index: `sitemap-pages.xml` (unless `pagesUrlCount` is 0), then the files | streamed |
 * | `none`, an unknown state, `MODULE_DISABLED`, `404` | `404` | `404` |
 * | `pending` | `503`, `Retry-After: 120` | `503`, `Retry-After: 120` |
 * | `hostCheck` other than `ok` / `unchecked` | `503`, `Retry-After: 300`, logged | the same |
 * | no answer, or an answer that is not a manifest | `503`, `Retry-After: 300` | the same |
 *
 * Every backend call asks for `identity`: Next compresses towards the client and no backend
 * `Content-Encoding` is forwarded (review N14).
 *
 * ## The file cache
 *
 * A crawler fetches the same files again and again, and a file can be megabytes. The backend
 * answers them `Cache-Control: public, no-cache` with a strong `ETag`: a cache may keep the bytes
 * and must revalidate on every use. {@link SitemapFileCache} is that cache, in this process: each
 * request still asks the backend, with `If-None-Match`, and a `304` serves the stored bytes. So a
 * file the backend withholds or no longer has is never served from it — a `404` drops it — and a
 * stored body is keyed by the backend address, the channel and the origin, so it never crosses
 * either. It is bounded by bytes and by entries.
 */

import { SITEMAP_FILE_NAME_RE, SITEMAP_REQUEST_HOST_HEADER, renderSitemapIndex } from '@endora-commerce/contracts/seo-sitemap';

import { SALES_CHANNEL_HEADER, channelHeaders } from '../channel/channel-header';
import { requestChannelCode } from './crawler-file-response';
import { SITEMAP_STATIC_ROUTES } from './sitemap-routes';

/** The backend's manifest route. */
export const SITEMAP_MANIFEST_PATH = '/api/v1/storefront/seo/sitemap';
/** The backend's stored files, by name. */
export const SITEMAP_FILE_PATH = '/api/v1/storefront/seo/sitemap/files';
/** The backend's rendering of the storefront's fixed pages. */
export const SITEMAP_PAGES_PATH = '/api/v1/storefront/seo/sitemap/pages';
/** The name of the storefront's own file, the first in the index. */
export const SITEMAP_PAGES_FILE = 'sitemap-pages.xml';

/** `Retry-After` while a channel's first build runs. */
export const SITEMAP_PENDING_RETRY_AFTER_SECONDS = 120;
/** `Retry-After` when the backend cannot be asked, or the host is not the origin's. */
export const SITEMAP_UNAVAILABLE_RETRY_AFTER_SECONDS = 300;
/** How long the backend may take to answer: with the manifest, or with a file's headers. */
export const SITEMAP_READ_TIMEOUT_MS = 10_000;
/** How often one origin mismatch is logged per channel and host. */
const MISMATCH_LOG_EVERY_MS = 60_000;

const XML_CONTENT_TYPE = 'application/xml; charset=utf-8';
const INDEX_CACHE_CONTROL = 'public, max-age=300';
const FILE_CACHE_CONTROL = 'public, no-cache';
/** Every answer a cache may keep is one sales channel's, at an address the channels share. */
const VARY = { Vary: SALES_CHANNEL_HEADER } as const;

export interface SitemapProxyDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** The backend's address. Read per request. */
  readonly baseUrl: () => string;
  readonly now: () => number;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
  /** Absent: nothing is stored. */
  readonly cache?: SitemapFileCache;
  /** {@link SITEMAP_READ_TIMEOUT_MS} when absent. */
  readonly readTimeoutMs?: number;
}

interface ManifestFile {
  readonly url: string;
  readonly lastModified: string;
}

interface Manifest {
  readonly state: 'ready' | 'pending' | 'none';
  readonly hostOk: boolean;
  readonly pagesUrlCount: number;
  readonly origin: string;
  readonly files: readonly ManifestFile[];
}

type ManifestRead = { readonly kind: 'manifest'; readonly manifest: Manifest } | { readonly kind: 'off' } | { readonly kind: 'unavailable' };

// -- Answers ---------------------------------------------------------------------------------------

function notFound(): Response {
  // Five minutes, like the index, so a policy change is seen within them (review S1).
  return new Response('Not found.\n', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': INDEX_CACHE_CONTROL, ...VARY },
  });
}

function unavailable(retryAfterSeconds: number): Response {
  return new Response('The sitemap is temporarily unavailable. Try again later.\n', {
    status: 503,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': String(retryAfterSeconds),
    },
  });
}

// -- The manifest ----------------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function absoluteHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * The members this storefront reads, or `null` for a body that is not a manifest. Tolerant of
 * values it does not know where the contract says how to read them (D-302): an unknown `state` is
 * "no sitemap advertised", an unknown `hostCheck` a mismatch.
 */
export function parseSitemapManifest(body: unknown): Manifest | null {
  if (!isObject(body) || !isObject(body['data'])) return null;
  const data = body['data'];
  const { state, hostCheck, pagesUrlCount, origin, files } = data;
  if (typeof state !== 'string' || typeof hostCheck !== 'string') return null;
  if (typeof pagesUrlCount !== 'number' || !Number.isInteger(pagesUrlCount) || pagesUrlCount < 0) return null;
  if (!absoluteHttpUrl(origin) || !Array.isArray(files)) return null;
  const listed: ManifestFile[] = [];
  for (const file of files) {
    if (!isObject(file) || typeof file['name'] !== 'string' || !SITEMAP_FILE_NAME_RE.test(file['name'])) return null;
    if (!absoluteHttpUrl(file['url']) || typeof file['lastModified'] !== 'string') return null;
    listed.push({ url: file['url'], lastModified: file['lastModified'] });
  }
  return {
    state: state === 'ready' || state === 'pending' ? state : 'none',
    hostOk: hostCheck === 'ok' || hostCheck === 'unchecked',
    pagesUrlCount,
    origin: origin.replace(/\/+$/u, ''),
    files: listed,
  };
}

function saysModuleDisabled(body: unknown): boolean {
  return isObject(body) && isObject(body['error']) && body['error']['code'] === 'MODULE_DISABLED';
}

async function jsonOrNull(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/**
 * The host this request was served on, as the deployment's proxy set it: the first forwarded host,
 * else `Host`, else the URL's. Not the URL first: on the standalone server a route handler's URL
 * carries the address the server binds (`0.0.0.0:3000`), whatever the client asked for.
 */
function requestHost(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  const host = request.headers.get('host')?.trim();
  if (host) return host;
  const nextUrl = (request as Request & { nextUrl?: URL }).nextUrl;
  return (nextUrl ?? new URL(request.url)).host;
}

function backendHeaders(channelCode: string | undefined, accept: string): Record<string, string> {
  return { accept, 'accept-encoding': 'identity', ...channelHeaders(channelCode) };
}

async function readManifest(
  request: Request,
  channelCode: string | undefined,
  paths: readonly string[],
  deps: SitemapProxyDeps,
): Promise<ManifestRead> {
  const query = new URLSearchParams(paths.map((path) => ['path', path]));
  const suffix = paths.length > 0 ? `?${query.toString()}` : '';
  let response: Response;
  try {
    response = await deps.fetch(`${deps.baseUrl()}${SITEMAP_MANIFEST_PATH}${suffix}`, {
      headers: { ...backendHeaders(channelCode, 'application/json'), [SITEMAP_REQUEST_HOST_HEADER]: requestHost(request) },
      cache: 'no-store',
      signal: AbortSignal.timeout(deps.readTimeoutMs ?? SITEMAP_READ_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.status === 404) return { kind: 'off' };
  if (response.status === 503 && saysModuleDisabled(await jsonOrNull(response))) return { kind: 'off' };
  if (response.status !== 200) return { kind: 'unavailable' };
  const manifest = parseSitemapManifest(await jsonOrNull(response));
  return manifest === null ? { kind: 'unavailable' } : { kind: 'manifest', manifest };
}

const mismatchLoggedAt = new Map<string, number>();

function logMismatch(deps: SitemapProxyDeps, channelCode: string | undefined, host: string, origin: string): void {
  const key = `${channelCode ?? ''}\n${host}`;
  const last = mismatchLoggedAt.get(key);
  const now = deps.now();
  if (last !== undefined && now - last < MISMATCH_LOG_EVERY_MS) return;
  if (mismatchLoggedAt.size >= 256) mismatchLoggedAt.clear();
  mismatchLoggedAt.set(key, now);
  deps.log('sitemapOriginMismatch', { channel: channelCode ?? null, requestHost: host, originHost: new URL(origin).host });
}

/**
 * The manifest's answer for this request, or the response that ends it. `none` before the host
 * check: a channel with no sitemap has nothing a wrong host could misstate.
 */
async function servedManifest(
  request: Request,
  channelCode: string | undefined,
  paths: readonly string[],
  deps: SitemapProxyDeps,
): Promise<Manifest | Response> {
  const read = await readManifest(request, channelCode, paths, deps);
  if (read.kind === 'off') return notFound();
  if (read.kind === 'unavailable') return unavailable(SITEMAP_UNAVAILABLE_RETRY_AFTER_SECONDS);
  const { manifest } = read;
  if (manifest.state === 'none') return notFound();
  if (!manifest.hostOk) {
    logMismatch(deps, channelCode, requestHost(request), manifest.origin);
    return unavailable(SITEMAP_UNAVAILABLE_RETRY_AFTER_SECONDS);
  }
  if (manifest.state === 'pending') return unavailable(SITEMAP_PENDING_RETRY_AFTER_SECONDS);
  return manifest;
}

// -- /sitemap.xml ----------------------------------------------------------------------------------

export async function sitemapIndexResponse(request: Request, deps: SitemapProxyDeps): Promise<Response> {
  const manifest = await servedManifest(request, requestChannelCode(request), SITEMAP_STATIC_ROUTES, deps);
  if (manifest instanceof Response) return manifest;
  const files = [
    ...(manifest.pagesUrlCount > 0 ? [{ url: `${manifest.origin}/${SITEMAP_PAGES_FILE}` }] : []),
    ...manifest.files,
  ];
  // An index naming no file is invalid (sitemaps.org `siteindex.xsd`).
  if (files.length === 0) return notFound();
  return new Response(renderSitemapIndex(files), {
    status: 200,
    headers: { 'Content-Type': XML_CONTENT_TYPE, 'Cache-Control': INDEX_CACHE_CONTROL, ...VARY },
  });
}

// -- The files -------------------------------------------------------------------------------------

/** One stored file: its bytes under the backend's `ETag`. */
export interface CachedSitemapFile {
  readonly etag: string;
  readonly lastModified: string | null;
  readonly body: Uint8Array<ArrayBuffer>;
}

export interface SitemapFileCacheLimits {
  /** All entries together. */
  readonly maxBytes: number;
  /** One entry; a larger file is streamed and not stored. */
  readonly maxEntryBytes: number;
  readonly maxEntries: number;
}

/** 32 MiB in all, 8 MiB per file (a 10 000-address file is about 6.5 MB), 256 files. */
export const SITEMAP_FILE_CACHE_LIMITS: SitemapFileCacheLimits = {
  maxBytes: 32 * 1024 * 1024,
  maxEntryBytes: 8 * 1024 * 1024,
  maxEntries: 256,
};

/** Least recently used first out; bounded by bytes and by entries. */
export class SitemapFileCache {
  readonly #entries = new Map<string, CachedSitemapFile>();
  #bytes = 0;

  constructor(readonly limits: SitemapFileCacheLimits = SITEMAP_FILE_CACHE_LIMITS) {}

  get(key: string): CachedSitemapFile | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: CachedSitemapFile): void {
    this.delete(key);
    if (entry.body.byteLength > this.limits.maxEntryBytes) return;
    while (
      this.#entries.size > 0 &&
      (this.#bytes + entry.body.byteLength > this.limits.maxBytes || this.#entries.size >= this.limits.maxEntries)
    ) {
      const oldest = this.#entries.keys().next().value as string;
      this.delete(oldest);
    }
    this.#entries.set(key, entry);
    this.#bytes += entry.body.byteLength;
  }

  delete(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.#entries.delete(key);
    this.#bytes -= entry.body.byteLength;
  }

  size(): number {
    return this.#entries.size;
  }

  bytes(): number {
    return this.#bytes;
  }
}

function entityTags(value: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//u, ''))
    .filter((tag) => tag !== '');
}

function fileHeaders(etag: string | null, lastModified: string | null): Headers {
  const headers = new Headers({ 'Content-Type': XML_CONTENT_TYPE, 'Cache-Control': FILE_CACHE_CONTROL, ...VARY });
  if (etag !== null) headers.set('ETag', etag);
  if (lastModified !== null) headers.set('Last-Modified', lastModified);
  return headers;
}

function notModified(etag: string, lastModified: string | null): Response {
  const headers = fileHeaders(etag, lastModified);
  headers.delete('Content-Type');
  return new Response(null, { status: 304, headers });
}

/** The body passed through to the client, stored when it ends within the entry bound. */
function storedWhileStreamed(body: ReadableStream<Uint8Array>, store: (bytes: Uint8Array<ArrayBuffer>) => void, maxBytes: number): ReadableStream<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  let keep = true;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (keep) {
          length += chunk.byteLength;
          if (length > maxBytes) {
            keep = false;
            chunks.length = 0;
          } else {
            chunks.push(chunk);
          }
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (!keep) return;
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        store(bytes);
      },
    }),
  );
}

export async function sitemapFileResponse(request: Request, name: string, deps: SitemapProxyDeps): Promise<Response> {
  if (!SITEMAP_FILE_NAME_RE.test(name)) return notFound();
  const channelCode = requestChannelCode(request);
  const manifest = await servedManifest(request, channelCode, [], deps);
  if (manifest instanceof Response) return manifest;

  const address =
    name === SITEMAP_PAGES_FILE
      ? `${deps.baseUrl()}${SITEMAP_PAGES_PATH}?${new URLSearchParams(SITEMAP_STATIC_ROUTES.map((path) => ['path', path])).toString()}`
      : `${deps.baseUrl()}${SITEMAP_FILE_PATH}/${name}`;
  // The backend address, the channel and the origin: a stored body crosses none of them.
  const key = `${address}\n${channelCode === undefined ? 'default' : `code:${channelCode}`}\n${manifest.origin}`;
  const cache = deps.cache;
  const stored = cache?.get(key);
  const clientTags = entityTags(request.headers.get('if-none-match'));

  // The limit ends with the answer's headers: a signal that fires later would cut off a file a slow
  // client is still reading.
  const ask = async (ifNoneMatch: readonly string[]): Promise<Response | null> => {
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), deps.readTimeoutMs ?? SITEMAP_READ_TIMEOUT_MS);
    try {
      return await deps.fetch(address, {
        headers: {
          ...backendHeaders(channelCode, 'application/xml'),
          ...(ifNoneMatch.length > 0 ? { 'if-none-match': ifNoneMatch.join(', ') } : {}),
        },
        cache: 'no-store',
        signal: waiting.signal,
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await ask([...new Set([...clientTags, ...(stored ? [stored.etag] : [])])]);
  if (response?.status === 304) {
    const current = response.headers.get('etag');
    if (current !== null && (clientTags.includes(current) || clientTags.includes('*'))) {
      return notModified(current, response.headers.get('last-modified') ?? stored?.lastModified ?? null);
    }
    if (current !== null && stored !== undefined && stored.etag === current) {
      return new Response(stored.body, { status: 200, headers: fileHeaders(stored.etag, stored.lastModified) });
    }
    // A 304 this request cannot use: ask for the body.
    response = await ask([]);
  }
  if (response === null) return unavailable(SITEMAP_UNAVAILABLE_RETRY_AFTER_SECONDS);
  if (response.status === 404) {
    cache?.delete(key);
    return notFound();
  }
  if (response.status === 503 && saysModuleDisabled(await jsonOrNull(response.clone()))) {
    cache?.delete(key);
    return notFound();
  }
  if (response.status !== 200 || response.body === null) return unavailable(SITEMAP_UNAVAILABLE_RETRY_AFTER_SECONDS);

  const etag = response.headers.get('etag');
  const lastModified = response.headers.get('last-modified');
  const body =
    cache !== undefined && etag !== null
      ? storedWhileStreamed(response.body, (bytes) => cache.set(key, { etag, lastModified, body: bytes }), cache.limits.maxEntryBytes)
      : response.body;
  return new Response(body, { status: 200, headers: fileHeaders(etag, lastModified) });
}

// -- This process ----------------------------------------------------------------------------------

const processCache = new SitemapFileCache();

/** What the route handlers serve with. */
export function processSitemapDeps(baseUrl: () => string): SitemapProxyDeps {
  return {
    fetch: (input, init) => fetch(input, init),
    baseUrl,
    now: () => Date.now(),
    log: (event, fields) => console.warn(`[storefront] ${event}`, fields),
    cache: processCache,
  };
}
