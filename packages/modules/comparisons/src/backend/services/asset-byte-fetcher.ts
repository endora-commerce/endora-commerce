/**
 * Per-request asset-byte fetcher used by the PDF renderer
 * (research.md R-8 / feature 007 / T054).
 *
 * pdfmake accepts inline base64 image data — but the bytes have to come
 * from somewhere. The renderer asks this fetcher for each product's base
 * image. We:
 *
 *   - read an **assets-library image by its asset id**, through the
 *     library's `assetReadPort` (`findById`, then `openAssetBytes`) — the
 *     path the invoice logo and every document template image take. Its
 *     storage URL is never fetched, so an image kept in object storage on a
 *     private network still prints. PNG and JPEG only, up to
 *     {@link IMAGE_MAX_BYTES};
 *   - fetch an image that is **not the library's** over http(s) through the
 *     platform's `outboundFetch`: a host on an internal address is not
 *     contacted unless the deployment lists it in `OUTBOUND_ALLOWED_CIDRS`,
 *     the answer is capped at {@link IMAGE_MAX_BYTES} and the request at
 *     3 s. A `file://` URL or a bare path is never read from this server's
 *     disk, it falls back like any other unsupported URL;
 *   - cache the result in a per-request `Map<key, Buffer>` so the same
 *     image is never read twice within one PDF render;
 *   - fall back to {@link IMAGE_FALLBACK_BYTES} (a 1×1 transparent PNG)
 *     on any failure — an asset that is gone or not an embeddable image, a
 *     refused destination, fetch error, non-2xx, network timeout, an answer
 *     over the size limit — so the PDF still renders rather than 503'ing the
 *     whole export (spec FR-018). A switched-off assets library is the one
 *     failure that is not absorbed: it is a presence answer about the whole
 *     render, as `document_templates`' `loadAssetImages` treats it.
 *
 * Construct one fetcher per request; do not reuse across renders.
 */

import type { AssetReadPort } from '@endora-commerce/contracts';
import { outboundFetch, type OutboundFetchOptions } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/** 1×1 transparent PNG. Used when an image is unavailable. */
export const IMAGE_FALLBACK_BYTES: Buffer = Buffer.from(
  // 67-byte minimal transparent PNG.
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=',
  'base64',
);

/** The largest image embedded, from the library or from elsewhere. */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** What pdfmake embeds reliably. */
const EMBEDDABLE_MIME = new Set(['image/png', 'image/jpeg']);

function normaliseMime(mime: string): string {
  const base = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  return base === 'image/jpg' ? 'image/jpeg' : base;
}

/** The two reads of the assets library this fetcher makes. */
export type AssetImageReader = Pick<AssetReadPort, 'findById' | 'openAssetBytes'>;

export type AssetByteFetcherOptions = Pick<OutboundFetchOptions, 'timeoutMs' | 'maxResponseBytes' | 'allowList' | 'resolve'> & {
  /** The assets library's read port; without it a library image prints the placeholder. */
  readonly assets?: AssetImageReader;
};

export class AssetByteFetcher {
  private readonly cache = new Map<string, Buffer>();
  private readonly options: OutboundFetchOptions;
  private readonly assets: AssetImageReader | undefined;

  /**
   * `timeoutMs` defaults to 3 s — short; we'd rather fall back than block the
   * PDF response — and `maxResponseBytes` to {@link IMAGE_MAX_BYTES}.
   * `allowList` and `resolve` default to the outbound guard's own.
   */
  constructor(opts: AssetByteFetcherOptions = {}) {
    const { assets, ...outbound } = opts;
    this.assets = assets;
    this.options = {
      ...outbound,
      timeoutMs: outbound.timeoutMs ?? 3_000,
      maxResponseBytes: outbound.maxResponseBytes ?? IMAGE_MAX_BYTES,
      schemes: ['https:', 'http:'],
    };
  }

  /**
   * The image's bytes: by `assetId` through the assets library when there is
   * one — `url` is then never fetched — else from `url`. Returns
   * {@link IMAGE_FALLBACK_BYTES} on any failure. Cached per-instance.
   */
  async fetch(url: string, assetId?: string | null): Promise<Buffer> {
    const key = assetId ? `asset:${assetId}` : url;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const read = assetId ? this.#readAsset(assetId) : this.#readUrl(url);
    const bytes = await read.catch((error: unknown) => {
      rethrowIfModuleDisabled(error);
      return IMAGE_FALLBACK_BYTES;
    });
    this.cache.set(key, bytes);
    return bytes;
  }

  /**
   * Metadata first, then bytes — `invoices`' logo loader's order: an asset
   * that is not an embeddable image, or is too large, is refused before its
   * object is moved into this process.
   */
  async #readAsset(assetId: string): Promise<Buffer> {
    if (!this.assets) return IMAGE_FALLBACK_BYTES;
    const record = await this.assets.findById(assetId, { liveOnly: true });
    if (!record || !EMBEDDABLE_MIME.has(normaliseMime(record.mimeType))) return IMAGE_FALLBACK_BYTES;
    if (Number(record.sizeBytes) > IMAGE_MAX_BYTES) return IMAGE_FALLBACK_BYTES;
    const loaded = await this.assets.openAssetBytes(assetId);
    if (!loaded || !EMBEDDABLE_MIME.has(normaliseMime(loaded.mimeType))) return IMAGE_FALLBACK_BYTES;
    if (loaded.bytes.byteLength > IMAGE_MAX_BYTES) return IMAGE_FALLBACK_BYTES;
    return Buffer.from(loaded.bytes);
  }

  async #readUrl(url: string): Promise<Buffer> {
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      throw new Error(`unsupported URL scheme: ${url}`);
    }
    const res = await outboundFetch(url, {}, this.options);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(new Uint8Array(await res.arrayBuffer()));
  }
}
