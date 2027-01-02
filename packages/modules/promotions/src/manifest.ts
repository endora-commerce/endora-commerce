import {
  defineModuleManifest,
  PROMOTION_HOOKABLE_ACTIONS,
  toHookableActionDeclaration,
} from '@endora-commerce/contracts';

/**
 * Promotions module — rules engine (feature 045).
 *
 * Owns promotion definitions, the typed rule builder, the pluggable action
 * catalogue, coupons + generator, usage limits, and usage statistics.
 */
export const PROMOTION_PERMISSIONS = {
  READ: 'promotions:read',
  WRITE: 'promotions:write',
  DELETE: 'promotions:delete',
} as const;

export const manifest = defineModuleManifest({
  id: 'promotions',
  name: 'Promotions',
  description: 'Promotion rules engine: rule builder, actions, coupons, limits, statistics.',
  version: '1.0.0',
  // `carts` is deliberately NOT declared, despite the rule builder reading it
  // at runtime: carts applies promotions through
  // PromotionService.applyToCart(CartSnapshot) — a value object — so that edge
  // runs the other way.
  //
  // `orders` used to sit beside it under the same sentence, and D-94.1 moves
  // it: `promotion_usages_order_fk` (`promotion_usages.order_id` ->
  // `orders.id`, `on delete restrict`) is a cross-module foreign key, and
  // AGENTS.md § Migrations item 4 says such an edge is declared here or the
  // build fails — an `acknowledgedDependencies` entry does not satisfy it. The
  // edge is mutual: `placeOrder` calls `finalizeUsage(tx, …)` on this module's
  // finalizer and this module writes a redemption row against the order. The
  // cycle that closes (`promotions -> orders -> carts -> promotions`) is
  // broken on the other side — `orders` **and** `carts` re-express
  // `promotionService` as an acknowledged edge, which drops the install
  // ordering the constraint says is backwards and keeps the bind (D-94.3).
  //
  // The remaining former declarations (organizations, price_lists,
  // payment_methods, delivery_methods, dictionaries) are rule *dimensions* the
  // builder offers, not install-time necessities: a promotion module with no
  // price lists installed simply offers fewer conditions. `dependencies` means
  // "cannot exist without" — specs/065-manifest-aware-migrations/research.md §R9.
  // `auth` owns `requireAdmin`; `dictionaries` owns the language-scope
  // validator; `organizations` owns the status gate that keeps a suspended
  // organization from collecting org-targeted discounts. Feature 072 made all
  // three container resolutions rather than optional arguments.
  // `currencies` owns `currencyReferenceRegistry`, the registry this module
  // contributes its "who still prices in this currency" descriptor to (feature
  // 077, D-87). `currencies` used to ask the question itself, with a
  // `count(*) from "promotions"` naming this module's table — an edge that
  // existed nowhere an operator, the lifecycle or the migration order could see.
  dependencies: [
    'catalog',
    'sales_channels',
    'auth',
    'currencies',
    'dictionaries',
    'orders',
    'organizations',
    // Issue #3990 — `settingsReadPort`, for the time zone promotion dates are written in.
    'settings',
  ],
  // Issue #3112 — two of the Rule Builder's pickers. `customer_accounts`, the owner of the customer
  // groups the third one lists, is reached through `orders`.
  nonBindingDependencies: [
    {
      moduleId: 'payment_methods',
      name: 'paymentMethodReadPort',
      kind: 'degrades-without',
      whenAbsent: 'The Rule Builder offers no payment method to choose from.',
      reason:
        'The payment method picker lists the owner’s active methods. Not `dependencies`: promotions work without ' +
        'payment methods, and the edge would make their activation control unusable. Every read asks ' +
        '`effectiveState.isPresent` in front of the port and answers an empty picker without it.',
    },
    {
      moduleId: 'delivery_methods',
      name: 'deliveryMethodReadPort',
      kind: 'degrades-without',
      whenAbsent: 'The Rule Builder offers no delivery method to choose from.',
      reason:
        'The delivery method picker lists the owner’s active methods. Not `dependencies`: promotions work without ' +
        'delivery methods, and the edge would make their activation control unusable. Every read asks ' +
        '`effectiveState.isPresent` in front of the port and answers an empty picker without it.',
    },
  ],
  settings: {
    moduleCode: 'promotions',
    groups: [{ code: 'promotions', name: 'Promotions' }],
    settings: [
      {
        // Feature 073 — the operator's activation control. Platform-wide.
        code: 'promotions.enabled',
        name: 'Promotions enabled',
        description:
          'Switches promotions, coupons and the Rule Builder on or off, including the discounts they apply at checkout. Nothing is dropped: promotions, their rules and their usage history stay in the database and apply again exactly as configured when you switch it back on.',
        groupCode: 'promotions',
        valueType: 'boolean',
        defaultValue: true,
      },
    ],
  },
  /**
   * `PROMOTION_INVALID` — D-129's remaining sweep, MR 4
   * (`specs/090-module-owned-error-codes/d129-sweep.md` §5.2, Appendix A;
   * D-186 in `specs/080-f4-real-scope/rulings.md`). The first error code this
   * module declares.
   *
   * It was `_i18n`'s until now, not because anybody judged it the platform's
   * but because the deleted prefix chain had no rule for it and its last line
   * was `return 'core'`. **D-121 T1 puts it here**: the noun is a promotion,
   * which is this module's own entity, its rules and its Rule Builder.
   *
   * **Nothing in the tree raises it** (class D), and the one place it is named
   * outside a declaration says so: `carts`' manifest records it as a code a
   * reader will look for there and not find, because it "reads like the coupon
   * path" and falls through the chain. `carts` raises `CART_COUPON_REJECTED`
   * with a `details.code` drawn from `couponDropReasonSchema` for every coupon
   * refusal it makes, so the cart path is answered and this code is not a gap
   * in it — it is a member of `ERROR_CODES` no rule has ever produced.
   *
   * **It therefore arrives without a sentence, deliberately.** It carried a
   * placeholder in `_i18n`'s bundle, the code rewritten twice —
   * `"Promotion Invalid."` and `"Błąd: promotion invalid."` — which D-186 §2
   * deletes rather than moves: in this module's own bundle it would read as this
   * module's answer and every instrument would count the code as translated for
   * good. `d129-sweep.md` §5.4 keeps writing real prose available and calls it
   * the better outcome, and it is available whenever a raise site says what the
   * refusal means. There is none, so a sentence could only be invented from the
   * code's own name — the placeholder again in longer words, rendered for
   * nobody. It is a `check-error-translations.ts` `UNTRANSLATED_ERROR_CODES`
   * entry under `promotions` instead, where the debt is findable and attached
   * to whoever gives the code a raise site.
   *
   * No `tokens`, for the same reason and from the same direction: there is no
   * raise site to put a `details.code` on the wire.
   */
  errorCodes: [
    { code: 'PROMOTION_INVALID' },
    // Issue #628 (#86) — refusals that were `VALIDATION_FAILED` with a machine
    // token glued to an English message. The usage limit is a buyer's: with a
    // coupon applied, the token `with_coupon` picks the sentence naming it.
    { code: 'PROMOTION_USAGE_LIMIT_REACHED', tokens: ['with_coupon'] },
    // Issue #4014 — creating with a taken code used to edit the promotion that has it.
    { code: 'PROMOTION_CODE_TAKEN' },
    { code: 'PROMOTION_COUPON_CODE_TAKEN' },
    { code: 'PROMOTION_COUPON_SPACE_EXHAUSTED' },
    { code: 'PROMOTION_RULE_NAME_TAKEN' },
    { code: 'PROMOTION_RULE_IN_USE' },
    { code: 'PROMOTION_ATTRIBUTE_NOT_ELIGIBLE' },
    // Issue #3808 — every raise carries the `RuleValueProblemCode` as its token.
    { code: 'PROMOTION_RULE_VALUES_INVALID', tokens: ['too_many_values', 'two_values_needed', 'not_a_number'] },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  permissions: [
    { code: PROMOTION_PERMISSIONS.READ, label: 'View promotions' },
    {
      code: PROMOTION_PERMISSIONS.WRITE,
      label: 'Create + edit promotions and rules',
      // Advisory (D-175): an action for one product chooses it with the shared product picker.
      requires: ['catalog:read'],
    },
    { code: PROMOTION_PERMISSIONS.DELETE, label: 'Delete promotions and rules' },
  ],
  actions: [
    {
      id: 'open-promotions',
      labelKey: 'actions.openPromotions.label',
      descriptionKey: 'actions.openPromotions.description',
      icon: 'Tag',
      targetRoute: '/promotions',
      requiredPermission: PROMOTION_PERMISSIONS.READ,
      keywords: ['promotion', 'promotions', 'discount', 'coupon', 'marketing'],
      weight: 250,
    },
    {
      id: 'new-promotion',
      labelKey: 'actions.newPromotion.label',
      descriptionKey: 'actions.newPromotion.description',
      icon: 'Plus',
      targetRoute: '/promotions/new',
      requiredPermission: PROMOTION_PERMISSIONS.WRITE,
      keywords: ['promotion', 'new', 'create', 'discount', 'coupon'],
      weight: 251,
    },
    // Issue #516 (Principle XVI): the named-rule library is a sidebar screen
    // of its own, on the read code like the promotion list.
    {
      id: 'open-promotion-rules',
      labelKey: 'actions.openPromotionRules.label',
      descriptionKey: 'actions.openPromotionRules.description',
      icon: 'PercentDiamond',
      targetRoute: '/promotion-rules',
      requiredPermission: PROMOTION_PERMISSIONS.READ,
      keywords: ['promotion', 'rules', 'rule', 'conditions'],
      keywordsKey: 'actions.openPromotionRules.keywords',
      weight: 252,
    },
  ],
  activation: { settingCode: 'promotions.enabled', default: true },
  /**
   * The promotion and coupon writes an instance may take part in through a
   * command hook (issues #1844 and #1886, on `specs/176-command-hooks-outbox/`): the
   * operator's create, edit and removal of a promotion — the edit is also how
   * one is switched on and off — the two coupon creates, single and batch, and
   * the bulk coupon (de)activation. The
   * refs are published in `@endora-commerce/contracts`, so this list and every
   * hook author name one constant, and each Command's tests hold it to its ref
   * with `expectHookableCommand`.
   *
   * None of them is reversible. Not declared: the named-rule writes, which are
   * Commands since issue #2474 but take no hook, and a coupon's redemption, which
   * `orders`' placement records on its own transaction rather than through a
   * Command of this module.
   */
  hookableActions: [
    PROMOTION_HOOKABLE_ACTIONS.create,
    PROMOTION_HOOKABLE_ACTIONS.update,
    PROMOTION_HOOKABLE_ACTIONS.createCoupon,
    PROMOTION_HOOKABLE_ACTIONS.generateCouponBatch,
    PROMOTION_HOOKABLE_ACTIONS.delete,
    PROMOTION_HOOKABLE_ACTIONS.setCouponsActive,
  ].map(toHookableActionDeclaration),
  /**
   * `specs/192-organization-merge/` T049 — an Organization merge re-points the
   * loser's Organization-specific promotions and its usages, and adds its
   * per-Organization usage counters (`scope_key` = `<promotionId>:<organizationId>`)
   * to the survivor's, so a limit cannot be reset by merging
   * (`contracts/participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'promotions',
        // FR-047: a reference is also set in SQL, each site asking the freeze first.
        freeze: 'guarded',
        phase: 'records',
        references: [
          { entity: 'Promotion', property: 'organizationId', disposition: 're_point' },
          { entity: 'PromotionUsage', property: 'organizationId', disposition: 're_point' },
          {
            entity: 'PromotionUsageCounter',
            property: 'scopeKey',
            polymorphic: { discriminator: 'scopeType', value: 'organization' },
            disposition: 'sum',
          },
        ],
      },
    ],
  },
});
