import {
  defineModuleManifest,
  defineModuleSettingsManifest,
  type ModuleCliCommand,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * Carts module — feature 027 consolidation pass.
 *
 * Settings (`carts.abandonment.*`) declared here are seeded by the module-
 * lifecycle ManifestReconciler on backend boot. No raw INSERT in the
 * migration; the reconciler is the single seed path (matches the
 * `inventory.*` and `organizations.*` patterns).
 */

export const CARTS_SETTING_CODES = {
  ABANDONMENT_INACTIVITY_MINUTES: 'carts.abandonment.inactivity_minutes',
  ABANDONMENT_NOTIFICATION_RECIPIENT: 'carts.abandonment.notification_recipient',
} as const;

/**
 * The manifest defaults, exported so a read that has to degrade degrades to
 * *this* binding rather than to a literal invented at the call site (feature
 * 072, D-43).
 *
 * The two used to diverge: the manifest said 10080 while both readers' `catch`
 * answered `0`, and `CartAbandonmentWorker` treats `<= 0` as "sweep nothing".
 * The divergence did not merely lose the configured value — it inverted the
 * feature, and it would still have been off after the channel was fixed. A
 * compiled-in fallback is a second source of truth consulted only when the
 * first is unreachable, i.e. exactly when nobody is watching.
 */
export const DEFAULT_ABANDONMENT_INACTIVITY_MINUTES = 10080;
export const DEFAULT_ABANDONMENT_NOTIFICATION_RECIPIENT = '';

const settings = defineModuleSettingsManifest({
  moduleCode: 'carts',
  groups: [{ code: 'carts', name: 'Carts' }],
  settings: [
    {
      code: CARTS_SETTING_CODES.ABANDONMENT_INACTIVITY_MINUTES,
      name: 'Cart abandonment threshold (minutes)',
      description:
        'Minutes of inactivity before an Active cart is considered Abandoned. Default 10080 (7 days).',
      groupCode: 'carts',
      valueType: 'number',
      defaultValue: DEFAULT_ABANDONMENT_INACTIVITY_MINUTES,
    },
    {
      code: CARTS_SETTING_CODES.ABANDONMENT_NOTIFICATION_RECIPIENT,
      name: 'Abandonment notification recipient',
      description:
        'Single e-mail address that receives an abandonment notification on every Active → Abandoned transition. Empty = no notification.',
      groupCode: 'carts',
      valueType: 'string',
      defaultValue: DEFAULT_ABANDONMENT_NOTIFICATION_RECIPIENT,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'carts',
  name: 'Carts',
  description: 'Shopping cart aggregation, pricing, lifecycle, and approval gate.',
  version: '2.0.0',
  // Feature 075, Phase C adds `catalog`. Six files read the `Product`,
  // `ProductPackagingUnit` and `ProductLink` entities directly — the cart line,
  // the cart serializer, the admin detail, the up-sell strip, the pricing
  // recompute and the quote-to-cart conversion — so an operator who switched
  // `catalog` off still had carts naming, pricing and accepting products the
  // platform had stopped serving, out of tables deactivation leaves in place.
  // Binding rather than non-binding: a basket that cannot resolve what is in it
  // must refuse, not quote a figure it cannot justify (issue #124's rule, which
  // `price_lists` already stands on here).
  //
  // D-94.1 adds `orders`, for the foreign key `carts_completed_order_fk`
  // (`carts.completed_order_id` -> `orders.id`, `on delete set null`) — the
  // pointer this table has always had for its *other* terminal transition
  // (`carts_converted_to_qr_fk`) and never for this one. AGENTS.md
  // § Migrations item 4: a cross-module foreign key is declared here or the
  // build fails.
  //
  // D-94.3 moves `promotions` out, to `acknowledgedDependencies` below. The
  // edge is unchanged and still binds — what is withdrawn is the install
  // ordering, which `promotion_usages_order_fk` now says runs the other way:
  // `promotions` declares `orders`, `orders` is declared here, so keeping
  // `promotions` in `dependencies` would close `carts -> promotions -> orders
  // -> carts`.
  dependencies: [
    'catalog',
    'customer_accounts',
    'orders',
    'organizations',
    'price_lists',
    'quote_requests',
    'sales_channels',
    'settings',
    // Issue #436 — the cart read answers its VAT per rate from the rates
    // placement resolves, through `taxService`. `taxes` is `nonDeactivatable`
    // and depends on neither this module nor anything that reaches it, so the
    // edge closes no cycle.
    'taxes',
    // Issue #651 — `transactional_emails` owns the sender the three
    // cart-approval e-mails go out through and `emailDefaultsPort`, the registry
    // their default subject and body are pushed into. It is `nonDeactivatable`
    // and does not reach back to this module, so the edge closes no cycle and
    // makes no activation control a dead switch (the `quote_requests`
    // precedent). The operator's "off" for one of these e-mails is the
    // per-e-mail switch, which refuses the send and leaves the approval alone.
    'transactional_emails',
  ],
  // Feature 073, Amendment A1 — a real port edge whose `dependencies` entry
  // would close a cycle. Read by the flip-time refusals and by
  // `check-port-dependencies`; read by neither the install order nor the
  // migration order.
  acknowledgedDependencies: [
    {
      moduleId: 'promotions',
      port: 'promotionService',
      reason:
        'The basket prices through `PromotionApplyPort.applyToCart`, which is a real bind: a ' +
        'cart that cannot resolve its discount must not quote a figure it cannot justify. ' +
        'The edge cannot go in `dependencies` since D-94.1, because ' +
        '`promotion_usages_order_fk` obliges `promotions` to declare `orders`, this module ' +
        'declares `orders` for `carts_completed_order_fk`, and the three together close ' +
        '`carts -> promotions -> orders -> carts`. Acknowledging it withdraws the install ' +
        'ordering the constraint says is backwards and withdraws nothing else — `promotions` ' +
        'stays exactly as (un)deactivatable under this module as it was.',
    },
    {
      moduleId: 'promotions',
      port: 'promotionCodePort',
      reason:
        'The coupon a buyer typed, resolved through the three-step lookup `promotions` owns — ' +
        'the legacy inline code, then the coupon table, then the promotion behind it, each ' +
        'filtered on `isActive`. It shares the cycle of `promotionService` above and is ' +
        'acknowledged for the same reason and with the same effect: the bind is kept, the ' +
        'ordering claim the foreign key contradicts is dropped.',
    },
  ],
  nonBindingDependencies: [
    {
      moduleId: 'inventory',
      name: 'inventoryOrderabilityPort',
      kind: 'degrades-without',
      whenAbsent: 'no basket line is reported as sold out, and orders are placed without a stock check',
      reason:
        'The basket says before the order is placed which lines would be refused for their stock. ' +
        '`cart-line-stock.ts` asks `effectiveState.isPresent` before the port. Not `dependencies`: ' +
        '`inventory` declares `orders`, which declares this module, so the edge would close a cycle.',
    },
    {
      moduleId: 'related_payers',
      name: 'relatedPayerPolicyPort',
      kind: 'degrades-without',
      whenAbsent:
        'no payer can be chosen on the cart, and a cart bought for a payer returns to the buyer\'s own prices on its next read',
      reason:
        '`specs/182-related-payers/` FR-110 — *Buying for* asks the policy before it records a payer and on ' +
        'every read of a payer\'s-terms cart. The routes and the pricing-subject resolver ask ' +
        '`effectiveState.isPresent` before resolving the port; absent, `PUT /api/v1/cart/buying-for` naming ' +
        'a payer answers 404 and the cart read resets the context with `capability_unavailable` (FR-116).',
    },
  ],
  /**
   * The first three error codes this module owns — feature 090 Phase 3
   * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md`
   * §1.1). This is where each sentence is looked up from: `errors.<CODE>` in this
   * module's own `i18n/{en,pl}.json`, which already holds all three in both
   * languages.
   *
   * The list is answer-preserving, not a judgement (§6.2 and §6.5): it is exactly
   * what the prefix chain in `@endora-commerce/mod-i18n` routes here today,
   * copied from the frozen capture at
   * `backend/test/fixtures/error-code-routing/chain-answers.ts` rather than
   * re-derived. Re-routing a code to a better owner is
   * `specs/082-error-code-ownership/rulings.md` §9's remaining work and is
   * deliberately not done here.
   *
   * **Two codes a reader will look for here and not find.** `MIN_NOT_MET` reads
   * like a cart minimum and is `catalog`'s: it is one of three outcomes of bundle
   * option validation (`bundle.service.ts`), and the chain routes it there.
   * `PROMOTION_INVALID` reads like the coupon path below it and falls through the
   * chain to the platform block; nothing in the tree raises it at all.
   *
   * **The tokens are the enum, not the bundle.** `CART_COUPON_REJECTED` is the
   * one code in this module that carries refusal discriminators
   * (`specs/082-error-code-ownership/contracts/error-code-ownership.md` §1.4):
   * `routes.ts` puts `result.reason` in `details.code`, which the envelope reads
   * as the tail of `errors.CART_COUPON_REJECTED.<token>`. That value's type is
   * `CouponApplyDropped.reason` = `CouponDropReason` = `couponDropReasonSchema` in
   * `packages/contracts/src/carts.ts`, and the members below are that
   * enum's, in its order. The bundle happens to hold a sentence for each of
   * them today, so reading the bundle instead would give the same answer — but
   * only by coincidence: the bundle is a lower bound, and a reason added to the
   * enum before its sentence is written would be missing from it. The enum is the
   * authority because it is what the raise site can actually produce.
   */
  errorCodes: [
    {
      code: 'CART_COUPON_REJECTED',
      tokens: [
        'invalid_code',
        'expired',
        'below_min_spend',
        'wrong_channel',
        'wrong_customer_group',
        'wrong_organization',
        'coupon_format_invalid',
        'usage_limit_reached',
      ],
    },
    { code: 'CART_EMPTY' },
    { code: 'CART_LINE_CAP_EXCEEDED' },
    // Issue #86 — the two refusals `CartService.addItem` raised as
    // `VALIDATION_FAILED`, a code whose message the envelope never replaces.
    { code: 'CART_PRODUCT_QUOTE_ONLY' },
    { code: 'CART_PRODUCT_COMPOSITE' },
    { code: 'CART_QUANTITY_INVALID' },
    // A cart line is ordered at its stored price, so a line with no price to
    // store is refused rather than stored at zero.
    { code: 'CART_PRODUCT_UNPRICED' },
    // Raised by `orders` at placement, like `CART_EMPTY`: the noun is the cart
    // line's price, and the domain noun decides the owner, never the thrower.
    { code: 'CART_PRICE_CHANGED' },
    // Issue #86 — the approval, admin-reject refusals `CartApprovalService` and
    // `CartAdminService` raised as `VALIDATION_FAILED` with a machine token.
    // The quote-conversion one (`quote_request_empty`) is `RFQ_EMPTY`,
    // `quote_requests`' code: the noun is the quote request.
    { code: 'CART_APPROVAL_NOT_REQUIRED' },
    { code: 'CART_APPROVAL_ALREADY_SUBMITTED' },
    // `specs/170-organization-roles/` (R-36) — `CART_APPROVAL_SELF_SUBMIT` left
    // with the rule it named: a buyer whose role lets them order without
    // approval is refused as `CART_APPROVAL_NOT_REQUIRED`. What replaced it is
    // the approver deciding on their own pending cart.
    { code: 'CART_APPROVAL_SELF_APPROVE' },
    { code: 'CART_APPROVAL_NOT_PENDING' },
    { code: 'CART_ALREADY_TERMINAL' },
  ],
  settings,
  // Feature 074 (Constitution XVII), test C2 — functional base. This reverses
  // the reading 073 took. The quote-only deployment that argued for a switch
  // here is real, but it does not want the *basket* gone: checkout, quick order
  // and the quote flow all assemble one, so switching this off removes the
  // structure every ordering path is built on rather than one path among
  // several. A deployment that quotes and never checks out simply does not use
  // checkout; `quote_requests` is where that choice belongs, and it stays
  // operator-controlled.
  //
  // `carts.enabled` goes with the control it backed: one of the nineteen that
  // never accepted a deactivation. The existing rows are removed by a core data
  // migration (feature 074, FR-010a).
  activation: {
    nonDeactivatable: true,
    reason:
      'The basket every ordering path assembles — checkout, quick order and the quote flow all ' +
      'go through it.',
  },
  // Feature 026 checklist — `routes.admin.ts` gates on both codes and this
  // manifest declared neither, so until T136 only a role holding `'*'` could
  // reach the admin cart screens. The permission-inventory scanner that should
  // have caught it read one call shape out of the several the tree writes; it
  // now reads every shape, blanks comments and regex literals, and reports an
  // argument it cannot resolve instead of dropping it.
  //
  // D-173 added a third, `customers:manage`, as a second owner of that code for
  // the operator's proxy of the per-Organization cart-approval policy.
  // `specs/170-organization-roles/` (OR-3) removed the policy and the proxy
  // with it, so the code is back to its one owner, `customers`.
  permissions: [
    { code: 'carts:read', label: 'View customer carts' },
    { code: 'carts:reject', label: 'Reject a cart pending organization approval' },
    {
      code: 'carts:approval_limit:write',
      label: "Set the amount up to which an organization's carts need no approval",
      requires: ['customers:read'],
    },
  ],
  /**
   * What a member's organization role may do with carts
   * (`specs/170-organization-roles/`, FR-021, FR-022, OR-3; research R-4, R-5).
   * The buyer vocabulary, never an operator code: these are granted by an
   * Organization's administrator on the storefront, not on `/admin-roles`.
   *
   * - `carts.create` gates every basket mutation and every builder of a basket
   *   (`routes.ts`), and the sign-in merge of a guest basket (PR-12). Reading
   *   the basket stays open (R-5); a guest is not judged (PR-4).
   * - `carts.approve` gates the Organization's carts — list, read, approve and
   *   reject (`routes.organization.ts`) — and names who is told a cart waits.
   * - `carts.order_without_approval` is the approval rule itself: a buyer
   *   whose role lacks it submits their basket for approval and cannot place it
   *   until approved (`services/cart-approval-policy.ts`). It replaced the
   *   per-Organization `requires_cart_approval` switch; migration M2 withholds
   *   it from the *Member* role of an Organization that had the switch on
   *   (FR-071), which is why it is a member default.
   */
  organizationPermissions: [
    {
      code: 'carts.create',
      label: 'Create and edit carts',
      description:
        'Add products to a cart, change quantities, apply coupons and build carts from quotes, lists and quick order.',
      memberDefault: true,
    },
    {
      code: 'carts.approve',
      label: "Approve and reject colleagues' carts",
      description: "See the organization's carts and approve or reject the ones sent for approval.",
      memberDefault: false,
    },
    {
      code: 'carts.order_without_approval',
      label: 'Place orders without approval',
      description: 'Order a cart directly, without sending it for approval first.',
      memberDefault: true,
    },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  // Issue #651 — the cart-approval e-mails, admin-editable on the templates
  // screen. Sent by `services/cart-approval-emails.ts` after each transition.
  transactionalEmails: [
    {
      code: 'cart_approval_requested',
      name: 'Cart sent for approval',
      group: 'carts',
      description:
        'Sent to each member of the Organization who approves carts when a member sends a cart for approval.',
      variables: [
        { key: 'buyer.name', label: 'Buyer name', sampleValue: 'Anna Kowalska' },
        { key: 'buyer.email', label: 'Buyer e-mail', sampleValue: 'anna.kowalska@example.com' },
        { key: 'organization.name', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'cart.id', label: 'Cart ID', sampleValue: '…' },
        { key: 'cart.url', label: 'Link to the cart in the store', sampleValue: 'https://shop.example.com/organization/carts/…' },
      ],
    },
    {
      code: 'cart_approved',
      name: 'Cart approved',
      group: 'carts',
      description: 'Sent to the buyer when a member of their Organization who approves carts approves their cart.',
      variables: [
        { key: 'approver.name', label: 'Approved by', sampleValue: 'Jan Nowak' },
        { key: 'buyer.name', label: 'Buyer name', sampleValue: 'Anna Kowalska' },
        { key: 'buyer.email', label: 'Buyer e-mail', sampleValue: 'anna.kowalska@example.com' },
        { key: 'organization.name', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'cart.id', label: 'Cart ID', sampleValue: '…' },
        { key: 'cart.url', label: 'Link to the cart in the store', sampleValue: 'https://shop.example.com/cart' },
      ],
    },
    {
      code: 'cart_rejected',
      name: 'Cart rejected',
      group: 'carts',
      description:
        'Sent to the buyer when a member of their Organization who approves carts rejects their cart, with the reason.',
      variables: [
        { key: 'rejector.name', label: 'Rejected by', sampleValue: 'Jan Nowak' },
        { key: 'reason', label: 'Rejection reason', sampleValue: 'Over the monthly budget' },
        { key: 'buyer.name', label: 'Buyer name', sampleValue: 'Anna Kowalska' },
        { key: 'buyer.email', label: 'Buyer e-mail', sampleValue: 'anna.kowalska@example.com' },
        { key: 'organization.name', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'cart.id', label: 'Cart ID', sampleValue: '…' },
        { key: 'cart.url', label: 'Link to the cart in the store', sampleValue: 'https://shop.example.com/cart' },
      ],
    },
  ],
  // Principle XVI (issue #510): the platform-wide cart list was reachable from
  // neither the sidebar nor the palette — only by typing its address. Gated on
  // `carts:read`, the code its route and `GET /api/v1/admin/carts` enforce.
  actions: [
    {
      id: 'open-carts',
      labelKey: 'actions.openCarts.label',
      descriptionKey: 'actions.openCarts.description',
      icon: 'ShoppingCart',
      targetRoute: '/carts',
      requiredPermission: 'carts:read',
      keywords: ['cart', 'carts', 'basket', 'abandoned'],
      keywordsKey: 'actions.openCarts.keywords',
      weight: 200,
    },
    // `specs/225-cart-approval-limit/` — set on an organization's Commerce tab, reached from the list.
    {
      id: 'set-cart-approval-limit',
      labelKey: 'actions.setApprovalLimit.label',
      descriptionKey: 'actions.setApprovalLimit.description',
      icon: 'ShieldCheck',
      targetRoute: '/organizations',
      requiredPermission: 'carts:approval_limit:write',
      entryApiRoute: '/api/v1/admin/organizations/:id/cart-approval-limit',
      keywords: ['cart', 'approval', 'limit', 'organization'],
      keywordsKey: 'actions.setApprovalLimit.keywords',
      weight: 210,
    },
  ],
  /**
   * `specs/192-organization-merge/` T043 — an Organization merge re-points the
   * loser's carts and every *Buying for* naming it to the survivor in the
   * `records` phase; a *Buying for* of the cart's own Organization is cleared,
   * and the carts are repriced on their next read
   * (`contracts/participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'carts',
        phase: 'records',
        // The first basket is opened in SQL, which asks the freeze itself (issue #3097).
        freeze: 'guarded',
        references: [
          { entity: 'Cart', property: 'organizationId', disposition: 're_point' },
          { entity: 'Cart', property: 'buyingForOrganizationId', disposition: 're_point' },
        ],
      },
      {
        // `specs/225-cart-approval-limit/` — the survivor's limit counts; without one it has none.
        host: 'organization',
        key: 'kept-on-loser',
        references: [{ entity: 'CartApprovalLimit', property: 'organizationId', disposition: 'survivor_wins' }],
      },
    ],
  },
});

/** Legacy export retained for backward compatibility. */
export const cartsManifest = settings;

/**
 * The operator command this module declares — feature 080, T042b / D-160.9.
 *
 * It was `scripts/abandonment-sweep.ts`, the tree's one call site of
 * `requireModuleEnabled` and the worked example D-157 was written around. The
 * host asks that question now, at the declaration seam, for every command; see
 * `cli/abandonment-sweep.ts` for what the move changed and what it did not.
 */
export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'abandonment-sweep',
    summary: 'Run one pass of the cart abandonment sweep against the live database.',
    run: async (context) =>
      (await import('./backend/cli/abandonment-sweep.js')).abandonmentSweep(context),
  },
];
