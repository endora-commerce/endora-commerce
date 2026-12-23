/**
 * `product_reviews`' admin surface (`specs/215-product-reviews/contracts/admin-surfaces.md` §2): the
 * moderation queue at `/product-reviews`, the reviews with an open abuse report at
 * `/product-reviews/reported`, both in the *Catalog* section of the sidebar, and a *Reviews* tab on the
 * product editor and on the customer detail (FR-026).
 *
 * The palette actions are the manifest's (`src/manifest.ts`). Every write a screen or a tab makes is
 * immediate — its own audited Command through this module's admin API — so no tab joins its host's
 * save session (`module-admin-surfaces.md`, *Record-tab hosts* item 7).
 *
 * **This entry exports data and nothing else**; every component is a dynamic-import factory, so none
 * of the screens is in the admin's entry chunk.
 */
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';

/** The code every read enforces: `GET /api/v1/admin/product-reviews`, its detail and the summaries. */
const READ_PERMISSION = 'product_reviews:read';

const QUEUE_PATH = '/product-reviews';
const REPORTED_PATH = '/product-reviews/reported';

/** After the hosts' content tabs, before their history (contracts/admin-surfaces.md §2). */
const TAB_WEIGHT = 500;

export const contributions: AdminContributions = {
  routes: [
    {
      path: QUEUE_PATH,
      component: () => import('./pages/ProductReviewsPage.js'),
      requiredPermission: READ_PERMISSION,
      index: true,
    },
    {
      path: REPORTED_PATH,
      component: () => import('./pages/ReportedReviewsPage.js'),
      requiredPermission: READ_PERMISSION,
    },
  ],
  nav: [
    {
      to: QUEUE_PATH,
      labelKey: 'nav.productReviews.label',
      icon: 'Star',
      // Below `catalog`'s own rows (10–50) and the picture library and PIM connectors (200–300).
      section: 'catalog',
      weight: 400,
      requiredPermission: READ_PERMISSION,
    },
    {
      // Its own row, named in full, so the trail the shell derives from it reads on its own.
      to: REPORTED_PATH,
      labelKey: 'nav.reportedProductReviews.label',
      icon: 'Flag',
      section: 'catalog',
      weight: 410,
      requiredPermission: READ_PERMISSION,
    },
  ],
  zones: [
    recordTabComponent('product.editor.tabs', () => import('./zones/ProductReviewsTab.js'), {
      tab: { id: 'product_reviews.reviews', labelKey: 'tabs.reviews.label' },
      weight: TAB_WEIGHT,
      requiredPermission: READ_PERMISSION,
    }),
    recordTabComponent('customer.detail.tabs', () => import('./zones/CustomerReviewsTab.js'), {
      tab: { id: 'product_reviews.reviews', labelKey: 'tabs.reviews.label' },
      weight: TAB_WEIGHT,
      requiredPermission: READ_PERMISSION,
    }),
  ],
};
