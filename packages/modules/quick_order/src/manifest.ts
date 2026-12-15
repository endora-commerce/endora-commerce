import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';

/**
 * Quick Order module — manifest (Module Lifecycle, feature 018) extended for
 * feature 039.
 *
 * Settings (feature 039):
 *   - quick_order.one_click_buy_enabled — gates the storefront one-click-buy
 *     button. Sales-channel-scoped (each channel may override the global
 *     value); default off.
 *   - quick_order.import_max_rows — upper bound on rows accepted by a single
 *     CSV / Excel import. Global.
 *
 * Setting codes follow the foundation regex `^[a-z][a-z0-9_][a-z0-9_.]*[a-z0-9]$`.
 */

export const QUICK_ORDER_SETTING_CODES = {
  ONE_CLICK_BUY_ENABLED: 'quick_order.one_click_buy_enabled',
  IMPORT_MAX_ROWS: 'quick_order.import_max_rows',
} as const;

/**
 * The manifest default, exported so the read that has to degrade degrades to
 * *this* binding (feature 072, D-43). `backend.ts` kept its own `2000`; the two
 * agreed, which is the drift waiting to happen.
 */
export const DEFAULT_IMPORT_MAX_ROWS = 2000;

/**
 * Same binding, for the one-click gate (issue #99). The read that has to
 * degrade degrades to *this*, not to a `false` written a second time beside the
 * manifest's `defaultValue`.
 */
export const DEFAULT_ONE_CLICK_BUY_ENABLED = false;

const settings = defineModuleSettingsManifest({
  moduleCode: 'quick_order',
  groups: [{ code: 'quick_order', name: 'Quick order' }],
  settings: [
    {
      code: QUICK_ORDER_SETTING_CODES.ONE_CLICK_BUY_ENABLED,
      name: 'One-click buy enabled',
      description:
        'When enabled, buyers with all four default ordering preferences set see a "Buy in one click" button on product pages. The per-channel value overrides the global value.',
      groupCode: 'quick_order',
      valueType: 'boolean',
      defaultValue: DEFAULT_ONE_CLICK_BUY_ENABLED,
    },
    {
      code: QUICK_ORDER_SETTING_CODES.IMPORT_MAX_ROWS,
      name: 'Import row limit',
      description:
        'Maximum number of data rows accepted by a single CSV / Excel quick-order import. Rows beyond the limit are rejected.',
      groupCode: 'quick_order',
      valueType: 'number',
      defaultValue: DEFAULT_IMPORT_MAX_ROWS,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'quick_order',
  name: 'Quick order',
  description:
    'Bulk Cart / Quote Request import (CSV + Excel, with variants), quick product search, reorder, default ordering preferences, and one-click buy.',
  version: '2.0.0',
  // Feature 072 (T139) — the six edges the module actually resolves, declared
  // now that it composes itself rather than being mounted by `shopping_lists`.
  // `carts`, `catalog`, `orders`, `organizations` and `quote_requests` were all
  // reached before through options the host passed down, which is why none of
  // them appeared here.
  //
  // Feature 075, Phase C adds `customer_accounts`: the two preference surfaces
  // read `CustomerAccount` to work out whose defaults are being managed, out of
  // a table deactivation leaves in place, so an operator switching accounts off
  // still got an answer. It fails closed at `customerAccountReadPort` now, and
  // it belongs in `dependencies` rather than `nonBindingDependencies` — a set
  // of ordering defaults resolved without knowing whose they are is worse than
  // no defaults at all.
  dependencies: [
    'addresses',
    'carts',
    'catalog',
    'customer_accounts',
    'delivery_methods',
    'orders',
    'organizations',
    'payment_methods',
    'price_lists',
    'quote_requests',
    'settings',
  ],
  // Spec `product-visibility-rules` FR-104 (D19) — the quick order on behalf of a customer reads
  // the administrator's visibility category, and keeps working without the module that owns it.
  nonBindingDependencies: [
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent:
        "every administrator's quick-order build and import behave as before: nothing is narrowed or refused",
      reason:
        'Spec `product-visibility-rules` (FR-104, D19; FR-037, FR-041; research R-26 decision 2). The ' +
        'admin build asks the port whether the administrator may put each line in the customer`s ' +
        'basket or on a new quote request, and the port raises the refusal; the admin import asks ' +
        'which pasted products and variants the administrator may see. `product_visibility_rules` ' +
        'is deactivatable and off by default: presence is probed in front of the port (`index.ts`), ' +
        'absent reads as the system scope, and a call made while present is never caught.',
    },
  ],
  // Feature 073 (Constitution XVII) — its own activation control at last.
  // Until T139 this module had no presence of its own: `shopping_lists` mounted
  // its routes, so `shopping_lists.enabled` switched both off together and
  // there was no way to run CSV import without shopping lists, or the reverse.
  // Deactivatable, and not close to the line — bulk import, reorder and
  // one-click buy are a convenience layer over ordering, and a deployment whose
  // buyers order line by line is an ordinary one.
  activation: { settingCode: 'quick_order.enabled', default: true },
  settings,
  /**
   * `specs/170-organization-roles/` (OR-1, OR-6, FR-022, FR-050; issue #653) —
   * one-click purchase is a permission of its own. It is judged together with
   * `carts.order_without_approval`, which `carts` declares, so a member whose
   * carts need approval cannot buy round it. Member-default; the upgrade grants
   * it to *Member* only where it grants `carts.order_without_approval` too
   * (FR-071, `organizations`' role migration).
   */
  organizationPermissions: [
    {
      code: 'quick_order.one_click',
      label: 'One-click purchase',
      description:
        'Buy a product from its page in one click with the default payment and delivery methods and addresses; also needs the permission to place orders without approval.',
      memberDefault: true,
    },
  ],
  /**
   * Issue #641 (#86) — one-click buy refused by the setting or the buyer's
   * defaults, `422 VALIDATION_FAILED` with an English sentence until then. Its
   * `details.code` token is the reason the settings/defaults gate answers;
   * the role's reasons are refused earlier, as `ORGANIZATION_PERMISSION_REQUIRED`.
   */
  errorCodes: [
    { code: 'ONE_CLICK_UNAVAILABLE', tokens: ['setting_disabled', 'missing_defaults'] },
    // An import refused before the file is read; the token names the limit it is over.
    { code: 'QUICK_ORDER_IMPORT_TOO_LARGE', tokens: ['file_bytes', 'expanded_bytes', 'rows'] },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  actions: [
    {
      id: 'open-quick-order',
      labelKey: 'actions.openQuickOrder.label',
      descriptionKey: 'actions.openQuickOrder.description',
      icon: 'FileUp',
      targetRoute: '/orders/quick-order',
      // The admin quick-order routes are gated on orders:write.
      requiredPermission: 'orders:write',
      keywords: ['quick order', 'import', 'csv', 'import csv'],
      keywordsKey: 'actions.openQuickOrder.keywords',
      weight: 226,
    },
  ],
  /**
   * `specs/192-organization-merge/` T054 — in an Organization merge the Organization-scoped default
   * preference is survivor-wins with fill gaps: the loser's is adopted only when the survivor has
   * none (`participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'default-preferences',
        phase: 'configuration',
        references: [
          {
            entity: 'QuickOrderDefaultPreference',
            property: 'scopeId',
            polymorphic: { discriminator: 'scope', value: 'organization' },
            disposition: 'survivor_wins_fill_gaps',
          },
        ],
      },
    ],
  },
});
