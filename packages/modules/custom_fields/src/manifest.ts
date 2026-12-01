import { defineModuleManifest, type ModuleUninstallHook } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Custom Fields module — manifest (feature 055).
 *
 * Owns the entity-agnostic custom-field definition/option registry and the
 * value-validation service consumed by host modules. Platform-global; values
 * live on host rows and inherit the host's tenant scope (Principle XI).
 * Definition/option mutations run through the Command Bus (Principle XIII).
 */
export const manifest = defineModuleManifest({
  id: 'custom_fields',
  name: 'Custom fields',
  description: 'Entity-agnostic runtime custom fields for core entities.',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port the admin routes are gated by.
  // `_i18n` owns `adminI18nService`, through which a buyer's custom-field
  // refusals are worded in the request's language (feature 175).
  dependencies: ['_i18n', 'auth'],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  /**
   * The `CUSTOM_FIELD_*` family — D-129's remaining sweep, Tier A
   * (`specs/090-module-owned-error-codes/d129-sweep.md` §5.2, Appendix A;
   * MR 3).
   *
   * All five were declared by `_i18n` until this merge request, not because
   * anybody judged them the platform's but because the deleted prefix chain
   * had no rule for them and its last line was `return 'core'`. **D-121 T1
   * puts them here**: the noun in every one of them is a custom field — its
   * definition, its key, its option set or a value being written against it —
   * and this module owns the definition registry, the option rows and the
   * validation service that decides all five refusals.
   *
   * **`CUSTOM_FIELD_VALUE_INVALID` is the one a raise-site count gets wrong,
   * and it is the reason the family is declared as a family.** Five modules
   * raise it — `catalog`, `customers`, `orders`, `organizations` and
   * `quote_requests` — and not one of them decides it: each calls this
   * module's validation seam over its own host rows and re-answers the
   * failures it gets back. The judgement, the rules it is made against and the
   * definitions those rules come from are all here, so T1 puts the code here
   * and T2's "sole thrower" question never arises. `d129-sweep.md` §2.3 flags
   * it by name for exactly that reason. `CUSTOM_FIELD_HOST_MANAGED` is the
   * mirror image: it is raised only here, and it refuses a definition whose
   * entity type another module manages — the marker is read
   * entity-agnostically, so the refusal is about this registry rather than
   * about whichever module happens to be named in it.
   *
   * **No sentence moves with them.** None of the five has a sentence in either
   * language anywhere in the tree; all five were already on
   * `UNTRANSLATED_ERROR_CODES` under `_i18n` and move to this module's group
   * there, so the bundle this module already ships gains no key.
   *
   * **`tokens` is derived from the raise sites, not from the bundle**
   * (runbook §5), and there are none to declare. `CUSTOM_FIELD_VALUE_INVALID`
   * is the one that carries `details`, and it is the Zod-shaped
   * `{ path, issue }[]` array, which `refusalToken` reads as no token at all
   * (`packages/platform/src/http/error-envelope.ts`); the other four are bare
   * `HttpError(status, code, message)`.
   *
   * **`CUSTOM_FIELD_FILTER_UNAVAILABLE`** (feature 157) is the family's sixth
   * and the first with a sentence: an admin list refuses a filter on a custom
   * field this module's list-filter port does not offer. `orders`,
   * `quote_requests` and `crm` raise it from the port's answer, so it is
   * declared here for the same reason `CUSTOM_FIELD_VALUE_INVALID` is. Its
   * `details` are `{ key, keys }` with no `code`, so it declares no tokens.
   *
   * **`CUSTOM_FIELD_OPTION_IN_USE`, `CUSTOM_FIELD_VALUE_TYPE_LOCKED` and
   * `CUSTOM_FIELD_STORED_VALUES_EXIST`** (feature 157) are the three 409
   * refusals of a definition change that shared `CUSTOM_FIELD_DEFINITION_INVALID`
   * and an English message; each now has a sentence naming what it refuses
   * (`details.label` / `details.value`, or `details.key`) and no tokens.
   * The route passes the service error's `details` on by spread, which a
   * static read cannot see into, so each says so with `tokens: []`
   * (`check:error-translations`, issue #83): every
   * `CustomFieldDefinitionError` raised under those three reasons carries
   * `key`, or `value` and `label`, and never a `code`.
   *
   * **`CUSTOM_FIELD_CARRY_INCOMPATIBLE`** (feature 162) is the family's tenth
   * and the first with tokens: the definition Commands refuse turning on a
   * carry towards a target that cannot take the values, and `details.code`
   * names why — one sentence per token, filled from `details.key`,
   * `details.targetEntityType` and the type or option members.
   */
  errorCodes: [
    {
      code: 'CUSTOM_FIELD_CARRY_INCOMPATIBLE',
      tokens: [
        'target_missing',
        'value_type_mismatch',
        'options_missing',
        'audience_mismatch',
        'pair_unsupported',
        'target_unavailable',
      ],
    },
    // Feature 172 — a value type the entity type does not offer (`page_builder`
    // off `product`). Feature 175 (research R-4) — the four buyer-input and
    // admin-access refusals, each with `details.code` (and `details.reason`,
    // the contract's name for the same token) and `details.key`.
    {
      code: 'CUSTOM_FIELD_DEFINITION_INVALID',
      tokens: [
        'value_type_unsupported',
        'customer_input_unsupported',
        'customer_input_audience',
        'customer_input_value_type',
        'admin_access_required',
      ],
    },
    { code: 'CUSTOM_FIELD_FILTER_UNAVAILABLE' },
    { code: 'CUSTOM_FIELD_HOST_MANAGED' },
    { code: 'CUSTOM_FIELD_KEY_CONFLICT' },
    // `specs/193-admin-form-extensions/` D-300.56 — `details` are `{ key, entityType }`, no `code`.
    { code: 'CUSTOM_FIELD_KEY_RESERVED' },
    { code: 'CUSTOM_FIELD_NOT_FOUND' },
    { code: 'CUSTOM_FIELD_OPTION_IN_USE', tokens: [] },
    { code: 'CUSTOM_FIELD_STORED_VALUES_EXIST', tokens: [] },
    { code: 'CUSTOM_FIELD_VALUE_INVALID' },
    { code: 'CUSTOM_FIELD_VALUE_TYPE_LOCKED', tokens: [] },
    // `specs/193-admin-form-extensions/` WP-L1 — the operator form layout
    // (`contracts/operator-form-layout.md` §2). Both are raised only here.
    // `FORM_LAYOUT_OVERRIDE_INVALID` carries the `{ path, code }[]` array, which
    // names no token (`refusalToken` reads an array as none): the screen puts
    // each `code` on its field in its own words, so `tokens: []`.
    // `FORM_LAYOUT_VERSION_CONFLICT` carries `{ keys }` and no `code`.
    { code: 'FORM_LAYOUT_OVERRIDE_INVALID', tokens: [] },
    { code: 'FORM_LAYOUT_VERSION_CONFLICT' },
    // D-300.43 — the undo of an operation already reverted, as
    // `BULK_OPERATION_ALREADY_REVERTED` is the bulk edit's. `details.operationId`, no `code`.
    { code: 'FORM_LAYOUT_OPERATION_ALREADY_REVERTED' },
  ],
  permissions: [
    { code: 'custom_fields:read', label: 'View custom fields' },
    { code: 'custom_fields:write', label: 'Manage custom fields (definitions and options)' },
    // `specs/193-admin-form-extensions/` FR-095 — the operator form layout's
    // writes. Its screen reads under `custom_fields:read`.
    { code: 'custom_fields:forms', label: 'Manage form layout', requires: ['custom_fields:read'] },
  ],
  actions: [
    {
      id: 'open-custom-fields',
      labelKey: 'actions.openCustomFields.label',
      descriptionKey: 'actions.openCustomFields.description',
      icon: 'Layers',
      targetRoute: '/custom-fields',
      requiredPermission: 'custom_fields:read',
      keywords: ['custom fields', 'attributes'],
      keywordsKey: 'actions.openCustomFields.keywords',
      weight: 240,
    },
    // Issue #1804 — the definition editor has its own route, so creating a
    // field is one palette step away.
    {
      id: 'new-custom-field',
      labelKey: 'actions.newCustomField.label',
      descriptionKey: 'actions.newCustomField.description',
      icon: 'Plus',
      targetRoute: '/custom-fields/new',
      requiredPermission: 'custom_fields:write',
      keywords: ['custom field', 'new', 'create', 'attribute'],
      keywordsKey: 'actions.newCustomField.keywords',
      weight: 241,
    },
    // `specs/193-admin-form-extensions/` FR-096 — the operator form layout,
    // under the code its list route enforces (R-21).
    {
      id: 'open-form-layout',
      labelKey: 'actions.openFormLayout.label',
      descriptionKey: 'actions.openFormLayout.description',
      icon: 'ClipboardList',
      targetRoute: '/custom-fields/forms',
      requiredPermission: 'custom_fields:read',
      keywords: ['form layout', 'forms', 'labels'],
      keywordsKey: 'actions.openFormLayout.keywords',
      weight: 242,
    },
  ],
  // Feature 074 (Constitution XVII), test C3 — platform primitive. The flag
  // used to rest on `organizations` declaring this module; ruling 2 withdraws
  // a dependent's authority to impose the lock, so the ground is now this
  // module's own. It is Principle XIV's extensibility mechanism: the answer
  // the platform gives to "add a field" instead of a bespoke column. Switching
  // it off does not remove a capability a client chose, it makes the values
  // already stored against every host entity unreachable.
  /**
   * Nothing to demonstrate of its own (feature 113, T224 — contract §1.2).
   *
   * The demo shop does have seven product-host custom-field definitions, and
   * they are not this module's demo data: a product attribute is one of those
   * definitions paired 1:1 with a `catalog` extension row and written in one
   * call (feature 061), so it is two modules' rows in one statement and belongs
   * to whoever owns the instance (§5.1). It is a step of
   * `@endora-commerce/demo-composition`, guarded on both modules, and this
   * module does not declare `catalog` — §2.3's rule that `demo` may not become a
   * way of acquiring a dependency.
   *
   * That is a **correction to §3.3**, which proposed that this module seed the
   * definitions and `catalog` seed the extensions behind an advisory `after`
   * edge. `catalog` would then have had to read `custom_field_definitions` to
   * find the id its extension row references, which §2.2 forbids, so the split
   * has no implementation.
   *
   * `false` rather than absent, because the two are different states: this is a
   * decision that the module owes nothing, not a module nobody has looked at.
   */
  demo: false,
  activation: {
    nonDeactivatable: true,
    reason:
      'The platform\'s extensibility mechanism; the custom values already stored against ' +
      'every host entity become unreachable without it.',
  },
});

/**
 * Hard-uninstall cleanup (feature 055). A soft uninstall keeps definitions so a
 * re-install restores them; a hard uninstall drops all definitions (options
 * cascade via FK). Host `custom_field_values` columns are owned by their host
 * modules and removed with them, so nothing dangles either way.
 */
export const uninstallHook: ModuleUninstallHook = async (ctx) => {
  if (!ctx.hard) return;
  const em = ctx.em as EntityManager;
  await em
    .getConnection()
    .execute('truncate table "custom_field_options", "custom_field_definitions" cascade');
  ctx.log.info('custom_fields: removed all custom-field definitions on hard uninstall');
};
