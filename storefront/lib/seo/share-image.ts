import type { ProductDetail, ProductVariant } from '@endora-commerce/contracts';
import { openingImage } from '../catalog/variant-gallery';

/**
 * Issue #3209 — the image a page names for link previews (`og:image`, and the `twitter:image` Next
 * derives from it) and in its structured data is one a preview or a crawler can fetch: an http(s)
 * address once resolved against the page's origin. A `data:` URI (an inline SVG placeholder), a
 * `blob:` address or any other scheme is left out, and the next candidate taken; with none, the page
 * names no image. The sitemap leaves out an image that is not an http(s) address on the same terms
 * (the `seo` module's sitemap renderer); its predicate is not exported, so the rule is restated here.
 *
 * A root-relative address qualifies: the root layout's `metadataBase` resolves it against the page's
 * origin, an http(s) origin, as it resolved it before. It is kept as written, so what Next renders
 * for an address that qualifies is unchanged. Resolving against a placeholder origin answers the same
 * as resolving against the page's: whether the result is http(s) does not depend on which http(s)
 * origin it is resolved against.
 */

const PLACEHOLDER_ORIGIN = 'https://storefront.invalid';

/** Whether `url` is an http(s) address once resolved against the page's origin. */
export function isShareableImageUrl(url: string | null | undefined): url is string {
  if (typeof url !== 'string' || url.trim() === '') return false;
  try {
    const { protocol } = new URL(url, PLACEHOLDER_ORIGIN);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** The first of `candidates` that {@link isShareableImageUrl qualifies}, or `null`. */
export function firstShareableImage(candidates: Iterable<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    if (isShareableImageUrl(candidate)) return candidate;
  }
  return null;
}

/**
 * A product's sharing image: the resolved Open Graph image (an override, else the gallery's base
 * image, its thumbnail, or the primary asset), then the product's other images in gallery order,
 * then its image assets, then its primary asset. The address of a `variant` shares the image chosen
 * for it, when there is one (issue #377).
 */
export function productShareImage(
  product: Pick<ProductDetail, 'seo' | 'gallery' | 'assets' | 'primaryAssetUrl'>,
  variant: ProductVariant | null = null,
): string | null {
  return firstShareableImage([...variantImageCandidates(product.gallery ?? [], variant), ...productImageCandidates(product)]);
}

function variantImageCandidates(gallery: NonNullable<ProductDetail['gallery']>, variant: ProductVariant | null): string[] {
  const own = new Set(variant?.galleryItemIds ?? []);
  const images = gallery.filter(({ id, asset }) => asset.kind === 'image' && own.has(id));
  const first = openingImage(images);
  return first ? [first.asset.url, ...images.map(({ asset }) => asset.url)] : [];
}

/** Every image of the product that {@link isShareableImageUrl qualifies}, in the order of {@link productShareImage}, once each. */
export function productShareImages(
  product: Pick<ProductDetail, 'seo' | 'gallery' | 'assets' | 'primaryAssetUrl'>,
): string[] {
  return [...new Set([...productImageCandidates(product)].filter(isShareableImageUrl))];
}

function* productImageCandidates(
  product: Pick<ProductDetail, 'seo' | 'gallery' | 'assets' | 'primaryAssetUrl'>,
): Generator<string | null | undefined> {
  yield product.seo?.openGraph?.imageUrl;
  const gallery = [...(product.gallery ?? [])].sort((a, b) => a.position - b.position);
  for (const item of gallery) if (item.asset.kind === 'image') yield item.asset.url;
  for (const asset of product.assets ?? []) if (asset.kind === 'image') yield asset.url;
  yield product.primaryAssetUrl;
}
