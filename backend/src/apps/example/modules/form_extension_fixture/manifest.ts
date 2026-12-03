import {
  defineModuleErrorCodes,
  defineModuleManifest,
  defineModuleSettingsManifest,
  type FulfilmentStrategy,
} from '@endora-commerce/contracts';

/**
 * Example deployment — the form-extension fixture (`specs/193-admin-form-extensions/`
 * WP-G, T075; US1 – US5, SC-001, SC-002, SC-004).
 *
 * A deployment's overlay module that changes the core organization forms
 * without one edit under `packages/modules/organizations/`, through each seam
 * feature 193 gives it, and holds one rule on the product field set without one
 * edit under `packages/modules/catalog/`:
 *
 *  - **a slot** — `customerNumber`, the customer number the shop's ERP gives an
 *    Organization, after the tax ID on *New organization* and at the end of the
 *    fulfilment section of the Organization page (US1). Stored in this module's
 *    own side table, written by `fieldSlotHook` in the Organization's own
 *    Command (`backend.ts`), read back through `?extensions=`;
 *  - **overrides** (US2, US4) — the tax ID relabelled *NIP* with help and a UI
 *    mask; the name capped at the ERP's 80 characters; the order-confirmation
 *    e-mails required for a VAT-exempt Organization; the VAT status, and the
 *    slot's customer number, writable only with `organizations:change-tax-id`
 *    (FR-061, issue #2103); a product's name capped at the ERP's 120
 *    characters, held by `product.update`, the scoped save and every other
 *    writer of the name, at every scope (US10, T072);
 *  - **the replacement pattern** (US5, `contracts/field-replacement-pattern.md`)
 *    — the core `fulfilmentStrategy` hidden on the Organization page and
 *    replaced by the deployment's own *dispatch policy*, whose projection onto
 *    the core field its `fieldSlotHook` declares and the platform writes in
 *    the Organization's own Command (issue #2080).
 *
 * Its tests are `test/integration/overlay/form-extension-fixture-*.test.ts`:
 * the 4-path parity of every rule, organization and product (T072), the
 * off-state (T073), the replacement pattern (T074) and the Organization merge
 * held to its rule (T109).
 *
 * ## It ships off
 *
 * Unlike the other hook fixtures it cannot act only on a marked name: a rule
 * binds every write of the field, so a fixture that shipped on would refuse a
 * long name, a long product name or a VAT-exempt Organization without an e-mail
 * in any `example` instance someone stands up. Its tests set its state through
 * the activation endpoint, the presence path an operator has.
 *
 * **What it does not show.** A replaced input control (US3): no field of the
 * organization set that invites `control` has a value type a platform control
 * produces (`orderConfirmationEmails` is a `string[]`).
 */
export const FORM_EXTENSION_FIXTURE_ID = 'form_extension_fixture';

export const FORM_EXTENSION_FIXTURE_SETTING_CODES = {
  ACTIVATION: 'form_extension_fixture.enabled',
} as const;

/** The host this module extends, and the side table it owns on it. */
export const FORM_EXTENSION_FIXTURE_HOST = 'organizations.Organization';
export const FORM_EXTENSION_FIXTURE_TABLE = 'form_extension_fixture_organization_profiles';

/** Its one route: the API surface its off-state test proves absent. */
export const FORM_EXTENSION_FIXTURE_PROFILES_ROUTE = '/api/v1/admin/form-extension-fixture/profiles';

/**
 * Issue #2103 — the code guarding the identity fields the fixture touches: the
 * VAT status (a `writePermission` override) and the ERP customer number (a slot
 * `writePermissions` entry). `organizations`' own, so the fixture declares none.
 */
export const FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION = 'organizations:change-tax-id';

/** The ERP holds 80 characters of an Organization's name. */
export const FORM_EXTENSION_FIXTURE_NAME_MAX = 80;

/** …and 120 of a product's name, at every scope (`specs/193-admin-form-extensions/` T072). */
export const FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX = 120;

/** The deployment's own dispatch policies — the replacement of core's fulfilment strategy. */
export const DISPATCH_POLICIES = ['nearest-warehouse', 'preserve-stock', 'clear-stock', 'any-warehouse'] as const;
export type DispatchPolicy = (typeof DISPATCH_POLICIES)[number];

/**
 * The projection of a dispatch policy onto core's `fulfilmentStrategy`, the
 * value core's allocation, search and exports keep reading (pattern §2 step 4,
 * declared as the slot hook's `projects` in `backend.ts`).
 * Core's `defined_order` has no policy: it needs a warehouse list this
 * deployment does not keep.
 */
export const DISPATCH_POLICY_PROJECTION: Readonly<Record<DispatchPolicy, FulfilmentStrategy>> = {
  'nearest-warehouse': 'default_first',
  'preserve-stock': 'highest_stock_first',
  'clear-stock': 'lowest_stock_first',
  'any-warehouse': 'any',
};

/** The module's own refusals, translated in its own bundles under `errors.<code>`. */
const formExtensionFixtureErrorCodes = defineModuleErrorCodes(['FORM_EXTENSION_FIXTURE_PROJECTION_MISMATCH']);

export const FORM_EXTENSION_FIXTURE_ERROR_CODES = {
  /**
   * 422 — the core fulfilment strategy written disagrees with the dispatch policy in force.
   * The platform raises it from the slot hook's projection, at the core key's path (issue #2080).
   */
  PROJECTION_MISMATCH: formExtensionFixtureErrorCodes.FORM_EXTENSION_FIXTURE_PROJECTION_MISMATCH,
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'form_extension_fixture',
  groups: [{ code: 'form_extension_fixture', name: 'Form extension fixture' }],
  settings: [
    {
      code: FORM_EXTENSION_FIXTURE_SETTING_CODES.ACTIVATION,
      name: 'Form extension fixture enabled',
      description:
        'Switches this example-deployment fixture on or off. On, the organization forms gain an ERP customer number and a dispatch policy, the tax ID reads NIP, names are capped at 80 characters, product names at 120, and a VAT-exempt organization needs an order-confirmation e-mail. Off, the forms and their rules are core’s again; nothing is dropped, and switching it back on restores every value as it was.',
      groupCode: 'form_extension_fixture',
      valueType: 'boolean',
      defaultValue: false,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'form_extension_fixture',
  name: 'Form extension fixture',
  description:
    'Example-deployment fixture: a slot, deployment overrides and the field replacement pattern on the organization forms, stored in a side table on organizations.',
  version: '1.0.0',
  // `organizations` owns the field set it overrides and slots into, the host its
  // side table `extends`, and the actions its hooks attach to — composition
  // refuses each without the dependency; `catalog` owns the product field set
  // its `product.name` override targets. `auth` owns the `requireAdmin` its
  // route resolves; `settings` carries the activation control.
  dependencies: ['auth', 'catalog', 'organizations', 'settings'],
  activation: { settingCode: FORM_EXTENSION_FIXTURE_SETTING_CODES.ACTIVATION, default: false },
  settings,
  i18n: { bundlesDir: 'i18n' },
  extends: [{ entity: FORM_EXTENSION_FIXTURE_HOST, table: FORM_EXTENSION_FIXTURE_TABLE }],
  errorCodes: Object.values(FORM_EXTENSION_FIXTURE_ERROR_CODES).map((code) => ({ code })),
  formOverrides: [
    {
      target: 'organization.taxId',
      labelKey: 'forms.taxId.label',
      helpKey: 'forms.taxId.help',
      // The admin layer masks the input; the tax ID invites no `validation`, so
      // the mask binds the form only (FR-044).
      maskEnforced: false,
      reason: 'Polish operators know the tax ID as NIP; the form says so and masks the input.',
    },
    {
      target: 'organization.name',
      validation: { maxLength: FORM_EXTENSION_FIXTURE_NAME_MAX },
      reason: 'The ERP holds 80 characters of a name; a longer one would be cut on export.',
    },
    {
      target: 'organization.orderConfirmationEmails',
      requiredWhen: { field: 'vatStatus', op: 'equals', value: 'vat_exempt' },
      reason: 'A VAT-exempt customer’s order confirmations go to its own accounts office, so one address is required.',
    },
    {
      // Issue #2103 — a `writePermission`: the field-set half of the guard an
      // administrator must hold, asked of `admin_roles` on every write that
      // changes the field.
      target: 'organization.vatStatus',
      writePermission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
      reason: 'The VAT status is part of the tax identity, so only an administrator who may change the tax ID changes it.',
    },
    {
      // The replacement pattern (US5): the dispatch policy slot takes this
      // field's place on the Organization page.
      target: 'organization.fulfilmentStrategy',
      forms: ['organization.edit'],
      hidden: true,
      reason: 'Replaced on the Organization page by the dispatch policy, which projects onto it.',
    },
    {
      // A rule on a product field (T072): `product.update`, the scoped save and
      // every other writer of a product name, at every scope.
      target: 'product.name',
      validation: { maxLength: FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX },
      reason: 'The ERP holds 120 characters of a product name, in every channel and language; a longer one would be cut on export.',
    },
  ],
  // `specs/192-organization-merge/` FR-045 — a profile names one Organization,
  // so an Organization merge says what becomes of the loser's (`merge.ts`).
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'profiles',
        phase: 'configuration',
        references: [
          { entity: 'FormExtensionFixtureProfile', property: 'organizationId', disposition: 'survivor_wins_fill_gaps' },
        ],
      },
    ],
  },
});
