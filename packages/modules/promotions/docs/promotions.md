---
title: Promotions
description: Cart-level percentage / amount / free-delivery discounts with eligibility filters
---

# Promotions (`promotions`)

The promotions module is a configurable, rule-driven discount engine
built on the original cart-discount slice. A **Promotion**
pairs an eligibility **Rule** with an **Action**; the engine evaluates every
active promotion against a cart, applies the matching ones in priority order,
and surfaces the result in the cart and on the placed order.

## Concepts

- **Rule** — a typed AST (`all` | `condition` | `group`) over built-in cart
  fields (cart total, payment method, delivery method, delivery country,
  delivery postal code, organization, customer group, product category) and
  promo-eligible product attributes. Conditions carry an operator
  (*is*, *is not*, *more than*, *from*, *less than*, *up to*, *between*, *is one
  of*, *is none of*, *contains*, *starts with*; *from*, *up to* and *between*
  include the values you enter; stored as `eq`/`neq`/`gt`/`gte`/`lt`/`lte`/
  `between`/`in`/`notIn`/`contains`/`startsWith`) and values; groups combine children with `AND`/`OR` (max depth
  5). A rule may be authored inline or referenced from the **named-rule**
  library (`promotion_rules`). A stored value that a picker does not list, such
  as an organization you have no access to or one that no longer exists, is shown
  as *Not in the list* and stays in the condition until you take it off. The
  library offers the same lists as the rule of a promotion. The organization list
  shows the first 200 by name; type a part of the name to find any other.
- **Typed values** — an amount takes a comma or a dot as its decimal sign:
  `500,50` and `500.50` are the same. *Between* has two fields. *Is one of* and
  *is none of* take a list: separate its values with a semicolon, a new line, or
  a comma and a space. When you leave the field, the line below it says how the
  value was read; text that is not a number, or an amount left empty, is refused
  there. A stored condition
  with more values than its operator uses is shown with what counts and what was
  probably meant, and the rule is saved only after you choose. Until then the
  promotion works as before.
- **Action** — one configured effect from the registry. Built-ins:
  `free_delivery`, `percentage_off_cart`, `amount_off_cart`,
  `buy_x_get_y_free` (cheapest/most-expensive target), `spend_x_percent_off`,
  `spend_x_amount_off`, `every_nth_product_percent_off`, `buy_x_units_y_free`,
  `buy_x_units_percent_off`, `buy_x_units_amount_off`. Other modules register
  additional action types via `PromotionActionRegistry.register(...)`.
- **Older promotions** — a promotion created through the API or an import may
  hold the legacy `kind` and `value` instead of an action. The form then names
  its discount, and saving keeps it. The same holds for an action type that
  another module registered: its settings cannot be edited in the form.
  Choosing an action type replaces the older discount. The dates, the minimum
  cart value, the organization, the customer group and the code of the
  promotion still apply then, but its limits to a product, a category or other
  criteria do not: an action reads only the rule, and the older discount never
  reads the rule.
- **Dates** — a start and an end, each with a time, in the time zone of the
  default sales channel, also when the promotion is bound to another channel; the
  form and the list name that zone. It applies from its exact
  start up to and including its exact end, and stops right after it: for a whole
  last day, enter 00:00 of the next day. An end that is not later than the start
  is refused.
- **Status** — the list shows where each promotion stands, and can be filtered by
  it: *Off* when it is switched off, whatever its dates; otherwise *Scheduled*
  before its start, *Ended* after its end, and in between *Used up* once its total
  usage limit is reached and *Active* until then. A limit that each coupon or batch
  has for itself does not make the promotion *Used up*.
- **Restrictions** — beside the rule, a promotion may ask for a minimum cart value
  (the goods with VAT, before discounts and without delivery, in the currency of
  the cart), for one organization and for one customer group. Every promotion
  reads these three, and the form sets and removes them. A limit to a product or a
  category and the other criteria of an older promotion are listed by name and can
  only be removed; the form says when the chosen action, or free delivery, ignores
  them. New conditions of that kind belong in the rule. A record that was deleted,
  or that the administrator has no access to, is shown as unavailable, and saving
  keeps it. Such an organization cannot be changed or removed in the form.
- **Linked saved rule** — a promotion created through the API may link a saved
  rule (`ruleId`). The form shows that rule, and the promotion keeps the link
  until you change the rule in the form. When the rule cannot be loaded, the
  form says so and saving keeps the link.
- **Priority & stacking** — eligible promotions apply in `priority` DESC order
  (deterministic tie-break: `createdAt`, then `id`). A promotion flagged
  `stopFurther` halts any lower-priority promotion. Discounts never push a
  line, subtotal, delivery, or total below zero.
- **Coupons** — a promotion may carry coupons (`promotion_coupons`): a single
  specified code or a generated batch (`coupon_batches`). A couponed promotion
  applies only when a matching code is presented. The legacy `promotions.code`
  column is still honored.
- **Usage limits** — optional global / per-organization / per-customer caps.
  Coupon batches choose `per_coupon` vs `shared_batch` scoping for the global
  pool. Usage is counted only on successful order placement.
- **Statistics** — `promotion_usages` records each finalized redemption with
  denormalized dimensions, aggregated into totals + breakdowns by customer,
  customer group, organization, and sales channel. An administrator limited to
  some organizations sees the figures of those organizations. The usage limits
  always count the redemptions of every organization. Each bar carries the name
  of what it stands for; a customer without a name is shown by the e-mail
  address. Customers and personal organizations are named to an administrator with
  `customers:read`; to others their bars read *No access*. A record that is gone reads, for example,
  *Deleted customer*. The figures stay in every case.

## Application flow

1. `PromotionService.applyToCart(snapshot)` loads active promotions, resolves
   any presented coupon code, soft-excludes exhausted promotions, evaluates
   each rule, runs the action through the registry against running totals, and
   returns the adjusted totals plus a per-promotion breakdown.
2. The cart read path calls this on every read so the cart shows the real
   discount amount and `appliedPromotions[]`.
3. On order placement, the order service recomputes the application, stamps
   `order_applied_promotions` + `orders.discount_total`, and **finalizes
   usage** inside the placement transaction.

## What a discount is computed on

A discount is an amount the buyer does not pay: a **gross** amount, VAT included.
The order takes it off the goods line by line, so it lowers their VAT (see *The
discount on an order* in the orders documentation).

- **Percent-off actions** — `percentage_off_cart`, `buy_x_units_percent_off`,
  `spend_x_percent_off`, `every_nth_product_percent_off` and the legacy
  `percentage_off` kind — take their percentage of the **gross** the buyer
  pays for the goods: 10 % off is 10 % of that gross.
- **Free-unit actions** — `buy_x_get_y_free` and `buy_x_units_y_free` — take
  off the free units' gross, so a free unit is free VAT included. The cheapest
  or most expensive unit is the one with the lowest or highest gross price.
- **Fixed amounts** — `amount_off_cart`, `buy_x_units_amount_off`,
  `spend_x_amount_off` and the legacy `amount_off` kind — take off the
  configured amount, capped at the **gross**: a fixed amount can make the goods
  free, VAT included.
- **Thresholds** — the "spend X" steps, `minCartSubtotal`, the coupon's
  minimum-spend check and the rule builder's cart total — compare the
  **gross** the buyer pays for the goods, before any discount. A coupon refused
  below its minimum spend reports the gross shortfall.

The gross is VAT per rate on the sum of the line nets, the same figure the cart
and the order charge. Each line of the `CartSnapshot` carries its VAT rate as
`taxRate`, a fraction (`0.23`). A line without one carries no VAT. The cart, the
admin cart detail, the checkout preview and order placement pass the rates
they charge, so all four show the same discount. A call to
`POST /api/v1/admin/promotions/preview` must send `taxRate` on each line to get
the discount an order would take. Until issue #1350 percent-off and free-unit
actions computed on net prices; until issue #1396 thresholds compared, and
fixed amounts were capped at, the net subtotal.

**Which lines a discount belongs to.** A promotion aimed at products, or giving a
unit free, takes its discount off the lines of those units. A promotion on the
whole cart spreads it over all the lines, in proportion to what the buyer still
pays for each, so 10 % off the cart is 10 % off every line. The amounts add up to
the discount exactly: the cents left over go to the largest remainders, a tie to
the earlier line. No line loses more than it costs.

A discount never goes beyond the lines it applies to. When an earlier promotion
has already taken part of what the buyer pays for them, a later one takes only
what is left there, and its amount in `appliedPromotions` is what it really took.
With nothing left, it is not applied and does not count as used.
`PromotionApplication`
answers this as `lineDiscounts`, one gross amount per line of the snapshot, in
its order. An engine of an overlay that leaves it out still works: the order
then spreads the whole discount in proportion to the lines' gross.

An action names the lines itself with `lineWeights` (how much of the discount
each line takes). One that answers `perLine`, by product, is spread over that
product's lines by their gross; one that answers neither is spread over the cart.

## Usage finalization (race-safe)

`finalizeUsage` runs inside the order-placement transaction. Each applicable
scope counter is bumped with `UPDATE promotion_usage_counters SET count =
count + 1 WHERE (scope_type, scope_key) = … AND count < :limit`. Zero rows
affected means the cap was reached, so a `409 PROMOTION_USAGE_LIMIT_REACHED` is
thrown and the whole placement rolls back. Two carts racing for the final use can
never both succeed. The buyer reads a sentence that names the coupon they applied
(`details.code` `with_coupon`, `couponCode`), or the promotion without its name
when no coupon was applied — never the promotion's id, which travels only as
`details.promotionId`.

A cart and an order leave out a promotion whose limit is already used up, for
this customer, their organization or everybody. A visitor who has not signed in
has no limit per customer yet, so the promotion can go when they sign in. The
refusal above is for the one order that lost the last use to another at the same
moment. For a promotion without a coupon it carries what the order costs now, in
`details.total` and `details.currency`; placed again, the order goes through at
that total. When the coupon on the customer's own cart loses its last use, `orders`
answers `409 ORDER_COUPON_REMOVED` in place of this refusal, and the coupon comes off
the cart.

`promotionCodePort.resolveByCode(code, buyer)` answers `refusal` for the buyer it is
given: `wrong_channel`, `usage_limit_reached` or `null`. Without a buyer the answer
carries no `refusal`. `organizationId` and `customerGroupId` say whom the promotion is
meant for, `null` for everybody; the caller compares them with its buyer.

## Public surface (admin, gated by `promotions:read|write|delete`)

| Verb + Path | Purpose |
| --- | --- |
| `GET/POST/PUT/DELETE /api/v1/admin/promotions[/:id]` | Promotion CRUD |
| `GET /api/v1/admin/promotions?page=&pageSize=` | One page of promotions by name, with `meta: { page, pageSize, total }`; without `pageSize` the whole list (issue #1664) |
| `GET /api/v1/admin/promotions?status=` | Only the promotions that are `scheduled`, `active`, `used_up`, `ended` or `off` now; every promotion in an answer carries its `status` |
| `GET /api/v1/admin/promotions/time-zone` | The time zone the panel writes promotion dates in: the default sales channel's |
| `GET /api/v1/admin/promotions/action-types` | Action catalogue for the editor |
| `GET /api/v1/admin/promotions/rule-targets/attributes` | Promo-eligible attributes |
| `GET /api/v1/admin/promotions/rule-targets/{categories,customer-groups,delivery-methods,organizations,payment-methods,sales-channels}` | The other pickers of the rule editor. `organizations` answers the first 200 by name; `?search=` finds others by a part of the name, and `?ids=` (at most 100, comma-separated) names the ones a rule holds. The payment or delivery method picker is empty while the module that owns it is off. |
| `GET /api/v1/admin/promotions/rule-targets/products?ids=` | The names of up to 100 products; a deleted one is left out |
| `POST /api/v1/admin/promotions/preview` | Apply against a `CartSnapshot` |
| `GET/POST /api/v1/admin/promotions/:id/coupons` | Single-coupon management |
| `POST /api/v1/admin/promotions/:id/coupons/bulk-active` | Activate or deactivate many coupons at once |
| `POST /api/v1/admin/promotions/:id/coupon-batches` | Bulk generator |
| `GET .../coupon-batches/:batchId/export` | CSV export of generated codes |
| `GET /api/v1/admin/promotions/:id/stats` | Usage statistics. With `?groupBy=`, an entry of `breakdown` has the name of its `key` in `label`, or `unnamed` (`deleted`, `no_access`); with neither, the name could not be read |
| `GET /api/v1/admin/promotions/coupons/:couponId/stats` | Usage statistics of one coupon |
| `GET/POST/PUT/DELETE /api/v1/admin/promotion-rules[/:id]` | Named-rule library |

In `PUT /api/v1/admin/promotions/:id` a field left out keeps its stored value, and
`null` clears it, `minCartSubtotal` included.

## Hookable actions

Another module — a deployment's overlay module or an installed package — may
take part in the promotion and coupon writes below through a command hook. It
registers the hook against the ref in `PROMOTION_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`) and must list `promotions` in its manifest
`dependencies`. A `beforeCommit` hook sees the write on the uncommitted
transaction. It may write its own tables or run a Command through `ctx.run`, and
it may refuse the write with a code of its own, which rolls the whole write
back. How hooks run, are ordered and are refused is on the *Command Bus*
architecture page.

| Action | Ref | Written by | Hook data |
| --- | --- | --- | --- |
| `promotion.create` | `PROMOTION_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/promotions` | the promotion summary |
| `promotion.update` | `PROMOTION_HOOKABLE_ACTIONS.update` | `PUT /api/v1/admin/promotions/:id` | the promotion summary, `changedFields`, `activationChange` |
| `coupon.create_single` | `PROMOTION_HOOKABLE_ACTIONS.createCoupon` | `POST /api/v1/admin/promotions/:id/coupons` | `promotionId`, `couponId`, `code`, `limitScope` |
| `coupon.generate_batch` | `PROMOTION_HOOKABLE_ACTIONS.generateCouponBatch` | `POST /api/v1/admin/promotions/:id/coupon-batches` | `promotionId`, `batchId`, `generated`, `limitScope`, `codes` |
| `promotion.delete` | `PROMOTION_HOOKABLE_ACTIONS.delete` | `DELETE /api/v1/admin/promotions/:id` | `promotionId`, `kind`, `actionType`, `couponCount` |
| `coupon.set_active_bulk` | `PROMOTION_HOOKABLE_ACTIONS.setCouponsActive` | `POST /api/v1/admin/promotions/:id/coupons/bulk-active` | `promotionId`, `isActive`, `count`, `couponIds` |

The promotion summary is the promotion's ids, codes and type, and never its
name, description, amounts or action settings. It holds `promotionId`, `code`,
`kind`, `actionType`, `isActive`, `ruleId`, the targeting ids
(`organizationId`, `customerGroupId`, `categoryId`, `productId`), `currency`,
`validFrom` and `validUntil`. It also holds `usageLimitScopes`, which names the
caps the promotion sets (`global`, `per_organization`, `per_customer`) without
their limits. There is no separate activation write: switching a promotion on
or off is an update, and `activationChange` is `activated`, `deactivated` or
`null`. A new promotion is bound to the default sales channel after its write
commits, so a hook does not see that binding.

A promotion created already active is reported only by `promotion.create`, with
`isActive: true`; that write has no `activationChange`. A hook that reacts when a
promotion becomes active therefore handles both actions: `promotion.create` with
`isActive: true`, and `promotion.update` with `activationChange: 'activated'`.

A `promotion.delete` hook runs after the removal, on its transaction. The
promotion, its coupons and their batches can no longer be read there, so a module
that must know more than the hook data keeps its own record by `promotionId`.
Refusing the write puts all of it back. `couponCount` is the number of coupons
removed with the promotion. Removing a promotion that does not exist records
nothing and runs no hook.

`coupon.set_active_bulk` is one write, and one hook call, for the whole
selection. `count` and `couponIds` cover every coupon of the promotion that the
selection named, including those that already were in that state.

Every action offers both phases. An `afterCommit` handler is delivered
through the platform's outbox after the write commits, at least once. Its
`data` carries ids and codes from a closed set only:

- a promotion's `promotionId`, `kind`, `actionType`, `isActive`, `ruleId` and
  `usageLimitScopes`, plus `changedFields` and `activationChange` on an update;
- a coupon's `promotionId`, `couponId` and `limitScope`;
- a batch's `promotionId`, `batchId`, `generated` and `limitScope`;
- a removal's `promotionId`, `kind`, `actionType` and `couponCount`;
- a bulk (de)activation's `promotionId`, `isActive` and `count`, without the
  coupon ids.

A promotion or coupon code is free text, so it never reaches the outbox. A
hook's noted changes appear in the write's single audit entry as names, under
`extensions.<moduleId>.changedFields`. The coupon writes are recorded against
their promotion (`objectType: 'promotion'`), as they were before they became
Commands. No HTTP body carries extension input (`extensions`) yet.

Not hookable:

- the named-rule writes (`promotion_rule.create`, `.update` and `.delete`).
  Each runs as a Command, so the write and its one audit entry commit together,
  but none takes a hook. Removing a rule that does not exist records nothing;
- a coupon's redemption, which order placement records in its own transaction.
  React to it through the in-process `promotion.used.v1` event that order
  placement emits (issue #1887).

## Refusals

Each refusal has its own code and a sentence in English and Polish, which
names the values in `details`. They were `VALIDATION_FAILED` with a machine
token in front of the message until issue #628; the status is unchanged.

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `PROMOTION_USAGE_LIMIT_REACHED` | `409` | `POST /api/v1/orders` — a promotion's usage limit was reached between the cart and placement | `promotionId`; with a coupon, `code: 'with_coupon'` and `couponCode`; without one, `total` and `currency`: what the order costs without the promotion |
| `PROMOTION_CODE_TAKEN` | `409` | `POST`, `PUT /api/v1/admin/promotions[/:id]` — another promotion has this code, also one that is switched off or has ended | `promotionCode` |
| `PROMOTION_COUPON_CODE_TAKEN` | `409` | `POST …/coupons` — another coupon has this code | `couponCode` |
| `PROMOTION_COUPON_SPACE_EXHAUSTED` | `400` | `POST …/coupon-batches` — the length and format hold fewer unique codes than asked for | `requested`, `generated` |
| `PROMOTION_RULE_NAME_TAKEN` | `409` | `POST`, `PUT /api/v1/admin/promotion-rules[/:id]` — another rule has this name | `name` |
| `PROMOTION_RULE_IN_USE` | `409` | `DELETE /api/v1/admin/promotion-rules/:id` — promotions use the rule | `ruleId`, `promotionCount` |
| `PROMOTION_ATTRIBUTE_NOT_ELIGIBLE` | `400` | `POST`, `PUT /api/v1/admin/promotions[/:id]` — a criterion names an attribute not usable in promotion rules | `attributeKey` |
| `PROMOTION_RULE_VALUES_INVALID` | `400` | `POST`, `PUT /api/v1/admin/promotions[/:id]`, `POST`, `PUT /api/v1/admin/promotion-rules[/:id]` — the values of a condition do not fit its operator. The stored rule, sent back unchanged, is accepted | `code` (`too_many_values`, `two_values_needed` or `not_a_number`), `ruleField`, `op` |

A batch larger than the generator's bound, an unknown action type, rule or
attribute, an operator the attribute's type does not allow and an option the
attribute does not have stay `VALIDATION_FAILED`.

Coupon redemption on the storefront flows through the existing cart coupon
endpoints (`POST /api/v1/cart/coupon`), which resolve the code via the coupon
table or the legacy column.

## Permissions

- `promotions:read` — view promotions, rules, coupons, statistics.
- `promotions:write` — create + edit promotions and rules, manage coupons.
  Choosing the product of an action by name also takes `catalog:read`; without it
  the form takes the product's id.
- `promotions:delete` — delete promotions and rules.

## Performance note

Cart pricing loads active promotions with a single indexed query plus a
coupon/counters lookup. At the platform's target scale this is sufficient; a
Redis per-channel candidate cache (invalidated via the module-lifecycle
pub/sub channel) is the documented next optimization if profiling shows the
per-request load becomes hot — deliberately deferred under YAGNI until then.

## When organizations are merged {#when-organizations-are-merged}

Promotions limited to the duplicate and their usage move to the organization that stays.
Per-organization usage counts are added together, so a merge cannot reset a usage limit. See
*Merging duplicate organizations* in the Organizations documentation.
