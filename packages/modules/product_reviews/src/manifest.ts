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
    // The ones below are per sales channel except the word list, which is read platform-wide. None of
    // them makes a decision about a review depend on its rating (FR-005, FR-094).
    {
      code: 'product_reviews.channel_enabled',
      name: 'Collect reviews on this channel',
      description: 'Whether customers can read and write product reviews on the sales channel.',
      groupCode: 'product_reviews',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: 'product_reviews.submission_policy',
      name: 'Who can write a review',
      description: 'Any signed-in customer, or only customers with a qualifying order of the product.',
      groupCode: 'product_reviews',
      valueType: 'string',
      defaultValue: 'signed_in',
      enumOptions: ['signed_in', 'verified_buyers'],
    },
    {
      code: 'product_reviews.moderation_mode',
      name: 'Publishing of new reviews',
      description: 'Whether a new or edited review waits for the shop, or is published at once.',
      groupCode: 'product_reviews',
      valueType: 'string',
      defaultValue: 'manual',
      enumOptions: ['manual', 'auto_approve_verified', 'auto_approve_all'],
    },
    {
      code: 'product_reviews.channel_pool',
      name: 'Reviews shown from',
      description: 'This channel only, or every channel that also shares its reviews.',
      groupCode: 'product_reviews',
      valueType: 'string',
      defaultValue: 'own',
      enumOptions: ['own', 'shared'],
    },
    {
      code: 'product_reviews.language_display',
      name: 'Review languages shown',
      description: 'Every language with the page language first, or the page language only.',
      groupCode: 'product_reviews',
      valueType: 'string',
      defaultValue: 'all',
      enumOptions: ['all', 'page_language'],
    },
    {
      code: 'product_reviews.page_size',
      name: 'Reviews per page',
      description: 'How many reviews one page of a product shows, from 1 to 50.',
      groupCode: 'product_reviews',
      valueType: 'number',
      defaultValue: 10,
    },
    {
      code: 'product_reviews.listing_stars',
      name: 'Average on product lists',
      description: 'Whether product lists can show each product’s average and number of reviews.',
      groupCode: 'product_reviews',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      // Checked when written by the validator `index.ts` contributes (research R-27).
      code: 'product_reviews.verification_statement',
      name: 'Review verification statement',
      description:
        'How the shop checks that reviews come from customers, as a JSON object of language code → text of up to 1,000 characters (e.g. {"pl-PL": "…"}). A language not named shows the built-in statement.',
      groupCode: 'product_reviews',
      valueType: 'json',
      defaultValue: {},
    },
    {
      // Read platform-wide, whatever a channel holds.
      code: 'product_reviews.blocked_terms',
      name: 'Words that hold a review',
      description: 'A review containing one of these words or phrases waits for the shop instead of being published.',
      groupCode: 'product_reviews',
      valueType: 'string_list',
      defaultValue: [],
    },
    {
      // Platform-wide: the bell is every administrator's.
      code: 'product_reviews.notify_pending',
      name: 'Notify about reviews to moderate',
      description: 'Whether administrators get a notification when a review waits for moderation.',
      groupCode: 'product_reviews',
      valueType: 'boolean',
      defaultValue: true,
    },
    // Review requests (FR-060): the switch is per channel, the status and the delay are platform-wide.
    {
      code: 'product_reviews.requests_enabled',
      name: 'Ask for reviews by e-mail',
      description: 'Whether customers who agreed to it get an e-mail asking them to review the products of an order.',
      groupCode: 'product_reviews',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      code: 'product_reviews.request_trigger_status',
      name: 'Order status that asks for a review',
      description: 'The order status after which the request is scheduled.',
      groupCode: 'product_reviews',
      valueType: 'string',
      // Chosen from the configured statuses (issue #3133): a code no status has would never send a request.
      referenceSource: 'orders.status',
      defaultValue: 'completed',
    },
    {
      code: 'product_reviews.request_delay_days',
      name: 'Days before the request',
      description: 'How many days after that status the e-mail is sent, from 0 to 90.',
      groupCode: 'product_reviews',
      valueType: 'number',
      defaultValue: 7,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'product_reviews',
  name: 'Product reviews',
  description:
    'Customer reviews of products: ratings and texts written by signed-in customers. Verified against the shop\'s orders, shown on product pages and product lists, moderated, answered and redacted by administrators, and asked for by e-mail from customers who agreed to it.',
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
    'admin_roles',
    'auth',
    'catalog',
    'customer_accounts',
    'orders',
    'organizations',
    'sales_channels',
    'settings',
    'transactional_emails',
  ],
  nonBindingDependencies: [
    {
      moduleId: 'returns',
      name: 'returnRefundReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'nothing counts as returned, so a purchase stays verified, and the review is marked as checked without returns',
      reason:
        'Research R-5, ruling OQ-4: a purchase returned in full does not verify a review. While returns ' +
        'is absent no return can be settled, so the rule reads what orders answers alone and re-checks ' +
        'once returns is back.',
    },
    {
      moduleId: 'admin_notifications',
      name: 'adminNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent: 'nobody is notified of a review waiting for moderation; the review is stored and waits as usual',
      reason:
        'FR-025: the one call into this owner is `pending-notifier.ts`, which reads the setting, decides ' +
        'the presence of the bell in front of the port and answers `not-present` in its return type; a ' +
        'refusal of the port is never caught.',
    },
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent: 'every administrator with the review permissions sees the reviews of every product in their reach',
      reason:
        'Spec 202, review S8: the admin list, summaries, detail and writes narrow to the products the ' +
        'administrator may see. Presence is probed in front of the port (the shared ' +
        '`createDegradingAdminProductVisibility` shell, `index.ts`); absent reads as the system scope, ' +
        'and a call made while present is never caught.',
    },
  ],
  // contracts/admin-api.md — reading the reviews, deciding about them, and bringing them in.
  permissions: [
    {
      code: 'product_reviews:read',
      label: 'View product reviews',
      module: 'product_reviews',
    },
    {
      code: 'product_reviews:moderate',
      label: 'Moderate product reviews',
      module: 'product_reviews',
      requires: ['product_reviews:read'],
    },
    {
      // The import/export centre's gate for the *Product reviews* file (contracts/import-csv.md).
      code: 'product_reviews:import',
      label: 'Import product reviews',
      module: 'product_reviews',
      requires: ['product_reviews:read'],
    },
  ],
  /**
   * Principle XVI — the two screens the sidebar lists (contracts/admin-surfaces.md §1). The keywords
   * are English and match in every language; the Polish words are each action's `keywordsKey`.
   */
  actions: [
    {
      id: 'open-product-reviews',
      labelKey: 'actions.openProductReviews.label',
      descriptionKey: 'actions.openProductReviews.description',
      icon: 'Star',
      targetRoute: '/product-reviews',
      requiredPermission: 'product_reviews:read',
      keywords: ['reviews', 'ratings', 'moderation'],
      keywordsKey: 'actions.openProductReviews.keywords',
      weight: 400,
    },
    {
      id: 'open-reported-product-reviews',
      labelKey: 'actions.openReportedProductReviews.label',
      descriptionKey: 'actions.openReportedProductReviews.description',
      icon: 'Flag',
      targetRoute: '/product-reviews/reported',
      requiredPermission: 'product_reviews:read',
      // The screen opens on the list endpoint, not on a path its SPA address names.
      entryApiRoute: '/api/v1/admin/product-reviews',
      keywords: ['reported', 'abuse', 'reviews'],
      keywordsKey: 'actions.openReportedProductReviews.keywords',
      weight: 401,
    },
  ],
  // The e-mail an operator can reword per channel and language; its defaults are `email-templates/`.
  transactionalEmails: [
    {
      code: 'product_review_request',
      name: 'Review request',
      group: 'product_reviews',
      variables: [
        { key: 'customer.firstName', label: 'Customer first name', sampleValue: 'Anna' },
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        {
          key: 'products',
          label: 'The products to review (list)',
          sampleValue: '[{"name":"Widget A","url":"https://shop.example/p/widget-a#reviews"},{"name":"Widget B","url":"https://shop.example/p/widget-b#reviews"}]',
        },
        {
          key: 'withdrawalUrl',
          label: 'Link that withdraws the consent',
          sampleValue: 'https://shop.example/consent/withdraw/link?token=example',
        },
      ],
    },
  ],
  settings,
  // Constitution XVII — the operator's activation control. Off by default (FR-002): an instance that
  // upgrades shows no review anywhere until an operator decides to collect them.
  // `specs/conventions/module-activation.md` — keepsPersonalDataWhileOff: the anonymisation
  // subscriber and the daily maintenance are gated by presence, so an erasure that falls
  // due while this module is off waits for its next pass after it is switched on again,
  // and the switch-off confirmation says so.
  activation: {
    settingCode: 'product_reviews.enabled',
    default: false,
    keepsPersonalDataWhileOff: true,
  },
  /**
   * `specs/189-command-middleware/` D-296.13 — the erasure of an anonymised account's reviews
   * (FR-070), run from `customer_account.anonymized.v1` and the maintenance reconciliation, with no
   * field set behind it. Declared, it carries the kernel's erasure grant, and only an `admit` that
   * names it exactly may refuse it.
   */
  erasureActions: ['product_review.erase_personal_data'],
  // contracts/storefront-api.md §3 — the codes the storefront and admin routes raise. The others join
  // with the surface that raises them.
  errorCodes: [
    { code: 'PRODUCT_REVIEW_NOT_FOUND' },
    { code: 'PRODUCT_REVIEW_ALREADY_EXISTS' },
    { code: 'PRODUCT_REVIEW_PURCHASE_REQUIRED' },
    { code: 'PRODUCT_REVIEW_RATE_LIMITED' },
    { code: 'PRODUCT_REVIEWS_NOT_OFFERED' },
    { code: 'PRODUCT_REVIEW_ON_BEHALF_REFUSED' },
    { code: 'PRODUCT_REVIEW_OWN_REVIEW' },
    { code: 'PRODUCT_REVIEW_INVALID_TRANSITION' },
    { code: 'PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED' },
    { code: 'PRODUCT_REVIEW_REQUESTS_NOT_OFFERED' },
    { code: 'PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY' },
  ],
  i18n: { bundlesDir: 'i18n' },
  // `docs/product-reviews/` at the package root: users' and developers' pages.
  docs: { dir: 'docs' },
  /**
   * `specs/192-organization-merge/` — in an Organization merge the reviews, the reports and the review
   * requests attributed to the loser move to the survivor. `organizationId` is the author's, the reporter's
   * and the buyer's organisation; the public answer holds neither, so nothing a shopper sees changes.
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'product-reviews',
        phase: 'records',
        // `product_review_request.schedule` writes by SQL and asks before it does.
        freeze: 'guarded',
        references: [
          { entity: 'ProductReview', property: 'organizationId', disposition: 're_point' },
          { entity: 'ProductReviewReport', property: 'organizationId', disposition: 're_point' },
          { entity: 'ProductReviewRequest', property: 'organizationId', disposition: 're_point' },
        ],
      },
    ],
  },
});
