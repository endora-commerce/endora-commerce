import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  embedInvoiceLogoImages,
  extractAssetIdFromUrl,
  toImageDataUri,
} from './embed-logo-images.js';
import { logoSection } from './sections.js';

/** Minimal 1×1 PNG. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5X2ZkAAAAASUVORK5CYII=',
  'base64',
);

describe('embedInvoiceLogoImages', () => {
  it('extracts asset id from absolute API URLs', () => {
    expect(
      extractAssetIdFromUrl('http://localhost:3001/assets/file/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
    ).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  });

  it('builds a jpeg/png data URI and rejects svg', () => {
    expect(toImageDataUri(PNG_1X1, 'image/png')).toMatch(/^data:image\/png;base64,/);
    expect(toImageDataUri(PNG_1X1, 'image/svg+xml')).toBeNull();
  });

  it('replaces library logo src with a data URI via loadAssetImage', async () => {
    const assetId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const loadAssetImage = vi.fn(async () => ({ bytes: PNG_1X1, mimeType: 'image/png' }));
    const tree = {
      content: [
        {
          type: 'invoices.InvoiceLogo',
          props: {
            imageSource: 'library',
            assetId,
            src: `http://localhost:3001/assets/file/${assetId}`,
            width: 140,
            maxHeight: 80,
          },
        },
      ],
    };
    const next = (await embedInvoiceLogoImages(tree, loadAssetImage)) as {
      content: Array<{ props: { src: string } }>;
    };
    expect(loadAssetImage).toHaveBeenCalledWith(assetId);
    expect(next.content[0]!.props.src).toMatch(/^data:image\/png;base64,/);
  });

  it('clears asset URLs when no loader is provided (no self-HTTP)', async () => {
    const tree = {
      content: [
        {
          type: 'invoices.InvoiceLogo',
          props: {
            src: 'http://localhost:3001/assets/file/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          },
        },
      ],
    };
    const next = (await embedInvoiceLogoImages(tree)) as {
      content: Array<{ props: { src: string } }>;
    };
    expect(next.content[0]!.props.src).toBe('');
  });
});

describe('a logo given as a web address', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is never fetched, and prints no logo', async () => {
    const fetchSpy = vi.fn(async () => new Response(PNG_1X1, { status: 200, headers: { 'content-type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchSpy);
    const loadAssetImage = vi.fn(async () => null);
    for (const src of ['https://cdn.example.com/logo.png', 'http://169.254.169.254/latest/meta-data/']) {
      const next = (await embedInvoiceLogoImages(
        { content: [{ type: 'invoices.InvoiceLogo', props: { imageSource: 'url', src } }] },
        loadAssetImage,
      )) as { content: Array<{ props: { src: string } }> };
      expect(next.content[0]!.props.src, src).toBe('');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(loadAssetImage).not.toHaveBeenCalled();
  });

  it('is not handed to pdfmake either, which would fetch it itself', () => {
    expect(logoSection({ src: 'https://cdn.example.com/logo.png' })).toEqual({ text: '' });
  });
});

describe('logoSection with an embedded logo', () => {
  it('accepts data URI images', () => {
    const dataUri = toImageDataUri(PNG_1X1, 'image/png')!;
    const content = logoSection({ src: dataUri, width: 100, maxHeight: 40 });
    expect(content).toMatchObject({ image: dataUri });
  });
});
