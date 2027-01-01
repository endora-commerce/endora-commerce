import { describe, expect, it } from 'vitest';
import type { CmsResolvedPage } from '@endora-commerce/contracts';
import { cmsSocialMetadata } from '../../lib/seo/cms-share-metadata';
import { withSeoMetaOverrides } from '../../lib/seo/seo-meta-overrides';
import { firstShareableImage, isShareableImageUrl, productShareImage } from '../../lib/seo/share-image';

/**
 * Issue #3209 — `og:image` (and the `twitter:image` Next derives from it) names only an image a link
 * preview can fetch: an http(s) address once resolved against the page's origin, which the root
 * layout's `metadataBase` resolves a relative one against. A `data:` URI — the demo catalogue's
 * inline SVG placeholders — is left out and the next candidate taken; with none, no image tag. The
 * sitemap leaves such images out on the same terms.
 */

const SVG = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E';

describe('isShareableImageUrl', () => {
  it('takes an absolute http(s) address', () => {
    expect(isShareableImageUrl('https://cdn.example.com/a.jpg')).toBe(true);
    expect(isShareableImageUrl('http://cdn.example.com/a.jpg')).toBe(true);
  });

  it('takes a root-relative or protocol-relative address, which resolves against the page origin', () => {
    expect(isShareableImageUrl('/assets/file/1')).toBe(true);
    expect(isShareableImageUrl('//cdn.example.com/a.jpg')).toBe(true);
  });

  it('refuses a data:, blob:, javascript: or ftp: address, and nothing', () => {
    expect(isShareableImageUrl(SVG)).toBe(false);
    expect(isShareableImageUrl('DATA:image/png;base64,AAAA')).toBe(false);
    expect(isShareableImageUrl('blob:https://shop.example/1')).toBe(false);
    expect(isShareableImageUrl('javascript:alert(1)')).toBe(false);
    expect(isShareableImageUrl('ftp://cdn.example.com/a.jpg')).toBe(false);
    expect(isShareableImageUrl('')).toBe(false);
    expect(isShareableImageUrl('   ')).toBe(false);
    expect(isShareableImageUrl(null)).toBe(false);
    expect(isShareableImageUrl(undefined)).toBe(false);
  });
});

describe('firstShareableImage', () => {
  it('takes the first candidate that qualifies', () => {
    expect(firstShareableImage([null, SVG, 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg'])).toBe(
      'https://cdn.example.com/b.jpg',
    );
  });

  it('is null when none does', () => {
    expect(firstShareableImage([SVG, null, undefined, ''])).toBeNull();
    expect(firstShareableImage([])).toBeNull();
  });
});

describe('productShareImage', () => {
  const product = (over: Record<string, unknown>) =>
    ({
      seo: { metaTitle: 'x', metaDescription: 'x', openGraph: { title: 'x', description: 'x', imageUrl: SVG } },
      primaryAssetUrl: SVG,
      assets: [],
      gallery: [],
      ...over,
    }) as unknown as Parameters<typeof productShareImage>[0];

  it('takes the next product image when the derived one is a data: URI', () => {
    expect(
      productShareImage(
        product({
          gallery: [
            { id: 'g1', position: 0, labels: ['base_image'], asset: { id: 'a1', kind: 'image', url: SVG } },
            { id: 'g3', position: 2, labels: [], asset: { id: 'a3', kind: 'image', url: 'https://cdn.example.com/3.jpg' } },
            { id: 'g2', position: 1, labels: [], asset: { id: 'a2', kind: 'image', url: 'https://cdn.example.com/2.jpg' } },
          ],
        }),
      ),
    ).toBe('https://cdn.example.com/2.jpg');
  });

  it('takes an image asset when the gallery has none that qualifies, and never a document', () => {
    expect(
      productShareImage(
        product({
          assets: [
            { id: 'a1', kind: 'pdf', url: 'https://cdn.example.com/sheet.pdf', altText: null },
            { id: 'a2', kind: 'image', url: 'https://cdn.example.com/photo.jpg', altText: null },
          ],
        }),
      ),
    ).toBe('https://cdn.example.com/photo.jpg');
  });

  it('keeps the resolved Open Graph image when it qualifies', () => {
    expect(
      productShareImage(
        product({
          seo: { metaTitle: 'x', metaDescription: 'x', openGraph: { title: 'x', description: 'x', imageUrl: 'https://cdn.example.com/og.jpg' } },
          gallery: [{ id: 'g1', position: 0, labels: [], asset: { id: 'a1', kind: 'image', url: 'https://cdn.example.com/1.jpg' } }],
        }),
      ),
    ).toBe('https://cdn.example.com/og.jpg');
  });

  it('is null when no image qualifies', () => {
    expect(productShareImage(product({}))).toBeNull();
  });
});

describe('a CMS page sharing card', () => {
  const page = (imageUrl: string | null): CmsResolvedPage =>
    ({
      id: '00000000-0000-4000-8000-000000000001',
      slug: 'o-nas',
      name: 'O nas',
      language: 'pl-PL',
      languages: ['pl-PL'],
      meta: { title: null, description: null, keywords: null },
      share: { imageUrl },
    }) as unknown as CmsResolvedPage;

  it('has no image, and a summary card, when its image is a data: URI', () => {
    const social = cmsSocialMetadata(page(SVG), '/pl/o-nas');
    expect(social.openGraph).not.toHaveProperty('images');
    expect(social.twitter).toEqual({ card: 'summary', title: 'O nas' });
  });

  it('keeps an http(s) image', () => {
    const social = cmsSocialMetadata(page('https://cdn.example.com/a.jpg'), '/pl/o-nas');
    expect(social.openGraph.images).toEqual([{ url: 'https://cdn.example.com/a.jpg' }]);
  });
});

describe('an Open Graph image override', () => {
  const override = (ogImageUrl: string) => ({
    entityType: 'category' as const,
    entityId: '00000000-0000-4000-8000-000000000001',
    language: 'pl-PL',
    title: null,
    description: null,
    ogTitle: null,
    ogDescription: null,
    ogImageUrl,
  });

  it('that is not an http(s) address leaves the page its own image', () => {
    const head = withSeoMetaOverrides(
      { title: 'x', openGraph: { title: 'x', images: [{ url: 'https://cdn.example.com/own.jpg' }] } },
      override(SVG),
    );
    expect(head.openGraph?.images).toEqual([{ url: 'https://cdn.example.com/own.jpg' }]);
  });
});
