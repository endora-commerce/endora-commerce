/**
 * Which admin screens embed a shared admin-kit picker, and which permission
 * each picker's options need — issue #177.
 *
 * The pickers `@endora-commerce/admin-kit/components` publishes load their
 * options from the list endpoint of the module that owns the data, gated on
 * that module's permission. The screens embedding them are gated on their own
 * module's permission. The owner's ruling (2026-12-17, option 1) keeps the
 * pickers on the owner's endpoint. A host either declares the picker's read
 * permission in `requires`, so the role editor advises it, or hides that
 * picker without the permission (issue #2722).
 *
 * ## Which permission a host row names
 *
 * `code` is the permission under which the picker's holder can finish what the
 * picker is there for:
 *
 * - a **filter** picker on a list (orders, invoices, quote requests, the audit
 *   log) serves a read, so the row names the screen's read permission;
 * - a picker inside a **form** serves the save, so the row names the
 *   permission the save is gated on. Several forms open under a read
 *   permission and refuse the save (the megamenu editor, the category tree);
 *   a holder of the read permission alone sees the stored value, by id when
 *   the picker cannot resolve its label, and cannot change it.
 *
 * Two shapes are deliberately not rows. `ProductBrowserTrigger` only opens a
 * `ProductBrowserDialog`, which is a row wherever it is rendered, and
 * `AssetUploader` writes (`assets.write`) rather than lists.
 *
 * An empty `codes` marks a screen no permission gates — any signed-in administrator
 * opens it — so there is no manifest entry to declare a requirement on.
 *
 * The table is held complete in both directions by
 * `test/unit/admin_roles/picker-permission-requirements.test.ts`, which reads
 * every admin source for a rendered picker, and each picker's gate is proven
 * against the running routes by
 * `test/contract/admin_roles/picker-permission-requirements.test.ts`.
 */

/** A picker that fetches its options from another module's admin list endpoint. */
export type SharedPickerName =
  | 'CustomerPicker'
  | 'OrganizationPicker'
  | 'OrganizationPickerMulti'
  | 'ProductPicker'
  | 'ProductBrowserDialog'
  | 'CategorySelect'
  | 'CmsPagePicker'
  | 'AdminUserPicker'
  | 'AssetPicker'
  | 'AssetFieldPicker';

export interface SharedPickerGate {
  /** The request the picker sends to list its options, as the picker builds it. */
  readonly probe: string;
  /** The codes the endpoint accepts — holding any one of them is enough. */
  readonly anyOf: readonly string[];
}

export const SHARED_PICKER_GATES: Readonly<Record<SharedPickerName, SharedPickerGate>> = {
  CustomerPicker: { probe: '/api/v1/admin/customers?pageSize=20', anyOf: ['customers:read'] },
  OrganizationPicker: {
    probe: '/api/v1/admin/organizations?limit=20',
    anyOf: ['customers:read', 'customers:manage'],
  },
  OrganizationPickerMulti: {
    probe: '/api/v1/admin/organizations?limit=20',
    anyOf: ['customers:read', 'customers:manage'],
  },
  ProductPicker: {
    probe: '/api/v1/admin/catalog/products?page=0&pageSize=20',
    anyOf: ['catalog:read'],
  },
  ProductBrowserDialog: {
    probe: '/api/v1/admin/catalog/products?page=0&pageSize=20',
    anyOf: ['catalog:read'],
  },
  CategorySelect: { probe: '/api/v1/admin/catalog/categories', anyOf: ['catalog:read'] },
  CmsPagePicker: { probe: '/api/v1/admin/cms/pages?limit=20', anyOf: ['cms.read'] },
  AdminUserPicker: {
    probe: '/api/v1/admin/admin-users?pageSize=20',
    anyOf: ['admin_users:read', 'admin_users:manage'],
  },
  AssetPicker: { probe: '/api/v1/admin/assets?limit=24', anyOf: ['assets.read'] },
  AssetFieldPicker: { probe: '/api/v1/admin/assets?limit=24', anyOf: ['assets.read'] },
};

export const SHARED_PICKER_NAMES = Object.keys(SHARED_PICKER_GATES) as SharedPickerName[];

export interface PickerHost {
  /** Repository-relative path of the file rendering the picker. */
  readonly file: string;
  /**
   * See the file header. More than one when the file is a building block
   * several screens embed; empty for a screen no permission gates.
   */
  readonly codes: readonly string[];
  /** Every shared picker the file renders. */
  readonly pickers: readonly SharedPickerName[];
  /** These pickers stay in the scan, but their permission gates are proven by admin UI tests. */
  readonly permissionGatedPickers?: readonly SharedPickerName[];
}

/** Pickers the role editor's advice must cover on this host. */
export function pickersRequiringAdvice(host: PickerHost): readonly SharedPickerName[] {
  return host.pickers.filter((picker) => !host.permissionGatedPickers?.includes(picker));
}

export const PICKER_HOSTS: readonly PickerHost[] = [
  {
    // The page builder's image, video and file fields — every builder screen
    // that embeds them: CMS pages, blocks and templates, blog posts (through
    // the CMS builder), document templates, transactional e-mails and
    // newsletter campaigns, blocks and automations.
    file: 'packages/page-builder-admin/src/chrome/AssetPickers.tsx',
    codes: [
      'cms.write',
      'blog.write',
      'document_templates:write',
      'transactional_emails:write',
      'newsletter:write',
    ],
    pickers: ['AssetPicker'],
  },
  {
    file: 'packages/modules/api_keys/src/admin/pages/ApiKeyCreatePage.tsx',
    codes: ['integrations:manage'],
    pickers: ['OrganizationPicker', 'CustomerPicker'],
  },
  {
    file: 'packages/modules/audit_logs/src/admin/pages/AuditLogViewer.tsx',
    codes: ['audit_log:read'],
    pickers: ['AdminUserPicker', 'CustomerPicker'],
  },
  {
    file: 'packages/modules/blog/src/admin/pages/BlogPostEditor.tsx',
    codes: ['blog.write'],
    pickers: ['AssetFieldPicker'],
  },
  {
    file: 'packages/modules/blog/src/admin/pages/BlogCategoryEditor.tsx',
    codes: ['blog.write'],
    pickers: ['AssetFieldPicker'],
  },
  {
    file: 'packages/modules/catalog/src/admin/components/editor/DetailsTab.tsx',
    codes: ['catalog:write'],
    pickers: ['OrganizationPickerMulti'],
  },
  {
    file: 'packages/modules/catalog/src/admin/components/ProductAttachmentsSection.tsx',
    codes: ['catalog:write'],
    pickers: ['AssetPicker'],
  },
  {
    file: 'packages/modules/catalog/src/admin/components/ProductGallerySection.tsx',
    codes: ['catalog:write'],
    pickers: ['AssetPicker'],
  },
  {
    file: 'packages/modules/catalog/src/admin/pages/ProductEditor.tsx',
    codes: ['catalog:write'],
    pickers: ['ProductPicker'],
  },
  {
    file: 'packages/modules/catalog/src/admin/pages/CategoriesTree.tsx',
    codes: ['catalog:write'],
    pickers: ['AssetPicker'],
  },
  {
    file: 'packages/modules/cms/src/admin/editors/PageEditor.tsx',
    codes: ['cms.write'],
    pickers: ['AssetFieldPicker', 'CmsPagePicker'],
  },
  {
    file: 'packages/modules/cms/src/admin/components/BrandFontFields.tsx',
    codes: ['cms.brand'],
    pickers: ['AssetFieldPicker'],
  },
  {
    file: 'packages/modules/cms/src/admin/pages/BrandPage.tsx',
    codes: ['cms.brand'],
    pickers: ['AssetFieldPicker'],
  },
  {
    file: 'packages/modules/cms/src/admin/components/FooterPageList.tsx',
    codes: ['cms.write'],
    pickers: ['CmsPagePicker'],
  },
  {
    file: 'packages/modules/credit_limits/src/admin/pages/CreditLimitsPage.tsx',
    codes: ['credit_limits:manage'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/customers/src/admin/panels/ManagementPanels.tsx',
    codes: ['customers:read'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/customers/src/admin/pages/CustomersList.tsx',
    codes: ['customers:read'],
    pickers: ['OrganizationPicker'],
  },
  {
    // Permission gate: admin/test/modules/forms/{FormSettingsPanel,FormBuilderPage}.test.tsx.
    file: 'packages/modules/forms/src/admin/components/FormSettingsPanel.tsx',
    codes: ['forms:write'],
    pickers: ['CmsPagePicker'],
    permissionGatedPickers: ['CmsPagePicker'],
  },
  {
    file: 'packages/modules/invoices/src/admin/pages/InvoicesList.tsx',
    codes: ['invoices:read'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/megamenu/src/admin/components/MenuItemConfigPanel.tsx',
    codes: ['megamenu.write'],
    pickers: ['CategorySelect', 'AssetFieldPicker', 'CmsPagePicker'],
  },
  {
    file: 'packages/modules/orders/src/admin/pages/OrderCreatePage.tsx',
    codes: ['orders:write'],
    pickers: ['CustomerPicker', 'ProductPicker', 'ProductBrowserDialog'],
  },
  {
    file: 'packages/modules/orders/src/admin/pages/OrdersList.tsx',
    codes: ['orders:read'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/organizations/src/admin/panels/HierarchyPanel.tsx',
    codes: ['customers:manage'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/organizations/src/admin/merge/OrganizationMergeFlow.tsx',
    codes: ['organizations:merge'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/organizations/src/admin/pages/ConvertToCompanyPage.tsx',
    codes: ['organizations:convert-to-company'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/organizations/src/admin/pages/OrganizationCreate.tsx',
    codes: ['customers:manage'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/organizations/src/admin/pages/ChangeTaxIdPage.tsx',
    codes: ['organizations:change-tax-id'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/organizations/src/admin/pages/MergeOrganizationsPage.tsx',
    codes: ['organizations:merge'],
    pickers: ['OrganizationPicker'],
  },
  {
    file: 'packages/modules/price_lists/src/admin/components/PriceBookGrid.tsx',
    codes: ['price_lists:write'],
    pickers: ['ProductBrowserDialog'],
  },
  {
    file: 'packages/modules/price_lists/src/admin/pages/PriceExplainerPage.tsx',
    codes: ['price_lists:read'],
    pickers: ['CustomerPicker', 'ProductPicker'],
  },
  {
    // The product of an action, on a form that only a writer can change.
    file: 'packages/modules/promotions/src/admin/pages/PromotionEditPage.tsx',
    codes: ['promotions:write'],
    pickers: ['ProductPicker'],
  },
  {
    // Permission gate: admin/test/modules/product_reviews/ProductReviewsPage.test.tsx.
    file: 'packages/modules/product_reviews/src/admin/components/ReviewList.tsx',
    codes: ['product_reviews:read'],
    pickers: ['ProductPicker'],
    permissionGatedPickers: ['ProductPicker'],
  },
  {
    file: 'packages/modules/quick_order/src/admin/pages/QuickOrderOnBehalfPage.tsx',
    codes: ['orders:write'],
    pickers: ['CustomerPicker', 'OrganizationPicker'],
  },
  {
    file: 'packages/modules/quote_requests/src/admin/pages/RfqDetail.tsx',
    codes: ['rfqs:handle'],
    pickers: ['ProductPicker'],
  },
  {
    file: 'packages/modules/quote_requests/src/admin/pages/RfqCreatePage.tsx',
    codes: ['rfqs:handle'],
    pickers: ['ProductPicker', 'ProductBrowserDialog'],
  },
  {
    file: 'packages/modules/quote_requests/src/admin/pages/RfqList.tsx',
    codes: ['rfqs:handle'],
    pickers: ['OrganizationPicker', 'CustomerPicker'],
  },
  {
    file: 'packages/modules/related_payers/src/admin/panels/PayersPanel.tsx',
    codes: ['related_payers:manage'],
    pickers: ['OrganizationPicker'],
  },
  {
    // Permission gate: admin/test/modules/seo/seo-entity-type-pickers.test.tsx.
    file: 'packages/modules/seo/src/admin/pages/SeoPage.tsx',
    codes: ['catalog:write'],
    pickers: ['ProductPicker', 'CategorySelect', 'CmsPagePicker'],
    permissionGatedPickers: ['CmsPagePicker'],
  },
  {
    // `specs/220-page-robots-canonical/` — the canonical override field the product tab (PR-2) and the
    // SEO screen (PR-3) place; both save under `catalog:write`. The CMS page picker is offered only
    // when the host says it can list pages (`cms` present, `cms.read`), proven by the component's
    // own test.
    file: 'packages/modules/seo/src/admin/components/CanonicalTargetField.tsx',
    codes: ['catalog:write'],
    pickers: ['ProductPicker', 'CategorySelect', 'CmsPagePicker'],
    permissionGatedPickers: ['CmsPagePicker'],
  },
  {
    file: 'packages/modules/settings/src/admin/components/AssetIdSettingInput.tsx',
    codes: ['settings:write'],
    pickers: ['AssetFieldPicker'],
  },
  {
    file: 'packages/modules/transactional_emails/src/admin/pages/EmailBrandingPage.tsx',
    codes: ['transactional_emails:write'],
    pickers: ['AssetFieldPicker'],
  },
  {
    // `specs/213-url-redirects/` — a rule's entity target is chosen with the
    // shared product, category and CMS page pickers in the rule form.
    file: 'packages/modules/url_redirects/src/admin/components/EntityTargetPicker.tsx',
    codes: ['url_redirects:write'],
    pickers: ['CategorySelect', 'CmsPagePicker', 'ProductPicker'],
  },
  {
    file: 'packages/modules/webhooks/src/admin/pages/WebhookCreatePage.tsx',
    codes: ['integrations:manage'],
    pickers: ['OrganizationPicker'],
  },
  {
    // The administrator's own profile: every signed-in administrator opens it,
    // so there is no permission to declare the avatar picker's need on.
    file: 'packages/admin-shell/src/modules/profile/ProfilePage.tsx',
    codes: [],
    pickers: ['AssetFieldPicker'],
  },
];

/** The picker names a source renders as JSX elements. */
export function renderedPickers(source: string): SharedPickerName[] {
  const found = new Set<SharedPickerName>();
  for (const name of SHARED_PICKER_NAMES) {
    if (new RegExp(`<${name}\\b`).test(source)) found.add(name);
  }
  return [...found].sort();
}

/**
 * Every code a role holding `codes` ends up with when the operator takes every
 * advice the role editor gives — `missingPermissionRequirements` applied until
 * it advises nothing, the way repeated one-click adds reach it.
 */
export function withDeclaredRequirements(
  codes: readonly string[],
  advise: (held: readonly string[]) => readonly string[],
): string[] {
  const held = new Set(codes);
  for (;;) {
    const missing = advise([...held]).filter((code) => !held.has(code));
    if (missing.length === 0) return [...held].sort();
    for (const code of missing) held.add(code);
  }
}
