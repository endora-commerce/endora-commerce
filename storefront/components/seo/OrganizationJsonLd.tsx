import type { ReactNode } from 'react';

import { getShopInfo } from '../../lib/api/shop';
import type { RequestContext } from '../../lib/api/client';
import { JsonLd } from '../../lib/seo/JsonLd';
import { pageAbsoluteUrl } from '../../lib/seo/page-origin';

/**
 * `Organization` structured data for the home page and, since
 * `specs/163-page-builder-marketing-pages/` (FR-035), every CMS page
 * (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-014;
 * `contracts/seo-declarations.md` §3). `logo` comes from `shop.logo_asset_id`
 * and `sameAs` from `shop.social_profiles`, each left out while unset.
 *
 * A component rather than a block inside `app/page.tsx` because that page has
 * **two** render paths — an operator-selected CMS home page and the built-in
 * landing page — and a crawler that fetched `/` on the wrong day would have
 * received the structured data from one of them and not the other.
 *
 * `url` is the home page on the page's origin (`pageOrigin()`): the channel's
 * storefront origin, else `siteUrl()`.
 *
 * `getShopInfo` swallows a switched-off `settings` and an unreachable backend
 * into empty strings, so the fields are checked before they are emitted:
 * `Organization` with an empty `name` is worse than no `Organization` at all.
 */
export async function OrganizationJsonLd(props: { ctx: RequestContext }): Promise<ReactNode> {
  const [shop, url] = await Promise.all([getShopInfo(props.ctx), pageAbsoluteUrl('/')]);
  if (shop.name.length === 0) return null;
  // `?? …` covers a shop-info answer cached before feature 163 added the fields.
  const logoUrl = shop.logoUrl ?? null;
  const socialProfiles = shop.socialProfiles ?? [];

  return (
    <JsonLd
      data={{
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: shop.name,
        url,
        ...(logoUrl ? { logo: logoUrl } : {}),
        ...(socialProfiles.length > 0 ? { sameAs: socialProfiles } : {}),
        ...(shop.address.length > 0 ? { address: shop.address } : {}),
        ...(shop.contactEmail.length > 0 || shop.phone.length > 0
          ? {
              contactPoint: {
                '@type': 'ContactPoint',
                contactType: 'customer support',
                ...(shop.contactEmail.length > 0 ? { email: shop.contactEmail } : {}),
                ...(shop.phone.length > 0 ? { telephone: shop.phone } : {}),
              },
            }
          : {}),
      }}
    />
  );
}
