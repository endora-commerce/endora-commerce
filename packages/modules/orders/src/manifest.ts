import {
  defineModuleManifest,
  defineModuleSettingsManifest,
  ORDER_HOOKABLE_ACTIONS,
  toHookableActionDeclaration,
  type CustomFieldWriteDeclaration,
  type ModuleCliCommand,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * Orders module — manifest.
 *
 * Feature 036 adds the customer-facing business Order ID. Its optional
 * prefix/suffix are declared here as settings (`orders.business_id.*`) and
 * seeded by the module-lifecycle ManifestReconciler on boot — the same path
 * `carts.abandonment.*` uses. They are Sales-Channel-scopable through the
 * standard settings scoping; defaults are empty (bare numeric ID).
 */

export const ORDERS_SETTING_CODES = {
  BUSINESS_ID_PREFIX: 'orders.business_id.prefix',
  BUSINESS_ID_SUFFIX: 'orders.business_id.suffix',
  /** Feature 038 — minimum order value to pass Checkout / admin create (0 = no minimum). */
  MIN_ORDER_VALUE: 'orders.min_order_value',
  /** Feature 038 — whether reordering a past order is allowed. */
  REORDER_ENABLED: 'orders.reorder_enabled',
  /** Feature 038 — extra emails CC'd on every order confirmation in scope. */
  CONFIRMATION_RECIPIENTS: 'orders.confirmation_recipients',
  /** Issue #3841 — the order status in which the goods have left the warehouse; `completed` always counts. */
  STOCK_SENT_STATUS: 'orders.stock.sent_status',
  /** Issue #3841 — whether a sent order's sold pieces are taken off the stock. */
  STOCK_CONSUME_ON_SENT: 'orders.stock.consume_on_sent',
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'orders',
  groups: [{ code: 'orders', name: 'Orders' }],
  settings: [
    {
      code: ORDERS_SETTING_CODES.BUSINESS_ID_PREFIX,
      name: 'Business Order ID prefix',
      description:
        'Text prepended to the generated business Order ID shown to the Customer (e.g. "ORD-"). Empty = no prefix.',
      groupCode: 'orders',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: ORDERS_SETTING_CODES.BUSINESS_ID_SUFFIX,
      name: 'Business Order ID suffix',
      description:
        'Text appended to the generated business Order ID shown to the Customer (e.g. "-2026"). Empty = no suffix.',
      groupCode: 'orders',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: ORDERS_SETTING_CODES.MIN_ORDER_VALUE,
      name: 'Minimum order value',
      description:
        'Minimum order total required to pass Checkout or to create an order. 0 = no minimum. Sales-channel value overrides the global value.',
      groupCode: 'orders',
      valueType: 'number',
      defaultValue: 0,
    },
    {
      code: ORDERS_SETTING_CODES.REORDER_ENABLED,
      name: 'Reordering enabled',
      description:
        'When enabled, a past order can be placed again (reorder). Sales-channel value overrides the global value.',
      groupCode: 'orders',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: ORDERS_SETTING_CODES.CONFIRMATION_RECIPIENTS,
      name: 'Order confirmation recipients',
      description:
        'Additional email addresses that receive a confirmation for every order placed in scope (global or per Sales Channel).',
      groupCode: 'orders',
      valueType: 'string_list',
      defaultValue: [],
    },
    // Issue #3841 — the sold pieces of an order leave the stock when the order is sent.
    // Platform-wide: whether goods left the warehouse is no channel's to decide.
    {
      code: ORDERS_SETTING_CODES.STOCK_SENT_STATUS,
      name: 'Order status in which the goods are sent',
      description:
        "Reaching this status takes an order's pieces off the stock. Completed always counts, also when this status is gone.",
      groupCode: 'orders',
      valueType: 'string',
      // Chosen from the configured statuses, as the review request's trigger is (issue #3133).
      referenceSource: 'orders.status',
      defaultValue: 'shipment_sent',
    },
    {
      code: ORDERS_SETTING_CODES.STOCK_CONSUME_ON_SENT,
      name: 'Take sent pieces off the stock',
      description:
        "A sent order's pieces leave on hand and reserved; a cancellation gives nothing back. No effect while Inventory is off.",
      groupCode: 'orders',
      valueType: 'boolean',
      defaultValue: true,
    },
  ],
});

/**
 * Feature 175 (`specs/175-buyer-input-custom-fields/` research R-11) — the
 * admin writes of this module's custom-field host, for
 * `check:custom-field-writes`: the order create, and the values patch (an order
 * has no general update). Read as a literal by the check: keep every entry a
 * literal object.
 */
export const customFieldWrites = [
  {
    entityType: 'order',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/orders',
    body: 'adminCreateOrderRequestSchema',
  },
  {
    entityType: 'order',
    kind: 'values',
    method: 'PATCH',
    path: '/api/v1/admin/orders/:id/custom-fields',
    body: 'customFieldValuesSchema',
  },
] satisfies CustomFieldWriteDeclaration[];

export const manifest = defineModuleManifest({
  id: 'orders',
  name: 'Orders',
  description: 'Order placement, lifecycle, and history.',
  version: '1.3.0',
  // Feature 072 (T141) — `addresses` and `credit_limits` were reached through
  // options a root passed down, so neither appeared here. Order placement
  // resolves a delivery address and reserves against the credit limit; both are
  // as real as the edges already listed.
  // Feature 075 — `assets_library`, `catalog` and `customer_accounts` join the
  // list because the route surface and the external intake read their rows
  // through published ports instead of their entity classes. All three are
  // non-deactivatable and none of them declares this module, so the edge binds
  // nothing an operator could otherwise have flipped and closes no cycle.
  // D-94.3 — three edges leave for `acknowledgedDependencies` and three
  // arrive, and the two halves are one change.
  //
  // `carts`, `credit_limits` and `promotions` leave because each of them now
  // declares **this** module, for the foreign key its own table carries
  // against `orders` (`carts_completed_order_fk`,
  // `credit_limit_reservations_order_fk`, `promotion_usages_order_fk`). The
  // port edges in the other direction are all real and all still bind; what
  // the constraints make false is the *install ordering* a `dependencies`
  // entry claims, and `acknowledgedDependencies` withdraws exactly that.
  //
  // D-179.1 corrects the sentence above: the port edges into `credit_limits`
  // and `promotions` are real, and they no longer bind. They fail closed and
  // say so in `nonBindingDependencies`, which is the third spelling !1023 added
  // for exactly the case the acknowledgement had no word for.
  //
  // `price_lists` and `taxes` arrive because this module resolves
  // `pricingService` and `taxService` and has never declared either: both were
  // satisfied through `carts`' transitive closure, which is legal and brittle
  // — `carts` dropping `price_lists` would have made two unrelated port edges
  // undeclared in a module nobody was editing. Neither declares `orders`, so
  // neither is mutual and neither needs acknowledging.
  //
  // `sales_channels` owns `salesChannelAttributionRegistry`, the registry this
  // module pushes its own "how many of my rows are attributed to this channel?"
  // counter into (feature 075, D-87). The registry is ungated and its owner is
  // non-deactivatable, so the declaration buys install and migration order
  // rather than a flip-time refusal.
  dependencies: [
    // `_i18n` owns `adminI18nService`, from which the in-code order
    // confirmation takes its sentences in the order's language (issue #95).
    // It declares `activation.nonDeactivatable`, so the edge costs no operator
    // an activation control.
    '_i18n',
    'addresses',
    // `specs/117-instance-bring-up/` Phase 6 — `ordersAdminScopeResolver` is
    // this module's own since FR-033, and it reads the acting admin's role
    // through `adminUserReadPort` and `adminRolePort` to decide whether the
    // orders list is scoped to a sales rep's organizations. The production root
    // asked the same question in `knex.raw` over both tables; a port needs the
    // edge and the SQL never declared one. Neither owner loses an activation
    // control by it — both declare `activation.nonDeactivatable`, so neither
    // has an absent state a `degrades-without` entry could describe.
    'admin_roles',
    'admin_users',
    'api_keys',
    'assets_library',
    'catalog',
    'customer_accounts',
    'organizations',
    'price_lists',
    'sales_channels',
    'settings',
    'taxes',
    'transactional_emails',
  ],
  /**
   * Feature 073, Amendment A1 — real port edges whose `dependencies` entry
   * would close a cycle `test/unit/db/module-graph.test.ts` fails on. Read by the
   * flip-time refusals and by `check-port-dependencies`; read by neither the
   * install order nor the migration order.
   *
   * Every pair below is mutual by construction, which is the standard the
   * check's own header sets: this module reads the neighbour during placement,
   * and the neighbour records a row against the order — `carts_completed_order_fk`
   * holds that row, so the ordering claim runs the other way and is withdrawn
   * here rather than left standing and false.
   *
   * The list was four owners until D-179.1. `credit_limits`, `promotions` and
   * `quote_requests` moved to `nonBindingDependencies` below: mutuality is why
   * none of them could be `dependencies`, but it is no argument for the *bind*,
   * and a bind from this module is one no operator can ever lift.
   */
  acknowledgedDependencies: [
    {
      moduleId: 'carts',
      port: 'cartWritePort',
      reason:
        'Placement reads the basket it is turning into an order and the reorder path replaces ' +
        'its lines, both through the port `carts` publishes. `carts_completed_order_fk` ' +
        '(`carts.completed_order_id` -> `orders.id`) obliges `carts` to declare this module, ' +
        'so a `dependencies` entry here would close `orders -> carts -> orders`. Both modules ' +
        'are non-deactivatable, so acknowledging withdraws the ordering claim and changes ' +
        'nothing an operator can reach.',
    },
    {
      moduleId: 'carts',
      port: 'cartPlacementApplyPort',
      reason:
        'The basket half of placement — the lines the order is built from, and the ' +
        'completion that empties the basket and stamps `completed_order_id` — both on the ' +
        'placement `EntityManager` (feature 080, T048; D-169). A second `carts` name rather ' +
        'than a widening of `cartWritePort`, because it runs in a different transaction: ' +
        'that port opens its own, and this one may not. `carts_completed_order_fk` obliges ' +
        '`carts` to declare this module, so a `dependencies` entry here would close ' +
        '`orders -> carts -> orders`; acknowledging withdraws that ordering claim and ' +
        'withdraws nothing else. The bind is kept and is real: a checkout that cannot see ' +
        'the basket has nothing to turn into an order, so with `carts` absent placement ' +
        'must refuse rather than place an empty one.',
    },
    {
      moduleId: 'carts',
      port: 'cartReadPort',
      reason:
        'The customer`s active basket, read **outside** any transaction, for the storefront ' +
        'total preview (feature 080, T048). A third `carts` name beside the two above ' +
        'because it runs in no transaction at all: handing a read an `EntityManager` would ' +
        're-open a write seam to serve it (D-169). Same cycle as the two above — ' +
        '`carts_completed_order_fk` obliges `carts` to declare this module — and the same ' +
        'bind: a preview that cannot read the basket must refuse rather than quote a total ' +
        'for lines it has not seen.',
    },
  ],
  // D-44 — real to the container, binding on no operator.
  //
  // D-179.1 moves four edges here from `acknowledgedDependencies`, over three
  // owners. Each was a fallback-less read of a gated port, which until !1023 had
  // only the two binding spellings — and a bind from this module is permanent,
  // because it declares itself non-deactivatable. `credit_limits.enabled`,
  // `promotions.enabled` and `quote_requests.enabled` were controls an operator
  // could flip with nothing happening. Nothing about the behaviour changes: the
  // gate refused before and refuses now, and what the entries add is the
  // sentence the operator's confirmation dialog renders.
  nonBindingDependencies: [
    {
      moduleId: 'related_payers',
      name: 'relatedPayerPolicyPort',
      kind: 'refuses-without',
      whenAbsent:
        'an order naming a related payer cannot be placed or previewed, and an order from a quote naming ' +
        'another payer than the buyer is stopped; every other order is unaffected',
      reason:
        '`specs/182-related-payers/` (research R-6) — placement and the total preview ask the ' +
        'policy port whether the named payer is usable, for its billing address and through it ' +
        'for the payer`s method allow-list and credit. A `lazyPort` forward on a `di.providePort` ' +
        'name with no fallback, reached only when a request names a payer. Not `dependencies`: ' +
        '`related_payers` ships off, and binding on it would make its activation control a dead ' +
        'switch in every shop that takes orders.',
    },
    {
      moduleId: 'credit_limits',
      name: 'creditLimitService',
      kind: 'refuses-without',
      whenAbsent:
        'no order can be placed against a credit limit; an order that drew one can still be ' +
        'cancelled or marked paid, and its reservation is released once the module is back on',
      reason:
        'Placement reserves against the organization`s limit inside its own transaction — a ' +
        '`lazyPort` forward with no fallback, which is the half that refuses and why the edge ' +
        'stays `refuses-without`. Cancellation and the change to paid release that ' +
        'reservation and no longer refuse (`specs/142-order-transition-atomicity/`, D4): the ' +
        'release is recorded in the transaction that writes the status, its handler asks ' +
        '`effectiveState.isPresent` before it touches the port, and with the owner absent it ' +
        'waits until a sweep runs it after the owner returns. D-179.3 still holds: only an ' +
        'order whose `paymentMethodSnapshot.kind` says it drew credit owes a release. ' +
        '`credit_limit_reservations_order_fk` obliges `credit_limits` to declare this module, ' +
        'so `dependencies` was never available.',
    },
    {
      moduleId: 'credit_limits',
      name: 'creditLimitReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the order repair command cannot see which orders still hold credit, and says so ' +
        'instead of listing them',
      reason:
        'The `transition-effects-repair` operator command asks which cancelled or paid ' +
        'orders still hold an active reservation before it proposes to release anything ' +
        '(`specs/142-order-transition-atomicity/`, D9) — this module may not read ' +
        '`credit_limit_reservations` itself. A read on a `di.providePort` name, behind ' +
        '`effectiveState.isPresent`: with the owner absent the command reports credit ' +
        'holdings as not examined and still repairs stock. `dependencies` was never ' +
        'available, for the reason given on `creditLimitService` above.',
    },
    {
      moduleId: 'credit_limits',
      name: 'creditAvailabilityReadPort',
      kind: 'refuses-without',
      whenAbsent:
        'no order can be placed against a credit limit; an order that drew one can still be ' +
        'cancelled or marked paid, and its reservation is released once the module is back on',
      reason:
        'Issue #3575 — an order with a total of 0 on the credit-limit method draws nothing, so ' +
        'placement asks this read whether the organization has a limit instead of reserving. A ' +
        '`lazyPort` forward with no fallback: with the owner off the placement is refused, as it ' +
        'is by `creditLimitService` above, whose sentence this repeats. `dependencies` was never ' +
        'available, for the reason given there.',
    },
    {
      moduleId: 'promotions',
      name: 'promotionService',
      kind: 'refuses-without',
      whenAbsent:
        'no order can be placed or previewed at all — the discount total is recomputed ' +
        'through the promotion engine on every checkout, not only on a discounted basket',
      reason:
        'The coupon discount is recomputed at placement through ' +
        '`PromotionApplyPort.applyToCart`, so the figure stamped on the order is the engine`s ' +
        'and not the basket`s copy of it. The call sits in the money math both `placeOrder` ' +
        'and `previewTotal` share and is made for every basket, so an absent owner refuses ' +
        'the whole placement and the whole preview — the sentence says so rather than naming ' +
        'coupons, which would understate it. A `lazyPort` forward on a `di.providePort` name ' +
        'with no fallback. `promotion_usages_order_fk` obliges `promotions` to declare this ' +
        'module, so `dependencies` was never available and the acknowledgement that stood ' +
        'here dropped the ordering claim while keeping the bind.',
    },
    {
      moduleId: 'promotions',
      name: 'promotionUsageFinalizer',
      kind: 'refuses-without',
      whenAbsent:
        'a basket carrying a discount cannot become an order — the redemption row is written ' +
        'inside the placement transaction, so the order rolls back with it',
      reason:
        'The redemption row itself, written on the placement `EntityManager` so a cap hit at ' +
        'the last moment rolls the order back with it — the write ' +
        '`promotion_usages_order_fk` holds. A separate name from `promotionService` because ' +
        'D-94.5 split the em-carrying half off the read half so its owner writes the ' +
        'interface, and it takes the same conversion for the same reason. Its refusal is ' +
        'unreachable while `promotionService` refuses first, and the sentence is written ' +
        'anyway: `deactivationConsequencesFor` keeps one row per dependent, so which of the ' +
        'two the operator reads is scan order, and an entry with no sentence classifies ' +
        'exactly as no entry at all.',
    },
    {
      moduleId: 'quote_requests',
      name: 'rfqService',
      kind: 'refuses-without',
      whenAbsent:
        'an order cannot be turned back into a quote — the reorder-as-quote action on the ' +
        'order screen refuses, and every other order surface keeps serving',
      reason:
        'An order placed from an accepted quote marks that quote converted, and the ' +
        'reorder-as-quote action builds a new request from the order`s lines. Both go through ' +
        '`RfqCustomerPort`, a `lazyPort` forward on a `di.providePort` name with no fallback, ' +
        'so an absent owner refuses that one action and leaves the rest of this module ' +
        'serving — which is what `refuses-without` says. It was acknowledged on the ground ' +
        'that the edge is mutual (`quote_requests.converted_order_id` mirrors ' +
        '`carts.completed_order_id`); the mutuality is still why it is not `dependencies`, ' +
        'and the bind is what D-179.1 gives up. `carts` holds its own constraint into that ' +
        'module`s table, and that bind is not this module`s to withdraw.',
    },
    {
      moduleId: 'quote_requests',
      name: 'quoteRequestReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'a basket still priced at a quote`s agreed prices is refused, since nothing can confirm ' +
        'the quote is still valid; any other basket is placed as before and names no quote',
      reason:
        'Placement copies the accepted quote a basket was seeded from onto the order ' +
        '(`orders.source_quote_request_id`) and reads that quote back first: the basket ' +
        'carries a claim `carts` does not judge, stamped only for a request of the order`s ' +
        'own Organization that is still approved and still has an agreed line on the basket ' +
        '(`specs/143-crm-sales-opportunities/`, FR-100 to FR-103). A read on a ' +
        '`di.providePort` name behind `effectiveState.isPresent`: with the owner absent ' +
        'nothing can vouch for the claim, so the order names no source. Issue #167: placement ' +
        're-checks every quote a line is priced at; absent, that fails closed (`410 ' +
        'QUOTE_VALIDITY_ENDED`, `unavailable`). Not `dependencies` (see `rfqService`).',
    },
    {
      moduleId: 'inventory',
      name: 'inventoryStockReadPort',
      kind: 'degrades-without',
      whenAbsent: 'orders are placed without reserving stock',
      reason:
        'The channel → warehouse binding placement allocates against, read through the port ' +
        'that module publishes. Until D-94.4 it was a knex join over two of `inventory`s ' +
        'tables, so `inventory` appeared nowhere in this manifest while every placement ' +
        'locked `stock_levels`, incremented `reserved` and inserted `stock_allocations` rows ' +
        '— a module writing its own tables with an operator having switched it off (issue ' +
        '#188). `degrades-without` rather than `dependencies`: ' +
        '`stock_allocations_order_item_fk` obliges `inventory` to declare this module, so ' +
        'the edge cannot be declared here; and an acknowledged edge would keep the bind and ' +
        'make `inventory.enabled` unusable, because this module is non-deactivatable. ' +
        '`order-service.ts` asks `effectiveState.isPresent` before the reservation block.',
    },
    {
      moduleId: 'inventory',
      name: 'inventoryFulfilmentPlanningPort',
      kind: 'degrades-without',
      whenAbsent: 'orders are placed without reserving stock',
      reason:
        'The warehouse-picking policy — the effective fulfilment strategy for a line and the ' +
        'allocation plan that follows from it. Both are pure over their arguments, and both ' +
        'were reached by importing `inventory/services/` files from inside the placement ' +
        'method body. They share the presence decision above because they share its cause: ' +
        'with the reservation block skipped there is no plan to compute.',
    },
    {
      moduleId: 'inventory',
      name: 'inventoryReservationApplyPort',
      kind: 'degrades-without',
      whenAbsent:
        'orders are placed without reserving stock, and a cancelled order keeps what it ' +
        'reserved until the module is switched back on, when it is released automatically',
      reason:
        'The reservation itself — the `FOR UPDATE` lock on `stock_levels`, the `reserved` ' +
        'increment, the `stock_allocations` rows and the release a cancellation performs — ' +
        'on the placement `EntityManager`, because `stock_allocations_order_item_fk` means an ' +
        'allocation row cannot exist before its order item does (feature 080, T048; D-169). ' +
        'It shares the presence question of the two entries above and their ground: ' +
        '`inventory` declares this module, so `dependencies` would close a cycle, and an ' +
        'acknowledged edge would make `inventory.enabled` unusable. The release a ' +
        'cancellation owes is recorded with the status and waits while this owner is absent ' +
        '(`specs/142-order-transition-atomicity/`): nothing of `inventory`s is written ' +
        'meanwhile, and the first sweep after it returns releases the allocations.',
    },
    {
      moduleId: 'payments',
      name: 'paymentPlacementApplyPort',
      kind: 'refuses-without',
      // Deliberately wider than the seam (D-179). That module contributes every
      // built-in payment adapter, so checkout empties long before placement
      // reaches this port. An operator reading a sentence about "the payment
      // row" would price the flip as a missing record rather than a closed shop,
      // and a consequence dialog that understates is the defect the ledger
      // exists to prevent.
      whenAbsent:
        'the shop takes no orders at all: no payment method is left to choose, and a ' +
        'placement reaching checkout anyway is refused rather than recorded unpaid',
      reason:
        'The payment row placement opens, on the placement `EntityManager` because ' +
        '`payments_order_fk` (`on delete restrict`) means it cannot exist before its order ' +
        'does (feature 080, T048; D-169). A `lazyPort` forward with no fallback and no ' +
        '`catch`: an order with no record of what is owed is not an order, so there is ' +
        'nothing to degrade to. `dependencies` was never available — `payments` declares ' +
        'this module for the constraint — and an acknowledged edge would keep the bind and ' +
        'make `payments.enabled` a dead switch, because this module is non-deactivatable. ' +
        'D-179 measured the refusal barely reachable: `assertPaymentMethodUsable` refuses a ' +
        'method whose adapter has an absent owner first, and the path it tolerates — an ' +
        'adapter nobody registered — wrote a row into that off module`s table (issue #188).',
    },
    {
      moduleId: 'admin_search',
      name: 'adminSearchProviderRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the Order provider for the ' +
        'admin global search, built over its own order list service. Nothing is read back: the ' +
        'registry enumerates only providers whose module is effectively present, so an absent ' +
        'contributor costs the host nothing and an absent host holds a table nobody walks. Not ' +
        '`dependencies`: this module is non-deactivatable, so that would make ' +
        '`admin_search.enabled` a dead switch.',
    },
    {
      moduleId: 'prompt_actions',
      name: 'promptActionToolRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s boot hook, of the order resolver and the status-change ' +
        'mutations built over its own transition service. Nothing is read back: the ' +
        'registry is a plain registration that drops every tool whose owner is not ' +
        'effectively present, so an absent contributor costs the host nothing and an ' +
        'absent host holds a table nobody walks. Declaring the edge would make an optional ' +
        'assistant undeactivatable for as long as the platform takes orders.',
    },
    {
      moduleId: 'payment_methods',
      name: 'paymentAdapterRegistry',
      kind: 'degrades-without',
      whenAbsent: 'checkout offers no payment method to choose from',
      reason:
        'Placement dispatches through the adapter table `payment_methods` owns, and the ' +
        'catalogue a buyer picks from is served by that module’s own routes — so switching it ' +
        'off closes the choice at its own seam and leaves order taking, order history and ' +
        'every admin order screen serving. Declaring it in `dependencies` would instead make ' +
        '`payment_methods.enabled` a control no operator could ever use, which is the ' +
        'authority ruling 2 of feature 074 withholds from a dependent.',
    },
    {
      moduleId: 'payment_methods',
      name: 'paymentOrderStatusRegistry',
      kind: 'degrades-without',
      whenAbsent: 'checkout offers no payment method to choose from',
      reason:
        'The `statusOn*` references the same module registers beside its adapter table, read ' +
        'for the status an order moves to when a payment settles. It shares the sentence ' +
        'above because it shares the cause: with no method to choose there is no payment to ' +
        'settle. Same ground for keeping it out of `dependencies`.',
    },
    {
      moduleId: 'payments',
      name: 'paymentEmailRendererPort',
      kind: 'degrades-without',
      whenAbsent:
        'the order confirmation still goes out, with the payment line written from the ' +
        'method snapshot instead of a gateway’s own wording',
      reason:
        'The payment line of the order-confirmation e-mail (feature 034 FR-016/FR-017) is ' +
        'rendered through the registry `payments` hosts, which an adapter may push a custom ' +
        'renderer into. `payments` declares this module, so `dependencies` would close a ' +
        'cycle; and an acknowledged edge keeps the bind, which would make a deactivatable ' +
        'module undeactivatable for as long as the platform takes orders — a buyer who paid ' +
        'on invoice must still receive their confirmation. `backend.ts` asks ' +
        '`effectiveState.isPresent` per send and falls back to this module’s own baseline.',
    },
    {
      moduleId: 'payments',
      name: 'paymentReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the figures shown before an order is marked refunded count no payment records, and a ' +
        'refunded mark can be withdrawn without asking them',
      reason:
        'Issue #2904 — the figures behind the *refunded* mark, and whether a payment record says ' +
        'the money went back, which an operator may then not undo. `effectiveState.isPresent` is ' +
        'asked per call. Not `dependencies`: `payments` declares this module.',
    },
    {
      moduleId: 'returns',
      name: 'returnRefundReadPort',
      kind: 'degrades-without',
      whenAbsent: 'the figures shown before an order is marked refunded count no returns',
      reason:
        'Issue #2904 — what the settled returns of an order refunded, withheld and took back, for ' +
        'the same figures. `effectiveState.isPresent` is asked per call. Not `dependencies`: ' +
        '`returns` declares this module.',
    },
    {
      moduleId: 'shipments',
      name: 'shippingEmailRendererPort',
      kind: 'degrades-without',
      whenAbsent:
        'the order confirmation still goes out, with the delivery line written from the ' +
        'method snapshot instead of a carrier’s own wording',
      reason:
        'The delivery twin of `payments:paymentEmailRendererPort` (feature 035), and the ' +
        'same shape: `shipments` declares this module, so the edge cannot go in ' +
        '`dependencies`, and binding it would stop an operator switching shipments off on a ' +
        'platform that keeps taking orders. Presence is asked per send in `backend.ts`.',
    },
    {
      moduleId: 'payment_methods',
      name: 'paymentMethodReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the admin create-order preview quotes no payment surcharge, because there is no ' +
        'method catalogue to quote one from',
      reason:
        'The method row behind an id the create-order form submitted. It shares the ground ' +
        'of the two entries above: `payment_methods` serves the catalogue a method is ' +
        'chosen from, so with the module off no id reaches this read in the first place, and ' +
        'declaring it in `dependencies` would make `payment_methods.enabled` a control no ' +
        'operator could use. `routes.ts` receives an accessor and asks presence per request.',
    },
    {
      moduleId: 'delivery_methods',
      name: 'deliveryMethodReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the admin create-order preview quotes no delivery cost, because there is no method ' +
        'catalogue to quote one from',
      reason:
        'The delivery twin of `payment_methods:paymentMethodReadPort`, and the same shape. ' +
        '`shipments` declares `delivery_methods` in `dependencies` and may: it is itself ' +
        'deactivatable, so the bind costs an operator a choice they still have. This module ' +
        'is not, so the same declaration here would be permanent.',
    },
    {
      moduleId: 'invoices',
      name: 'invoiceReadPort',
      kind: 'degrades-without',
      whenAbsent: 'an order’s invoice PDF is no longer offered; nothing else about an order changes',
      reason:
        'The customer invoice download and the admin bulk print read the document `invoices` ' +
        'owns. `invoices` declares this module — an invoice is raised against an order — so ' +
        '`dependencies` would close a cycle `module-graph.test.ts` fails on, and an ' +
        'acknowledged edge would keep the bind and make `invoices.enabled` unusable, because ' +
        'this module is non-deactivatable. Both routes ask presence and answer 404 ' +
        '`INVOICE_NOT_READY`, which is the answer an order that has not been invoiced yet ' +
        'already gets.',
    },
    {
      moduleId: 'invoices',
      name: 'orderTransferDetailsPort',
      kind: 'degrades-without',
      whenAbsent:
        'the confirmation e-mail of an order paid by bank transfer says that the shop sends the ' +
        'transfer details, instead of naming the proforma or the account',
      reason:
        'The proforma and the seller’s account are `invoices` data (issue #3302). Same ground as ' +
        'the entries above: `invoices` declares this module, so `dependencies` would close a ' +
        'cycle, and an acknowledged edge would make `invoices.enabled` unusable. The send asks ' +
        '`effectiveState.isPresent` first, and an order is confirmed either way.',
    },
    {
      moduleId: 'returns',
      name: 'withdrawalFunctionReadPort',
      kind: 'degrades-without',
      whenAbsent: 'the confirmation e-mail of a consumer’s order holds no link to withdraw from the contract',
      reason:
        'The withdrawal form, and who may use it, are `returns`’ (issue #905). That module declares ' +
        'this one, so `dependencies` would close a cycle. The send asks `effectiveState.isPresent` ' +
        'first, and an order is confirmed either way.',
    },
    {
      moduleId: 'invoices',
      name: 'invoicePdfPort',
      kind: 'degrades-without',
      whenAbsent: 'an order’s invoice PDF is no longer offered; nothing else about an order changes',
      reason:
        'The renderer behind the same two routes, and the same sentence: a VAT document is ' +
        'an `invoices` surface, so a business that has switched invoicing off should not be ' +
        'served one from an order screen.',
    },
    {
      moduleId: 'delivery_methods',
      name: 'shippingAdapterRegistry',
      kind: 'degrades-without',
      whenAbsent: 'checkout offers no delivery method to choose from',
      reason:
        'The delivery twin of `payment_methods:paymentAdapterRegistry`, read for placement ' +
        'dispatch. `delivery_methods` serves the catalogue a buyer picks from, so its own ' +
        'seam closes the choice while the rest of order taking keeps working. Declaring it ' +
        'would kill `delivery_methods.enabled` for every deployment that takes orders.',
    },
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent: 'order lines are not checked against a visibility category',
      reason:
        'Spec 202 (T081, FR-037, FR-039; research R-23 decision 3). Admin create, preview, reorder ' +
        'and clone-to-quote ask the port whether the administrator may order each line, and the port ' +
        'raises the refusal. `product_visibility_rules` is deactivatable and off by default: presence ' +
        'is probed in front of the port (`index.ts`), absent reads as the system scope, and a call ' +
        'made while present is never caught.',
    },
  ],
  /**
   * The error codes this module owns — two from feature 090 Phase 3
   * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md`
   * §1.1) and three from D-129's remaining sweep, described at the end of this
   * block. This is where each sentence is looked up from: `errors.<CODE>` in
   * this module's own `i18n/{en,pl}.json`.
   *
   * The Phase 3 pair is answer-preserving, not a judgement (§6.2 and §6.5): it is
   * exactly what the prefix chain in `@endora-commerce/mod-i18n` routes here
   * today, copied from the frozen capture at
   * `backend/test/fixtures/error-code-routing/chain-answers.ts` rather than
   * re-derived. Re-routing a code to a better owner is
   * `specs/082-error-code-ownership/rulings.md` §9's remaining work and is
   * deliberately not done here.
   *
   * **The list a reader expects is the long one, and it runs the other way.**
   * Most modules' surprise is a code routed *here* that reads like somebody
   * else's; `orders` has none of those — the two codes Phase 3 declared are
   * plainly its own.
   * Its surprise is the inverse, and it is large: this package throws eighteen
   * distinct error codes and owns exactly one of them. `INVOICE_NOT_READY` is
   * `invoices`' and is thrown twice in this module's `routes.ts` — the worked
   * example in the runbook's step 2; `CART_EMPTY` is `carts`';
   * `STOCK_UNAVAILABLE` is `inventory`'s. The remaining fourteen —
   * `ADDRESS_NOT_OWNED`, `API_KEY_NOT_BOUND`, `CREDIT_LIMIT_NOT_GRANTED`,
   * `CURRENCY_MISMATCH`, `CUSTOM_FIELD_VALUE_INVALID`, `FORBIDDEN`,
   * `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `INTERNAL`,
   * `INVALID_TRANSITION`, `LIMIT_INSUFFICIENT`, `NOT_FOUND`,
   * `ORGANIZATION_SUSPENDED` and `VALIDATION_FAILED` — fall through the chain to
   * the platform block. Two more of somebody else's codes appear here without
   * being thrown at all: `SKU_NOT_IN_ASSORTMENT` (`catalog`'s) and
   * `PRICE_UNAVAILABLE` (the platform block's) are per-line `issue`
   * discriminators in the external intake service. Ownership follows the domain
   * noun and never the thrower (D-95.2), so none of them belongs below.
   *
   * The same asymmetry holds once more in the opposite direction:
   * `ORDER_NOT_FOUND` is raised from three *other* packages —
   * `shipments/services/shipment-service.ts`,
   * `payments/services/payment-service.ts` and
   * `invoices/services/invoice-service.ts` — each resolving an order before
   * doing its own work. Fifteen raise sites, twelve of them in this package.
   *
   * **No tokens, and that is derived rather than assumed.** Grepping both
   * spellings the tree uses (`ERROR_CODES.<CODE>` and a bare `'<CODE>'` string
   * literal) over `packages` and `backend/src`, every raise of `ORDER_NOT_FOUND`
   * is a three-argument `new HttpError(404, …, 'Order not found.')` with no
   * `details` object at all, so no raise site can put a `details.code` on the
   * wire and `refusalToken` has nothing to read. The bundle agrees from the
   * other side: `errors.ORDER_NOT_FOUND` and `errors.ORDER_NOT_CANCELLABLE` are
   * flat keys with no `.<token>` tail.
   *
   * **`ORDER_NOT_CANCELLABLE` is raised by nothing, and the reason is not that
   * the rule is missing.** Searched in all three spellings the runbook's T11–T13
   * name — `ERROR_CODES.ORDER_NOT_CANCELLABLE`, the bare literal, and
   * `OrderNotCancellable` as a bespoke error class — `git log --all -S` finds
   * only the commit that declared the enumeration member, the feature 082 bundle
   * move and feature 090's own capture. No commit ever added a `throw` and none
   * ever removed one. The rule itself is live:
   * `CustomerOrderCancellationService.cancelByCustomer` refuses a
   * non-cancellable order on `POST /api/v1/orders/:id/cancel` — the very route
   * `specs/001-b2b-platform-foundation/contracts/orders.contract.md` specifies
   * as answering `409 ORDER_NOT_CANCELLABLE` — and answers `409
   * VALIDATION_FAILED` instead. Contract and implementation disagree about the
   * code, which is `MEGAMENU_REFERENCED`'s shape one module over. The code is
   * declared here regardless: ownership follows the capture (runbook T10), and
   * deciding *which* 289 codes exist is not this merge request's question.
   *
   * **Three of the fourteen came back in D-129's remaining sweep, MR 4**
   * (`specs/090-module-owned-error-codes/d129-sweep.md` §5.2, Appendix A), and
   * all three are D-121 **T2** rather than T1 — which is why the paragraph above
   * is still right about them and no longer complete. In each the noun is
   * claimed by somebody else or by nobody, so the tier that decides is "the code
   * names a mechanism and one module implements it".
   *
   * - `IDEMPOTENCY_KEY_REQUIRED` and `IDEMPOTENCY_KEY_REUSED` name the
   *   `Idempotency-Key` header contract on `POST /api/v1/orders` for an external
   *   caller. "Idempotency key" is nobody's entity; the mechanism is this
   *   module's `order-api-intake-service.ts`, which stores the key and its
   *   payload hash against the order it created and is the only thing in the
   *   tree that raises either.
   * - `CURRENCY_MISMATCH` is the one to argue with. The noun is a currency,
   *   which `currencies` owns, and the refusal is produced by
   *   `credit_limits`' reserve port. But `credit_limits` does not *raise* it —
   *   it returns `{ ok: false, code: 'CURRENCY_MISMATCH' }` as a typed result,
   *   and this module is what turns that into a 422 during order placement,
   *   inside the placement transaction so a refusal rolls the Order row back.
   *   The mechanism the code names is the currency agreement between an order
   *   and the credit limit paying for it, and that agreement exists only here.
   *
   * `CURRENCY_MISMATCH` arrives with a sentence and it is a new one: it carried
   * `"Currency Mismatch."` / `"Błąd: currency mismatch."` in `_i18n`'s bundle,
   * which D-186 §2 deletes rather than moves. §5.4 keeps writing the prose
   * available, and here the reader is a buyer stopped at checkout with one
   * remedy to offer, so it is written rather than ledgered. The two
   * `IDEMPOTENCY_KEY_*` codes had no sentence in either language before the move
   * and have none after — they are answered to a machine posting orders over the
   * API, and they stay `UNTRANSLATED_ERROR_CODES` entries under `orders`
   * instead of under `_i18n`.
   *
   * **None of the three carries a token**, on the same derivation as
   * `ORDER_NOT_FOUND` above and measured the same way — the arguments of each
   * raising call extracted by balancing its parentheses, none of the five sites
   * passing a `details` object at all.
   */
  errorCodes: [
    { code: 'CURRENCY_MISMATCH' },
    { code: 'IDEMPOTENCY_KEY_REQUIRED' },
    { code: 'IDEMPOTENCY_KEY_REUSED' },
    { code: 'ORDER_NOT_CANCELLABLE' },
    { code: 'ORDER_NOT_FOUND' },
    // Issue #3292 — a Polish billing tax id typed at checkout whose last digit does not match.
    { code: 'ORDER_BILLING_TAX_ID_INVALID' },
    // Feature 154 — placement refuses a basket of another sales channel.
    { code: 'ORDER_SALES_CHANNEL_MISMATCH' },
    // Issue #515 — an operator's order on a customer's behalf names a channel
    // that is not one of the customer's Organization's active channels.
    { code: 'ORDER_SALES_CHANNEL_NOT_ALLOWED' },
    // Issue #648 — placement refuses a basket that awaits its Organization's
    // approval, with a token per approval state.
    {
      code: 'ORDER_CART_APPROVAL_REQUIRED',
      tokens: ['cart_approval_not_submitted', 'cart_approval_pending', 'cart_approval_rejected', 'cart_approval_coupon_dropped'],
    },
    // Issue #3638 — the coupon on the buyer's basket no longer counts, and is off it.
    { code: 'ORDER_COUPON_REMOVED', tokens: [] },
    { code: 'ORDER_TOTAL_INCREASED', tokens: [] },
    { code: 'ORDER_SAVED_VIEW_NAME_TAKEN' },
    // Issue #86 — order-path refusals that were `VALIDATION_FAILED` with an
    // English sentence. The method pair keeps the `details.code` tokens its
    // two gates already published, and each token has its own sentence.
    {
      code: 'ORDER_DELIVERY_METHOD_UNAVAILABLE',
      tokens: ['delivery_method_not_allowed_for_organization', 'delivery_method_not_in_sales_channel'],
    },
    {
      code: 'ORDER_PAYMENT_METHOD_UNAVAILABLE',
      tokens: ['payment_method_not_allowed_for_organization', 'payment_method_not_in_sales_channel'],
    },
    { code: 'ORDER_BELOW_MINIMUM_VALUE' },
    { code: 'ORDER_COMMENTS_CLOSED' },
    { code: 'ORDER_CLONE_NO_LINES' },
    // `specs/199-quote-request-parties/` (FR-024) — a basket made from a quote whose
    // line currency is not the order's. Minted by this feature; owner and reason in
    // `MINTED_ERROR_CODES`.
    { code: 'ORDER_CURRENCY_MISMATCH', tokens: ['payment_surcharge_currency_mismatch'] },
    // Issue #627 (#86) — the order-status configuration and the external API
    // intake. The status code is `details.statusCode`; the tokens pick the
    // sentence for the two raise sites a code has.
    { code: 'ORDER_STATUS_CODE_TAKEN' },
    { code: 'ORDER_STATUS_TERMINAL_HAS_TRANSITIONS', tokens: ['mark_terminal', 'add_transition'] },
    { code: 'ORDER_STATUS_NOT_DELETABLE', tokens: ['initial', 'system'] },
    // Issue #1574 — the money axis's transition graph refuses the move.
    { code: 'ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED', tokens: ['payment_refunded', 'payment_not_paid', 'payment_not_refunded', 'payment_refund_recorded'] },
    // Issue #3765 — a returned overpayment is not recorded.
    { code: 'ORDER_OVERPAYMENT_RETURN_REFUSED', tokens: ['nothing_owed', 'more_than_owed', 'future_date'] },
    { code: 'ORDER_STATUS_IN_USE' },
    { code: 'ORDER_INTAKE_LINES_REFUSED' },
    { code: 'ORDER_INTAKE_BUSY' },
    // Issue #3898 — the screen that settles the stock of orders sent before the 0.118.0 upgrade.
    { code: 'STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF' },
    { code: 'STOCK_SETTLEMENT_OPEN' },
    { code: 'STOCK_SETTLEMENT_NOT_PREVIEWED' },
    { code: 'STOCK_SETTLEMENT_QUEUE_UNAVAILABLE' },
    { code: 'STOCK_SETTLEMENT_SCOPE_REFUSED' },
  ],
  settings,
  // Feature 074 (Constitution XVII), test C2 — functional base. This module had
  // no activation declaration at all, which resolved as "always activated" and
  // read as an omission rather than a decision. The order is the transaction
  // the platform exists to record: without it there is nothing to price, ship,
  // invoice or audit, so its absence is not a capability a client declines.
  // Issue #3915 — what an erasure pass of another module may ask, also while this one is off.
  erasurePorts: { grants: { orderReadPort: { reads: ['findByIds'] } } },
  activation: {
    nonDeactivatable: true,
    reason: 'The order is the transaction this platform exists to record.',
  },
  /**
   * `specs/170-organization-roles/` (FR-049, owner ruling OR-5) — the buyer-side
   * permission that widens the order scope from the orders a member placed to
   * every order of their Organization, and every action reading one as its
   * source: reorder, clone to a quote request, its documents. Enforced in
   * `services/order-access-service.ts`. Not member-default: *Member* keeps its
   * own orders only, as a regular user did; *Administrator* holds it
   * implicitly. Labels in `i18n/{en,pl}.json`.
   */
  organizationPermissions: [
    {
      code: 'orders.view_organization',
      label: "View the organization's orders",
      description:
        "See every order placed in the organization and act on a colleague's order: reorder it, quote it, start a return or complaint from it and download its documents.",
      memberDefault: false,
    },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  /**
   * Both codes are core `PERMISSION_CATALOGUE` rows, which carry their labels
   * and name this module as their owner. Re-declaring them adds no owner and no
   * label — it adds what only this module can state (D-175): the shared pickers
   * its screens embed list through other modules' codes (issue #177). The
   * orders list filters by organization (`customers:read`); creating an order —
   * here and in `quick_order`'s order-on-behalf screen, which this code gates
   * too — picks a customer, an organization and products (`customers:read`,
   * `catalog:read`). Advisory: nothing refuses a role without them.
   */
  permissions: [
    { code: 'orders:read', label: 'View orders', requires: ['customers:read'] },
    {
      code: 'orders:write',
      label: 'Edit orders / change status',
      requires: ['customers:read', 'catalog:read'],
    },
    // Issue #3938 — in no seeded role: each reading is recorded, and a role is given it deliberately.
    { code: 'order_customer_notes:read', label: "Read anonymized customers' order notes", requires: ['orders:read'] },
    // Issue #3898 — `inventory:write` is a **shared** gate (issue #213's shape): it guards the
    // screen that settles the stock of orders sent before the 0.118.0 upgrade, which writes
    // stock. Declaring it here makes this module a second owner, so the code stays grantable
    // wherever the screen's routes enforce it (D-173). The routes refuse while `inventory` is
    // off, so a role holding it then opens a screen that says why and writes nothing.
    { code: 'inventory:write', label: 'Manage stock and warehouses' },
  ],
  // Issue #3938 — takes the note of an anonymized customer off the order. It is part of that customer's
  // erasure, so it passes a catch-all `admit`; no field set carries it.
  erasureActions: ['order.customer_note.put_away'],
  // Feature 047 — transactional emails owned by this module. Default subject +
  // content are registered at runtime via the EmailDefaultsRegistry.
  transactionalEmails: [
    {
      code: 'order_confirmation',
      name: 'Order confirmation',
      group: 'orders',
      variables: [
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        { key: 'customer.firstName', label: 'Customer first name', sampleValue: 'Anna' },
        {
          key: 'order.withdrawalUrl',
          label: 'Link to withdraw from the contract (a consumer’s order only, empty otherwise)',
          sampleValue: 'https://shop.example.com/orders/…/withdraw',
        },
        {
          key: 'order.withdrawalUrlBelowItems',
          label: 'The same link, for a button at the end (empty on an order of more than 100 lines)',
          sampleValue: 'https://shop.example.com/orders/…/withdraw',
        },
        {
          key: 'order.withdrawalUrlAboveItems',
          label: 'The same link, for a button above the products (only on an order of more than 100 lines)',
          sampleValue: ' ',
        },
        { key: 'order.shippingLine', label: 'Delivery method line', sampleValue: 'Courier — 15.00 PLN' },
        { key: 'order.paymentLine', label: 'Payment method line', sampleValue: 'Card (+5.00 PLN)' },
        { key: 'order.discountsText', label: 'Applied discounts', sampleValue: '  none' },
        {
          key: 'order.summaryText',
          label: 'Order summary',
          sampleValue:
            '  Subtotal net: 100.00 PLN\n  Delivery net: 13.00 PLN\n  Payment surcharge net: 2.03 PLN\n  Tax 23%: 26.46 PLN\n  Total gross: 141.49 PLN',
        },
        {
          key: 'order.shippingAddressText',
          label: 'Shipping address',
          sampleValue: '  Anna Nowak\n  1 Main Street',
          sampleValueKey: 'emails.orderConfirmation.sample.shippingAddressText',
        },
        { key: 'order.billingAddressText', label: 'Billing address', sampleValue: '  Acme Sp. z o.o.' },
        { key: 'order.items', label: 'Order line items (list)', sampleValue: '[{"name":"Widget A — Colour: Red","sku":"W-A-RED","productName":"Widget A","productSku":"W-A","variantLabel":"Colour: Red","quantity":2,"price":"120,00 PLN"},{"name":"Widget B","sku":"W-B","quantity":1,"price":"990,00 PLN"}]' },
        // Issue #3670 — set only on a long order, which the two sample lines are not, so the samples
        // read as empty; an absent sample would show as `{order.moreItemsText}`.
        { key: 'order.firstItems', label: 'The lines a long order shows (list, empty for a shorter one)', sampleValue: '[]' },
        { key: 'order.moreItemsCount', label: 'How many more lines a long order has', sampleValue: '0' },
        { key: 'order.moreItemsText', label: 'Sentence that says how many more lines there are', sampleValue: ' ' },
        { key: 'order.moreItemsLinkText', label: 'Text of the link to a long order', sampleValue: ' ' },
        { key: 'order.moreItemsUrl', label: 'Link to a long order', sampleValue: ' ' },
      ],
    },
    {
      code: 'order_comment',
      name: 'Order comment notification',
      group: 'orders',
      variables: [
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        { key: 'comment.body', label: 'Comment body', sampleValue: 'Your order ships tomorrow.' },
      ],
    },
    {
      code: 'reorder_created',
      name: 'Reorder created',
      group: 'orders',
      variables: [
        { key: 'order.sourceBusinessId', label: 'Source order number', sampleValue: 'ORD-1000' },
      ],
    },
    {
      code: 'admin_created_order',
      name: 'Admin-created order',
      group: 'orders',
      variables: [
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        {
          key: 'order.url',
          label: 'Link to the order’s page (empty when its address cannot be read)',
          sampleValue: 'https://shop.example.com/orders/…',
        },
      ],
    },
  ],
  // Feature 038 — admin search/command-palette actions.
  actions: [
    {
      id: 'open-orders',
      labelKey: 'actions.openOrders.label',
      descriptionKey: 'actions.openOrders.description',
      icon: 'ShoppingCart',
      targetRoute: '/orders',
      requiredPermission: 'orders:read',
      keywords: ['orders', 'sales'],
      keywordsKey: 'actions.openOrders.keywords',
      weight: 220,
    },
    // Issue #516 (Principle XVI): the create form is a sidebar entry of its
    // own, so the palette offers it too. `orders:write`, the code its route
    // and the create `POST` enforce.
    {
      id: 'new-order',
      labelKey: 'actions.newOrder.label',
      descriptionKey: 'actions.newOrder.description',
      icon: 'Plus',
      targetRoute: '/orders/new',
      requiredPermission: 'orders:write',
      keywords: ['order', 'new', 'create', 'on behalf'],
      keywordsKey: 'actions.newOrder.keywords',
      weight: 221,
    },
    {
      id: 'order-statuses',
      labelKey: 'actions.orderStatusConfig.label',
      descriptionKey: 'actions.orderStatusConfig.description',
      icon: 'Settings',
      targetRoute: '/orders/statuses',
      // The code that gates the destination: `GET /api/v1/admin/orders/statuses`
      // is `orders:read`, so a read-only operator can open the screen and this
      // action is what tells them it exists. Declaring `orders:write` — on the
      // view that the screen is a configuration editor — hid it from them
      // instead (issue #232). If the editor reading is the right one, it is the
      // route that has to change, and that is a behaviour change of its own.
      requiredPermission: 'orders:read',
      keywords: ['order status', 'lifecycle'],
      keywordsKey: 'actions.orderStatusConfig.keywords',
      weight: 225,
    },
    // Issue #3898 (Principle XVI) — the stock settlement screen has no sidebar row, so the
    // palette is how it is found besides its two links. `inventory:write`, the code its routes
    // enforce.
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
    },
  ],
  /**
   * The eight order blocks the e-mail Page Builder offers, and the Order
   * section they populate (feature 096, §7.2 and §2.1).
   *
   * Every block in that section is this module's, so the section is this
   * module's too — `transactional_emails` hand-writes it today and owns no
   * block in it. Each renders one field of the order the e-mail is about,
   * behind a label the operator edits.
   *
   * `contexts: ['email']` rather than `['email', 'newsletter']`: see the same
   * note on `catalog`'s declarations. `fields: {}` is what the platform knows
   * about these blocks — their editable shape lives in the renderer, exactly as
   * it does for the CMS blocks the registry already registers with no fields.
   */
  blocks: [
    {
      name: 'orders.EmailOrderId',
      labelKey: 'blocks.emailOrderId.label',
      descriptionKey: 'blocks.emailOrderId.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 10,
    },
    {
      name: 'orders.EmailOrderSummary',
      labelKey: 'blocks.emailOrderSummary.label',
      descriptionKey: 'blocks.emailOrderSummary.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 20,
    },
    {
      name: 'orders.EmailOrderTotals',
      labelKey: 'blocks.emailOrderTotals.label',
      descriptionKey: 'blocks.emailOrderTotals.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 30,
    },
    {
      name: 'orders.EmailAppliedDiscounts',
      labelKey: 'blocks.emailAppliedDiscounts.label',
      descriptionKey: 'blocks.emailAppliedDiscounts.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 40,
    },
    {
      name: 'orders.EmailDeliveryMethod',
      labelKey: 'blocks.emailDeliveryMethod.label',
      descriptionKey: 'blocks.emailDeliveryMethod.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 50,
    },
    {
      name: 'orders.EmailPaymentMethod',
      labelKey: 'blocks.emailPaymentMethod.label',
      descriptionKey: 'blocks.emailPaymentMethod.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 60,
    },
    {
      name: 'orders.EmailShippingAddress',
      labelKey: 'blocks.emailShippingAddress.label',
      descriptionKey: 'blocks.emailShippingAddress.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 70,
    },
    {
      name: 'orders.EmailBillingAddress',
      labelKey: 'blocks.emailBillingAddress.label',
      descriptionKey: 'blocks.emailBillingAddress.description',
      category: 'order',
      contexts: ['email'],
      fields: {},
      weight: 80,
    },
  ],
  blockCategories: [
    { key: 'order', titleKey: 'blocks.category.order', contexts: ['email'], weight: 20 },
  ],
  /**
   * Issue #1887 — the placement, the one write a command hook may take part in.
   * One hookable action, `order.place`, behind the three audit actions the
   * placement records under (`order.place`, `order.place_on_behalf`,
   * `order.place_via_api_key`); the hook data's `origin` says which. The ref is
   * `ORDER_HOOKABLE_ACTIONS` in `@endora-commerce/contracts`, and the Command's
   * tests hold it to its ref with `expectHookableCommand`.
   */
  hookableActions: Object.values(ORDER_HOOKABLE_ACTIONS).map(toHookableActionDeclaration),
  /**
   * `specs/192-organization-merge/` T058 (`contracts/participant-dispositions.md`
   * §A) — what this module's rows naming an Organization do when it is merged
   * away: every one follows the survivor, in the `records` phase, through
   * `order.merge_reassign`. An unsettled placement intent or a pending gateway
   * payment refuses the start instead (`RECORD_MERGE_BUSY`, R-20).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'organization-records',
        // FR-047: a reference is also set in SQL, each site asking the freeze first.
        freeze: 'guarded',
        phase: 'records',
        references: [
          { entity: 'Order', property: 'organizationId', disposition: 're_point' },
          { entity: 'Order', property: 'payerOrganizationId', disposition: 're_point' },
          { entity: 'OrderExternalReference', property: 'organizationId', disposition: 're_point' },
          { entity: 'OrderTransitionEffect', property: 'organizationId', disposition: 're_point' },
          { entity: 'OrderPlacementIntent', property: 'organizationId', disposition: 're_point' },
        ],
      },
    ],
  },
});

/**
 * The operator command this module declares
 * (`specs/142-order-transition-atomicity/`, D9).
 *
 * A declaration the host runs, not a script that bootstraps the host: the body
 * is `await import()`ed so that a manifest — loaded by every process that
 * composes the platform and by the check scripts — stays light.
 */
export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'transition-effects-repair',
    summary:
      'List cancelled or paid orders still holding stock or credit; with --apply, release it.',
    run: async (context) =>
      (await import('./backend/cli/transition-effects-repair.js')).transitionEffectsRepair(context),
  },
  {
    name: 'stock-settlement',
    summary:
      'Prepare and print the preview of settling the stock of orders sent before their pieces were taken off; --apply with --settlement applies it; --abandon closes it.',
    run: async (context) => (await import('./backend/cli/stock-settlement.js')).stockSettlement(context),
  },
];
