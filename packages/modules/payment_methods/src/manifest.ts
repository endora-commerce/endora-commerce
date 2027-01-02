import { defineModuleManifest, type ModuleDemoManifest } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The demo data this module owns (feature 113, T220 — contract §1.3).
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
 */
const demo: ModuleDemoManifest<ModuleContext> = {
  summary: 'A bank transfer and a credit-limit method, so the demo shop can be paid for.',
  seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
  reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
};

/**
 * Payment Methods module — manifest backfill (Module Lifecycle, feature 018).
 *
 * Predates the lifecycle system; this manifest is the static record
 * required so the module participates in the registry. No install /
 * uninstall hook today — the module's schema is owned by earlier
 * platform-wide migrations.
 */
export const manifest = defineModuleManifest({
  id: 'payment_methods',
  name: 'Payment methods',
  description:
    'Payment method definitions and per-channel availability.',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port the admin routes are gated by; the
  // edge became real with the conversion (feature 072, T097).
  // `organizations` since feature 072 (T138): the public method list is
  // filtered by the caller's per-Organization allow-list, which this module
  // reads through `organizationRestrictionPort`. The edge existed before as a
  // root-supplied closure and was therefore invisible to the manifest.
  dependencies: ['auth', 'organizations', 'currencies'],
  /**
   * D-44 — a real port edge deliberately kept out of `dependencies`, because
   * the owner disappearing is a state this module handles.
   */
  nonBindingDependencies: [
    {
      moduleId: 'related_payers',
      name: 'relatedPayerPolicyPort',
      kind: 'refuses-without',
      whenAbsent:
        'the storefront cannot list the payment methods of a related payer; every other listing is unaffected',
      reason:
        '`specs/182-related-payers/` (FR-066) — `GET /api/v1/payment-methods?payerOrganizationId=` ' +
        'lists the payer`s allowed methods after the policy port vouched for the payer. A ' +
        '`lazyPort` forward with no fallback, reached only when the query names a payer. Not ' +
        '`dependencies`: `related_payers` ships off, and binding on it would make its activation ' +
        'control a dead switch.',
    },
    {
      moduleId: 'orders',
      name: 'orderReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the order statuses of a payment method are not listed and cannot be changed; a method is saved with the statuses it has',
      reason:
        'Issue #3976 — the order statuses a method may name are the shop`s own, read through ' +
        '`listStatusDefinitions` for the status pickers and for the check on save. `backend.ts` asks ' +
        '`effectiveState.isPresent("orders")` per call and the routes answer `503 ORDER_STATUSES_UNAVAILABLE` ' +
        'for the list and for a save that changes a status. Not `dependencies`: configuring a payment method ' +
        'needs no order, and `orders` is non-deactivatable, so the absent state is a composition that never ' +
        'installed it.',
    },
    {
      moduleId: 'orders',
      name: 'orderStatusReferenceRegistry',
      kind: 'contributes-to',
      reason:
        'Issue #3976 — a push, from this module’s contribution-only boot hook, of the source that ' +
        'answers which payment methods move orders to a status, so `orders` refuses to delete one a method ' +
        'names (`409 ORDER_STATUS_IN_USE`). Nothing is read back: the registry asks only sources whose ' +
        'module is effectively present. Not `dependencies`: configuring a payment method needs no order, ' +
        'and `orders` is non-deactivatable.',
    },
    {
      moduleId: 'payments',
      name: 'paymentReadPort',
      kind: 'degrades-without',
      whenAbsent: 'a payment method cannot be deleted, only set inactive',
      reason:
        'The delete-guard (feature 034, FR-003) asks how many payment attempts still point at ' +
        'the method an operator is deleting. Until feature 075 it asked in raw SQL against ' +
        '`payments`\' own table, which named no import specifier and so crossed the boundary ' +
        'invisibly (D-87). `degrades-without` rather than `dependencies`: `payments` declares ' +
        'this module, so declaring it back would close a cycle, and acknowledging the edge ' +
        'would keep the bind and make `payments.enabled` unusable in every shop that takes ' +
        'money. `backend.ts` asks `effectiveState.isPresent` before resolving the port, and ' +
        'the Command refuses the delete with a 409 naming the reason rather than deleting a ' +
        'method whose references nobody could count.',
    },
  ],
  /**
   * The module's own authority (2026-08-28).
   *
   * All six admin routes used to enforce `catalog:read` / `catalog:write`, so
   * whoever could edit a product could read the payment-method configuration
   * and rewrite it — which methods a checkout offers, their surcharge, and
   * which order status each payment outcome moves an order to. Both codes were
   * real, declared and enforced, so the permission inventory's two directions
   * were clean over the site and `check:action-route-permissions` found the
   * palette action in perfect agreement with its target: they both said
   * `catalog:read`.
   *
   * A pair and no third code, spelled `<module id>:<read|write>` like the five
   * gateway modules, `returns` and `invoices`. A prefix that is not its owner's
   * id is the mistake `PERMISSION_CATALOGUE` comments on twice
   * (`integrations:manage`, `audit_log:read`), both frozen because they are
   * persisted in role rows; getting it right on a code that does not exist yet
   * is free. The codes stay here rather than in `PERMISSION_CATALOGUE`, which
   * is for codes spanning modules — this module owns these outright.
   *
   * No data migration: see
   * `test/contract/payment_methods/permission-authority.test.ts`.
   */
  permissions: [
    { code: 'payment_methods:read', label: 'View payment methods' },
    { code: 'payment_methods:write', label: 'Configure payment methods' },
  ],
  settings: {
    moduleCode: 'payment_methods',
    groups: [{ code: 'payment_methods', name: 'Payment methods' }],
    settings: [
      {
        // Feature 073 — the operator's activation control. Platform-wide.
        code: 'payment_methods.enabled',
        name: 'Payment methods enabled',
        // Same missing consequence as its delivery twin: with no method to
        // pick, order placement answers "Payment method is not active" and no
        // order can be completed at all. Switching this off is a different act
        // from switching `payments` off — that one withdraws the adapters the
        // methods are configured against — and both end the same way for a
        // buyer, so both descriptions have to say so.
        description:
          'Switches the payment-method catalog on or off: the admin screens that define methods and their per-channel availability, and the public list a checkout picks from. With no method to pick, checkout cannot be completed and the shop stops taking orders. Nothing is dropped — every method, its channel bindings, its per-organization allow-list and the payments already taken against it stay in the database, and the catalog returns exactly as configured when you switch it back on.',
        groupCode: 'payment_methods',
        valueType: 'boolean',
        defaultValue: true,
      },
    ],
  },
  // Feature 073, Amendment A1 (Constitution XVII) — deactivatable, because the
  // reason it used to give does not hold. "The platform cannot take an order"
  // rests on an edge that is not in the graph: `orders` declares `addresses`,
  // `api_keys`, `carts`, `credit_limits`, `organizations`, `promotions`,
  // `settings` and `transactional_emails`, and neither this module nor
  // `delivery_methods`. The dependents that do declare it — `payments`,
  // `quick_order`, and the four provider modules — fail closed when it is off,
  // which is the intended meaning of switching a payment catalog off.
  demo,
  activation: { settingCode: 'payment_methods.enabled', default: true },
  /**
   * Issue #635 (#86) — the two refusals of the FR-003 delete guard, which were
   * `409 VALIDATION_FAILED` with an English sentence the envelope never
   * replaces. Both are this module's: the noun is the payment method, and the
   * one raise site is `makeDeletePaymentMethodCommand`. No tokens: the guard
   * protects one write, so each code has one reason and a `details.code` would
   * add nothing.
   */
  // `ORDER_STATUSES_UNAVAILABLE` (issue #3976), raised here and by `delivery_methods`,
  // is declared by `_i18n`: either method module may be installed without the other.
  errorCodes: [{ code: 'PAYMENT_METHOD_IN_USE' }, { code: 'PAYMENT_METHOD_USAGE_UNKNOWN' }],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  // Feature 076 (D-83 item 8) — a standing Principle XVI gap, closed here
  // because this change is what starts sending operators to `/payment-methods`
  // from four gateway screens. The module owned a real admin route and declared
  // no palette action at all.
  //
  // `targetRoute` is the landing route **plain**: the action route regex rejects
  // a query string, so the gateway screens' `?highlight=<code>` deep link is an
  // in-page anchor rather than a second action. `payment_methods:read` is what
  // gates `GET /api/v1/admin/payment-methods`, so the palette never advertises
  // a 403.
  actions: [
    {
      id: 'open-payment-methods',
      labelKey: 'actions.openPaymentMethods.label',
      descriptionKey: 'actions.openPaymentMethods.description',
      icon: 'CreditCard',
      targetRoute: '/payment-methods',
      requiredPermission: 'payment_methods:read',
      keywords: ['payment', 'method', 'availability', 'checkout'],
      keywordsKey: 'actions.openPaymentMethods.keywords',
      weight: 150,
    },
  ],
});
