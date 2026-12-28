/**
 * Explicit owners for the tables no entity claims.
 *
 * Rule 2 of
 * specs/065-manifest-aware-migrations/contracts/fk-dependency-check.md §2.1:
 * ownership resolves by entity `tableName` first, then by this map, then it
 * fails. There is deliberately **no** "whichever migration created it" fallback
 * — that produced provably wrong owners: `product_assets` and
 * `product_categories` are `catalog`'s and are created by the platform's
 * foundation migration, so a fallback files both under `core`. The example that
 * stood here was `sales_channel_products` → `core`, and
 * `specs/120-migration-closure-bridge-ownership/` Phase 2 retired it by moving
 * that table's creation to `catalog`; the argument is unchanged and the two
 * above are what still demonstrate it.
 *
 * Every key is asserted to be a really-created table that no entity claims, so
 * a stale entry fails the build (fk-dependency-drift.test.ts, case V2).
 */
export const TABLE_OWNER_OVERRIDES: Readonly<Record<string, string>> = {
  // Attribute options were split out of a JSONB column; the catalog entity
  // reaches them through ProductAttribute, so no entity declares the table.
  attribute_options: 'catalog',

  // CMS scoping bridges — owned by the module whose content they scope.
  cms_block_sales_channels: 'cms',
  cms_hook_sales_channels: 'cms',
  cms_page_sales_channels: 'cms',
  cms_template_sales_channels: 'cms',

  // Created by `customers`' first migration and dropped by its
  // `drop_customer_addresses` migration (`specs/173-b2c-address-book-merge/`
  // release 2): its entity left with the table, so only this override still
  // names the owner of the migrations that touch it.
  customer_addresses: 'customers',

  // Created by `invoices`' first migration and dropped by its
  // `drop_invoice_templates` migration (`specs/152-compare-pdf-template/`): its
  // entity left with the table, so only this override still names the owner of
  // the migrations that touch it.
  invoice_templates: 'invoices',

  // Created by 163's media and attachment scope migrations and dropped by
  // `scope_model_media` (`specs/174-product-editor-scope-switcher/` data-model §6–§7): their
  // entities left with the tables, so only these overrides still name the owner of the
  // migrations that touch them.
  gallery_item_channel_hidden: 'catalog',
  gallery_item_channel_labels: 'catalog',
  product_attachment_channel_hidden: 'catalog',

  // Created by `quote_requests`' workflow migration and dropped by its
  // `notifications_redesign` migration (`specs/179-rfq-and-customer-notifications/`
  // data-model §5), whose `down()` re-creates it: its entity left with the table,
  // so only this override still names the owner of the migrations that touch it.
  quote_request_notification_events: 'quote_requests',

  // Issue #955 — the sales-rep reach governor table: written by its own
  // triggers and read through raw SQL by `SalesRepAssignmentService`, so no
  // entity class maps it.
  organization_reach_governor: 'organizations',

  // Legacy outbound-integration table, read through the webhooks module.
  external_integrations: 'webhooks',

  // Created by `seo`'s first migration and dropped by its `seo_sitemap_index`
  // migration (`specs/217-sitemap-index/data-model.md`), whose `down()` re-creates
  // it: its entity left with the table.
  sitemap_cache: 'seo',

  // Price-list child tables of the old model, reached through PriceList until
  // feature 160's conversion migration dropped them with their entities: only
  // these overrides still name the owner of the migrations that create and
  // drop them (the `invoice_templates` precedent above).
  price_list_assignments: 'price_lists',
  price_list_items: 'price_lists',
  price_list_products: 'price_lists',
  price_list_price_brackets: 'price_lists',

  // Catalog junction tables.
  product_assets: 'catalog',
  product_categories: 'catalog',

  // Sales-channel membership bridges (Principle XII — read only through
  // SalesChannelMembershipService). Each belongs to the module that owns its
  // **far side**, not to `sales_channels`, since
  // `specs/120-migration-closure-bridge-ownership/` Phase 2 moved the DDL there
  // under D-226: the near side is a kernel table every instance has, and the far
  // side is what an instance can decline to install.
  //
  // Re-pointed by hand, and that is not a chore this map will outgrow. This
  // derivation has no creating-migration fallback by design — see the header —
  // so moving a `create table` moves `check:module-boundary`'s owner map and
  // leaves this one exactly where it was. G6, in
  // `test/unit/db/instance-migration-order.test.ts`, is what stops the next
  // relocation from leaving this map behind: it reconciles the two, and the nine
  // entries below were the only nine they disagreed on.
  // `sales_channel_price_lists` joined them with feature 160 (a price book's
  // channel set), on the same footing: registered by its owner, created by its
  // owner's migration. `sales_channel_newsletter_consent_definitions` likewise,
  // with feature 196 (a newsletter consent's channel set).
  sales_channel_categories: 'catalog',
  sales_channel_cms_pages: 'cms',
  sales_channel_customer_accounts: 'customer_accounts',
  sales_channel_delivery_methods: 'delivery_methods',
  sales_channel_newsletter_consent_definitions: 'newsletter',
  sales_channel_organizations: 'organizations',
  sales_channel_payment_methods: 'payment_methods',
  sales_channel_price_lists: 'price_lists',
  sales_channel_products: 'catalog',
  sales_channel_promotions: 'promotions',
  sales_channel_taxes: 'taxes',

  // Settings scoping bridges. Kernel-owned since feature 072 T018: they are the
  // pivot tables of `Setting.salesChannels` / `SettingGroup.salesChannels`, and
  // both of those entities live in the kernel now.
  setting_group_sales_channels: 'kernel',
  setting_sales_channels: 'kernel',
};
