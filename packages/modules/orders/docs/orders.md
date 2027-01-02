---
title: Orders
description: Order placement, status machine, payment + delivery linkage
---

# Orders (`orders`)

Order placement, lifecycle, and access control. Composes the cart price
resolution, stock reservation, payment driver dispatch, invoice generation,
and audit logging.

## Public surface

Admin routes are gated by `orders:read` (read) / `orders:write` (mutations).

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `POST /api/v1/orders` | customer | Place order from active Cart |
| `GET /api/v1/orders` | customer | List orders: own orders, or the Organization's with `orders.view_organization` (see below) |
| `GET /api/v1/orders/:id` | customer | Order detail. Each line carries `productSlug`, the product's URL key now, on the sales channel and in the language of the request: `/p/<key>` opens the product. It is `null` when the product cannot be opened there (deleted, switched off, not in the channel or not for this customer): show the name without a link |
| `GET /api/v1/orders/:id/invoice` | customer | Invoice download: the order's newest ready invoice (kind `invoice`, never a proforma or correction), rendered from the invoice template by the `invoices` module (`404 INVOICE_NOT_READY` until one is ready). Every document of the order is listed at `…/invoices` |
| `GET /api/v1/checkout/draft` | customer | What the buyer's session kept at checkout after a refused order, or `null` (see *What checkout keeps after a refused order*) |
| `PUT /api/v1/checkout/draft` | customer | Keep it (at most 32 KiB, note at most 4000 characters, invoice company name at most 255 and tax ID at most 32); starts its one hour |
| `DELETE /api/v1/checkout/draft` | customer | Drop it |
| `GET /api/v1/admin/orders` | admin | List every order (cross-organization) |
| `GET /api/v1/admin/orders/:id` | admin | Order detail (bypasses customer scope) |
| `POST /api/v1/admin/orders/:id/status` | admin | Status transition (audited) |
| `POST /api/v1/admin/orders/:id/payment-status` | admin | Payment status transition (audited) |
| `GET /api/v1/admin/orders/:id/refund-mark` | admin | The figures behind the *refunded* mark: received, refunded, kept, and what the mark adds (`orders:write`) |
| `DELETE /api/v1/admin/orders/:id/refund-mark` | admin | Withdraws a *refunded* mark set by hand: the order is paid again (`orders:write`, audited) |
| `POST /api/v1/admin/orders/:id/overpayment-returns` | admin | Records that what a customer paid above the lowered amount, or with a second payment, was returned: `amount`, `returnedOn` (`orders:write`, audited) |
| `DELETE /api/v1/admin/orders/:id/overpayment-returns/:returnId` | admin | Withdraws such a record (`orders:write`, audited) |

Server-side code writes an order through `orderCommandPort` (see *Server-side
writes* below).

## Who sees a colleague's order

A buyer sees the orders they placed. Every other order of their Organization —
in the list, on its detail page, and in every action that reads an order as
its source (reorder, clone to a quote request, starting a return or a complaint
from it, its invoices) — needs the
organization permission **View the organization's orders**
(`orders.view_organization`), which this module declares:

| Role | Holds it |
| --- | --- |
| *Administrator* | always (every permission, implicitly) |
| *Member* | no, unless the Organization's administrator grants it to the role |
| a custom role | when the role grants it |

Without the permission a colleague's order answers `404`, exactly as an order
of another Organization does, never `403`. With it the reach is the
Organization; a head-office login with roll-up enabled reaches its subtree as
well — roll-up widens the reach, it never grants the permission.

Starting a return or a complaint from a colleague's order also needs the
`returns` module's **Create returns and complaints** (`returns.create`); the case
is filed in the name of the member who starts it (see the `returns` page).

On the storefront the order list and the order page show a colleague's order to
a member holding the permission exactly as their own. The order page offers
**Request return / complaint** (or **File a complaint**) only to a member whose
role holds `returns.create`.

Reordering and cloning to a quote request are also judged by what they build:
`POST /api/v1/orders/:id/reorder` replaces the active cart and needs
`carts.create`, `POST /api/v1/orders/:id/clone-to-quote` creates a quote request
and needs `quote_requests.create`. The permission is checked before the order
is read, so a member lacking it gets `403 ORGANIZATION_PERMISSION_REQUIRED`
whichever order the id names, and a member holding it then meets the order
scope above. With `quote_requests` switched off its code grants nothing, so the
buyer's clone is refused with that same `403`. The order page offers **Order
again → cart** and **Order again → quote request** only to a member holding the
matching code.

## Which sales channel an order records

An order records one sales channel. Where it comes from depends on who places
the order:

| Surface | The order's channel |
| --- | --- |
| Storefront — `POST /api/v1/orders`, one-click buy | The channel **the request resolved**: `X-Sales-Channel`, `?salesChannel=`, the host map, else the system default |
| Admin order creation — `POST /api/v1/admin/orders` | The channel the operator chose for the order (`salesChannelId` in the body) |
| API key — the external order intake | The channel the key is bound to |

On the storefront the optional `salesChannelId` body field does not choose the
channel. A request that omits it is placed on the resolved channel; one that
sends the resolved channel's id is accepted; one that names a **different**
channel — another one, one that does not exist, or one that is switched off —
is refused with `422 VALIDATION_FAILED` and
`details.code = "order_sales_channel_mismatch"` (the details carry
`requestedSalesChannelId` and `resolvedSalesChannelId`), before anything is
written — the basket is left as it was.

In admin order creation the body's `salesChannelId` is required and has to be
one of the **customer's organization's active sales channels** — the channels
the organization is assigned to and that are switched on. Any other channel —
one assigned only to other organizations, one that is switched off, or one
that does not exist — is refused with `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`
before anything is written, the customer's basket and any new address
included. `POST /api/v1/admin/orders/preview` answers the same, so the screen
is never shown totals for an order it cannot create. There is no fallback: a
request without `salesChannelId` is refused with `400 VALIDATION_FAILED`, never
placed on a default channel. This is the rule a quote request created on a
customer's behalf follows. The ordered products are checked against **that**
channel's assortment, not the one the admin request itself resolved — a
product the chosen channel does not sell is refused with
`404 PRODUCT_NOT_FOUND`, and one it sells is accepted even when the system
default does not sell it. A product outside the chosen channel's assortment is
refused before the customer's basket is touched, so the basket is left as it
was.

The external order API (`POST /api/v1/external/orders`) follows the same rule
for the channel its API key is bound to: that channel has to be one of the
bound organization's active sales channels **when the order is placed**, not
only when the key was issued. A key whose organization was never assigned to
the channel, or was unassigned from it later, is refused with
`422 ORDER_SALES_CHANNEL_NOT_ALLOWED` before anything is written, the service
account's basket included. A bound channel that is switched off is refused
earlier, with `400 INACTIVE_SALES_CHANNEL`.

What is read from an order's channel:

- at placement — the minimum order value (`orders.min_order_value`), the
  candidate warehouses and the channel's fulfilment settings, the order-number
  prefix and suffix, the extra confirmation recipients, and the channel id the
  payment and shipping adapters' validators are given;
- afterwards — the seller details and number sequence of its invoices, the
  language and channel of its order, payment and shipment e-mails, and whether
  it may be reordered (`orders.reorder_enabled`).

**The storefront has to name the channel on the placement request itself.** The
reference storefront forwards `X-Sales-Channel` on order placement, the
order-total preview, one-click buy and "order again as a quote request". One created by an earlier release did not; the steps are in
*Upgrading an instance*.

### What is not tied to the order's channel

- **The basket.** A basket is created on the system-default channel whatever
  channel the buyer is shopping, and three things are answered for the basket's
  channel rather than the order's: whether a product may be added (the
  assortment of the channel the *adding* request resolved — admin order
  creation, above, is the exception), the line prices,
  and the promotions — at checkout exactly as in the cart. On a multi-channel
  instance an order can therefore be recorded on a channel that does not sell
  one of its products, at the default channel's prices, and a promotion
  restricted to a non-default channel does not yet apply to an order placed
  there.
- **The buyer.** Recording the request's channel does not bind a buyer to a
  channel. `X-Sales-Channel` and `?salesChannel=` are sent by the client, and
  nothing restricts which channels a customer or an Organization may order on.

### Upgrading

**An instance with more than one sales channel.** Until this rule, a storefront
order that did not send `salesChannelId` in the body — which is every order
placed through the reference storefront — was recorded on the system-default
channel whichever channel the buyer was on. New orders placed on a non-default
channel's storefront are now recorded on that channel, so everything listed
above is read for it, and they appear under that channel in the order list and
in reports. Existing orders are not rewritten.

**An instance with one sales channel.** A storefront order used to reach the
minimum-order-value check with no channel at all, and a setting read with no
channel answers its platform-wide value. It now arrives with the default
channel's id, so a minimum order value set **for the default channel** rather
than for all channels is enforced at checkout where it was not before. The
payment and shipping adapters' validators are given that channel id too, where
they were given none. An instance that set the minimum platform-wide, or not at
all, sees no change.

## Cart approval at placement

A member whose role lacks *Place orders without approval*
(`carts.order_without_approval`, declared by the Carts module) orders a basket
only once a colleague allowed to approve carts has approved it. Placement asks
the Carts module before anything is reserved or written, reading the basket
owner's role at that moment, and refuses such a basket that is not `approved`
with `409 ORDER_CART_APPROVAL_REQUIRED`;
`details` carries `cartId`, `approvalStatus` and a `code` naming the state:

| `details.code` | Basket | Sentence (English) |
| --- | --- | --- |
| `cart_approval_not_submitted` | never sent for approval, or changed by its owner after the approval | *"Your role requires approval of this cart before it can be ordered. Send it for approval first; a cart changed after it was approved must be sent again."* |
| `cart_approval_pending` | awaiting an approver | *"This cart is awaiting approval by an approver in your organization. You can place the order once it is approved."* |
| `cart_approval_coupon_dropped` | approved, but its coupon no longer counts; the refusal took the coupon off and sent the basket back to its approver | *"A coupon on this cart no longer applies, so the amount to pay no longer includes its discount. The cart is back with your organization's approver; you can place the order once it is approved again."* |
| `cart_approval_rejected` | rejected | *"This cart was rejected by an approver in your organization, so it cannot be ordered."* |

The basket is kept as it was, apart from a coupon that no longer counts. Unaffected: the basket of every member whose role
holds *Place orders without approval* (*Administrator* always does), and orders
placed from a working basket — admin order
creation, one-click buy and the external order API — which do not place the
member's basket.

## A coupon that no longer counts

An order from the customer's own cart whose coupon no longer counts is refused
with `409 ORDER_COUPON_REMOVED`, before anything is reserved or written. The
coupon expired, was withdrawn, is used up, left the sales channel, is meant for another
organization or customer group, or the cart no longer reaches its minimum spend. The refusal takes the coupon off the cart, and
`details` says what happened:

| Field | Value |
| --- | --- |
| `couponCode` | the coupon that came off |
| `reason` | why, as the cart names it (`CouponDropReason`): `expired`, `invalid_code`, `below_min_spend`, `wrong_channel`, `wrong_organization`, `wrong_customer_group`, `usage_limit_reached` |
| `total`, `currency` | what the order costs now, `total` as a decimal string |
| `cartId` | the cart |

The same order placed again goes through at that total. The answer is the same when
another order takes the coupon's last use at the same moment, and on every path
that orders the customer's own cart: the checkout, `POST /api/v1/orders` and
`orderCommandPort.place`. A caller reads the new total, and then places the order
again. An approved cart answers `409 ORDER_CART_APPROVAL_REQUIRED` instead and goes
back to its approver. A coupon that counts and gives nothing here, because another
promotion is better for the buyer, does not stop the order and stays on the cart.

## A total that went up

The order request can say what the buyer was shown: `expectedTotal`, an `amount` as a
decimal string and a `currency`. It is the total to pay, with VAT, delivery and the
payment surcharge, as `POST /api/v1/orders/preview-total` answers it. When the order
costs more by the time it is placed, or is in another currency, it is refused with
`409 ORDER_TOTAL_INCREASED`, before anything is reserved or written. A promotion
ended, or a delivery price rose. `details` carries `expectedTotal`,
`expectedCurrency`, `total`, `currency` and `cartId`. The same request with the new
total goes through. An order that costs less goes through as well.

The storefront's checkout always sends the total its summary shows. After the refusal
the buyer comes back to the checkout and reads the new total there; the order goes
again only when they place it. A request without the field is not compared, so an
integration that does not send it is not affected. `orderCommandPort.place` takes the
field too.

## A cart changed while it is ordered

Before the payment is opened, placement locks the cart and compares it with the
one the order was allowed and priced on: its lines, coupon, payer, approval and
quote. A changed cart is refused with `409 VERSION_CONFLICT`
(`details.code: 'cart_changed'`). Nothing is saved, no payment is started, and the
cart stays as changed. The storefront says so, shows the cart as it is now, and the
buyer can order again.

- **A product added meanwhile** does not stop the order. It goes into the buyer's
  next cart, at the price it was added at; that cart is judged and priced on its own.
- **Two orders from one cart** at the same time give one order and one payment. The
  other is refused with `409 VERSION_CONFLICT` (`details.code: 'cart_ordered'`). The
  storefront says that the order is already placed and links to the buyer's orders.
- **A buyer's or an operator's change made while the payment is being started** waits for the order, at most
  10 seconds. An added product then goes into the next cart. After 10 seconds the
  change is refused with `409 VERSION_CONFLICT` (`details.code: 'cart_busy'`) and
  nothing is saved. Reading the cart never waits.
- **Many orders at the same time** are placed in turn. An order that waited 10 seconds
  is refused with `409 VERSION_CONFLICT` (`details.code: 'checkout_busy'`): nothing was
  ordered or charged, the cart is unchanged, and the buyer can try again.

## What checkout keeps after a refused order

When placement refuses an order, whatever the reason, the storefront keeps what the
buyer chose at checkout: the note, the delivery and payment methods, the pickup point
and a carrier's own delivery details, the delivery and billing addresses, whether
billing is the same as delivery, the invoice company name and tax ID typed for this
order (and, for a personal account, the choice of a company invoice), and the payer
with its billing address. Checkout reopens with them whenever it is opened while they
are kept, from *Try again* or directly. An address the buyer typed is in the address
book by then, so it is selected again and not created a second time. A carrier's pickup point is sent again only with its own
delivery method, and a new choice in the carrier's picker replaces it.

A method, an address or a payer that is no longer offered is not restored: checkout
selects another one, names what is gone and asks the buyer to check the choice. A
payer fixed by the cart or named by a quote stays: the payment method and billing
address kept for it come back, and nothing kept for another payer does. What was kept
for one cart is not used for another.

It is kept by this module, for the buyer's session and Organization only, for one
hour after the refusal. Opening checkout again does not extend the hour and does not
use it up; placing an order clears it. It is never put in the address of a page.
Nothing deletes it early when a buyer's data is anonymised: it expires within the
hour.

## Method allow-lists at placement

An Organization can be restricted to a subset of delivery and payment methods
(see the `organizations` module, *Per-organization commercial scoping*).
Placement and both previews refuse a method outside a non-empty list with
`400 ORDER_DELIVERY_METHOD_UNAVAILABLE` (a delivery method) or
`400 ORDER_PAYMENT_METHOD_UNAVAILABLE` (a payment method), and
`error.details.code` says why:

| `error.details.code` | Also carries | Meaning |
| --- | --- | --- |
| `delivery_method_not_allowed_for_organization` | `deliveryMethodId` | The Organization's delivery allow-list does not contain the chosen method |
| `payment_method_not_allowed_for_organization` | `paymentMethodId` | The Organization's payment allow-list does not contain the chosen method |

- **Where** — `POST /api/v1/orders`, `POST /api/v1/orders/preview-total`,
  `POST /api/v1/admin/orders`, `POST /api/v1/admin/orders/preview`,
  `POST /api/v1/external/orders`, and every other caller of
  `orderPlacementPort.placeOrder`. One-click buy does not reach the refusal: a
  default method the list excludes makes the buyer ineligible
  (`one_click_unavailable`, reason `missing_defaults`).
- **Which Organization** — the one the order is placed for: the signed-in
  buyer's, the one an API key is bound to, or the customer's when an
  administrator creates the order. A request cannot name another.
- **Empty means unrestricted** — an empty list, or no list, allows every active
  method, and the two lists are independent.
- **Nothing is written** — no order, stock reservation or payment, and the
  customer's basket is unchanged. Admin create and the API-key intake check
  before they write the order's lines.
- **Administrators are bound too** — by decision, an order created on a
  customer's behalf honours that customer's Organization allow-lists, and no
  setting exempts it. The create form lists every method; the preview and the
  create answer the refusal above for one the Organization does not allow.
- **When both methods are outside the lists** the delivery method is the one
  reported.
- **When the lists cannot be read** the request answers `500 INTERNAL` and
  nothing is placed, as the two method listings do.

## Methods and the order's sales channel

A delivery or payment method can also be restricted to sales channels (see the
`delivery_methods` and `payment_methods` modules, *Sales channels*). Placement
and both previews refuse a method that is not offered on **the order's** channel
with `400 ORDER_DELIVERY_METHOD_UNAVAILABLE` or `400 ORDER_PAYMENT_METHOD_UNAVAILABLE`,
as above:

| `error.details.code` | Also carries | Meaning |
| --- | --- | --- |
| `delivery_method_not_in_sales_channel` | `deliveryMethodId`, `salesChannelId` | The delivery method is restricted to sales channels and the order's is not one of them |
| `payment_method_not_in_sales_channel` | `paymentMethodId`, `salesChannelId` | The payment method is restricted to sales channels and the order's is not one of them |

- **Where** — the same routes as the allow-lists above. One-click buy does not
  reach the refusal here either: a default method the request's channel does not
  offer makes the buyer ineligible (`one_click_unavailable`, reason
  `missing_defaults`).
- **Which channel** — the one the order records; see *Which sales channel an
  order records* above.
- **No assignment means every channel** — a method assigned to no sales channel
  is offered on all of them.
- **Nothing is written** — as for the allow-lists, and admin create and the
  API-key intake check before they write the order's lines.

### A method that fails both

The two refusals are independent, and on every route the Organization's
allow-lists are asked **before** the order's channel. So a method that is both
outside the Organization's allow-list **and** not offered on the order's channel
is refused with the allow-list code (`…_not_allowed_for_organization`); the
channel code (`…_not_in_sales_channel`) is what a method reports when the
Organization may use it — or has no list — and the channel does not offer it.

Where "the method is active" and the adapter's own validator fall between the
two differs by route:

- **Storefront placement and one-click buy** (`placeOrder`) — allow-lists, then
  the method is active, then its adapter's validator, then the channel.
- **Storefront preview** — allow-lists, then the method is active, then the
  channel; the adapter's validator is not run for a preview.
- **Admin order creation and the API-key intake** — allow-lists and the channel
  are both asked first, before the customer's basket is touched; the order then
  goes through `placeOrder`, which repeats them around the active and adapter
  checks. An inactive method that is also not offered on the channel therefore
  reports the channel code on these two routes, and "not active" on the
  storefront.
- **Admin preview** — allow-lists, then the channel; an inactive method is not
  refused by a preview.

## Status machine (configurable)

The order lifecycle is **admin-configurable**: statuses and allowed
transitions live in the `order_statuses` and `order_status_transitions`
tables, seeded on install with nine defaults — `new` (initial,
non-deletable), `pending`, `paid`, `processing`, `shipment_ready`,
`shipment_sent`, `completed` (terminal), `on_hold`, `cancelled` (terminal) —
plus the predefined edges and the universal `→ on_hold` / `→ cancelled` edges
(and `on_hold → any`). Admins manage them via the
`/api/v1/admin/orders/statuses` + `/transitions` endpoints; the graph is
cached in-process and re-validated on every edit.

A module whose setting names one of these statuses declares the `string` setting with
`referenceSource: 'orders.status'`: the Settings screen then offers the statuses by name, to
administrators holding `orders:read`, instead of asking for a code. A saved code no status has is
kept and shown as *Unknown status* until another one is chosen.

An edit the graph's state refuses has its own code and a sentence in English
and Polish, read in the operator's language. Until issue #627 these were
`VALIDATION_FAILED`; the status is unchanged. The status code travels as
`details.statusCode`, because `details.code` is the slot for a refusal's token.

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `ORDER_STATUS_CODE_TAKEN` | `409` | `POST …/statuses` — another status has the code | `statusCode` |
| `ORDER_STATUS_TERMINAL_HAS_TRANSITIONS` | `409` / `422` | `PATCH …/statuses/:code` marking a status with outgoing transitions terminal (`code` `mark_terminal`), or `PUT …/transitions` adding one from a terminal status (`code` `add_transition`) | `statusCode`, and `outgoingCount` or `toStatusCode` |
| `ORDER_STATUS_NOT_DELETABLE` | `409` | `DELETE …/statuses/:code` of the initial (`code` `initial`) or a system (`code` `system`) status | `statusCode` |
| `ORDER_STATUS_IN_USE` | `409` | `DELETE …/statuses/:code` while orders are in it, or while payment or delivery methods move orders to it (`code` `methods`) | `statusCode`, and `orderCount`, or `methodCount`, `methodCodes` and `references` |

A transition naming a status that does not exist stays `VALIDATION_FAILED`.

### A status a method names

A status a payment method (pending, success or failure) or a delivery method (success or
failure) moves orders to is not deleted (issue #3976). `details.references` lists one entry
per field naming it — `moduleId`, `recordType`, the method's `id`, `code` and `name`, and the
`field` — and the Order statuses screen lists them under the sentence. Choose another status on
those methods first. Inactive methods count too. `orders` imports neither module: each
contributes a reader to the `orderStatusReferenceRegistry` it owns, and a module that is
switched off contributes nothing, so its methods hold no status.

The status a new order starts in is read again when the order is written, so a status deleted
meanwhile, from another server process too, is not used: the order starts in `new`. A delete
and a placement at the same moment cannot both win — one waits for the other, and then either
the order starts in `new` or the delete is refused because an order is in the status.

A payment method whose pending status is final — saved before the save refused one — places
its orders in `new`, not in that status, so they do not skip the steps that move stock and
credit. The method list still warns about it.

`OrderTransitionService.apply()` is the single authoritative state machine:
it rejects transitions with no configured edge or out of a terminal status,
runs veto-capable **before-guards** (`onOrderTransitionGuard`), then emits the
templated events (below). Payment/shipping events drive automatic transitions
to the status the method's `statusOn*` column names — one of the configured
statuses, which `OrderReadPort.listStatusDefinitions()` lists in lifecycle order
for the method forms; `payment_status` is retained as a derived/secondary field.

When such a move cannot be made — the status no longer exists, or no configured
path leads there from the order's status — the order stays where it is and an
internal note is added to its history, naming the status, the method and the
status the order stays in. It is written once per order, source, target and
starting status, never when the order is already past the target or in a
terminal status, and never shown to the buyer or sent by e-mail.

An order whose total is 0 is placed with the success status of its payment method already written, so
no before-guard is asked about that first step (issue #3575).

## Payment status transitions

The payment status is the order's money axis, separate from the configurable
lifecycle above. Its values are fixed — `awaiting_payment`, `deferred`, `paid`,
`failed`, `refunded` — and so is what may follow what. The graph is
`PAYMENT_STATUS_TRANSITIONS` in `@endora-commerce/contracts`, and
`paymentStatusTargets(from, actor)` answers where an order may go next. It is
not configurable.

Two actors move it: an **operator** through
`POST /api/v1/admin/orders/:id/payment-status`, and **settlement** — the
`payments` module recording what a payment gateway reported.

| From \ to | `paid` | `refunded` | `failed` |
| --- | --- | --- | --- |
| `awaiting_payment` | operator, settlement | refused | settlement |
| `failed` | operator, settlement | refused | no change |
| `deferred` | operator, settlement | refused | refused |
| `paid` | no change | operator, settlement | refused |
| `refunded` | refused | no change | refused |

- `awaiting_payment` and `deferred` are set when the order is placed (`deferred`
  for an order placed against a credit limit) and are never reached later.
- `refunded` is final: no move of this graph leaves it. A mark an operator set
  by hand is withdrawn instead (*The refunded mark*, below).
- Only a paid order can be refunded.
- `failed` is set only by settlement, when a gateway declines a payment. The
  operator route accepts only `paid` and `refunded`; any other value is `400`
  `VALIDATION_FAILED`.
- Marking an order with the payment status it already has answers `200`,
  changes nothing, writes no audit entry and owes no follow-up — so marking a
  credit-limit order paid twice gives its credit back once.

A move outside the graph is refused with `409`
`ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`, in the operator's language, and
writes nothing. An order outside the caller's scope is `404` first, so a
refusal never confirms that such an order exists.

| `details.code` | When | Other `details` |
| --- | --- | --- |
| `payment_refunded` | The order is refunded, so its payment status can no longer change | `from`, `to` |
| `payment_not_paid` | `refunded` was asked for an order that was never paid | `from`, `to` |
| `payment_not_refunded` | The mark was to be withdrawn from an order that is not refunded | `from`, `to` |
| `payment_refund_recorded` | The mark was to be withdrawn, but a payment of the order was refunded in full | `from`, `to` |

Settlement follows the same graph through `orderPaymentStatusApplyPort`, whose
answer carries `outcome` — `applied`, `unchanged` or `refused`. A refused move is
an answer, not an error: the payment is still recorded, and the order keeps its
payment status. The admin order page's "Change…" dialog offers exactly the
operator's targets; for a refunded order it offers none.

### The amount to pay after a return

A return of an unpaid order may be settled without a payout; it then lowers what the customer has
to pay (see *An order with no recorded payment* on the `returns` page). The order keeps its total. Until it is
paid, its page shows *Lowered by returns* and *Amount to pay* under it, and the dialog that marks it as paid says how much has
to arrive. An organization that pays for the order sees the lowered amount too. Other
modules read it from the `orderAmountDueReadPort` port. With `returns` switched off, the order shows its full
total only.

A payment opened before the return can still take the full total. The order page then says how much the customer
paid and how much is **owed to them**. Return it outside the platform, and record it there:

- the form proposes the whole amount owed. A lower one leaves the rest owed; a higher one, or a day that has not
  come yet, is refused (`409 ORDER_OVERPAYMENT_RETURN_REFUSED`, `details.code` `more_than_owed`, `future_date`, or
  `nothing_owed` when the order owes nothing);
- the record counts as given back on an invoice issued afterwards and in the figures of the *refunded* mark. When
  the payment provider reports a refund of the same difference, that refund is counted and the record only for the
  rest, so the money is counted once;
- a record made by mistake is withdrawn, and the amount is owed again. Both are in the order's history
  (`order.overpayment_return.record`, `order.overpayment_return.withdraw`).

An order that an operator marked as paid shows nothing owed: nobody recorded how much arrived.

Before an unpaid order is marked as paid, the dialog also lists the money a payment provider reported that was not
booked, because it differs from the amount due.

### The refunded mark

An operator who marks an order **refunded** states that the whole amount
received was given back. No money moves. A VAT invoice not issued yet may be
refused on the strength of it (see the `invoices` page), so the dialog shows,
before the mark is confirmed:

- what was received: the captured payments, or the order's total when a person
  recorded it as paid, less what returns took off the amount to pay or off a debt on a
  credit limit;
- what was refunded so far: by the payment gateway, and by settled returns once
  their transfer is confirmed, each refund once;
- what a return kept, as damages and as a fee;
- what the mark records as refunded beyond that.

It warns when a return kept part of the money, and when goods were sent (the
order's status is *Shipment Sent* or *Completed*, or a return was settled) and
not all of them came back. A shop with a status of its own for sent goods gets
the figures and the first warning only. The warnings do not block the mark. The
same figures are answered by `GET /api/v1/admin/orders/:id/refund-mark`. With
`payments` or `returns` switched off, they leave out what that module recorded.

A mark set by mistake is **withdrawn** on the order page, by whoever may set it
(`orders:write`). The order is paid again, the history records who withdrew it
(`order.refund_mark_withdraw`), and `order.payment_status_changed.v1` is
announced with `from: refunded`, `to: paid`. No credit is released or taken. The
mark can be set again afterwards.

An order whose payment was **refunded in full through the gateway** carries no
mark of an operator's, so there is nothing to withdraw: `409`
`payment_refund_recorded`, and the page offers no button. With `payments`
switched off that record cannot be asked, and the withdrawal is allowed.

## What a transition owes: follow-ups

Cancelling an order gives back what the order was holding: its **stock
allocations**, and — for an order placed against a credit limit — its **credit
reservation**. Marking such an order paid gives back the credit reservation.
When an order enters a sent status from a status that is not sent, its pieces
are **taken off the stock** (`stock.consume`). These are the transition's
*follow-ups*.

**A sent order gives no stock back.** Cancelling an order whose pieces were
taken off — also one moved back from sent first — gives nothing back, and the
cancel dialog lists what to add back by hand when the parcel returns. An order
in a sent status whose pieces were never taken off — sent before the upgrade,
created straight in a sent status, or sent while the switch was off — is
released on cancel, as before, and its dialog says in one sentence to check
the stock afterwards. Which status counts as sent, the ERP case and the switch
that turns this off are described by the Inventory module's page, under
*When the stock goes down*. The two settings,
**Order status in which the goods are sent** and **Take sent pieces off the
stock**, are this module's. The admin order response of such an order carries
`stockOnCancel`, the order lines and pieces concerned.

A follow-up is recorded **in the same transaction as the status**, as a row in
`order_transition_effects`, and is run immediately afterwards, in the same
request. So in the ordinary case the stock and the credit are released by the
time the caller is answered. What changed is what happens when a release cannot
complete:

- **The transition is still applied, and the caller is told so.** Every refusal
  — an unknown status, no configured edge, a terminal source, a guard's veto —
  is decided before anything is written. Once the status is committed nothing
  can turn the answer into an error.
- **The release is retried until it completes.** A background sweep runs every
  minute and attempts every outstanding follow-up that is due, backing off from
  one minute up to one hour between attempts. There is no "gave up" state; from
  the fifth failure on, each further failure is logged at `warn` with the order
  id, the release and the last error.
- **Even the response cannot turn it into an error.** If the order cannot be
  read back for the response body after the commit, `POST
  /api/v1/admin/orders/:id/status`, `POST /api/v1/admin/orders/:id/payment-status`
  and `POST /api/v1/orders/:id/cancel` answer `200` with
  `{ data: { id, businessId, status, paymentStatus }, meta: { partial: true } }`
  (`orderCommittedWritePartialResponseSchema` in `@endora-commerce/contracts`).
  Check `meta.partial` before treating `data` as a whole order, and read the
  order again if the rest is needed.
- **Follow-ups are independent.** A credit release that fails does not keep the
  stock held, and the other way round.
- **The status events are always emitted** after the commit, whatever happened
  to the releases.

Repeating a transition to the status an order already has is a no-op, and that
is safe: what the status owes is recorded beside it and will run.

### With `inventory` or `credit_limits` switched off

A follow-up whose owning module is switched off **waits**. Nothing of that
module's is written while it is off, the wait is not counted as a failed
attempt, and the release runs within one sweep (a minute) of the module being
switched back on.

- With `inventory` off, a cancelled order keeps its allocations until the
  module returns, and a sent order's pieces are taken off then. A cancellation
  waiting behind a take-off of the same order never gives the pieces back.
- With `credit_limits` off, an order placed on credit can still be cancelled or
  marked paid; its reservation is released when the module returns. Placing a
  new order against a credit limit is still refused while the module is off.

### On the order page

The admin order page shows a notice while an order has follow-ups outstanding:
which release, whether it is waiting for a module, and how many attempts have
failed. The admin order response carries the same information as
`pendingEffects` — present only when something is outstanding, and never on the
buyer-facing order responses. While the Inventory module is off, a sent order's
taking-off of its pieces waits for the module without being shown: it is no
work outstanding until the module is back, and the cancel dialog then names no
stock either.

### Repairing orders stranded by an earlier version

Before follow-ups were recorded, a release that failed or was refused could
leave an order cancelled (or paid) while still holding stock or credit, with
nothing able to release it afterwards. Those orders have no follow-up row. An
operator command finds and repairs them. Run it in the root of your instance:

```bash
# List what would be released. Writes nothing.
pnpm run cli orders transition-effects-repair

# Release it.
pnpm run cli orders transition-effects-repair --apply
```

In a checkout of the Endora Commerce repository the same command is
`pnpm --filter backend run cli orders transition-effects-repair`, with the same
options. That form does nothing in an instance: the backend member there has
another name, so pnpm prints `No projects matched the filters` and exits `0`
without running the command.

The dry run prints every order found holding stock allocations or an active
credit reservation it should have given back, with what each holds. `--apply`
records the releases through the same follow-up mechanism, attempts them at
once, and writes one audit entry per page of orders; anything that does not
complete is retried by the sweep. Running it again finds nothing left.

The repair also finds paid credit-limit orders with active credit reservations
but no `credit.release` follow-up row. Run the dry run first to review these
orders, then use `--apply` to record and attempt the missing releases.

**Run the dry run once after upgrading**, and read the list before applying it:
a release changes reserved-stock counters and available credit. The repair
never runs by itself.

**What the dry run cannot show.** It lists what each order's own rows say the
order holds. If somebody has already corrected a stock counter by hand for one
of those orders, the order is still listed — its allocation row is unreleased —
and applying it lowers the counter a second time, so less stock is reserved than
live orders actually hold (the counter is never driven below zero, which hides
the error rather than preventing it). Leave such an order out, or repair only
the orders you name; both options take the order id the list prints in
brackets and may be repeated:

```bash
pnpm run cli orders transition-effects-repair --apply --except=<order id>
pnpm run cli orders transition-effects-repair --apply --order=<order id>
```

If `inventory` or `credit_limits` is switched off, the command cannot ask that
module what orders hold. It says so, repairs the rest, and should be run again
once the module is back on.

## Entities

`Order`, `OrderItem`, `Payment`, `OrderStatus`,
`OrderStatusTransition`, `OrderTransitionEffect`, `OrderComment`,
`OrderListSavedView`, `OrderItemGroup` (an order's line groups — see *Line
groups*), `OrderExternalReference` (see *External system references*), and the
`organizations.order_confirmation_emails` column (owned by `organizations`,
read via a port). `OrderItem` snapshots the product + variant + unit price +
tax rate at placement so historical orders survive pricing / catalog changes.
The order keeps the names of its delivery and payment method the same way, in
the language it was placed in; a method with no name in that language gives its
`default` name, then the English one, then any other, as at checkout.
It also copies the cart line's `price_source` — `agreed`, `base`, `catalogue`,
`buyer` or `sale`, the price-book step (or the quote agreement) that priced the
line — into `order_items.price_source`; the column is stored for reporting and
for a later promotions rule, and is not part of the order API's answer.

### The variant of a line {#line-variant}

A line of a product sold in variants says which variant was ordered:

| Field | What it holds |
| --- | --- |
| `productSnapshot.sku`, `productSnapshot.name` | The product's, as before |
| `variantId` | The variant ordered |
| `variantSnapshot` | `{ sku, label }` the variant had when the order was placed, for example `Colour: Red · Size: M`; `null` for a product without variants and on an order placed before the variant was recorded |
| `variantCurrent` | Only in the reply with one order's details, and only on a line that names a variant and recorded none: `{ sku, label }` the variant has **today**, or `null` when it was deleted. Nothing is written to the order |

The label lists the variant's attributes in the order of the product's attribute
set, with the names of its options. It is kept in every language of the order's
channel, and `variantSnapshot.label` is in the language of the order. A variant
renamed or deleted later does not change it.

The order's screens in the shop and in the admin show the label and the
variant's SKU; on an older order they show the present ones and say so. In the
order confirmation e-mail each line's name ends with the label and its SKU is
the variant's; a template of your own can print them apart, as `productName`,
`productSku` and `variantLabel` of each item of `order.items`. An invoice and a
return name the line in the same way. The
`order.*` events and webhooks carry no lines, and neither does a shipment.

## Events emitted

`order.created.v1`, `order.status_changed.v1`, `order.cancelled.v1`. A
cancellation is announced as `order.status_changed.v1` with the new status and,
after it, as `order.cancelled.v1` — carrying `orderId`, `organizationId`,
`salesChannelId`, the status it was cancelled `from`, the `actor`, the `reason`
and the `businessId` — once the cancelling write has committed, whichever path
cancelled the order. `order.cancelled.v1` is internal to the event bus: outbound
webhooks deliver a cancellation as `order.status_changed.v1`. Each
transition X→Y additionally emits four **templated** events (built by
`events/order-status-events.ts`):
`order.status.from_<x>_to_<y>.before`, `order.status.from_<x>.before`
(synchronous, veto-capable) and `order.status.from_<x>_to_<y>.after`,
`order.status.to_<y>.after` (post-commit, isolated).

`order.payment_status_changed.v1` announces an operator's change of the
payment status — *Change…* on the order screen, `POST
/api/v1/admin/orders/:id/payment-status`, or `orderCommandPort.applyPaymentStatus`
— once the change has committed. It carries `orderId`, `organizationId`,
`salesChannelId`, the payment status `from` and `to`, and `actor`: `admin`, or
`system` for a change made by anything else, an API key or a background job. A request for the status the
order already has, and a refused change, announce nothing. A payment recorded
by a payment gateway is not announced here: the Payments module's own events
say it. Like `order.cancelled.v1`, it is internal to the event bus.

`order.created.v1` carries `orderId` and `organizationId`. For an order an
administrator created with an `origin` (see *Create on behalf* below) it also
carries that `origin`, unchanged; for every other order the key is absent.
The value travels wherever the event does — an outbound webhook subscribed to
`order.created.v1` receives it in the payload.

`order.created.v1` is emitted after the placement has committed, on every
placement path: a subscriber can read the order it names, and a placement
that fails announces nothing.

## Admin operations

- **Create on behalf** — `POST /api/v1/admin/orders` builds the customer's cart
  from admin-entered items and runs on-behalf `placeOrder`; the customer is
  emailed to pay it. The request may carry an optional
  `origin: { type, id }` saying where the order is being created from — `type`
  a lower-case identifier of the sender's own (letters, digits, underscores),
  `id` a UUID. The module validates the shape and hands the value on, unread,
  on `order.created.v1`: it is not stored, not returned and changes nothing
  about the order. A module that recognises the `type` may act on it — the CRM
  module links such an order to the opportunity it was created from. Only this
  request accepts it; a storefront placement cannot set one. The create screen
  (`/orders/new`) reads the same from its query string when another screen
  opens it — `originType`, `originId`, plus `organizationId`,
  `customerAccountId` and `salesChannelId` to preselect, and `returnTo`, a path
  inside the Admin UI to go back to once the order exists.
- **List** — `GET /api/v1/admin/orders` server-side filter/sort/search +
  per-status counts. The search (`q`) matches the order number, the
  Organization's name, the customer, and an external system's reference for the
  order (see *External system references*); `GET …/export` streams CSV; saved views via
  `…/list-views` — see *Saved views* below.
- **Bulk** — `POST …/bulk/status` (eligible orders move; skipped reported with
  reason — a skipped order has not moved) and `…/bulk/print-invoices`.
- **Comments** — admin/customer `…/:id/comments` with customer-visibility +
  notify flags; closed on terminal orders (`409 ORDER_COMMENTS_CLOSED`). Since
  0.113.0 every comment, the buyer's included, is recorded in the audit log as
  `order.comment.add` — the comment's id and its two flags, never its text. The platform also writes internal
  **system notes** here for custom-field values not carried into the order —
  see *The system note* below.
- **Reorder** — `…/:id/reorder` rebuilds the cart (gated by
  `orders.reorder_enabled`); **clone-to-quote** — `…/:id/clone-to-quote` (an
  order with no lines is `409 ORDER_CLONE_NO_LINES`; with `quote_requests` absent,
  the buyer's clone is refused `403 ORGANIZATION_PERMISSION_REQUIRED` and the
  operator's `503 MODULE_DISABLED`).
  A line of a product sold in variants needs a variant the product still has. A reorder and a buyer's copy leave out a line
  without one and name it in `unavailableItems` (`variant_required`,
  `variant_unavailable`); the order page says which products were left out and why
  before it leads on. A buyer's copy with no line left is refused with the same
  codes as a new request. An operator's copy keeps such a line, and the quote
  cannot be shared until its variant is set. A reorder also answers `addedCount`,
  the number of lines now in the cart.

### The Create order screen

**The sales channel is chosen among the customer's organization's active
sales channels.** The **Sales channel** field offers nothing until a customer is
chosen; it then offers exactly the channels the server accepts — never another
active channel, nor an inactive one the organization is assigned to. The only
channel is preselected; with several the operator chooses. A `salesChannelId`
in the query string is preselected only when it is one of them, and dropped
otherwise. Choosing a customer of another organization clears the choice. When
the organization has no active sales channel the screen says so and **Create
order** stays disabled until it is assigned to one; when its channels cannot be
read the screen says so with a **Retry** button, and nothing can be sent.

**Items and the order summary appear once the customer and the sales channel
are chosen.** They are the two inputs pricing needs; the payment method, the
delivery method and the addresses do not gate anything. Until both are set, one
hint names what is still missing. Clearing either field hides both sections
again without discarding the lines, which come back when the field is set. A
screen opened with `customerAccountId` and `salesChannelId` in its query string
shows **Items** as soon as the organization's channels are read and the named
one is among them.

**Products are added in two ways.**

- **Browse products** opens the admin's shared product browser on the
  **Active** tab: the catalogue in pages, with status tabs and their counts, a
  type filter and a search by SKU, slug or name. The selection survives page,
  page-size and filter changes, and **Add N** adds every ticked product as a
  line of quantity 1 — at most 200 in one step. Grouped and bundle parents,
  and draft and inactive products, are listed with their reason and cannot be
  ticked. A product already on the order can be added again: it becomes a line
  of its own (for instance in another group).
- **Quick add by name or SKU**, beside it, appends one product under the same
  rules.

Both are disabled, each with a hint, for an operator without `catalog:read`.

A line of a product sold in variants asks for the **variant**, and none is
chosen in advance: **Create order** stays disabled until every such line has one.
An order sent without it — here or through the API — is refused with
`422 PRODUCT_VARIANT_REQUIRED`, and one with a variant the product does not have
with `422 PRODUCT_VARIANT_NOT_FOUND`, before anything is written.

Each line shows the product's name and SKU, an editable quantity, the unit
price, the line total and a remove action. Changing a quantity, the customer,
the sales channel, the delivery method or the payment method prices the lines
again through `POST /api/v1/admin/orders/preview` (`orders:write`). A quantity
that is not a whole number of 1 or more marks the line, keeps it out of the
preview and blocks **Create order**.

**A line the preview cannot price shows why, and blocks Create order until it
is removed or the cause is fixed.** Each unavailable line carries exactly one
code — the first that applies, in this order — and shows one reason:

| Preview code | Line reason | What to change |
| --- | --- | --- |
| `PRODUCT_NOT_FOUND` | *No price* | The product is no longer in the catalogue: remove the line. |
| `PRODUCT_ARCHIVED` | *Archived product* | The product is archived: restore it in the catalogue, or remove the line. |
| `PRODUCT_NOT_VISIBLE_TO_CUSTOMER` | *The customer cannot see this product* | The product's visibility or its allowed organizations exclude the customer's Organization: change them on the product in the catalogue, choose another customer, or remove the line. |
| `PRODUCT_NOT_IN_SALES_CHANNEL` | *Not in this sales channel's assortment* | Choose a sales channel whose assortment holds the product, add the product to this channel's assortment, or remove the line. |
| `QUOTE_ONLY` | *No price* | The customer's price for the product is quote-only: remove the line, or create a quote request instead. |
| `UNPRICED` | *No price* | No price book prices the product for this customer, channel and currency — not even a base price: set a base price, remove the line, or create a quote request instead. |
| `BELOW_MINIMUM_QUANTITY` | *Below the minimum of N pcs* | The product's total on the order is below its minimum order quantity: raise the quantity, or remove the line. |

`BELOW_MINIMUM_QUANTITY` carries the `minimum` and is judged only over the
lines that passed the checks above it, summing each product's lines. The lines
are priced from the price books exactly as the customer's basket would price
them — one batched resolution for every line, at each line's own quantity and
variant — so the order created is charged what the preview showed. A
code the screen does not know is shown as *No price* as well. The other lines
keep their prices and the summary counts only the priced ones. The preview
checks the assortment of exactly the sales channel the request names; a
`salesChannelId` that names no channel is refused with `404 NOT_FOUND`, and the
screen shows *Could not calculate prices* without marking any line. A
soft-deleted product is `PRODUCT_NOT_FOUND`, as creating the order answers it
(`404 PRODUCT_NOT_FOUND`). An archived product is `PRODUCT_ARCHIVED` whoever
may see it and whichever channel is chosen, and creating the order refuses it
with `409 PRODUCT_ARCHIVED` (*Product is archived.*), naming the archived
products in `details.productIds` and writing nothing — the reason an
operator's quote request gives. The order created is exactly the
lines and quantities on screen, in the `POST /api/v1/admin/orders`
payload.

**A product outside the operator's visibility category.** While the product
visibility rules module is on, the preview and the create refuse a restricted
administrator's line whose product they do not see with
`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`: the screen marks the line *Outside
your visibility category. Remove this line to continue.*, shows the message
once, and keeps **Create order** disabled until the line is removed, with the
reason *Remove the marked lines to continue.* under it; nothing is created. The
module's own page describes who is restricted.

**At most 200 lines.** `POST /api/v1/admin/orders` and
`POST /api/v1/admin/orders/preview` refuse more than 200 items as their first
step, with `422 VALIDATION_FAILED` and `details: { code: 'too_many_items',
maximum: 200 }`, before any line is evaluated. Create order also refuses a
request in which a product's total is below its minimum, with the minimum
error and `details.lines[]` keyed by the item's `index`.

**Line groups.** The screen's items can be sorted into named groups — *Add
group*, rename, delete, drag and drop, the keyboard and each line's *Move to
group* menu, exactly as on a quote request's *Modify* tab; a group's own *Add
product* adds to that group, anything else to *Ungrouped*. Each group shows its
item count, net, VAT and gross next to the live price summary; for that the
preview answers each priced line's `taxRate` (a fraction, `0.23`, from the
same authority as the summary's tax total; absent on a line it cannot price),
and a group's VAT is the sum of net × rate over its lines. Moving a line between groups does not price the order again. Every
group needs a name before **Create order** enables. See *Line groups* below for
what the order keeps.

**Split line.** A line of quantity 2 or more has a *Split line* button beside
*Move to group*. It asks for the quantity to move to a new line (from 1 to the
line's quantity minus 1) and the group of the new line — the line's own by
default — and adds a line of the same product with that quantity, reducing the
original. This is how one product goes into two groups: for example 5 pieces in
*Hall A* and 3 in *Hall B*. Each line is priced at its own quantity.

**Custom fields.** With `custom_fields:read` the screen shows the order's custom
fields, and their values are sent as `customFieldValues`. `POST
/api/v1/admin/orders` checks them with the administrator's rules before the
working basket or any address is written, and enforces every `required` order
field even when the request sends no values; a refusal is
`422 CUSTOM_FIELD_VALUE_INVALID` (`details` entries `{ path, issue }`), shown at
the field it names, and no order is created. The values are written with the
order, over any carried from a quote request, and the `order.place_on_behalf`
audit entry names their keys (`changedCustomFields`), never their values.

## Custom-field values carried into an order

An order can receive custom-field values from the record it came from, for every field whose
**Carry value to Order** option is on (set on **Custom fields**; the rules — same key, compatible
type and options, the audience rule — are on that module's page). Only an empty order field is
filled, and only once.

- **From a quote request, at placement.** When the customer places an order from the basket filled
  by ordering an accepted quote request, and the order records that quote request (the same rules
  that decide whether it does: the request still approved, used by no other order, in the
  customer's organization, at least one agreed line still in the basket), the request's values —
  as they are at that moment — are written with the order itself. They are part of its creation,
  not a later edit. Nothing is carried when the order does not record a quote request, or while
  the Quote Requests module is switched off.
- **From a sales opportunity.** An order an administrator creates from an opportunity (**Create
  order** on its *Links* tab) receives the opportunity's values once the CRM module has linked it
  to that opportunity, in a separate change attributed to the **system**; the order's creation
  stays attributed to the administrator. An order linked to an opportunity by hand receives nothing.
- **Not the other way.** Cloning an order into a quote request carries no value.
- **Nothing fails.** A value that cannot be carried is skipped, and the order is placed or linked
  all the same.

For an order placed on a customer's behalf, the `order.place_on_behalf` audit entry lists the
carried keys as `carriedCustomFieldKeys`, and so does the `order.place` entry of a customer's own
order. The carried values are on the order from the start, so subscribers of `order.created.v1`
read them.

**What the audit log holds.** The platform audit log is read by everybody holding
`audit_log:read`, whichever organizations they may see, so an order's entries carry names and
structure, never its values. The custom-field change (`order.custom_fields.update`) and the carry
from an opportunity (`order.custom_fields.carry`) name the keys that changed as
`changedCustomFields`, without their values. None of `order.place`, `order.place_on_behalf` and
`order.place_via_api_key` records the order's total, currency, organization or customer. The order
itself holds the values.

### The system note

When a value is skipped, the order's **Comments** tab holds one note by **System** for that
placement or link, marked *Internal*: *Not carried from quote request …:* or *Not carried from
sales opportunity …:*, followed by one line per skipped field — the name of the field it came from, as it
read when it was skipped, and the reason (no such field on the order, a different type, a field visible to
customers fed by an internal one, a value the field does not accept). Anybody who can open the
order can read it; it shows no value.

The note is never shown to the customer — not in the storefront and not on the customer's comments
endpoint — and sends no notification. It has no author: `systemNote` on the admin comment reply
(`GET /api/v1/admin/orders/:id/comments`) holds its structure — `kind`
(`custom_field_carry_skipped`), `source` (`entityType`, `recordId`, `reference`) and `skipped`
(`key`, `reason`, `label`) — and `body` holds an English sentence for any reader that does not
translate it. Every other comment answers `systemNote: null`.

## Custom-field filters

An order custom field whose **Use as list filter** option is on (set on **Custom fields**) is
offered as a filter behind the order list's **More filters**, labelled in your language: the text it
contains, a number or date range, yes or no, or one or more options. An order without a value for
the field never matches. Each custom-field filter is shown as a removable chip beside the other
active filters, narrows the total and every page, and returns the list to its first page when it
changes. The filters are in the page address, so a filtered list can be bookmarked or shared, and
the **CSV export** exports the same orders.

If the address names a filter that is no longer available — its option was switched off or the
field deleted — the list says so by the field's name and offers **Remove this filter**; the CSV
export is not offered until it is removed. API callers send the filters as `customFieldFilters` on
`GET /api/v1/admin/orders` and `GET /api/v1/admin/orders/export`, and read the offered fields
from `GET /api/v1/admin/orders/custom-field-filters` (`orders:read`). An inverted range (`min` above `max`, `from` after `to`) or an operator that does not apply to the field's type answers `400` `VALIDATION_FAILED`.

## Saved views

A saved view is a named set of order-list filters that an admin can apply again
with one selection.

### Using saved views

The order list's toolbar carries a **Saved views** selector, whose first entry
is **— Select a view —**, and two buttons beside it: **Save view** and
**Delete view**.

- **What a view remembers.** Every filter on the order list — status, payment
  status, sales channel, payment method, delivery method, the date range, the
  search text, the organization and customer names, the total range and the
  custom-field filters — plus the sort and the visible columns. A custom-field
  filter that is no longer available when the view is loaded is dropped, with a
  notice naming it, and the rest of the view loads. Choosing a view replaces all of them with
  the view's values: a filter the view does not hold is cleared, anything you
  had changed and not saved is discarded, and the list goes back to its first
  page.
- **Saving.** **Save view** opens one dialog with a **Name** field and a
  **Share with every admin who can open this list** checkbox. The checkbox
  starts unchecked, so a new view is private unless you tick it. The name is
  required, leading and trailing spaces are removed, and it can be at most 160
  characters long. Problems are shown on the field and nothing is sent until
  they are fixed; a refusal from the server is shown inside the dialog, which
  stays open with what you typed.
- **Private or shared.** A private view is listed only for you. A shared view
  is listed for every admin who can open the order list, with **(shared)** after
  its name. The selector does not show who saved a shared view.
- **One name per admin.** You cannot hold two views on this list whose names
  differ only in letter case or in surrounding spaces. The dialog answers
  **You already have a view with this name.** before sending anything, and the
  server refuses the name as well. Accented letters are different letters:
  *Zamówienia* and *Zamowienia* are two names. Names other admins use, and names
  used on the product or quote request list, do not count. Views whose names
  already clashed before this rule existed were kept as they are.
- **Deleting.** **Delete view** is enabled only when the selected view is one
  you may delete. It asks for confirmation and names the view —
  **Delete the view “…”?** — and for a shared view adds that it will disappear
  for every admin who can open this list. Nothing is deleted until you press
  **Delete**.
- **Who may delete or change a shared view.** Its owner, or **any admin whose
  role is not `sales_representative`** — not only the `platform_admin` role: a
  custom role counts as well. **Such a deletion or change leaves no audit
  trail**: saved views are not written to the audit log. Decide which roles you
  grant with that in mind before your team relies on shared views. A sales
  representative can delete only their own views, and nobody can see or delete
  another admin's private view.
- **Only save, load and delete.** The Admin UI does not rename a view, change
  whether it is shared, or overwrite it with the current filters; save a new
  view and delete the old one instead. There is no limit on the number of
  views.

### Saved views API

| Method and path | Answers |
| --- | --- |
| `GET /api/v1/admin/orders/list-views` | `200` — the caller's own views plus every shared view, ordered by name |
| `POST /api/v1/admin/orders/list-views` | `201` — the created view |
| `PATCH /api/v1/admin/orders/list-views/:id` | `200` — the modified view; any of `name`, `shared`, `filters`, `sort`, `visibleColumns`. The Admin UI does not call it. A body that changes nothing — empty, or every value as stored — writes nothing, logs nothing and answers the current view |
| `DELETE /api/v1/admin/orders/list-views/:id` | `200` — `{ data: { deleted: <id> } }` |

- **Gate.** All four routes are gated by `orders:read`; there is no separate
  permission code. A request without an admin actor is refused with
  `401 UNAUTHORIZED`.
- **Body.** `name` (trimmed, 1–160 characters, no Unicode control or format
  characters), `shared` (boolean), `filters` (an object, at most 8192 bytes as
  UTF-8 JSON), `sort` (`{ field, dir }`, `field` at most 64 characters, `dir`
  `asc` or `desc`; required on create) and an optional `visibleColumns` (at most
  64 ids of at most 64 characters each, or `null` for the default columns).
  Anything outside those bounds is `400 VALIDATION_FAILED`. The shapes are
  `createOrderSavedViewRequestSchema` and `updateOrderSavedViewRequestSchema` in
  `@endora-commerce/contracts`.
- **Two caller-relative flags.** Every view in a response carries
  `ownedByCaller` and `canModify` — `true` when the caller owns the view, or
  the view is shared and the caller is a platform admin in the sense below. The
  Admin UI enables **Delete view** from `canModify`, and before saving runs a
  best-effort duplicate-name pre-check against the listed views with
  `ownedByCaller`. The server's `lower(btrim(name))` comparison is
  authoritative: a name the pre-check lets through can still be refused with
  `409`.
- **Platform admin, for saved views,** is an admin whose request tenant context
  has `mode === 'all'` — every role except `sales_representative`. The order,
  product and quote request lists derive it the same way, and it fails closed:
  an admin whose reach cannot be resolved is not a platform admin.
- **Refusals.** An absent view, or another admin's private view, is
  `404 NOT_FOUND` — the two are indistinguishable. A shared view the caller
  neither owns nor may modify as a platform admin is `403 FORBIDDEN`. A name
  whose key the view's owner already uses on this list is
  `409 ORDER_SAVED_VIEW_NAME_TAKEN`, *"You already have a saved view with this
  name on the order list. Choose a different name."*, in the request's
  language.
- **The name key** is the name trimmed and lower-cased, compared as
  `lower(btrim(name))` in PostgreSQL — no accent folding. The rule binds the
  view's **owner**: a platform admin renaming a colleague's shared view is
  refused when the colleague already uses that key. Creating a view and
  changing a name's key take a transaction-scoped advisory lock keyed on the
  owner, so two concurrent saves under one name leave exactly one view. Rows in
  `order_list_saved_views` that already shared a key were left alone; the rule
  applies to writes only, and a stored name may be longer than the write rule
  allows.
- **No audit.** Saved views are personal UI configuration and do not run
  through the Command Bus. When an admin modifies or deletes a view they do not
  own, the service writes one `info` log record:
  `{ event: 'saved_view.updated' | 'saved_view.deleted', list: 'order_list_saved_views', viewId, ownerAdminUserId, actorAdminUserId }`.
  That log line is the only trace.
- **Storage.** `order_list_saved_views` (`OrderListSavedView`) is
  platform-global, not organization-scoped: it holds filter values, never list
  results, and every list read after a view is applied runs under the loader's
  own scope.

## An order placed from an accepted quote request

An order placed from the basket an accepted quote request filled records that
quote request in `sourceQuoteRequestId` (`orders.source_quote_request_id`). The
Quote Requests module completes the quote request when it sees such an order,
and other modules read the field to tell which order a quote request became.
The column has a partial index over the orders that name a quote request
(`orders_source_quote_request_id_index`), which placement and the quote
module's share read under their lock.

The basket only carries a claim, and placement checks it against the quote
request as it is at that moment. The order records the quote request when all
four hold:

- the quote request belongs to the **same organization** as the order;
- it is still `Approved` — not canceled, expired or already completed;
- **no other order records it already** — when two people of one organization
  each turned the same quote request into a basket, the first order placed is
  the quote request's and the second is an ordinary order;
- the basket still holds at least one of its lines — the same product and
  variant at the agreed unit price.

Otherwise the order is placed all the same and records nothing; the refusal is
logged, never shown to the buyer. No request body carries the field: the
storefront, the admin create-order screen and the external order API cannot
name a quote request.

**The agreed prices are a different question, and that one can refuse the
order.** Before anything is reserved or written, placement checks every basket
line still priced at a quote's agreement (still at the agreed quantity) against
that quote as it is now, and refuses with `410 QUOTE_VALIDITY_ENDED` when the
quote's validity date has passed (`details.code` `lapsed`), when it no longer
applies — re-opened, canceled, expired or gone (`withdrawn`) — when it was
replaced by a newer quote (`superseded`), or when the Quote Requests module is
switched off and nothing can confirm the prices (`unavailable`). The basket
stays as it was. A quote another order has already
completed still binds its prices until its validity date. The Quote Requests
module page, under *Validity date*, describes the rule from the buyer's side.

**Placement and a quote being superseded take turns.** Sharing a quote based on
another one can close the base quote as *Superseded* (see the Quote Requests
module's page). That share and the placement of an order relying on the base
quote's prices take the same lock on the quote, so one waits for the other.
Shared first, the placement is refused as `superseded`. Placed first, an order
that records the quote in `sourceQuoteRequestId` makes it count as completed,
and the share does not supersede it; an order that relied on the quote through
some of its lines only, under another quote's record, does not. A
basket relying on several quotes takes their locks in one order, so two
placements cannot deadlock on them.

With the Quote Requests module switched off, a basket without quote prices is
placed exactly as before and records no quote request.

## Line groups

An order can show its lines in **named groups** — *Hall A*, *Hall B* — with the
lines without a group under **Other items**. Groups are presentation only: they
change no price, quantity or total. An order gets them in one of two ways, and
**never changes them afterwards**: no screen and no API edits a placed order's
grouping.

**From an accepted quote request.** When placement records the quote request
the basket came from (see the previous section), the order copies the quote's
groups in the same transaction. Each order line is matched to a quote line:
first every line with the **same product, variant, agreed quantity and agreed
unit price**, then by product, variant and price, then by product, variant and
quantity, and finally by **product and variant** alone, each quote line used
once. So a product split over two groups of the quote — 5 pieces in one, 3 in
another, at one price — keeps each line in its group.
A matched line takes the quote line's group and order; a line that matches
nothing — added to the basket after the conversion, or changed so it no longer
matches — goes under *Other items*, after the matched ones. A quote group that
receives no line is not copied. When placement does not record the quote
request, or the Quote Requests module is switched off, the order is placed
without groups, otherwise exactly as before. A later change to the quote leaves
the order's groups alone.

**From the Create order screen.** An operator arranges the lines into groups
before creating the order (see *The Create order screen*); the order is created
with them in the same transaction, and a refused creation writes no group.
Groups without a line are not created. **One product may be on several lines**
— in two different groups, or twice in one: each request line becomes an order
line of its own, in its own group, priced at its own quantity (a product's
minimum order quantity is still judged on its total across its lines).
`POST /api/v1/admin/orders` takes an optional `groups` list
(`{ key, name }`, in display order, at most 50, names of 1 to 120 characters)
and per item an optional `groupKey`. The grouping is recorded in the
`order.place_on_behalf` audit entry (each group's line count, in order; not its
name, which is a value and stays out of the audit log); a
buyer's own checkout stays unaudited, as before.

**Where they are shown.** The admin order screen and the buyer's order page
show each group as a headed section with its lines and a summary — item count,
net, VAT and gross, adding up the rows above it — then *Other items*. An order
without groups, and every order placed before groups existed, looks exactly as
before. Every order reply — admin, customer and the external order API —
carries `itemGroups` (`{ id, name, position }`) and, per line, `groupId` and
`position`, lines in display order; an integration that ignores them keeps
working.

**Net and gross on an order.** A line's unit price is net and its line total gross, and each
says so. The totals under the lines follow the side the shop shows the buyer prices on:

- a buyer who sees net prices reads the products, the discount, the delivery and the payment
  surcharge net, the VAT at each rate and the gross total;
- a buyer who sees gross prices only reads the same rows gross and, under the gross total, the
  VAT it includes at each rate.

Either way the rows add up to the total. The checkout, the buyer's order, the order paid for by
another Organization and the confirmation e-mail all follow this rule. The administration panel
shows the net rows. The delivery and payment choices at checkout keep the price as it was entered,
which is gross, and say so to a buyer who sees net prices.

**VAT on the delivery and the payment surcharge.** Both take the VAT rate of the goods in the
order, and their price stays what the buyer was shown: it is gross, and the VAT is taken out of
it. When the goods have several rates, the price is split over them in proportion to the net value
of the goods at each rate. For example, with goods of 100.00 net at 23 % and 50.00 net at 5 %, a
delivery of 15.99 is 10.66 at 23 % (8.67 net) and 5.33 at 5 % (5.08 net). A buyer whose goods
carry no VAT, such as a company in another EU country, pays none on them either. A promotion that
makes the delivery free, or cheaper, lowers the delivery itself, so there is no VAT on what was
not charged; the order's discount is then only what was taken off the goods.

VAT is rounded once per rate, on the whole of it. Now and then no net amount gives the exact gross
of a rate. The total is then away from the sum of the displayed prices by a grosz for each such
rate, more or less: 0.02 at most with two taxed rates. The difference is in the products row, not in
the delivery or the payment surcharge. The basket and the checkout before a delivery is chosen show
the products alone, so their amount there can differ from the products row of the summary by as much;
the rows of a summary always add up to its total. When three or more lines at one rate are made
free by separate promotions, with other goods beside them, the difference at that rate can be 0.02
or more, because each of those discounts is rounded on its own.

The products row never goes below 0.00. When the products are free, or cost too little to take the
difference, the payment surcharge is lowered instead, or the delivery when there is no surcharge.
For example, free products with a surcharge of 5.27 at 23 % are charged 5.26, because no net amount
gives 5.27. The checkout shows the lowered amount before the order is placed, and the order stores
it. A charge is never raised.

An order placed before this rule charged both without VAT. It is never recomputed: its pages,
invoices, corrections and returns keep them so.

**The discount on an order.** A coupon or a promotion is a gross amount, VAT included, and it lowers
the VAT of the goods it applies to. Each line takes its part of the discount (the promotions
documentation says which part), and the VAT is worked out on what is left. For example, 10 % off
goods of 100.00 net at 23 % and 50.00 net at 5 % (175.50 gross) is a discount of 17.55: the goods are
then 90.00 and 45.00 net, the VAT 20.70 and 2.25, and the total 157.95, which is 10 % less. A coupon
for the whole value of the goods makes them 0.00. A buyer who sees net prices reads the discount
net, with the coupon's own, gross amount beside its code: a coupon of 10.00 on goods at 23 % is a
row of 8.13 net. The delivery and the payment surcharge are never discounted this way, and they are
split over the rates by the goods' net after the discount.

The order keeps the discount on its lines (`discountAmount` gross, `discountNet` net), and the
invoice shows it there. An order placed before this rule took the discount off the gross total,
without VAT. It is never recomputed, and its documents keep it so.

**In the API**, every order reply and both total previews carry both sides of each row, so a client
computes neither: `subtotal` and `subtotalGross`, `discountNet` and `discountTotal`, `deliveryNet` and `deliveryTotal`,
`paymentSurchargeNet` and `paymentSurcharge`, and `vatRows`, the VAT per rate. `taxTotal` is the
whole VAT of the order, after the discount, the delivery and the surcharge included. The net rows
less `discountNet` plus `taxTotal` make `total`, and so do the gross rows less `discountTotal`. `chargeLines` is the
split of the two charges over the rates, `null` on an order that charged them without VAT.
`vatMethod` in the database says which rule an order was placed under: `per_rate_discount` for this
one, `per_rate_charges` where only the delivery and the surcharge carry VAT, not the discount. `vatRows` is `null` on an order placed before 0.108.0, whose lines do not reproduce its VAT.

**The payment surcharge.** When the payment method had an *Additional price*, the buyer's
order, the order paid for by another Organization, the admin's order and the confirmation
e-mail show it in a row of its own, so the rows add up to the total. Without one there is no
row. Every order reply carries it as `paymentSurcharge`, `0` when there is none.

**What does not carry groups.** Invoices, returns, reorder (it fills a basket),
*order again as a quote request*, the cart and checkout, e-mails, webhooks and
the external order intake. There is no order PDF.

## Order minimums at placement

Placement applies the catalogue's minimum order quantities to every basket
line — the product's minimum in pieces and each packaging unit's minimum in
units, counted over every line of the product (the Catalog module's page
defines both). It is the last word on every path that ends in an order:
checkout, one-click buy, a reorder, a basket filled from a quote request, the
admin's Create order and the external order API.

- **Before any side effect.** The check runs inside the placement transaction
  right after the basket is read — before the order value and credit checks,
  the order number, and any stock or credit reservation. A refusal writes
  nothing.
- **What it answers.** A line whose product record is gone →
  `404 PRODUCT_NOT_FOUND` with `details.cartItemIds`. A line below a minimum →
  `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` with `details.lines[]`, one entry
  per offending line (`cartItemId`, `productId`, `productName`, `kind`,
  `minimum`, `packagingUnitName`). The sentence and the product names are in
  the language the response is answered in: an administrator's stored
  language, otherwise the request's `Accept-Language` (q-weights honoured),
  otherwise the channel's default language.
- **The checkout preview says the same first.** `POST /api/v1/orders/preview-total`
  answers `belowMinimumLines[]` — the lines placement would refuse, with the
  same exemptions; a line whose product is gone has `kind: 'product_unavailable'`
  and no name or minimum. The storefront lists them and disables **Place
  order**. The preview takes no lock, so under a race placement decides.
- **A basket filled from an accepted quote request.** The Carts module exempts
  each line seeded from the quote while its quantity equals the quote's.
  Placement and the preview honour that exemption **only while the quote
  request is still valid at that moment**: it exists, belongs to the buyer's
  organization, is still `Approved` — not canceled or expired, its validity not
  ended — no order records it yet, and the basket still holds at least one of
  its lines at the agreed price. Otherwise every line is judged like any other.
  The check and its lock run at the start of placement, so the exemption is
  decided before anything is written. With the Quote Requests module switched
  off, nothing can vouch for the quote and no line is exempt.
  The preview's check is also published as `orderQuoteSourcePort`, which the
  Carts module asks when a basket is submitted for approval, so submit judges a
  quote-seeded line as the preview does; placement confirms the quote again.
- **External order API** (`POST /api/v1/external/orders`) and admin Create
  order build a working basket from the request (the Carts module's *Working
  baskets*) and judge each product's total over the request's lines; a
  below-minimum request is refused whole, with `details.lines[]` keyed by
  `index`. The request is judged on its own — the customer's basket counts
  toward nothing — and refused **before** anything is written. The customer's
  basket is never touched, whether the order is placed or refused. The same
  holds for a line with no price or one sold on request only: it is priced
  before the working basket is created. Neither carries a packaging unit, so only
  the pieces minimum applies there. **Both refuse more than 200 lines** with
  `422 VALIDATION_FAILED`, `details.code = 'too_many_items'` — on the external
  API this is checked first, before the `Idempotency-Key` header is required,
  and leaves no idempotency record.

## Returnable at purchase

Each order line records whether its product was returnable when the order was
placed (`order_items.returnable_at_purchase`), on every placement path. Later
changes to the product's **Returnable** flag do not change it. A line whose
product record or flag cannot be read at placement is recorded as **not
returnable**, never left empty. Lines of orders placed before this column
existed hold `null`, which the Returns module treats as returnable. The value
reaches Returns through `OrderReturnContextPort` (`returnableAtPurchase` on each
line); Returns reads no Orders table. Placement records it whether or not the
Returns module is switched on.

Migration `20261016T082022_orders_order_item_returnable_at_purchase.ts` adds
the column (nullable).

## When an order was completed

An order records the moment it first entered `completed`
(`orders.completed_at`). `OrderTransitionService` stamps it in the same
transaction as the status write, and an order created directly in `completed`
is stamped when it is inserted. It is never rewritten: editing a completed order
afterwards does not move it.

It is the moment the Returns module counts from. `OrderReturnContextPort`
reports it as `completingStatusEnteredAt`, and the free-return window and a
consumer's withdrawal period run from it. An order that has never been
completed reports `null`: its period has not started. Nothing here reads the
Shipments module, so switching Shipments off changes nothing about it.

**Complete an order when the goods have been delivered.** The platform has no
delivery date: a shipment's success means the carrier accepted the parcel. A
consumer's withdrawal period counts from the day they receive the goods, and
completing the order is how the shop says that day has come. Completing it at
dispatch starts the period early; the Returns module keeps a grace after the
period for that reason (see the Returns page).

Until this column existed, the moment was read from the order's `updated_at`,
which every later edit moved forward. Migration
`20261108T000543_orders_completed_at.ts` adds the column (nullable) and fills it
with `updated_at` on every order already in `completed`. That is exactly the
moment those orders were judged by before, so no existing order changes on
upgrade; for an order edited after it was completed, it is the last edit rather
than the completion, an approximation nothing recorded can improve.

## Settings

`orders.min_order_value` (number, gates Checkout + admin create; an amount, so
at most two decimal places — more is refused with `400 AMOUNT_PRECISION_EXCEEDED`;
an order below it is refused with `422 ORDER_BELOW_MINIMUM_VALUE`, whose `details`
carry `minimum`, `subtotal` and `currency`, the amounts as two-decimal strings),
`orders.reorder_enabled` (boolean), `orders.confirmation_recipients`
(string list) — all global or per-sales-channel. Plus per-org
`order_confirmation_emails`. The confirmation email CCs the customer + org
list + scope list (best-effort, never blocks placement).

## Order-confirmation e-mail

After a successful checkout, `OrderService.placeOrder` dispatches a
confirmation e-mail (post-commit, best-effort — a mail failure never undoes a
placed order). Built by `email-templates/order-confirmation.ts`, it contains
the ordered products with amounts, the delivery method + cost, the payment
method with any additional payment cost (e.g. `+5.00 PLN` for cash on
delivery), the applied discounts, the order-total summary, and both the
shipping and billing addresses. The payment line is rendered through the
payment e-mail renderer registry (`payments/services/payment-email-renderer.ts`)
— an adapter's `renderers.email` key overrides the platform default.

An order that awaits a bank transfer has the way to pay under its payment method: the ready
proforma's number (issued just before the e-mail where the shop issues it by itself, see *Invoices*), or else the seller's account from the invoice settings of the order's sales
channel with the order's number as the title of the transfer, or else that the shop sends the
details. `invoices` answers which over `orderTransferDetailsPort`; with that module off the e-mail
says that the shop sends them. It is part of `order.paymentLine`, so an edited template that holds
the *Payment method* block or that variable shows it too. Every copy of the e-mail carries it.

A consumer's order has a button that opens the form to withdraw from the contract for that order,
after signing in. Its address is the variable `order.withdrawalUrl`, which is empty for a company's
order, and then the button is left out. `returns` answers it over `withdrawalFunctionReadPort`; with
that module off the variable is empty. The button stands once: at the end of the e-mail, and on an
order of more than 100 lines above the products. A consumer's e-mail lists every line, so on such an
order a mail program can stop before the end, and the button would be missing.

**A long order.** Some mail programs stop showing a message at about 102 KB, and then the totals and
the addresses under the lines are missing. So the e-mail of an order placed on a company account shows
the first 100 lines, then how many more there are and a link to the order's page in the shop (which
opens after signing in), then the totals and the addresses as usual. The number is fixed. An order of
up to 100 lines, and any order placed on a personal account, shows every line. An order placed before
the shop recorded the kind of account shows every line too. With more than about 200 lines, such an
e-mail can still be cut in Gmail before the totals and the addresses; the buyer then opens the whole
message there.

The *Order summary* block does this by itself, also in a text you changed. A text with its own loop
over `order.items` still gets every line. To shorten it in the same way, loop over `order.firstItems`
while it is not empty:

```text
{{if order.firstItems}}{{for item in order.firstItems}}…{{/for}}{{else}}{{for item in order.items}}…{{/for}}{{/if}}
{{if order.moreItemsText}}{{var order.moreItemsText}} {{var order.moreItemsLinkText}}: {{var order.moreItemsUrl}}{{/if}}
```

| Variable | On a long order of a company | On any other |
| --- | --- | --- |
| `order.items` | every line | every line |
| `order.firstItems` | the first 100 lines | empty |
| `order.moreItemsCount` | how many lines are not shown | `0` |
| `order.moreItemsText` | the sentence, such as *There are 200 more lines.* | empty |
| `order.moreItemsLinkText` | the link's text | empty |
| `order.moreItemsUrl` | the address of the order's page, empty when it is not known | empty |

**If you changed the text of this e-mail,** the button is not in it. The law asks for the withdrawal
function to be easy to find for as long as the period runs, so add it: a *Button* block labelled
*Withdraw from contract here* with the address

```text
{{var order.withdrawalUrl}}
```

That address is filled on every consumer's order, so the button stands where you put it. Put it above
the products, or use two buttons to have it where the shop's own text has it: one above the products
with `{{var order.withdrawalUrlAboveItems}}`, one at the end with
`{{var order.withdrawalUrlBelowItems}}`. Only one of the two is filled, the first on an order of more
than 100 lines, and a button with an empty address is left out.

## The language of an order {#order-language}

An order records the language it was placed in (`orders.language`, `OrderRecord.language`): the
language of the storefront pages at checkout. The names of its products and of its delivery and
payment method are stored in that language, and every message about the order is written in it —
the confirmation, the e-mails about its comments, payments, shipments and invoices, the payer's
e-mails and the push notifications.

- **An order that no storefront page places** — an operator's, an integration's, a job's — gets
  the language of the buyer's account (`preferredLanguage`, see `customer_accounts`) when the
  order's sales channel offers it, otherwise the channel's default language.
- **An order from the external API** gets the language its request asks for in `Accept-Language`
  when the key's channel offers it. Without the header, with `*`, or with languages the channel does not offer,
  the rule above applies to the account the key is bound to. The language changes no refusal: the
  lines are still checked at the channel's default language.
- **An order placed before this was recorded** has `null`. The rule above then applies each time
  a message is sent, with the account and the channel as they are at that moment. The names stored
  on it stay as they were.

Beside the one name an order line shows, it keeps the product's name in every language of the
order's sales channel (`order_items.product_names`, `OrderItemRecord.productNames`), as it stood when
the order was placed. A later rename or removal of the product does not change it. A language with no
translation holds the name the shop showed in its place, and a line placed before this holds `null`.
The same goes for the packaging unit (`packagingUnitSnapshot.names`), which `product_names` leaves
out, and for the payment method (`paymentMethodSnapshot.names`). The delivery method keeps its name
in the order's language only. A language the channel does not offer has no name here: an order from an
English-only shop of a Polish seller holds no Polish names.

A module that writes to the buyer about an order asks `orderEmailLanguagePort.languageOf(order)`,
which applies all of this. For a message that is not about an order, use `accountMessageLanguage(channel,
preferredLanguage)` of `@endora-commerce/contracts`.

## Billing company data

An order's billing snapshot carries a company name and a tax ID only when there
is a company to bill. For a company Organization, `placeOrder` defaults them to
the Organization's legal name (or its name) and tax ID, and the buyer may
override either at checkout for that one order. A personal (B2C) Organization
is not a company, so it contributes no default: its tax ID is an internal
placeholder and its name is the person's. Its order is billed to the person —
no company name, no tax ID — unless the buyer ticks *I need a company invoice*
at checkout and types the company's name and NIP, which are then validated as
at company registration. The invoice, its PDF, the confirmation e-mail and the
order screen print a tax-ID line only when the order carries one. An order
keeps the snapshot it was placed with. It also records, when it is placed, whether
the Organization was a personal one and whether the billing data held a tax ID
(`orders.placed_by_personal_account`, `placed_with_tax_id`; empty on orders placed
before they existed). `returns` decides by them whether a consumer may withdraw, so
a later change of the account changes nothing. The admin order screen's *Organization*
panel likewise prints no tax ID for a personal Organization and labels it
*Individual customer* instead: the admin order reply carries
`organization.taxId: null` and `organization.isPersonal: true` for it.

## Orders paid by a related payer {#orders-paid-by-a-related-payer}

When the *Related payers* module is on, a buyer may name another Organization of the store as the
payer of an order (`payerOrganizationId` on the place and preview requests). Placement then asks
that module's policy port, inside the transaction, whether the link is usable, and:

- takes the billing address from the payer's addresses the link allows, and the billing company
  name and tax ID from the payer — the free-text billing override cannot be sent with a payer
  (`400 VALIDATION_FAILED`, issue `payer_billing_override_conflict`);
- computes tax from the payer's VAT status and billing country, in the preview as at placement;
- checks the payment method against the **payer's** allow-list and reserves the **payer's**
  credit (or its credit owner's);
- keeps the order on the buyer's Organization, delivery included, and stores `payer_organization_id`,
  the link, its terms (`buyer` or `payer`) and a snapshot of the payer. The order reply carries it
  as `payer`, and the admin list accepts `?payerOrganizationId=`.

On a cart bought for the payer on its own terms, the payer must be the cart's, and prices,
promotions and the minimum order value are those of the cart's payer context. Any refusal refuses
the whole placement; nothing is written, reserved or emitted. Without the *Related payers* module
an order naming a payer is refused and every other order is unaffected.

An order placed from a quote that names its payer is paid by that payer: placement refuses any other
(`422 QUOTE_PAYER_NOT_USABLE`), and the preview answers the payer, and why it cannot pay now, as
`quotePayer`. The Quote Requests module's page, *Parties*, lists the cases.

`orders` also publishes `paidOrderReadPort`, the payer's read-only view of the orders it pays for:
constrained to the payer, without the delivery address, the customer note or the comments.

## External system references

A module that hands orders over to another system — an ERP, a warehouse system,
a fulfilment connector — records on the order what that system answered: its
own number for the order, where the hand-over stands, and the other system's
own words when it refused. The operator reads it on the order page, where a
buyer's call is answered, instead of in the connector's own screens.

Each order holds **one entry per system**. An entry has:

| Field | Meaning |
| --- | --- |
| System | The writer's stable key, normally its module id — lower-case letters, digits, `_`, `-` or `.`, starting with a letter, at most 64 characters. |
| Reference | The other system's number for the order, once it has one (at most 255 characters). |
| State | `pending` (handed over, no answer yet), `synced` (accepted) or `error` (refused). |
| Message | The other system's own words, normally on `error` — plain text, at most 1000 characters. |
| Updated | When the entry last changed. |

**On the order page** the *External systems* section lists each entry with its
state as a badge, and says so when no system has reported yet. The message is
shown as text, never as markup. Anyone who can open the order sees it: reading
follows `orders:read`, and a sales representative sees the entries of the orders
they can see. Buyers never see them.

**In the orders list** the search finds an order by its reference, as it finds
an order number: a fragment, matched case-insensitively, whichever system
recorded it. The message is not searched.

**For a module author**, an entry is written with
`orderCommandPort.setExternalReference(orderId, system, { state, reference?, message? }, options?)`
(see *Server-side writes* below) and read through the port
`orderExternalReferencePort` (`OrderExternalReferencePort` in
`@endora-commerce/contracts`, container name also exported as
`ORDER_EXTERNAL_REFERENCE_PORT`). Resolve both per use with `lazyPort`; neither
has an admin HTTP route.

- `setExternalReference` creates or updates the system's entry. An omitted
  `reference` keeps the stored one and `null` clears it; an omitted `message`
  means none, so reporting `synced` after an `error` does not leave the refusal
  standing.
- `get(orderId, system)`, `listForOrder(orderId)` read entries back, and
  `findOrderIds(system, reference)` finds the orders carrying an exact reference
  — normally one.

Every change is one Command, `order.external_reference.set`, audited with the
calling actor, so call it inside a tenant context — a worker under
`enterSystemScope`. A write that changes nothing records nothing and leaves
*Updated* where it was, because a sync loop resends. An order the caller cannot
see is refused `404 ORDER_NOT_FOUND`, and a malformed system key, state,
reference or message `400 VALIDATION_FAILED`, before anything is written.

The audit entry names the change rather than quoting it: the system key and the
state before and after, and `changedFields`, the sorted names of what changed
among `system`, `reference`, `state` and `message`. The reference and the
message stay on the order, where the *External systems* section shows them;
read them through the port, not from the audit log. Entries recorded before
0.116.0 keep the values they were written with.

An entry outlives its writer: uninstalling the module that wrote it leaves the
entry on the order, as history. Migration
`20261110T143322_orders_order_external_references.ts` creates the table
(`order_external_references`, unique on order and system), empty.

## Server-side writes {#server-side-writes}

Another module, an overlay module or an integration worker (an ERP, a warehouse
system, a payment or carrier connector) changes an order through
**`orderCommandPort`**, the Order aggregate's write port, declared as
`OrderCommandPort` in `@endora-commerce/contracts`. It never writes this
module's tables itself. Resolve it per use with
`lazyPort<OrderCommandPort>(ctx, 'orderCommandPort')`, with `orders` in the
calling module's manifest `dependencies`.

| Method | Audit action | What the admin does the same way |
| --- | --- | --- |
| `applyStatus(id, { to, reason? }, options?)` | `order.status_transition` | `POST /api/v1/admin/orders/:id/status` |
| `applyPaymentStatus(id, { to }, options?)` | `order.payment_status_transition` | `POST /api/v1/admin/orders/:id/payment-status` |
| `setCustomFieldValues(id, merge, options?)` | `order.custom_fields.update` | `PATCH /api/v1/admin/orders/:id/custom-fields` |
| `addComment(id, { body, isCustomerVisible, notifyCustomer }, options?)` | `order.comment.add` | `POST /api/v1/admin/orders/:id/comments` |
| `setExternalReference(id, system, value, options?)` | `order.external_reference.set` | — (see *External system references*) |
| `place(customer, request, options?)` | `order.place` (`order.place_on_behalf` for an administrator, below) | `POST /api/v1/orders`, the buyer's checkout |

`previewTotal(customer, basket, request, options?)` writes nothing: it answers what
`place` would charge for an order from `basket`, gross, which need not be a stored one
(`CartWritePort.previewItem`).

**One write path.** Each method runs the same Command the admin endpoint runs,
so the two cannot write differently: one audit entry with the same state, the
same follow-ups and the same announcements. A status change validates against
the configured graph, runs the before-guards, records the stock and credit
release a cancellation owes in the same transaction, attempts them once it has
committed, and then emits the `order.status.*` events. A comment that is
visible to the customer and asks to notify them e-mails the customer after it
has committed, as from the admin; the comment has an author only when an
administrator is the actor. Inputs are the endpoints' request bodies, validated
with the same limits, and refusals are the endpoints' errors with their codes
(`422 VALIDATION_FAILED` for an input outside them, `404 ORDER_NOT_FOUND`,
`409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`, `409 ORDER_COMMENTS_CLOSED`).
`setExternalReference` keeps the `400 VALIDATION_FAILED` it has always answered
for a malformed value.

**Placing an order for a customer.** `place({ customerAccountId, organizationId }, request, options?)`
places an order from that customer's basket — their active basket of the
order's channel, or the working basket `options.workingBasketId` names — exactly
as the buyer's checkout does: one transaction with the same stock allocation,
credit reservation, promotion usage and payment row, the same
`order.place` command hooks, then `order.created.v1` and the confirmation
e-mail. `request` is the checkout's body. `request.salesChannelId` is the
channel you have already established for the customer; without it the order is
placed on the system default channel. The record it answers carries
`nextAction` (where to send the buyer to pay) and `payer`.

- **The payer.** Name it as `request.payerOrganizationId`, with one of the
  payer's billing addresses as `billingAddressId`. It is checked by the
  `related_payers` rules inside the placement, exactly as at checkout, and never
  skipped: a payer the buyer may not use is refused with
  `422 RELATED_PAYER_NOT_USABLE` (an address that is not one of the payer's
  `403 ADDRESS_NOT_OWNED`), and with `related_payers` switched off a request
  naming a payer is refused with `503 MODULE_DISABLED`. A payer together with a
  billing company or tax ID override is refused with `422 VALIDATION_FAILED`.
  Nothing is written for any of them.
- **The audit entry and the origin** follow who is acting, never this method or
  your `source`. The entry carries the ambient actor, and your `source` as its
  `callerSource`. When the customer context names an administrator in
  `impersonatorAdminUserId`, the order is stamped with them and the entry is
  `order.place_on_behalf` (origin `on_behalf`). Otherwise the entry is
  `order.place`: origin `storefront` when you call under the buyer's own
  `customer` actor, and `integration` under any other, such as a worker's
  `system` actor (`withSystemScope`).
- **An administrator acting as themselves is refused** with `403 FORBIDDEN`, and
  so is a job that acts for one (`withSystemScopeActingFor`). The method places
  whatever the basket holds and checks no line against the administrator's
  product visibility (`product_visibility_rules`), so an administrator
  orders for a customer through `POST /api/v1/admin/orders`, which does, or
  impersonates the customer. The rule holds with `product_visibility_rules`
  switched off too, and `impersonatorAdminUserId` in the customer context does
  not lift it.
- **A refusal leaves no working basket behind.** Whatever refuses the call —
  its caller, a malformed `source` or a request outside the checkout's schema
  (`422 VALIDATION_FAILED`), or the placement itself — the working basket
  `options.workingBasketId` named is removed.
- **No permission is checked**, and the customer context is taken as you state
  it: your code vouches that the customer account belongs to that Organization
  and may order for it.
- **A coupon that no longer counts** refuses an order from the customer's own cart
  with `409 ORDER_COUPON_REMOVED` (see
  [A coupon that no longer counts](#a-coupon-that-no-longer-counts)). Read
  `details.total`, and call `place` again to order at that total.
- `options` takes `language` (the language a refusal names a product in),
  `languageTag` (the storefront request's language, recorded as [the order's](#order-language))
  and `workingBasketId` beside the options below.

`orderPlacementPort.placeOrder` is deprecated since 0.114.0 and runs `place`;
move to `orderCommandPort.place(ctx, request, options)` (see the upgrade notes
for 0.114.0).

**A status change answers an outcome rather than throwing.** `applyStatus`
returns `{ applied: true, from, to }`, or `{ applied: false, reason, from, detail }`
with `reason` one of `not_found`, `unknown_status`, `not_permitted` (no edge, or
a terminal status) and `vetoed` (a before-guard refused it), or
`{ applied: false, reason: 'already_there', from }`. Callers that answer a
payment or carrier provider rely on this: a thrown refusal would become an
error response the provider retries for ever. For the same reason `to` is any
non-empty code, not only one the admin endpoint's pattern admits: a payment or
delivery method's configured status may be spelled otherwise, and a code no
status has is `unknown_status`. A refusal writes and records nothing, and
neither does `already_there`. The `reason` you pass travels on the
events and is never written into the audit entry.

**Who wrote it.** The actor is the ambient one, never a parameter: an
administrator inside an admin request, or under `withSystemScopeActingFor`; the
**system** actor under `withSystemScope` in a worker. With no tenant context at
all the write is refused before anything is stored. The port checks no
permission — the caller is the gate — so never resolve it for a customer-facing
route: the buyer's own cancellation and comments are not this port's.

**Call it after your own transaction has committed**, never inside it: each call
opens its own transaction, and one opened inside yours would commit on its own.

**Options** (the last parameter of every method):

- `source` — a lower-case code naming the integration (`payment`, `erp`,
  `erp.orders`, at most 64 characters), recorded as the audit entry's own `callerSource`
  beside the actor. It is what tells two integrations apart when both write as
  the system. Any other value is refused with `422 VALIDATION_FAILED` before
  anything is read or written. `payment` and `shipment` also name the actor on
  the status events.
- `expectedVersion` — ignored: an order has no version.
- `extensions` — input for command hooks. Only the placement is declared
  hookable (see *The `order.place` hookable action*): on `place` a key a present
  hook module claims reaches its hooks, and any other key — and every key on the
  other methods — is refused with `422 COMMAND_EXTENSION_UNCLAIMED` before
  anything is written.

**Deliberately not offered:** reorder (it builds a basket), clone to a quote request
(`quoteRequestCommandPort`), the bulk status change (call `applyStatus` per
order), the status and transition configuration, and the buyer's own
cancellation.

**Not replaced: the settlement's write.** A payment gateway's callback moves the
payment status on the `payments` module's own transaction, together with the
payment row, through `orderPaymentStatusApplyPort` (`@endora-commerce/mod-orders/ports`).
That port stays: `applyPaymentStatus` is the operator's change, judged by the
operator's moves and audited, and it opens its own transaction.

`orderPaymentStatusLockPort`, beside it, answers whether a payment is recorded for an order and keeps
the order's row locked until the caller's transaction ends. `returns` asks it as it finishes a return
that pays nothing out.

`orders` cannot be switched off, so the port is always available.

## The `order.place` hookable action {#order-place-hookable-action}

Placing an order is one Command whichever way it arrives, and another module —
an overlay module, an ERP connector — can take part in it through a command
hook registered against **`ORDER_HOOKABLE_ACTIONS.place`** from
`@endora-commerce/contracts`, with `orders` among the hook module's
`dependencies`:

```ts
import { ORDER_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';

ctx.commandHooks([
  {
    id: 'credit-check',
    on: ORDER_HOOKABLE_ACTIONS.place,
    phase: 'beforeCommit',
    handler: async (hook) => {
      // hook.data: { origin, orderId, organizationId, salesChannelId, currency, appliedPromotions }
    },
  },
]);
```

**One hookable action, three audit actions.** The placement records the entry
of the path it came by, and every path runs as the hookable action
`order.place`; the hook data's `origin` says which path it was. The origin is
decided by **who is acting**, never by the entry point or a `source` a caller
names — first the API key the order was placed with, then an impersonating
administrator, then the actor of the request or job:

| Who is acting | `origin` | Audit action |
| --- | --- | --- |
| An integration with an API key — `POST /api/v1/external/orders` | `api_key` | `order.place_via_api_key` |
| An administrator for a customer — the admin create, or a buyer session the administrator impersonates | `on_behalf` | `order.place_on_behalf` |
| The buyer, as themself — checkout, one-click, reorder | `storefront` | `order.place` |
| Anyone else — a `system` actor: a worker, another module's call through `orderCommandPort` | `integration` | `order.place` |

An `integration` entry is told from a buyer's by its actor: the system, never a
customer.

An order placed through `orderCommandPort.place` (see *Server-side writes*)
comes in as `on_behalf` / `order.place_on_behalf` when its customer context
names an administrator; otherwise as `storefront` / `order.place` under the
buyer's own actor, and as `integration` / `order.place` from a worker or any
other caller with no buyer acting.

More origins may be added. A hook must not assume this list is complete: treat
an origin you do not know as `integration` — platform code placing the order. The
type is marked `@extensible unknown values: treat it as integration.`, so a new
origin is an addition, not a breaking change (`specs/conventions/contract-surface.md`,
ruling D-302).

**`beforeCommit` runs inside the placement's transaction, last.** By then the
order and its lines, the stock allocation, the credit reservation, the
promotion usage rows, the payment row and the cart's completion
are all written. A hook that throws a `CommandHookRefusal` (any `HttpError`)
refuses the placement: all of it rolls back, usage rows included, the buyer
gets the hook's status, code and details, and the basket is left as it was (a
working basket of the admin create or the API intake is removed, as on any
refused placement). The data, held in memory and never stored:

| Field | |
| --- | --- |
| `origin` | `storefront`, `on_behalf`, `api_key` or `integration` |
| `orderId` | The new order's id |
| `organizationId` | The Organization the order was placed for |
| `salesChannelId` | The channel the order was placed in |
| `currency` | ISO-4217 code of the order's currency |
| `appliedPromotions` | `{ promotionId, couponId }[]` in application order; `couponId` is `null` for an automatic promotion |

**`afterCommit` is delivered through the transactional outbox**, after the
order committed, in a context pinned to the order's Organization. The row
holds ids and codes only — no amounts, nothing about the buyer:
`origin`, `orderId`, `organizationId`, `salesChannelId`, `promotionIds` and
`couponIds`. The two arrays are index-aligned: of equal length, in application
order, `couponIds[i]` the coupon that applied `promotionIds[i]` (`null` for an
automatic promotion). A handler that needs more re-reads the order through
`orderReadPort`.

What follows the commit is unchanged and runs whether or not a hook is
registered: `order.created.v1` and one `promotion.used.v1` per applied promotion
are emitted once the transaction has committed, and the confirmation e-mail is
sent (best effort).

## Extension points

- **Payment adapters** — see the `payment_methods` module. `placeOrder`
  dispatches start-payment through the `PaymentAdapterRegistry`; new methods
  register an adapter rather than editing the order service.
- **Access scoping** — `order-access-service.ts` is the single place that
  enforces the buyer's order scope (own orders, or the Organization's with
  `orders.view_organization`, asked of `organizationPermissionPort`); the list,
  the detail, reorder, clone to a quote request,
  `OrderReadPort.findByIdForCustomer` and
  `OrderReadPort.listPurchasesOfProductForCustomer` all go through it. `invoices`
  and `returns` reach it through that port. `listPurchasesOfProductForCustomer`
  answers the orders of one product the customer may read — not cancelled,
  `paid` or `deferred`, placed no later than a given time, newest first, at most
  20 — each with its lines of that product, a variant's included. With
  `includeRefunded` it also answers orders refunded as a whole, marked
  `refunded`.
- **Panels on the order screen** — the admin zone `order.detail.after` is
  mounted once at the end of an order's screen, below its tabs, and hands a
  contribution `{ orderId }`. A module adds a panel by declaring
  `zoneComponent('order.detail.after', …)` in its own admin contributions; this
  module names no contributor. With nothing contributed — no such module, the
  module switched off, or a person without the panel's permission — the zone
  renders nothing and the screen is exactly the one without it.
- **The order screen's sidebar** — the admin zone `order.detail.sidebar` is
  mounted once, in a sidebar card beside the tabs, and hands a contribution the
  same `{ orderId }`. Each contribution is a section of that one card. The
  sidebar is drawn only while something fills it, so with nothing contributed
  the screen has one column, exactly as without the zone. The Returns, CRM,
  Projects and Tasks modules contribute the order's returns, the linked
  opportunity, the project and the tasks here; contributions to `order.detail.after` keep working unchanged.
- **Tabs on the order screen** — other modules may add tabs to the order
  screen through the record-tab zone `order.detail.tabs`, which hands a
  contribution the same `{ orderId }`. Contributed tabs come after
  **Comments**, the open tab is part of the address (`?tab=`), and every write
  a contributed tab makes applies immediately: the order screen has no Save.
  This module names no contributor. The *Admin record tabs* guide, in the Architecture section of this documentation, explains how.

## Global search

The admin's global search (the command palette, ⌘K / Ctrl+K) finds orders. This module offers the fields below; which of them are used is chosen on the Global search configuration screen.

| Field | Searched by default |
| --- | --- |
| Order number | yes |
| Organization name | yes |
| Customer name or e-mail | yes |
| Billing company name | no |
| Billing tax ID | no |

A result shows the order number, the organization, the date placed, the total and the status, and opens the order. An exact order number is listed first. Orders appear for a role holding `orders:read`, and a sales representative sees only the orders of the organizations assigned to them — the orders the Orders list shows them.

## When organizations are merged {#when-organizations-are-merged}

Orders placed or paid by the duplicate, with their external references, move to the organization
that stays. A merge cannot start while an order placement or a gateway payment of the duplicate
is still in progress: it is refused as temporarily unavailable and can be retried. See *Merging
duplicate organizations* in the Organizations documentation.
