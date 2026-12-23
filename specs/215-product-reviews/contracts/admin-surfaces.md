# Contract: admin surfaces and manifest declarations

Rules: `specs/conventions/module-admin-surfaces.md`, `module-activation.md`, `module-i18n.md`.

## 1. Manifest (`packages/modules/product_reviews/src/manifest.ts`)

- `id: 'product_reviews'`, `name: 'Product reviews'`, `description` (one sentence),
  `i18n: { bundlesDir: 'i18n' }`, `docs: { dir: 'docs' }`.
- `activation: { settingCode: 'product_reviews.enabled', default: false }` (OQ-5).
- `dependencies`: research R-2. `nonBindingDependencies`: `admin_notifications` /
  `adminNotificationRecordPort`, `returns` / `returnRefundReadPort` and `product_visibility_rules` /
  `adminProductVisibilityPort` (all `degrades-without`; the last narrows every admin read and write
  to the products a restricted administrator may see, admin-api.md, review S8).
- **No presence-gate exception** (owner ruling S4): every route is gated. The module contributes its
  consent purpose `product_reviews.review_requests` to `customer_accounts`'
  `communicationConsentPurposeRegistry` from a contribution `ctx.onBoot` hook without a presence probe
  (`contracts/communication-consents.md` §1, research R-31) and resolves `communicationConsentPort`
  (an edge into `customer_accounts`, already in `dependencies`).
- Docs: the module page is `docs/product-reviews/index.md` (a module with sub-pages gets a directory
  and an `index.md`, `module-documentation.md` item 1; review N1), sub-page
  `docs/product-reviews/import.md`.
- `permissions`:

  | Code | Label (en) | `requires` |
  | --- | --- | --- |
  | `product_reviews:read` | View product reviews | — |
  | `product_reviews:moderate` | Moderate product reviews | `['product_reviews:read']` |
  | `product_reviews:import` | Import product reviews | `['product_reviews:read']` |

- `actions` (Principle XVI):

  | id | targetRoute | requiredPermission | icon | keywords (en) |
  | --- | --- | --- | --- | --- |
  | `open-product-reviews` | `/product-reviews` | `product_reviews:read` | `Star` | `reviews`, `ratings`, `moderation` |
  | `open-reported-product-reviews` | `/product-reviews/reported` | `product_reviews:read` | `Flag` | `reported`, `abuse`, `reviews` |

  `labelKey` / `descriptionKey` / `keywordsKey` under `actions.openProductReviews.*` and
  `actions.openReportedProductReviews.*`. `Star` and `Flag` join `KnownIconNameSchema`
  (`packages/contracts/src/admin-actions.ts`) and `admin/src/lib/admin-actions/icon-map.ts` in the
  same PR if absent.
- `errorCodes`: contracts/storefront-api.md §3, each added with its first raise site.
- `erasureActions: ['product_review.erase_personal_data']`.
- `merge`: contracts/ports-and-events.md §6.
- `settings`: data-model.md §6.

## 2. Admin contributions (`packages/modules/product_reviews/src/admin/index.ts`)

- Routes: `/product-reviews` (index), `/product-reviews/reported`.
- Sidebar: section *Catalog*, entry *Reviews* (`nav.productReviews.label`, `requiredPermission:
  'product_reviews:read'`), sub-entry *Reported* (`nav.reportedProductReviews.label`).
- Record tabs (`specs/197-universal-record-tabs/` contract RT7–RT15):
  - `product.editor.tabs` → tab id `product_reviews.reviews`, label `tabs.reviews.label`, weight 500
    (after content tabs, before history), body `ProductReviewsTab` (per-channel summary table +
    the review list filtered by `productId`, status *All*).
  - `customer.detail.tabs` → tab id `product_reviews.reviews`, body `CustomerReviewsTab` (list
    filtered by `customerAccountId`).
  - Neither joins a save session; every action is immediate and says so (admin-surfaces "Zone-panel
    editors" item 4).
- Screen composition (Principle IX): `admin-kit` list page, filters bar, `DataTable` with row
  selection and bulk actions, a side drawer for the detail, `ConfirmDialog` for delete,
  `defineEnumLabels` maps in `src/admin/lib/labels.ts` (`reviewStatusLabels`,
  `rejectionReasonLabels`, `reportReasonLabels`, `reviewSourceLabels`), a read-only star display
  built from `lucide-react`'s `Star` (a new tiny `RatingStars` component inside the module unless
  `admin-kit` already has one — checked in T-setup; the storefront has its own).
- Write controls render only when `hasPermission('product_reviews:moderate')`.
- Reject dialog: reason select (required; no rating-based option), internal note (required when the
  reason is *Other*). Bulk reject acts on the selected rows only; there is no "select all matching".
- **Against rating-driven rejection (review S7, FR-020):** the *Pending* tab offers no rating filter
  and no rating sort (the list's rating controls are hidden on that tab and the API refuses them);
  on the other tabs, while a rating filter **or a rating sort** (`rating_asc`, `rating_desc`) is
  active, bulk *Approve* and bulk *Reject* are disabled with the hint *"Bulk decisions are not available
  while filtering or sorting by rating."* (re-review: sorting by rating and selecting the page is the same
  two-click path); the *Pending* tab's header shows
  the age of the oldest pending review (`oldestPendingAt`); the product tab's summary table shows the
  rejected-rating distribution next to the approved one (FR-028).
- **After a decision** *(PR B4)*: a review that left the list closes the drawer and focus goes to the
  title of the next row, or to the list when none follows; no other review opens by itself. After a bulk
  decision focus goes to *select all*. An answer not saved yet keeps the drawer open, and closing it asks.
- A link to the product, the customer or the order shows only to an administrator who holds that
  screen's permission (`catalog:read`, `customers:read`, `orders:read`); without it the product is plain
  text and the customer's account is not mentioned.
- Drawer action *Edit text* (redaction): title, text and display name fields prefilled, a reason
  select (*Personal data*, *Offensive*, *Other* + note), no rating field, and a confirmation stating that
  the original will not be kept anywhere. The drawer shows the verification basis, the verifying
  order (a link to the order when the operator may open it), the last check time, and *Edited by the
  shop* with reason and time.
- Settings group shows `verification_statement` with the per-language JSON editor of the generic
  Settings screen and a description pointing to the docs' legal note.

## 3. Bundles (`i18n/en.json`, `i18n/pl.json`, flat)

Key families: `adminRoles.permission.product_reviews:{read,moderate,import}`,
`actions.openProductReviews.{label,description,keywords}`,
`actions.openReportedProductReviews.{label,description,keywords}`, `nav.*`, `tabs.reviews.label`,
`settingLabels.<code>.{name,description}` for every setting, `status.*`, `rejectionReason.*`,
`reportReason.*`, `redactionReason.*`, `verification.*`, `source.*`, `list.*`, `detail.*`, `bulk.*`,
`reply.*`, `redact.*`, `confirmDelete.*`, `requestConsent.text` (the consent text, which this module's
`resolveText` hands to the register to store and serve, research R-28, R-31),
`consentPurpose.reviewRequests.label` (the label the register's account consent list shows),
`notifications.pending.{title,body}` (body carries `{oldestPendingAge}`, review S12), `errors.<CODE>`
for every declared code, `import.rejectedInSourceNote` is **not** a bundle key (the system note is a
stored English constant, research R-13). Text budget:
`check:text-budget`.

## 4. Admin notification (FR-025)

`adminNotificationRecordPort.record({ audience: 'all_admins', kind: 'product_review.pending',
subjectType: 'product_review', subjectId, title: 'New product review awaiting moderation', body:
'<product name> — <channel name>', linkPath: '/product-reviews', titleMessage: { scope:
'product_reviews', key: 'notifications.pending.title' }, bodyMessage: { scope: 'product_reviews', key:
'notifications.pending.body', params: { product, channel, oldestPendingAge } } })` — after commit,
only when `notify_pending` is on and `effectiveState.isPresent('admin_notifications')`, and **at most
once per review per day** (`pending_notified_at`, review S12); never the review text.

## 5. Import centre

`import_export` lists `product-reviews` (label from `import_export`'s own bundle,
`entities.product-reviews.label`, both languages) when `product_reviews` and `catalog` are present;
import offered only to `product_reviews:import` holders.
