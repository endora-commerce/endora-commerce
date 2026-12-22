import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';

/**
 * Product reviews — ratings and texts signed-in customers write about products, moderated by the
 * shop (`specs/215-product-reviews/`). The module owns the reviews, the abuse reports about them, the
 * rating summaries counted from them and the log the author's rate limit reads.
 *
 * The module is operator-toggleable (Constitution XVII) and **off on a fresh install**:
 * `product_reviews.enabled` is its activation control, and everything it contributes stops with it.
 * Nothing is dropped while it is off.
 */

const settings = defineModuleSettingsManifest({
  moduleCode: 'product_reviews',
  groups: [
    {
      code: 'product_reviews',
      name: 'Product reviews',
    },
  ],
  settings: [
    {
      // The operator's activation control. Platform-wide.
      code: 'product_reviews.enabled',
      name: 'Product reviews enabled',
      description:
        'Switches product reviews on or off. Nothing is dropped: every review and report stays in the database and reappears when product reviews are switched back on.',
      groupCode: 'product_reviews',
      valueType: 'boolean',
      defaultValue: false,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'product_reviews',
  name: 'Product reviews',
  description:
    'Customer reviews of products: ratings and texts written by signed-in customers. This version stores and counts them; it has no screen and shows nothing in the storefront yet.',
  version: '1.0.0',
  // Research R-2 — every owner this module binds is non-deactivatable, so none of these edges costs
  // an operator a switch:
  // `auth` the session that attributes a review and `requireAdmin`; `catalog` the reviewed product
  // and whether the reader may see it; `customer_accounts` `customerAccountReadPort` (attribution,
  // erasure); `orders` `orderReadPort` (verified purchase); `organizations` the tenant a review is
  // attributed to and the merge it takes part in; `sales_channels` the resolved request channel;
  // `settings` the store the activation control lives in; `transactional_emails` the template of a
  // review request.
  dependencies: [
    'auth',
    'catalog',
    'customer_accounts',
    'orders',
    'organizations',
    'sales_channels',
    'settings',
    'transactional_emails',
  ],
  settings,
  // Constitution XVII — the operator's activation control. Off by default (FR-002): an instance that
  // upgrades shows no review anywhere until an operator decides to collect them.
  activation: { settingCode: 'product_reviews.enabled', default: false },
  /**
   * `specs/189-command-middleware/` D-296.13 — the erasure of an anonymised account's reviews
   * (FR-070), run from `customer_account.anonymized.v1` and the maintenance reconciliation, with no
   * field set behind it. Declared, it carries the kernel's erasure grant, and only an `admit` that
   * names it exactly may refuse it.
   */
  erasureActions: ['product_review.erase_personal_data'],
  i18n: { bundlesDir: 'i18n' },
  // `docs/product-reviews/` at the package root: users' and developers' pages.
  docs: { dir: 'docs' },
  /**
   * `specs/192-organization-merge/` — in an Organization merge the reviews and the reports attributed
   * to the loser move to the survivor. `organizationId` is the author's and the reporter's
   * organisation; the public answer holds neither, so nothing a shopper sees changes.
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'product-reviews',
        phase: 'records',
        references: [
          { entity: 'ProductReview', property: 'organizationId', disposition: 're_point' },
          { entity: 'ProductReviewReport', property: 'organizationId', disposition: 're_point' },
        ],
      },
    ],
  },
});
