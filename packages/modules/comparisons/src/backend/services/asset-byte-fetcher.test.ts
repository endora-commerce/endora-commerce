import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ComparisonOwnerView } from '@endora-commerce/contracts';
import { parseOutboundAllowList } from '@endora-commerce/platform/http';
import { AssetByteFetcher, IMAGE_FALLBACK_BYTES } from './asset-byte-fetcher.js';
import { ComparisonPdfRenderer } from './comparison-pdf-renderer.js';

/**
 * The comparison PDF embeds the image bytes at the URLs the catalogue answers. Those are
 * http(s) URLs; a URL naming the server's own file system is never read.
 */
describe('AssetByteFetcher — what it reads', () => {
  const content = Buffer.from('not the fallback image');
  let dir: string;
  let file: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'asset-byte-fetcher-'));
    file = join(dir, 'image.png');
    await writeFile(file, content);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('answers the fallback image for a file:// URL', async () => {
    expect(await new AssetByteFetcher().fetch(pathToFileURL(file).href)).toEqual(IMAGE_FALLBACK_BYTES);
  });

  it('answers the fallback image for an absolute path', async () => {
    expect(await new AssetByteFetcher().fetch(file)).toEqual(IMAGE_FALLBACK_BYTES);
  });

  it('answers the fallback image for a relative path', async () => {
    const path = `./${relative(process.cwd(), file)}`;
    expect(await new AssetByteFetcher().fetch(path)).toEqual(IMAGE_FALLBACK_BYTES);
  });
});

/**
 * Remote images are fetched through the platform's outbound-destination rule: a host on
 * this server's own network is not contacted unless the deployment lists it.
 */
describe('AssetByteFetcher — remote images', () => {
  const served = Buffer.from('image bytes from the server');
  let server: Server;
  let requests = 0;
  let imageUrl: string;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      requests += 1;
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(served);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    imageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/image.png`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    requests = 0;
    vi.unstubAllEnvs();
  });

  it('does not contact an image host on an internal address and answers the fallback image', async () => {
    vi.stubEnv('OUTBOUND_ALLOWED_CIDRS', '');
    expect(await new AssetByteFetcher().fetch(imageUrl)).toEqual(IMAGE_FALLBACK_BYTES);
    expect(requests).toBe(0);
  });

  it('fetches an image host the deployment allows', async () => {
    const fetcher = new AssetByteFetcher({ allowList: parseOutboundAllowList('127.0.0.1/32') });
    expect(await fetcher.fetch(imageUrl)).toEqual(served);
    expect(requests).toBe(1);
  });

  it('answers the fallback image when an allowed image is larger than the limit', async () => {
    const fetcher = new AssetByteFetcher({
      allowList: parseOutboundAllowList('127.0.0.1/32'),
      maxResponseBytes: served.length - 1,
    });
    expect(await fetcher.fetch(imageUrl)).toEqual(IMAGE_FALLBACK_BYTES);
  });

  it('renders the comparison PDF without an image whose host is on an internal address', async () => {
    vi.stubEnv('OUTBOUND_ALLOWED_CIDRS', '');
    const view: ComparisonOwnerView = {
      id: '00000000-0000-4000-8000-000000000112',
      shareToken: 'AAAAAAAAAAAAAAAAAAAAAB',
      displayMode: 'all',
      maxProducts: 4,
      pricedFor: 'organization',
      hiddenProductCount: 0,
      products: [
        {
          id: 'p1',
          sku: 'SKU-1',
          name: 'Widget',
          slug: 'widget',
          type: 'simple',
          primaryAssetUrl: imageUrl,
          price: { amount: 19.99, currency: 'PLN' },
          available: true,
          addedAt: '2026-05-01T12:00:00.000Z',
        },
      ],
      comparableAttributes: [],
      createdAt: '2026-05-01T12:00:00.000Z',
      updatedAt: '2026-05-01T12:00:00.000Z',
    };
    const renderer = new ComparisonPdfRenderer({ translate: async () => 'Test PDF' });
    const definition = JSON.stringify(await renderer.buildDocumentDefinition(view, new AssetByteFetcher()));
    expect(definition).toContain(IMAGE_FALLBACK_BYTES.toString('base64'));
    expect(definition).not.toContain(served.toString('base64'));

    const pdf = await renderer.render(view);
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(requests).toBe(0);
  }, 15_000);
});

/**
 * An assets-library image is read through the library's own port, whatever its storage URL
 * resolves to; only an image that is not the library's goes out over the network, and an
 * image up to 10 MiB is embedded.
 */
describe('AssetByteFetcher — library images and the size limit', () => {
  const ASSET_ID = '00000000-0000-4000-8000-0000000a55e7';
  const libraryBytes = Buffer.from('library image bytes');
  const twoMegabytes = Buffer.alloc(2 * 1024 * 1024, 7);
  let server: Server;
  let requests = 0;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      requests += 1;
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(req.url === '/large.png' ? twoMegabytes : Buffer.from('served over the network'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    requests = 0;
    vi.unstubAllEnvs();
  });

  function libraryWith(record: { mimeType: string; sizeBytes: number } | null, bytes: Buffer | null = libraryBytes) {
    return {
      findById: vi.fn(async (id: string) => (record && id === ASSET_ID ? ({ id, ...record } as never) : null)),
      openAssetBytes: vi.fn(async (id: string) =>
        bytes && id === ASSET_ID ? { bytes: new Uint8Array(bytes), mimeType: record?.mimeType ?? 'image/png' } : null,
      ),
    };
  }

  it('embeds a 2 MiB image from a host that is not the library', async () => {
    const fetcher = new AssetByteFetcher({ allowList: parseOutboundAllowList('127.0.0.1/32') });
    expect((await fetcher.fetch(`${base}/large.png`)).equals(twoMegabytes)).toBe(true);
  });

  it('reads a library image through the library port even when its storage URL is on a private address', async () => {
    vi.stubEnv('OUTBOUND_ALLOWED_CIDRS', '');
    const library = libraryWith({ mimeType: 'image/png', sizeBytes: libraryBytes.length });
    const fetcher = new AssetByteFetcher({ assets: library });
    expect(await fetcher.fetch(`${base}/bucket/product.png`, ASSET_ID)).toEqual(libraryBytes);
    expect(library.openAssetBytes).toHaveBeenCalledWith(ASSET_ID);
    expect(requests).toBe(0);
  });

  it('answers the placeholder for a library asset that is gone or not an embeddable image, without the network', async () => {
    const allowAll = { allowList: parseOutboundAllowList('127.0.0.1/32') };
    for (const library of [
      libraryWith(null),
      libraryWith({ mimeType: 'application/pdf', sizeBytes: 10 }),
      libraryWith({ mimeType: 'image/webp', sizeBytes: 10 }),
      libraryWith({ mimeType: 'image/png', sizeBytes: 10 }, null),
    ]) {
      const fetcher = new AssetByteFetcher({ ...allowAll, assets: library });
      expect(await fetcher.fetch(`${base}/bucket/product.png`, ASSET_ID)).toEqual(IMAGE_FALLBACK_BYTES);
    }
    expect(requests).toBe(0);
  });

  it('does not read a library asset over 10 MiB', async () => {
    const library = libraryWith({ mimeType: 'image/png', sizeBytes: 10 * 1024 * 1024 + 1 });
    expect(await new AssetByteFetcher({ assets: library }).fetch(`${base}/x.png`, ASSET_ID)).toEqual(IMAGE_FALLBACK_BYTES);
    expect(library.openAssetBytes).not.toHaveBeenCalled();
  });

  it('still does not contact a host on an internal address for an image that is not the library', async () => {
    vi.stubEnv('OUTBOUND_ALLOWED_CIDRS', '');
    const library = libraryWith({ mimeType: 'image/png', sizeBytes: libraryBytes.length });
    expect(await new AssetByteFetcher({ assets: library }).fetch(`${base}/elsewhere.png`)).toEqual(IMAGE_FALLBACK_BYTES);
    expect(requests).toBe(0);
    expect(library.openAssetBytes).not.toHaveBeenCalled();
  });

  it('lets a switched-off library refuse rather than answering the placeholder', async () => {
    const { ModuleDisabledError } = await import('@endora-commerce/platform/kernel');
    const library = {
      findById: vi.fn(async () => {
        throw new ModuleDisabledError('assets_library');
      }),
      openAssetBytes: vi.fn(),
    };
    await expect(new AssetByteFetcher({ assets: library as never }).fetch(`${base}/x.png`, ASSET_ID)).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
  });

  it('puts the library bytes into the comparison PDF for a product whose base image is a library asset', async () => {
    vi.stubEnv('OUTBOUND_ALLOWED_CIDRS', '');
    const library = libraryWith({ mimeType: 'image/png', sizeBytes: libraryBytes.length });
    const view: ComparisonOwnerView = {
      id: '00000000-0000-4000-8000-000000000113',
      shareToken: 'AAAAAAAAAAAAAAAAAAAAAC',
      displayMode: 'all',
      maxProducts: 4,
      pricedFor: 'organization',
      hiddenProductCount: 0,
      products: [
        {
          id: 'p1',
          sku: 'SKU-1',
          name: 'Widget',
          slug: 'widget',
          type: 'simple',
          primaryAssetUrl: `${base}/bucket/product.png`,
          primaryAssetId: ASSET_ID,
          price: { amount: 19.99, currency: 'PLN' },
          available: true,
          addedAt: '2026-05-01T12:00:00.000Z',
        },
      ],
      comparableAttributes: [],
      createdAt: '2026-05-01T12:00:00.000Z',
      updatedAt: '2026-05-01T12:00:00.000Z',
    };
    const definition = JSON.stringify(
      await new ComparisonPdfRenderer({ translate: async () => 'Test PDF' }).buildDocumentDefinition(view, new AssetByteFetcher({ assets: library })),
    );
    expect(definition).toContain(libraryBytes.toString('base64'));
    expect(requests).toBe(0);
  });
});
