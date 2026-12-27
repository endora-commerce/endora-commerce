import type { Metadata } from 'next';
import type { StorefrontSeoMeta } from '@endora-commerce/contracts';
import { isShareableImageUrl } from './share-image';

/**
 * Issue #2688 — lays `seo`'s overrides over the head a category or CMS page derives itself, field
 * by field: the title and description, and the Open Graph title, description and image. A field
 * without an override keeps the page's own value, so with no override — or with `seo` off, where
 * `overrides` is `null` — the head is exactly the page's.
 *
 * Only those five fields move. The rest of the sharing card (`og:url`, `og:locale`, its
 * alternates) stays the page's, and a page that declares a Twitter card shows on it what its Open
 * Graph card shows, as `cmsSocialMetadata` builds the two from one source.
 *
 * A page with no sharing card of its own passes `openGraphSeed`, the card an Open Graph override
 * opens: its title and canonical URL, so an overridden image alone does not make a card without
 * `og:title` or `og:url`. It is used only when an Open Graph field is overridden and the page has no
 * card; otherwise the head carries no card (PR #2710 review). A category has a card of its own since
 * issue #3213.
 *
 * It takes and returns the head fields alone: each route still returns its metadata as an object
 * literal naming `alternates.canonical`, which is what `check:storefront-indexability` reads.
 */
export type SeoHead = Pick<Metadata, 'title' | 'description' | 'openGraph' | 'twitter'>;

export function withSeoMetaOverrides(
  metadata: SeoHead,
  overrides: StorefrontSeoMeta | null,
  openGraphSeed?: Metadata['openGraph'],
): SeoHead {
  if (overrides === null) return metadata;
  const { title, description, ogTitle, ogDescription } = overrides;
  // Issue #3209 — an override image a link preview cannot fetch is no override: the page keeps its own.
  const ogImageUrl = isShareableImageUrl(overrides.ogImageUrl) ? overrides.ogImageUrl : null;
  const out: SeoHead = { ...metadata };
  if (title !== null) out.title = title;
  if (description !== null) out.description = description;
  if (ogTitle !== null || ogDescription !== null || ogImageUrl !== null) {
    out.openGraph = {
      ...(metadata.openGraph ?? openGraphSeed),
      ...(ogTitle !== null ? { title: ogTitle } : {}),
      ...(ogDescription !== null ? { description: ogDescription } : {}),
      ...(ogImageUrl !== null ? { images: [{ url: ogImageUrl }] } : {}),
    };
    if (metadata.twitter) {
      out.twitter = {
        ...metadata.twitter,
        ...(ogTitle !== null ? { title: ogTitle } : {}),
        ...(ogDescription !== null ? { description: ogDescription } : {}),
        ...(ogImageUrl !== null ? { card: 'summary_large_image', images: [ogImageUrl] } : {}),
      } as Metadata['twitter'];
    }
  }
  return out;
}
