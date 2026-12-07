/**
 * Per-request asset-byte fetcher used by the PDF renderer
 * (research.md R-8 / feature 007 / T054).
 *
 * pdfmake accepts inline base64 image data — but the bytes have to come
 * from somewhere. The renderer asks this fetcher for each base-image
 * URL it found on the comparison's products. We:
 *
 *   - fetch the bytes over http(s) — the only form the catalogue's
 *     base-image URLs take (the assets library's local public base, a
 *     cloud bucket, or a legacy row's stored URL) — through the platform's
 *     `outboundFetch`, so a host on an internal address is not contacted
 *     unless the deployment lists it in `OUTBOUND_ALLOWED_CIDRS`, and the
 *     answer is held to the guard's size limit; a `file://` URL or a bare
 *     path is never read from this server's disk, it falls back like any
 *     other unsupported URL,
 *   - cache the result in a per-request `Map<key, Buffer>` so the same
 *     image is never fetched twice within one PDF render,
 *   - fall back to {@link IMAGE_FALLBACK_BYTES} (a 1×1 transparent PNG)
 *     on any failure — a refused destination, fetch error, non-2xx,
 *     network timeout, an answer over the size limit — so the
 *     PDF still renders rather than 503'ing the whole export
 *     (spec FR-018).
 *
 * Construct one fetcher per request; do not reuse across renders.
 */

import { outboundFetch, type OutboundFetchOptions } from '@endora-commerce/platform/http';

/** 1×1 transparent PNG. Used when an image is unavailable. */
export const IMAGE_FALLBACK_BYTES: Buffer = Buffer.from(
  // 67-byte minimal transparent PNG.
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=',
  'base64',
);

export type AssetByteFetcherOptions = Pick<OutboundFetchOptions, 'timeoutMs' | 'maxResponseBytes' | 'allowList' | 'resolve'>;

export class AssetByteFetcher {
  private readonly cache = new Map<string, Buffer>();
  private readonly options: OutboundFetchOptions;

  /**
   * `timeoutMs` defaults to 3 s — short; we'd rather fall back than block the
   * PDF response. `maxResponseBytes`, `allowList` and `resolve` default to the
   * outbound guard's own.
   */
  constructor(opts: AssetByteFetcherOptions = {}) {
    this.options = { ...opts, timeoutMs: opts.timeoutMs ?? 3_000, schemes: ['https:', 'http:'] };
  }

  /**
   * Fetch the bytes at `url`. Returns {@link IMAGE_FALLBACK_BYTES} on any
   * failure. Cached per-instance.
   */
  async fetch(url: string): Promise<Buffer> {
    const cached = this.cache.get(url);
    if (cached) return cached;
    const bytes = await this.#read(url).catch(() => IMAGE_FALLBACK_BYTES);
    this.cache.set(url, bytes);
    return bytes;
  }

  async #read(url: string): Promise<Buffer> {
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      throw new Error(`unsupported URL scheme: ${url}`);
    }
    const res = await outboundFetch(url, {}, this.options);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(new Uint8Array(await res.arrayBuffer()));
  }
}
