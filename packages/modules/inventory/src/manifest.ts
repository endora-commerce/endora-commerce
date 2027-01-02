import {
  defineModuleManifest,
  defineModuleRecentActivity,
  defineModuleSettingsManifest,
  type ModuleDemoManifest,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The demo data this module owns (feature 113, T223 — contract §1.3).
 *
 * A typed `const` rather than an inline object literal: declared inline the
 * parameter infers from the schema and is `never`, so the author loses
 * `context.ctx: ModuleContext`.
 *
 * Both bodies are reached by a **relative `await import()`** (§1.4), in
 * `cliCommands.run`'s shape and for `cliCommands`' reason: a manifest is loaded
 * by every process that composes the platform and by the check scripts that
 * import the generated index, so a demo body imported at the top of this file
 * would be a service graph pulled into all of them. It needs no `exports`
 * subpath and no `files` entry (§1.5).
 *
 * The stock spread across the two warehouses is **not** here: quantities per
 * product are `catalog`'s rows and this module's in one statement, so they are
 * a composition step (§5.1) and belong to whoever owns the instance.
 */
const demo: ModuleDemoManifest<ModuleContext> = {
  summary: 'A second warehouse, assigned to every sales channel.',
  seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
  reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
};

/**
 * Settings manifest for the Inventory module — feature 010.
 *
 * Seven settings (FR-019 / FR-029 / FR-031). Setting codes follow
 * the foundation regex `^[a-z][a-z0-9_][a-z0-9_.]*[a-z0-9]$`.
 */

export const INVENTORY_SETTING_CODES = {
  DISPLAY_MODE: 'inventory.display_mode',
  FULFILMENT_STRATEGY: 'inventory.fulfilment_strategy',
  FULFILMENT_STRATEGY_WAREHOUSE_ORDER: 'inventory.fulfilment_strategy_warehouse_order',
  GLOBAL_THRESHOLD_HIGH: 'inventory.global_threshold_high',
  GLOBAL_THRESHOLD_MEDIUM: 'inventory.global_threshold_medium',
  GLOBAL_THRESHOLD_LOW: 'inventory.global_threshold_low',
  LOW_STOCK_ALERT_RECIPIENT_EMAIL: 'inventory.low_stock_alert_recipient_email',
  ALLOW_NEGATIVE_STOCK: 'inventory.allow_negative_stock',
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'inventory',
  groups: [{ code: 'inventory', name: 'Inventory' }],
  settings: [
    {
      // Feature 073 — the operator's activation control. Platform-wide.
      code: 'inventory.enabled',
      name: 'Inventory enabled',
      description:
        'Switches stock management on or off: warehouses, stock levels and their adjustments, low-stock alerts, the back-in-stock notification flow and the storefront stock figure. Nothing is dropped — every warehouse, stock row and pending notification stays in the database and resumes where it was.',
      groupCode: 'inventory',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: INVENTORY_SETTING_CODES.DISPLAY_MODE,
      name: 'Storefront stock display mode',
      description:
        'How storefront product cards and PDP render stock: exact / band / available_or_not.',
      groupCode: 'inventory',
      valueType: 'string',
      defaultValue: 'band',
    },
    {
      code: INVENTORY_SETTING_CODES.FULFILMENT_STRATEGY,
      name: 'Order fulfilment strategy',
      description:
        'Picks warehouses to fulfil order lines. any | default_first | lowest_stock_first | highest_stock_first | defined_order.',
      groupCode: 'inventory',
      valueType: 'string',
      defaultValue: 'default_first',
    },
    {
      code: INVENTORY_SETTING_CODES.FULFILMENT_STRATEGY_WAREHOUSE_ORDER,
      name: 'Warehouse order (for "defined_order" strategy)',
      description: 'Ordered list of warehouse IDs walked by the defined-order strategy.',
      groupCode: 'inventory',
      valueType: 'json',
      defaultValue: [],
    },
    {
      code: INVENTORY_SETTING_CODES.GLOBAL_THRESHOLD_HIGH,
      name: 'Global high-stock threshold',
      description: 'Quantity at or above which a product is considered high-stock.',
      groupCode: 'inventory',
      valueType: 'number',
      defaultValue: 100,
    },
    {
      code: INVENTORY_SETTING_CODES.GLOBAL_THRESHOLD_MEDIUM,
      name: 'Global medium-stock threshold',
      description: 'Quantity at or above which a product is considered medium-stock.',
      groupCode: 'inventory',
      valueType: 'number',
      defaultValue: 20,
    },
    {
      code: INVENTORY_SETTING_CODES.GLOBAL_THRESHOLD_LOW,
      name: 'Global low-stock threshold',
      description:
        'Quantity at or above which a product is considered low-stock. Below this it is out of stock.',
      groupCode: 'inventory',
      valueType: 'number',
      defaultValue: 1,
    },
    {
      code: INVENTORY_SETTING_CODES.LOW_STOCK_ALERT_RECIPIENT_EMAIL,
      name: 'Low-stock alert recipient email',
      description:
        'Gets low-stock alerts; the default channel’s value counts. If empty: INVENTORY_LOW_STOCK_RECIPIENT, else no alerts.',
      groupCode: 'inventory',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: INVENTORY_SETTING_CODES.ALLOW_NEGATIVE_STOCK,
      name: 'Allow ordering below stock (negative stock)',
      description:
        'Global gate for per-product backorder. When false, no product accepts orders below available stock regardless of its per-product backorder flag. When true, products whose backorder flag is set may be ordered into negative stock.',
      groupCode: 'inventory',
      valueType: 'boolean',
      defaultValue: false,
    },
  ],
});

/** Module-lifecycle manifest (feature 018). */
export const manifest = defineModuleManifest({
  id: 'inventory',
  name: 'Inventory',
  description:
    'Multi-warehouse stock levels, fulfilment strategy, and storefront display modes.',
  version: '1.0.0',
  /**
   * What this module needs from the environment (`specs/117-instance-bring-up/`
   * FR-002). Only what it **owns**: its reads of platform-owned names are
   * satisfied by `packages/platform/src/env/index.ts`.
   *
   * Why each of these is not a Setting is its entry in
   * `backend/scripts/ledgers/module-environment-inputs/inventory.ts`.
   */
  env: [
    {
      name: 'INVENTORY_LOW_STOCK_RECIPIENT',
      describes: {
        en: 'Who is e-mailed when a product falls below its low-stock threshold, where the Setting of the same name has not been filled in.',
        pl: 'Kto dostaje wiadomość, gdy produkt spadnie poniżej progu niskiego stanu, o ile ustawienie o tej samej nazwie nie zostało wypełnione.',
      },
      requirement: {
        kind: 'optional',
        without: {
          en: 'A product crossing its low-stock threshold alerts nobody, unless the Setting carries an address.',
          pl: 'Produkt przekraczający próg niskiego stanu nikogo nie powiadomi, o ile adres nie znajdzie się w ustawieniu.',
        },
      },
      secret: false,
      generable: false,
      owner: { kind: 'module', moduleId: 'inventory' },
      consumers: ['backend'],
      addressOf: null,
    },
  ],
  // Feature 075, Phase C adds `customer_accounts` and `email`. Both were
  // reached by importing a file rather than resolving a port, so neither
  // appeared here: the availability queue turns a subscription into an e-mail
  // address by reading `CustomerAccount`, and every message this module sends
  // leaves through `email`'s transport. `customer_accounts` belongs in
  // `dependencies` rather than `nonBindingDependencies` for the reason
  // `quick_order` gives — a back-in-stock notice addressed to an account the
  // platform will not identify is worse than a refused subscription.
  //
  // D-94.1 adds `orders`, for the foreign key
  // `stock_allocations_order_item_fk` (`stock_allocations.order_item_id` ->
  // `order_items.id`, `on delete restrict`). AGENTS.md § Migrations item 4: a
  // cross-module foreign key is declared here or the build fails. It is the
  // one edge of the four-site family that closes no cycle — `orders` resolves
  // no port this module owns in `dependencies`, only the two
  // `degrades-without` reads placement makes.
  // `audit_logs` owns `auditReferenceRegistry`, the registry this module pushes
  // its own "what is this audit row called, and where does the admin app show
  // it?" resolver into (feature 075, D-87). The registry is ungated and its
  // owner is non-deactivatable, so the declaration buys install and migration
  // order rather than a flip-time refusal.
  dependencies: [
    // `_i18n` owns `adminI18nService`, from which the low-stock alert's fallback
    // text is written in the system-default channel's language (issue #2581). It
    // declares `activation.nonDeactivatable`, so the edge costs no operator an
    // activation control.
    '_i18n',
    'audit_logs',
    'auth',
    'catalog',
    'customer_accounts',
    'dictionaries',
    'email',
    'orders',
    'organizations',
    'sales_channels',
    'settings',
    'transactional_emails',
  ],
  // D-44 — real to the container, binding on no operator.
  nonBindingDependencies: [
    {
      moduleId: 'prompt_actions',
      name: 'promptActionToolRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s boot hook, of the warehouse resolver and the ' +
        '`set_stock_level` mutation built over its own services. Nothing is read back: ' +
        'the registry is a plain registration that drops every tool whose owner is not ' +
        'effectively present, so an absent contributor costs the host nothing and an ' +
        'absent host holds a table nobody walks. Declaring the edge would make an ' +
        'optional assistant undeactivatable for as long as stock is tracked.',
    },
    {
      // `specs/219-erp-stock-sync/` FR-020, FR-024.
      moduleId: 'api_keys',
      name: 'requireApiKey',
      kind: 'refuses-without',
      whenAbsent:
        'an ERP can no longer push stock: the stock synchronisation endpoints answer 503 until API keys are switched back on',
      reason:
        'The gate on `/api/v1/external/inventory/stock-syncs`, the only caller of which is a machine holding an ' +
        '`inventory:write` key. Not `dependencies`: that would make API keys impossible to switch off while stock ' +
        'is tracked, and an operator who has no integration must keep that switch. Not `degrades-without` with a ' +
        '401 either: an ERP reads 401 as a revoked key and stops, while 503 says the door is shut on purpose and ' +
        'to come back. No other surface of this module reads the gate.',
    },
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent:
        'the inventory admin lists and the set-stock assistant tool are not narrowed by role: every ' +
        'administrator sees and addresses every product, exactly as before the feature',
      reason:
        'Spec 202 (T052, FR-083, FR-081). The stock lists embed the caller\'s product predicate and ' +
        'the set-stock tool asks whether the product is hidden. `product_visibility_rules` is ' +
        'deactivatable and off by default: presence is probed in front of the port (`index.ts`), ' +
        'absent reads as the system scope, and a call made while present is never caught.',
    },
  ],
  /**
   * The module's own authority (2026-08-29).
   *
   * All 21 admin gates enforced a code somebody else owns — nine reads on
   * `orders:read`, twelve writes on `catalog:write`. So whoever could edit a
   * product description could create, rename and **delete a warehouse**,
   * rewrite a stock count, run a CSV import over every product's stock and bind
   * or unbind a warehouse from a sales channel, which decides what that channel
   * can sell. And whoever could read orders could enumerate every warehouse and
   * its address. Neither code names the data touched, which is the
   * discriminator `payments-permission-ownership.md` §7.2 sets; the sweep
   * applied it per module and `specs/080-f4-real-scope/first-deployment-window.md` §2 re-applies
   * it per route, which is where authority is actually exercised.
   *
   * Nothing could see it. Both codes are real, declared and enforced, so the
   * permission inventory's two directions were clean; D-173's `foreign-gate`
   * sweep passes both sites deliberately, because `catalog` and `orders` are
   * `nonDeactivatable` and the availability coupling that sweep asks about can
   * never bite. `check:action-route-permissions` is the one check that *did*
   * look here — this module declares the `open-inventory` action below — and it
   * agreed, because the action correctly named the code the route enforced.
   * That is the check working: it compares an action to its route and has no
   * opinion about whether the route's code is the right authority.
   *
   * A pair and no third code, spelled `<module id>:<read|write>` like
   * `payment_methods`, `delivery_methods`, `taxes`, `returns` and `invoices`.
   *
   * No data migration: see
   * `test/contract/inventory/permission-authority.test.ts`.
   */
  permissions: [
    { code: 'inventory:read', label: 'View stock and warehouses' },
    { code: 'inventory:write', label: 'Manage stock and warehouses' },
  ],
  /**
   * The error codes this module owns — feature 090 Phase 3
   * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md`
   * §1.1). This is where the sentence for each is looked up from: `errors.<CODE>`
   * in this module's own `i18n/{en,pl}.json`, which holds every one of them in
   * both languages.
   *
   * The six `STOCK_SYNC_*` codes are new with `specs/219-erp-stock-sync/` and
   * owned here from the start; the paragraph below is about the rest.
   *
   * The list is answer-preserving, not a judgement (§6.2 and §6.5): it is exactly
   * what the prefix chain that used to route error codes sent here, copied from
   * the frozen capture at
   * `backend/test/fixtures/error-code-routing/chain-answers.ts` rather than
   * re-derived. That chain is deleted; routing is now built from these
   * declarations and held to the capture by
   * `backend/test/unit/kernel/error-code-routing-equality.test.ts`. Re-routing a
   * code to a better owner is
   * `specs/082-error-code-ownership/rulings.md` §9's remaining work and is
   * deliberately not done here.
   *
   * **Two codes that this module raises and does not declare**:
   * `PRODUCT_UNMANAGED_STOCK` and `PRODUCT_IN_STOCK`, both thrown by
   * `availability-notification-service.ts` and by nothing else in the tree.
   * `catalog` declares them and holds their sentences. That is the capture's
   * answer — the chain was ordered, it listed both among this module's codes,
   * and `catalog`'s `PRODUCT_` prefix rule ran first — and it is kept because
   * ownership follows the noun in the code and never the thrower (D-95.2).
   * Declaring either here as well would make two claimants, and a code with two
   * claimants routes to neither.
   *
   * No `tokens`: no code here carries a refusal discriminator, which is derivable
   * from this module's bundles holding no `errors.<CODE>.<token>` key.
   */
  errorCodes: [
    { code: 'AVAILABILITY_NOTIFICATION_NOT_FOUND' },
    { code: 'CHANNEL_NO_WAREHOUSES' },
    { code: 'CHANNEL_WAREHOUSE_NOT_FOUND' },
    { code: 'STOCK_IMPORT_INVALID_FILE' },
    { code: 'STOCK_LEVEL_NOT_FOUND' },
    // `specs/219-erp-stock-sync/` — the full stock synchronisation an ERP pushes.
    { code: 'STOCK_SYNC_DUPLICATE_SKU' },
    { code: 'STOCK_SYNC_EMPTY' },
    { code: 'STOCK_MODE_CHANGED' },
    { code: 'STOCK_SYNC_INCOMPLETE' },
    { code: 'STOCK_SYNC_NOT_FOUND' },
    { code: 'STOCK_SYNC_NOT_OPEN' },
    { code: 'STOCK_SYNC_SNAPSHOT_INVALID' },
    { code: 'STOCK_VARIANTS_CHANGED' },
    { code: 'STOCK_UNAVAILABLE', tokens: ['no_warehouse_for_organization'] },
    { code: 'THRESHOLDS_INVALID' },
    { code: 'WAREHOUSE_CANNOT_DELETE_DEFAULT' },
    { code: 'WAREHOUSE_CODE_TAKEN' },
    { code: 'WAREHOUSE_HAS_STOCK' },
    { code: 'FULFILMENT_WAREHOUSE_ORDER_REQUIRED' },
    { code: 'WAREHOUSE_INVALID_CODE' },
    { code: 'WAREHOUSE_IS_DEFAULT_FOR_CHANNELS' },
    { code: 'WAREHOUSE_NOT_FOUND' },
  ],
  settings,
  // Feature 073 (Constitution XVII) — the operator's activation control.
  demo,
  // `specs/conventions/module-activation.md` — keepsPersonalDataWhileOff: the anonymisation
  // subscriber and the daily job are gated by presence, so while this module is off the platform
  // runs its erasure pass once a day (`ctx.erasurePass`, issue #3915).
  activation: { settingCode: 'inventory.enabled', default: true, keepsPersonalDataWhileOff: true },
  /** Issue #3935 — run from `customer_account.anonymized.v1` and a daily pass, with no field set behind it. */
  erasureActions: ['availability_notification.erase_for_account'],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  // Feature 047 — admin-editable transactional emails owned by this module.
  transactionalEmails: [
    {
      code: 'low_stock_alert',
      name: 'Low stock alert',
      group: 'inventory',
      variables: [
        { key: 'product.name', label: 'Product name', sampleValue: 'Widget' },
        { key: 'product.sku', label: 'Product SKU', sampleValue: 'WID-001' },
        { key: 'cumulativeOnHand', label: 'Cumulative on-hand', sampleValue: '3' },
        { key: 'threshold', label: 'Threshold', sampleValue: '5' },
      ],
    },
    {
      code: 'low_stock_digest',
      name: 'Low stock after a stock update',
      group: 'inventory',
      variables: [
        { key: 'digest.productCount', label: 'Number of products', sampleValue: '2' },
        {
          key: 'digest.productList',
          label: 'The products, one per line: name (SKU): on-hand / threshold',
          sampleValue: 'Widget (WID-001): 0 / 5\nGadget (GAD-002): 3 / 10',
        },
        { key: 'digest.moreCount', label: 'Products left out of the list (empty when none)', sampleValue: '12' },
      ],
    },
    {
      code: 'stock_sync_variants',
      name: 'Stock of variants after a stock synchronisation',
      group: 'inventory',
      variables: [
        { key: 'sync.warehouse', label: 'Warehouse code', sampleValue: 'MAIN' },
        { key: 'sync.stockLeftElsewhere', label: 'Products that still share their stock because another warehouse has stock of them (empty when none)', sampleValue: 'TEE-001' },
        { key: 'sync.partialProducts', label: 'Products that still share their stock because a variant was missing (empty when none)', sampleValue: 'TEE-002, TEE-003' },
        { key: 'sync.ignoredProductQuantities', label: 'Products whose own quantity was not used (empty when none)', sampleValue: 'TEE-004' },
        { key: 'sync.variantsNotInRun', label: 'Variants that were missing and were set to 0 (empty when none)', sampleValue: 'TEE-005-RED' },
        { key: 'sync.switchedToPerVariant', label: 'Products whose variants have their own stock from now on (empty when none)', sampleValue: 'TEE-006' },
      ],
    },
    {
      code: 'availability_back_in_stock',
      name: 'Back in stock notification',
      group: 'inventory',
      variables: [{ key: 'product.name', label: 'Product name', sampleValue: 'Widget' }],
    },
  ],
  actions: [
    {
      id: 'open-inventory',
      labelKey: 'actions.openInventory.label',
      descriptionKey: 'actions.openInventory.description',
      icon: 'Boxes',
      targetRoute: '/inventory',
      // `inventory:read`, the code `GET /api/v1/admin/inventory` now enforces
      // (`routes.admin.ts`). This has been corrected twice for two different
      // reasons and both are worth keeping. Issue #232 replaced a `catalog:write`
      // that was wrong in both directions at once — it hid the screen from
      // operators who can open it and offered it to some who cannot — with
      // `orders:read`, the code the route then enforced. That was right, and it
      // is why `check:action-route-permissions` had nothing to say when the
      // gates themselves were the defect: the check compares an action to its
      // route, which is a derivation, and never asks whether the route's code is
      // the right authority, which is a judgement.
      requiredPermission: 'inventory:read',
      keywords: ['stock', 'inventory', 'warehouse'],
      keywordsKey: 'actions.openInventory.keywords',
      weight: 230,
    },
    // Issue #516 (Principle XVI): the four other sidebar screens were reachable
    // from the sidebar alone. Each declares the code its route enforces —
    // `inventory:read` for the three lists, `inventory:write` for the import
    // wizard, whose only purpose is a write.
    {
      id: 'open-warehouses',
      labelKey: 'actions.openWarehouses.label',
      descriptionKey: 'actions.openWarehouses.description',
      icon: 'Warehouse',
      targetRoute: '/warehouses',
      requiredPermission: 'inventory:read',
      keywords: ['warehouse', 'warehouses', 'location'],
      keywordsKey: 'actions.openWarehouses.keywords',
      weight: 231,
    },
    {
      id: 'open-low-stock',
      labelKey: 'actions.openLowStock.label',
      descriptionKey: 'actions.openLowStock.description',
      icon: 'TrendingDown',
      targetRoute: '/inventory/low-stock',
      requiredPermission: 'inventory:read',
      keywords: ['low stock', 'stock', 'threshold', 'reorder'],
      keywordsKey: 'actions.openLowStock.keywords',
      weight: 232,
    },
    {
      id: 'open-stock-notifications',
      labelKey: 'actions.openStockNotifications.label',
      descriptionKey: 'actions.openStockNotifications.description',
      icon: 'Bell',
      targetRoute: '/inventory/notifications',
      requiredPermission: 'inventory:read',
      keywords: ['notify', 'back in stock', 'availability', 'notifications'],
      keywordsKey: 'actions.openStockNotifications.keywords',
      weight: 233,
    },
    {
      id: 'import-stock',
      labelKey: 'actions.importStock.label',
      descriptionKey: 'actions.importStock.description',
      icon: 'PackageOpen',
      targetRoute: '/inventory/import',
      requiredPermission: 'inventory:write',
      keywords: ['import', 'stock', 'csv', 'upload'],
      keywordsKey: 'actions.importStock.keywords',
      weight: 234,
    },
    // Issue #3898 (Principle XVI) — the stock settlement screen has no sidebar row, so the palette
    // is how it is found besides its two links. The screen is `orders`', which cannot be switched
    // off; the action is declared here so that the palette drops it while `inventory` is off, as it
    // drops the Inventory tab and the low-stock entry (issue #3997). `inventory:write`, the code its
    // routes enforce.
    {
      id: 'stock-settlement',
      labelKey: 'actions.stockSettlement.label',
      descriptionKey: 'actions.stockSettlement.description',
      icon: 'Boxes',
      targetRoute: '/orders/stock-settlement',
      requiredPermission: 'inventory:write',
      keywords: ['stock', 'settle', 'sent', 'reserved', 'upgrade'],
      keywordsKey: 'actions.stockSettlement.keywords',
      weight: 226,
      // Issue #3964 — every route of the screen refuses an administrator who sees only some
      // customers (`STOCK_SETTLEMENT_SCOPE_REFUSED`), so the palette does not offer it to them.
      audience: 'all-customers',
    },
  ],
  /**
   * `specs/192-organization-merge/` T051 — in an Organization merge the loser's back-in-stock
   * notification requests move to the survivor (`participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'availability-notifications',
        phase: 'records',
        references: [{ entity: 'AvailabilityNotification', property: 'organizationId', disposition: 're_point' }],
      },
    ],
  },
});

/** Legacy export retained for backward compatibility. */
export const inventoryManifest = settings;

/**
 * What this module offers the admin home dashboard's Recent Activity card —
 * feature 080, T042j / D-163.1.
 *
 * The **declaration** axis: eligibility, never a decision. Whether these rows
 * appear is the operator's, held in `inventory.recent_activity_visible` and
 * defaulting to visible, flipped on `/platform/modules` beside this module's
 * activation control. The two are different questions about the same module —
 * "does this client want stock management" and "does this client want stock
 * movements on their home screen" — which is why there are two switches.
 */
export const recentActivity = defineModuleRecentActivity({
  entries: [
    { action: 'warehouse.create', icon: 'Truck', labelKey: 'activity.verb.warehouse.create' },
    { action: 'warehouse.update', icon: 'Edit', labelKey: 'activity.verb.warehouse.update' },
    {
      action: 'warehouse.deactivate',
      icon: 'Archive',
      labelKey: 'activity.verb.warehouse.deactivate',
    },
    {
      action: 'warehouse.reactivate',
      icon: 'Truck',
      labelKey: 'activity.verb.warehouse.reactivate',
    },
    { action: 'stock_level.adjust', icon: 'Box', labelKey: 'activity.verb.stock_level.adjust' },
    {
      action: 'stock_level.bulk_import',
      icon: 'Upload',
      labelKey: 'activity.verb.stock_level.bulk_import',
    },
    {
      action: 'stock_sync.complete',
      icon: 'Boxes',
      labelKey: 'activity.verb.stock_sync.complete',
    },
    {
      action: 'low_stock_threshold.create',
      icon: 'Tag',
      labelKey: 'activity.verb.low_stock_threshold.create',
    },
    {
      action: 'low_stock_threshold.update',
      icon: 'Edit',
      labelKey: 'activity.verb.low_stock_threshold.update',
    },
    {
      action: 'low_stock_threshold.delete',
      icon: 'Archive',
      labelKey: 'activity.verb.low_stock_threshold.delete',
    },
  ],
});
