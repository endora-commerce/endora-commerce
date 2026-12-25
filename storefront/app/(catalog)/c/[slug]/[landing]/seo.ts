import type { RouteSeo } from '../../../../../lib/seo/route-seo';

/**
 * A filter landing page: a category's listing with a fixed set of filter values. The trail to it
 * through its category, and the products on it — as `/c/[slug]` declares
 * (`specs/218-filter-landing-pages/contracts/storefront-api.md` §5).
 */
export const seo: RouteSeo = {
  route: '/c/[slug]/[landing]',
  jsonLd: ['BreadcrumbList', 'ItemList'],
};
