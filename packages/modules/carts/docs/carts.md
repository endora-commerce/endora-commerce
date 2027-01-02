---
title: Carts
description: Customer shopping cart with anonymous→logged-in merge
---

# Carts (`carts`)

Anonymous and customer-bound shopping carts. An anonymous cart is identified
by a long-lived cookie token; on login it merges into the Customer's cart
deterministically.

The carts consolidation of May 2026 extended the foundation cart
module with a full lifecycle (`active` / `abandoned` / `completed` /
`rejected`), an orthogonal approval sub-state, sales-channel scoping,
last-activity bookkeeping, coupon application against the Promotions module,
up-sell suggestions, three conversions (Cart ↔ Quote Request, Shopping List
→ Cart), an approval gate judged by the members' organization roles, an
abandonment sweep, and a platform-admin observability surface.

## One basket per store

A basket belongs to the sales channel — the store — it is used on:

- It is created on the channel of the request that creates it and records that channel (`salesChannelId`). Every basket read and write addresses the basket of the request's channel, so a customer who shops on two stores has a basket on each; an anonymous visitor's basket token names a basket on one store only, and filling a basket on another store starts a new one.
- Line prices, promotions and coupons, and whether a product is sold on request only, are resolved for the basket's channel — the price a buyer sees in a store's basket is that store's price.
- Merging at sign-in only merges an anonymous basket of the store the customer signs in on; a basket filled on another store is left as it is.
- The merge runs when the customer session is established, so a sign-in completed by two-step verification merges the basket too — after the code is accepted, or after a required set-up of two-step verification is finished.
- A sign-in with Google or Microsoft merges the basket too, on the store the sign-in was started on, and shows the same notice. When the account also needs two-step verification, the basket is merged once the code is accepted.
- Placing an order uses the basket of the order's channel. A basket of another channel is refused with `422 ORDER_SALES_CHANNEL_MISMATCH` — *"Your basket belongs to a different store. Open the basket in this store and place the order again."* — before anything is reserved or written; the basket is kept and nothing is repriced.

When baskets started recording their channel, every basket that had none was recorded on the system-default channel.

The channel-access rule applies to baskets like to every storefront call: an anonymous visitor has no basket on a store closed to anonymous visitors, and a customer has none on a store their Organization is not assigned to.

## Lifecycle

```text
[ active / not_required ] ──(submit)──▶ [ active / pending ] ──(approver approves)──▶ [ active / approved ]
[ active / pending ]      ──(approver rejects)──▶ [ rejected / rejected_by_org_admin ]
[ active / pending ]      ──(any change)────────▶ [ active / not_required ]
[ active / approved ]     ──(buyer's change)────▶ [ active / not_required ]
[ active / approved ]     ──(system's change)───▶ [ active / pending ]

[ active / * ]    ──(sweep: last_activity_at < threshold)──▶ [ abandoned ]
[ abandoned ]     ──(any buyer activity)──────────────────▶ [ active / * ]

[ active / approved ]    ──(checkout success)──▶ [ completed / approved ]
[ active / * ]           ──(Cart→QR conversion)─▶ [ completed / *; converted_to_quote_request_id set ]

[ working ]              ──(order placed)───────▶ [ completed; completed_order_id set ]
[ working ]              ──(placement refused)──▶ (deleted)
[ working ]              ──(sweep: created_at older than 1 hour)──▶ (deleted)
```

**Working baskets.** Admin order creation, one-click buy and the external order
API place an order from the lines of the request, not from what the buyer has
collected. They write those lines into a separate basket in status `working`
and place the order from it; the customer's active basket — including one
filled from an accepted quote request — is not read, emptied or closed. A
working basket ends `completed` with `completed_order_id` naming its order, or
is deleted when the placement is refused. It never appears in a cart list, in
the customer's carts panel or among the baskets the abandonment sweep marks
abandoned. A working basket is left behind only when the process stops between
writing it and placing the order; the abandonment sweep deletes every working
basket created more than an hour ago, with its lines, and touches no other
basket. It does so even when the abandonment threshold is `0`.

A cart in approval leaves the state it is in when what it holds changes, in the
same transaction as the change and with an `approval_resubmission_required`
audit entry. Where it goes depends on who made the change:

| Cart | Change | Goes to | Who is told |
| --- | --- | --- | --- |
| `approved` | The buyer's: a line added (on the product page, by quick order, from a shopping list) or removed, a quantity changed, a coupon applied or removed, the lines replaced by a reorder or an accepted quote, guest lines merged in at sign-in, the payer chosen or cleared. The same goes for a payer that can no longer be used, which the next read of the cart takes off | `not_required` | The buyer, on the page where they made the change and on the cart page. They send the cart again when it is ready; the approver gets the e-mail then |
| `approved` | The system's: a line's price brought up to date after a placement was refused, the coupon taken off because it no longer counts | `pending` | The approvers, by e-mail at once — one e-mail per change, however many lines it touched — and the buyer on the cart page |
| `pending` | Any of the above | `not_required` | The buyer, who is offered **Submit for approval** again |

The organization's [approval limit](#approval-limit) changes the second row: when
it covers the cart as the system left it, the cart goes to `not_required`, its
history gets `approval_policy_reset`, and nobody is asked.

What leaves the cart as it was moves nothing: a quantity saved unchanged, the
coupon or the payer the cart already has, prices that turn out to be current. A
cart back in `not_required` leaves the approvers' pending list, and approving or
rejecting it answers `CART_APPROVAL_NOT_PENDING`, so the approver never approves
contents other than those submitted. An order placed from it, in another tab for
example, is refused with `409 ORDER_CART_APPROVAL_REQUIRED` (`details.code`:
`cart_approval_not_submitted`). An approved cart says on the cart page that a
change withdraws the approval.

A rejected cart is closed (`status: 'rejected'`) and cannot be submitted again,
so a `pending` cart was always submitted from `not_required`.

The basket (`GET /api/v1/cart`) and the approver's view of it
(`GET /api/v1/organization/carts/:id`) answer `approvalReturn` — why an approved
cart is approved no longer, and since when (`returnedAt`) — until it is
approved, rejected or sent again:

| `cause` | Meaning |
| --- | --- |
| `cart_changed` | The buyer changed the cart, or its payer could no longer be used (`buyingForReset` says that then) |
| `prices_updated` | The system brought its prices up to date |
| `coupon_dropped` | The system took the coupon off, because it no longer counts (see *Coupon application*). The answer names its `code` and the `reason` |

The history row of a change by the system has the actor `system`. A coupon that no
longer counts when the approver approves comes off with the approval, and the cart
stays `approved`. Every coupon the system takes off counts, also one that gave no
discount on this cart.

A change and a decision about the same cart wait for each other: whether the
change moves the approval is decided on the cart as it is when it is written. A
cart approved a moment earlier loses its approval, and an approval that waited
for a change is refused, because the cart is no longer `pending`. Once an order has
closed the cart, or it was rejected, a product being added goes into the buyer's
next cart; every other change is refused with `409 VERSION_CONFLICT` and nothing is
saved.

### Approval by role

Whether a basket must be approved, who approves it and who may fill one at all
are three permissions of the member's organization role (the Organization's
administrator edits the roles on the storefront; *Administrator* holds every
permission):

| Permission | Code | Default for *Member* | What it decides |
| --- | --- | --- | --- |
| Create and edit carts | `carts.create` | yes | Adding, changing and removing lines, applying and removing a coupon, building a basket from a quote request, a shopping list or quick order, and merging a guest basket at sign-in |
| Approve and reject colleagues' carts | `carts.approve` | no | Listing and reading the Organization's carts, and approving or rejecting the ones sent for approval |
| Place orders without approval | `carts.order_without_approval` | yes | Ordering a basket directly; a member whose role lacks it sends the basket for approval first |

These replace the Organization's *Cart approval* switch: an Organization that had
it on keeps the same behaviour after the upgrade, because its *Member* role does
not receive *Place orders without approval* (nor *One-click ordering*). To
require approval for some members only, give them a role without
*Place orders without approval*.

- A member without *Create and edit carts* is refused every basket change with
  `403 ORGANIZATION_PERMISSION_REQUIRED`, naming the permission; reading the
  basket (`GET /api/v1/cart`) still works, so page headers keep their basket
  count. A visitor who is not signed in keeps the guest basket exactly as
  before. When such a member signs in, their guest basket is **not** merged —
  it stays as it was, with its lines — and the sign-in itself succeeds.
- A member without *Place orders without approval* reads
  `primaryCta: 'submit_for_approval'` on a basket not yet sent,
  `awaiting_approval` on a sent one and `checkout` on an approved one; everyone
  else reads `checkout`. Sending a basket for approval when the role holds the
  permission is refused with `422 CART_APPROVAL_NOT_REQUIRED` (an administrator
  included), and so is sending one within the [approval limit](#approval-limit).
- A holder of *Approve and reject colleagues' carts* lists, reads, approves and
  rejects the baskets of every member of their own Organization, as an
  administrator did before; the member who owns an approved basket places the
  order from it. A basket of another Organization answers `404`, as an unknown
  one does; a member without the permission is refused with
  `403 ORGANIZATION_PERMISSION_REQUIRED`. A basket that is not awaiting approval
  is `422 CART_APPROVAL_NOT_PENDING` whoever owns it, and nobody approves or
  rejects their own pending basket: `422 CART_APPROVAL_SELF_APPROVE`.
- When a role gains *Place orders without approval*, or a member moves to a role
  that holds it, the member's baskets awaiting approval return to
  `not_required` (audited as `approval_policy_reset`). A role losing it leaves
  an approved basket approved.

What the buyer sees on the storefront follows the same three permissions. A
signed-in member without *Create and edit carts* is offered no add-to-cart on
the product page, the product cards or the comparison page; their cart page
shows the lines without quantity controls, remove buttons or coupon field, and
says why in one line: *"Your role does not allow changing the cart. You can
still view it and order it."* A signed-out visitor is offered all of it, as
before. *Save to list* on a cart line follows `shopping_lists.create`, and
*Convert to quote request* `quote_requests.create`. A member without *Place
orders without approval* sees *"Your role requires approval of this cart before
checkout."* and a **Submit for approval** button in place of checkout; once the basket is sent the cart says it is
awaiting approval in the organization, and after a rejection it names *an
approver in your organization*.

The approver works under **Carts to approve** in the account navigation (shown
to holders of *Approve and reject colleagues' carts*, with the number of carts
waiting; never in a personal Organization), which opens
`/organization/carts` on the carts awaiting approval. The list can be narrowed to the carts awaiting
approval, and each cart opens on its own page (`/organization/carts/<id>`) with
its owner, lines, total and the time it was sent. A pending cart offers
**Approve cart**, and **Reject cart** behind a disclosure, which needs a reason
of up to 2000 characters. The page confirms the answer, or names the refusal —
for example a cart that was answered meanwhile (`CART_APPROVAL_NOT_PENDING`).

What the buyer is told after a rejection: a rejection closes the basket
(`status = 'rejected'`), so the buyer's next read is a new, empty basket whose
own `approvalStatus` cannot say it was rejected. The cart answer therefore
carries `previousRejection` — `{ cartId, rejectedAt, reason }` of the buyer's
most recent rejected basket on that sales channel — and the storefront's cart
page shows it, with the reason. It is answered while the current basket has not
been sent for approval and no basket of the buyer's on the channel has been
ordered (or converted to a quote request) since the rejection; otherwise, and
for an anonymous basket, it is `null`.

The new basket starts with the rejected basket's lines (issue #755): product,
variant, packaging unit and quantity, each added as the member would add it now
— checked for availability on the channel and priced afresh. A line that can no
longer be bought is skipped. `previousRejection` says what happened:
`restoredLineCount` lines were restored, and `skippedLines` names the skipped
ones with their reason; the storefront's notice says the items were restored and
lists the skipped ones. The restore happens once, into the basket opened after
the rejection, and is audited on it (`lines_restored_from_rejection`, beside the
usual `line_added` rows). It never touches a basket that already exists, it does
not re-run after the member empties the restored basket, and it does not carry
the coupon over — the member applies it again. A member whose role no longer
holds *Create and edit carts* (`carts.create`) gets nothing restored, and is
still told about the rejection. The rejected basket itself is left as it was.
The new basket and its lines are written together, so no read shows it empty
first.

## When the buyer changes organization {#when-the-buyer-changes-organization}

The basket in use always belongs to the buyer's current organization. After an
approved join request, an assignment by an operator or a detachment, the next
cart read closes the basket of the organization they left and opens one for the
current organization. This also happens to a basket that was left in the wrong
organization before the upgrade; nothing has to be run.

- **What comes along.** Product, variant, packaging unit and quantity, each line
  added as the buyer would add it now: checked for availability and priced for
  the new organization. A line that cannot be bought there is left out and named
  on the cart page.
- **What does not.** The coupon, the payer, an approval, an agreed price. A
  basket made from a quote brings nothing, because the quote belongs to the
  previous organization; the cart page says so.
- **The old basket** stays with the previous organization as `abandoned`. No
  notification is sent for it, and no activity brings it back. If it was waiting
  for approval, the request is withdrawn as soon as the buyer leaves.
- **Permission.** A member whose role does not hold *Create and edit carts*
  (`carts.create`) gets an empty basket, and the cart page says why.
- **During the checkout.** An order placed from the old basket is refused with
  `409 VERSION_CONFLICT` (`details.code`: `cart_organization_changed`), and the
  buyer is sent back to the cart.

`GET /api/v1/cart` answers `previousOrganization` — `{ carriedLineCount,
skippedLines, quoteLeftBehind, creationNotAllowed }` — until the buyer changes the new basket. An
organization merge moves its members' baskets itself, and they stay as they are.

Placement enforces the approval: a member's basket that is not `approved` —
never sent, awaiting an approver, or rejected — is refused when the order is
placed, with `409 ORDER_CART_APPROVAL_REQUIRED`, before anything is reserved or
written; the basket is kept as it was. The rule is the one submission applies,
read when the order is placed: the basket's owner lacks *Place orders without
approval*, and the [approval limit](#approval-limit) does not cover the basket. This holds whatever the storefront shows, for
`POST /api/v1/orders` and the checkout page alike. The Orders module page,
under *Cart approval at placement*, lists the sentences.

An approval covers the basket as it was approved: its lines — product, variant,
quantity and unit price — and its payer. The approval records them, and
placement orders an `approved` basket only while it still holds exactly those;
one whose lines or payer differ is refused in the same way, with
`409 ORDER_CART_APPROVAL_REQUIRED`. So is one whose coupon no longer counts:
the refusal takes the coupon off and sends the basket back to its approver.
A basket approved before release 0.115.0
recorded none of this, so the upgrade sent every such basket that could still be
ordered back to `pending`, for its approver to approve again.

### Automatic approval up to an amount {#approval-limit}

An organization can set one limit, an amount and a currency, up to which its
members' carts need no approval. Without a limit nothing changes.

- **What is compared.** The net value of the goods after every discount, at the
  prices they may be ordered at now. Delivery and the payment surcharge are left
  out. A cart worth exactly the limit is within it. A cart with a line in another
  currency, or with a line that has no price, needs approval; nothing is converted.
- **What the buyer sees.** A cart within the limit goes straight to the checkout:
  its approval state stays `not_required`, nobody gets an e-mail, and it cannot be
  sent for approval. A buyer whose role needs approval reads the limit on the cart
  page: *"Carts up to 500.00 PLN net need no approval."*
- **When it is judged.** On every read of the cart, and again when the order is
  placed. A cart that comes to more than the limit, because of a new line, a price
  or a lost coupon, needs approval from then on, and an order placed from it is
  refused with `409 ORDER_CART_APPROVAL_REQUIRED`.
- **When it cannot be judged.** A cart whose value cannot be worked out, because
  prices, VAT or promotions do not answer, can still be read, and its approval stays
  as it is. Sending it for approval and ordering it fail, and no approver gets an
  e-mail.
- **Changing it.** A cart that already waits for approval keeps waiting when the
  limit is raised; the buyer takes it back by changing it, and can then order it.
  A lowered limit does not affect placed orders. When organizations are merged, the
  surviving one keeps its own limit, and has none if it had none.
- **What is recorded.** The history of a cart ordered only thanks to the limit gets
  `approval_auto_granted`, with the limit, the amount and the currency. Each change
  of the limit is in the audit log as `cart.approval_limit_set`, which names the
  changed fields, not the amount.

The limit is set by a member who holds both *Approve and reject colleagues' carts*
and *Place orders without approval*, on the page of the organization's carts in the
store. A member who approves carts but whose own carts need approval reads the limit
there and cannot change it. It is also set by an operator who holds
`carts:approval_limit:write`, on the **Commerce** tab of the organization in the
admin panel. There is one value, and the last change wins.

The limit counts one cart at a time: a member can split a purchase into several
smaller carts, each within it. The page of the organization's carts lists them
all, the ordered ones included. Members who order without approval, orders placed by
an operator or through the order API, and one-click orders do not use the limit.

### Approval e-mails

Each approval step sends an e-mail, after the step has been saved:

| E-mail (template code) | Sent when | To |
| --- | --- | --- |
| Cart sent for approval (`cart_approval_requested`) | A member sends a basket for approval, or the system sends an approved one back because it changed its prices or took its coupon off | Every member of the Organization whose role holds *Approve and reject colleagues' carts* (administrators included) — one message each, never the sender. A blocked, deleted or anonymised member is not told. |
| Cart approved (`cart_approved`) | An approver approves the basket | The member who owns the basket, naming who approved it |
| Cart rejected (`cart_rejected`) | An approver rejects the basket | The member who owns the basket, with the reason the approver gave |

- Each message is written in its reader's own language, the one on their
  account, when the store (sales channel) the basket belongs to offers it, and
  in the store's default language otherwise. Two approvers of one basket can
  each get it in a different language.
- The subject and body of each message ship in English and Polish and can be
  edited per language and per store, or switched off, on the e-mail templates
  screen (group *carts*).
- Each message has a button to the page where its reader acts (template variable
  `cart.url`): an approver's opens the basket among the Organization's, a
  buyer's opens their cart page. The page is in the store the basket belongs to,
  in the language of the message. A text you saved yourself stays as you wrote
  it; add the variable to give it the button.
- A message that cannot be sent — no mail server, the template switched off,
  the recipient's mail server refusing it — never undoes or fails the approval
  step. It is written to the server log as *"the cart approval e-mail was not
  sent"*, with the cart, the template code and the reason.

## Public surface

### Storefront (buyer)

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/cart` | The active cart of the request's sales channel (lazy-create); the payload includes `status`, `approvalStatus`, `salesChannelId`, `grandTotal`, `discount`, `primaryCta`, `droppedLines`, `couponDroppedThisRead`, `lastActivityAt`, `previousRejection`, `approvalReturn`, `approvalLimit`, `vat` (see *Line prices*). Not gated by any permission |
| `POST /api/v1/cart/items` | Add line item (200-line cap enforced); answers the lines at their stored prices, without the discount and the VAT, which the next `GET /api/v1/cart` shows — `carts.create` for a signed-in member; a guest is not judged |
| `POST /api/v1/cart/items/batch` | Add several lines (`lines`, each as above) together — the members of a grouped product or a bundle. A line that cannot be ordered refuses all of them and nothing is added; more than 200 lines answer `422 CART_LINE_CAP_EXCEEDED` before any of them is looked up; answers and permission as above |
| `PATCH /api/v1/cart/items/:itemId` | Update quantity (accepts `0` to delete); answers the basket as `GET /api/v1/cart` does, the discount and the VAT included — permission as above |
| `DELETE /api/v1/cart/items/:itemId` | Remove line; answers the basket, as above — permission as above |
| `POST /api/v1/cart/items/:itemId/save-to-shopping-list` | Push line to a Purchase List — `shopping_lists.create` |
| `POST /api/v1/cart/touch` | Explicit page-open ping; bumps `last_activity_at` and reactivates an abandoned cart |
| `GET /api/v1/cart/upsells?limit=N` | Up-sell strip from Catalog `product_links` (kind = `up_sell`); each carries `unitPrice`, the net price the catalogue shows this basket's buyer (`null` for a product sold on request only, or when the prices could not be read; the lowest one, with `priceVariesByVariant`, where variants differ), and `vatRate`, the VAT rate this basket is charged for the product |
| `POST /api/v1/cart/coupon` | Apply (or replace, or clear) the active coupon code; answers the basket as `GET /api/v1/cart` does, the discount included; 422 `CART_COUPON_REJECTED` with reason on rejection — `carts.create` for a signed-in member; a guest is not judged |
| `DELETE /api/v1/cart/coupon` | Alias for `POST {code: null}` — as above |
| `POST /api/v1/cart/convert-to-quote-request` | Cart → Quote Request; source cart becomes `completed` with `converted_to_quote_request_id` set — `quote_requests.create` |
| `POST /api/v1/cart/from-quote-request/:qrId` | Quote Request → Cart; lines re-priced at the customer's current prices — `carts.create`. A quote an operator has not shared with its customer yet answers `404`, the same as an unknown one |
| `POST /api/v1/cart/from-shopping-list/:listId` | Shopping List → Cart; lines re-priced — `shopping_lists.convert`, judged first, and `carts.create` |
| `POST /api/v1/cart/submit-for-approval` | Buyer submits cart for approval. Refused with `422 CART_APPROVAL_NOT_REQUIRED` when the buyer's role holds `carts.order_without_approval` or the approval limit covers the cart, `422 CART_APPROVAL_ALREADY_SUBMITTED` for a cart already sent, and for a basket below a minimum — see *Order minimums* |

A refusal for a missing permission is `403 ORGANIZATION_PERMISSION_REQUIRED`,
naming the permission in `details.permission` and its translated name in
`details.permissionLabel`.

### Storefront (approvers)

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/organization/carts` | List every cart in the caller's Organization |
| `GET /api/v1/organization/carts/:id` | Detail of a member's cart, with its lines (`items`: name, SKU, quantity, unit price and line total as stored) and what they come to: `total` (the lines' net), `discount` with the coupon's code, `appliedPromotions` (what the discount is made of, as on the buyer's cart), `grandTotal` (net after the discount) and `vat`, computed as on the buyer's cart. `vat.grandTotalGross` is the amount to pay, without delivery and payment charges |
| `POST /api/v1/organization/carts/:id/approve` | Approve a pending cart; a cart not awaiting approval is `422 CART_APPROVAL_NOT_PENDING`, one's own pending cart `422 CART_APPROVAL_SELF_APPROVE` |
| `POST /api/v1/organization/carts/:id/reject` | Reject a pending cart with a required reason; refused as approve is |
| `GET /api/v1/organization/cart-approval-limit` | The organization's approval limit (`limit`, `null` when there is none) and when it was last changed |
| `PUT /api/v1/organization/cart-approval-limit` | Set the limit, or remove it with `limit: null`. Needs `carts.order_without_approval` too |

Gate: the organization permission `carts.approve` on every `organization/*`
route. Foreign-organization carts return 404 (anti-enumeration symmetry). The
Organization's *Cart approval* switch (`PATCH /api/v1/organization/policies/cart-approval`)
and its operator proxy (`GET`/`PATCH /api/v1/admin/organizations/:id/cart-approval-policy`,
with the panel on the admin's organization detail) are removed: approval is
decided by the roles.

### Admin

| Verb + Path | Capability | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/carts` | `carts:read` | Paginated platform-wide list (status / approvalStatus / org / customer / channel / date filters) |
| `GET /api/v1/admin/carts/:id` | `carts:read` | Read-only cart detail. `total` is the net after the discount, as the cart's `grandTotal`; `totalGross` is what the buyer pays, as the cart's `vat.grandTotalGross`, or `null` when a line's rate cannot be resolved. The list's `total` is the lines' net before any discount |
| `GET /api/v1/admin/carts/:id/audit` | `carts:read` | Cart-detail audit feed |
| `POST /api/v1/admin/carts/:id/reject` | `carts:reject` | Emergency terminal reject (requires reason); a completed or rejected cart is `422 CART_ALREADY_TERMINAL` |
| `GET`, `PUT /api/v1/admin/organizations/:id/cart-approval-limit` | `carts:approval_limit:write` | Read, set or remove an organization's approval limit |

## Entities

- `Cart` (one active per `(customer_account_id, sales_channel_id)`; partial
  unique index enforces this in PostgreSQL).
- `CartItem` (per-line `unit_price` — the price the line is ordered at —
  cached `recomputed_*` columns, and the `agreed_*` columns of a line seeded
  from an accepted quote).
- `CartApprovalLimit` (`cart_approval_limits`, at most one per organization).
- `CartAuditEntry` (typed per-cart feed; indexed on `(cart_id, occurred_at
  DESC)`). Every state transition also lands a row in the existing
  `audit_log_entries` table for the platform-wide audit timeline: written by
  the Command Bus for the writes that run as Commands (submitting for
  approval, approving, rejecting, the administrator's rejection, every line
  added, changed or removed, the guest basket merged in at sign-in, the
  basket opened with the lines of an earlier one, and the approval re-arm those
  line writes cause), and via `AuditPort` for the rest.

## Line prices

A cart line is ordered at its stored `unit_price`, so that price is always the
price for the line's **current** quantity:

- Adding a product, adding more of a product already in the cart, changing a
  line's quantity, merging an anonymous cart at login and seeding a basket from
  a past order (a reorder) all store the price for the resulting quantity — a
  quantity tier of a price book applies to the quantity actually ordered.
- The price comes from the price books (the `price_lists` module), for the
  line's product **and variant**, on the basket's sales channel, for the
  basket's buyer: the base price, a catalogue price for everyone on the channel,
  the buyer's organization or customer-group price, and a sale when it is lower.
  There is no other source: a line no price book prices is not orderable and is
  refused with `422 CART_PRODUCT_UNPRICED` — the buyer can ask for a quote
  instead. A product sold on request only is refused with
  `400 CART_PRODUCT_QUOTE_ONLY`.
- A **bundle** or a **grouped product** is sold as the products it contains: its
  product page adds one line for each. The set itself is refused on every way
  into the cart with `422 CART_PRODUCT_COMPOSITE` (`details.productId`,
  `details.productType`), because a line of the set alone would not say what to
  ship. Quick order reports the line, a shopping list and a reorder leave it out
  and name it (`composite_product`). A line from an accepted quote, and one that
  was in a cart before this rule, stay.
- A product **sold in variants** (`configurable`) is ordered as one of its
  variants. A line that names none is refused on every way into the cart with
  `422 PRODUCT_VARIANT_REQUIRED`, and one whose variant was deleted or belongs to
  another product with `422 PRODUCT_VARIANT_NOT_FOUND` (`details.lines`). A
  product with no variants left is not for sale. A line that was in a cart
  before this rule, or whose variant is deleted later, stays there and is marked
  (`unavailableReason` `variant_required` or `variant_unavailable`): the buyer
  chooses a variant on the product page and removes the old line. When the product
  has no variant left the reason is `no_variants`, and the line can only be
  removed. The cart never
  picks a variant by itself. A line with a variant answers its SKU and its label
  (`variantSku`, `variantLabel`) in the language of the request, beside the
  product's `productSku`; the basket, the checkout and the approval screen show
  them. On a line priced by a quote the reason is
  `awaiting_seller`: the seller sets the variant on the quote.
- A line seeded from an accepted quote keeps the agreed price only while it
  holds the agreed quantity. At any other quantity it is priced from the price
  books, and it gets the agreed price back at the agreed quantity.
- The unit price is stored **at four decimal places, unrounded** (`numeric(14,4)`, as the price
  book holds it): a screw at 0.0125 is carried as 0.0125, not 0.01. Only the line's value — the unit
  price × the quantity — is rounded to two places, half-up, once: 10 000 of them are 125.00. A line
  added before release 0.108.0 carries a two-place price and is repriced before placement when the
  current price has more places.
- The cart and the order are in the sales channel's **default currency**, whatever currency the buyer
  chose in the header. When the two differ, the product page and the cart say so.
- Each line records **where its price came from** in `price_source`: `agreed`
  (a quote's agreed price), `base`, `catalogue`, `buyer` or `sale` (the price-book
  step that priced it); it is `null` on a line priced before price books existed.
  Order placement copies it onto the order line.
- `GET /api/v1/cart` shows every line at the price placement would charge now,
  through the same chain, and shows a line placement would refuse as
  unavailable.
- `GET /api/v1/cart` also answers the cart's **VAT**, computed the way the
  order computes it: each line's rate is resolved from the tax rules (the
  `taxes` module) for the product's tax class, the organization's VAT status
  and its registered country — 0 % for a VAT-exempt or reverse-charge
  organization — and the VAT is worked out **per rate, on the sum of the line
  nets at that rate, rounded half-up once**; gross = net + VAT. `vat`
  carries one row per rate (`taxRate`, `net`, `vat`, `gross`) and `vatTotal`, of
  the goods before the discount, and `subtotalGross`, `discountNet` and
  `grandTotalGross`; each line
  carries its `taxRate` and `lineGross`, its own rounding of its gross, which
  is informational — the line grosses can add up to a cent more or less than
  the total. The storefront shows these figures and computes no VAT of its own;
  where the read carries none (`vat: null`), it shows net amounts.
- **`grandTotal` is a net figure**: the goods' net after the discount,
  `subtotal − vat.discountNet`. `discount.amount` is gross, what the coupon or
  promotion promises; `vat.discountNet` is what it takes off the net, because
  the discount lowers the goods' VAT as on the order. What the buyer pays is
  `vat.grandTotalGross`, `vat.subtotalGross − discount.amount`. The cart page
  shows the discount net to a buyer who sees net prices, with the coupon's
  gross amount beside its code, and gross to one who sees gross prices.
- **The cart's VAT is an estimate until checkout; placement is the authority.**
  The cart resolves its rates for the organization's **registered country**,
  because no billing address has been chosen yet. Placement resolves them for
  the **billing address** chosen at checkout, so a billing address in another
  country can change the rate — and with it the VAT and the gross — at
  checkout. The order also adds delivery and the payment surcharge, which the
  cart does not carry.
- At order placement the Orders module asks this module whether every stored
  price is still current. If one is not — typically a price book changed after
  the line was added — the placement is refused with
  `409 CART_PRICE_CHANGED` (`details.lines` names each line with its previous
  and current unit price), the cart is brought up to date, and the buyer
  reviews it before placing the order again.

**For developers.** The whole chain is one function,
`CartLinePricing.orderablePrices`
(`src/backend/services/cart-line-pricing.ts` in this module): the agreed
price at the agreed quantity, else the price books through one batched
`resolveLinePrices` call for every line of the basket (with each line's
`variantId`), else nothing. Adding, merging, changing a quantity, reading the
cart (`CartPricingRecompute`) and the placement check all call it, so the price
a buyer sees in the basket is the price placement charges —
`backend/test/integration/carts/cart-read-equals-placement.test.ts` holds that.
The VAT is `cartVatMoney` (`src/backend/services/cart-money.ts`), which calls
the contracts' `vatByRate` — the function the order's totals call — with the
rates `createProductTaxRateResolver` (`@endora-commerce/contracts`) resolves — the rule the
catalogue's `vatRate` uses too, so a product's gross on its page and in the cart come from one rate;
`backend/test/unit/carts/cart-vat-equals-order.test.ts` and
`backend/test/integration/carts/cart-vat-equals-placement.test.ts` hold the
cart's figures to the order's.

## Buying for a related payer {#buying-for-a-related-payer}

When the *Related payers* module is on and a buyer's link to a payer is on the **payer's**
commercial terms, `PUT /api/v1/cart/buying-for` sets the active cart's `buyingFor` to that payer
(`{ "payerOrganizationId": null }` clears it). The cart is then repriced for the payer: line prices, line VAT (the payer's
VAT status and country) and promotions, the promotion use recorded against the payer. The reply
carries a repricing summary — per line before / after, lines left without a price, promotions added
and removed.

Every cart read checks the link again. If it is no longer usable, its terms went back to the
buyer's, or the module is off, the cart returns to the buyer's own prices and the reply carries
`buyingForReset` with the reason. The cart's context is cleared when the cart completes. Without
the *Related payers* module no payer can be chosen, and a cart bought for one is priced for the
buyer on its next read.

## Settings

| Key | Default | Description |
| --- | --- | --- |
| `carts.abandonment.inactivity_minutes` | `10080` (7 days) | Minutes of inactivity before an `active` cart is considered `abandoned`. `0` disables the sweep. |
| `carts.abandonment.notification_recipient` | `""` (empty) | Single e-mail address to notify on abandonment. Empty = no notification e-mail (the status flip still occurs). |

Seeded by the module-lifecycle ManifestReconciler on backend boot (see
`packages/modules/carts/src/manifest.ts`).

## Merge-on-login

`cart-service.ts#mergeAnonymousIntoCustomer()` is run by the step this module
registers for a completed sign-in, `carts.merge_guest_basket`
([sign-in steps](organizations.md#sign-in-steps)). Conflicting line items combine
quantities, and merged and moved lines take the price the customer may order
them at; the anonymous cart cookie is invalidated atomically. The source
anonymous cart's `status` flips to `'completed'` (not `'abandoned'`) so the
sweep does not later fire a stray abandonment notification for it.

A member whose role lacks *Create and edit carts* (`carts.create`) is not
merged: the outcome is `skipped_permission`, no line moves, nothing is audited,
and the guest basket stays `active` with its token and its lines. The sign-in
succeeds and reports no merge.

## Abandonment sweep

`cart-abandonment-worker.ts` exposes a plain async `sweep(now?)` mirroring
the `RfqExpiryWorker` pattern. The sweep:

1. Reads `carts.abandonment.inactivity_minutes` (≤ 0 disables).
2. Selects `active` carts whose `last_activity_at < now - threshold` AND
   `abandonment_notified_at IS NULL` (idempotency).
3. Flips status to `abandoned`, stamps `abandonment_notified_at = now`.
4. Writes one `cart_audit_entries.abandonment_swept` row per affected cart.
5. Dispatches an e-mail to the configured recipient **only** for non-empty
   carts (empty carts flip status but suppress the notification per the
   spec edge case).
6. Notification dispatch failures do not roll back the status flip.

Reactivation: opening the cart page (`touch`) with no active cart returns the
buyer's latest cart that the sweep marked `abandoned` to `active` and clears
`abandonment_notified_at` so the next abandonment cycle can re-notify.

The sweep runs on its own: a BullMQ Job Scheduler, `carts.abandonment.sweep`,
fires every 15 minutes in every process that runs queue consumers, and the
consumer stops while `carts` is unavailable on the platform. A tick first asks
whether any cart is due — an idle active cart past the threshold, or a working
basket older than an hour — and runs a pass only when one is, so an idle
instance writes no `tenant.escape_hatch` audit row for it. Repeated or
concurrent passes are harmless: a pass takes only carts that are still due.

## Taking turns

One process handles a set number of orders and quote requests made from carts
at a time, counted together, in the order they came. Together they use at most
60 % of its database connections, so the rest of the shop always has some; an
order counts as one connection, a quote request made from a cart as two. The
others wait at most 10 seconds and are then refused with `409 VERSION_CONFLICT`
(`details.code: 'checkout_busy'`): nothing was started,
and the buyer can try again.

A module that places orders through `orderCommandPort.place` needs to do
nothing: every placement takes its turn. An order placed by a hook of another
order runs in that order's turn.

## Conversions

- **Cart → Quote Request**: `RfqService.createForCustomer` is reused; the
  cart's buyer-snapshotted unit prices are passed as each line's **reference
  price** (`options.lineReferencePrices`, stored in the quote line's
  `reference_unit_price` / `reference_currency`), not as a customer proposal:
  the resulting lines carry `desired_unit_price = null`, so the conversion also
  works for a customer who may not propose prices. Sales sees the cart price as
  the line's *price at request* on the admin quote-request screen. The source
  cart's items are deleted and the cart flips to `'completed'` with
  `converted_to_quote_request_id` set. A line in a packaging unit is sent with
  its `packagingUnitId`; a line whose unit has since been deleted is sent as
  plain pieces, with its piece quantity unchanged.
  A cart gives one order or one quote request, never both: one an order was
  placed from meanwhile answers `409 VERSION_CONFLICT` (`details.code:
  'cart_ordered'`), and no quote request is made. The same cart converted twice
  at once gives one quote request, and both requests answer with it. When the quote request fails,
  the cart stays open with its lines. A conversion waits at most 10 seconds for
  the cart and for its turn (see *Taking turns* below). Then it answers
  `409 VERSION_CONFLICT` with nothing changed: `details.code: 'cart_busy'` when
  the cart was held, `'checkout_busy'` when no turn came.
- **Quote Request → Cart**: adds the QR's items as one batch
  (`CartService.addItems`, see *Order minimums* below), priced from the price
  books like any other line. The QR's `desired_unit_price` is intentionally dropped — the
  buyer's current contractual prices are the source of truth. Unavailable /
  no-price / not-purchasable lines are skipped and returned in
  `droppedLines[]` with typed reasons; a line below a product's minimum is
  dropped with `below_minimum` and its `minimum` (it used to be reported as
  `no_price_in_customer_list`), and a product the buyer may no longer see with
  `not_purchasable`. Each entry also has an optional `message`, the reason as
  a sentence in the language of the response, for a client that has no wording
  of its own for the reason. The same goes for `skippedLines[]` of
  `previousRejection` and `previousOrganization` in the cart.
- **Accepted Quote Request → Cart** (`POST
  /api/v1/quote-requests/:id/convert-to-order`, owned by the Quote Requests
  module): the cart is cleared and seeded with the quote's lines at the
  **agreed** unit prices through `CartWritePort.replaceItemsForCustomer`, and
  remembers the quote it was seeded from in `source_quote_request_id`. Each
  line remembers the quantity its price was agreed for, and keeps the agreed
  price only at that quantity (see *Line prices*). Adding a line, removing one
  or changing a quantity keeps the mark; removing the last line, or seeding the cart again from
  another source (a reorder), clears the mark. An order an administrator
  creates for the customer leaves the basket and its mark alone (see *Working
  baskets*). The Orders module reads it at placement and decides whether the order
  may record the quote. The re-priced copy above sets no mark.

  A line of the accepted quote whose product a sales channel's website rule
  alone leaves off the basket's channel (the product visibility rules module)
  is kept. The cart view shows it as available and judges it on its minimums,
  but gives it no product link (`productSlug: null`), because the product page
  still answers 404. Submit-for-approval judges it the same way, and the Orders
  module places it while the basket's quote vouches for it. A line off the
  channel for any other reason — inactive there, outside its publication window,
  restricted to another organisation — reads unavailable as before. The re-priced
  copy above (`POST /api/v1/cart/from-quote-request/:id`) still drops such a line
  as `not_purchasable`.
- **Shopping List → Cart**, and *Save to list* on a cart line: the
  `shopping_lists` module does the work. It registers itself at boot in
  `cartShoppingListRegistry`, a port this module owns, so every installation has
  both without wiring anything. While `shopping_lists` is off or not installed,
  both are refused. A composition that contributes its own
  `cartShoppingListBridge` keeps it.

## Lines that cannot be filled {#lines-that-cannot-be-filled}

The cart view (`GET /api/v1/cart`) says of each line whether an order would be
refused for its stock, before the buyer places it. The storefront shows it on
the line, in the checkout summary and on the page after a refused order, and
does not offer the order while a line is short.

| `unavailableReason` | Meaning |
| --- | --- |
| `out_of_stock` | Not one piece can be ordered now |
| `insufficient_stock` | Some can, but fewer than the line asks for. `orderableQuantity` says how many, only where `inventory.display_mode` is `exact` |

- The answer is the inventory module's (`inventoryOrderabilityPort`), counted as
  the order placement counts: what open orders reserve is taken off, and lines
  of the same stock are judged one after another. The inventory page describes it.
- A line refused for another reason (its product or variant is gone, or it has
  no price) says that reason.
- Quick order and a saved list leave a sold-out line out, name it with
  `STOCK_UNAVAILABLE` or `out_of_stock`, and add the rest; ordering again does
  the same. A line of which some pieces can be ordered is added, and the cart
  says what is wrong with it. A line added one by one on the product page is not
  checked, and neither is a line an operator adds or an accepted quote: the cart
  says it on its next read.
- It is a statement of the moment. The placement checks the stock again under
  its locks and refuses with `409 STOCK_UNAVAILABLE`; the refusal's details name
  the product (`productId`, `sku`, `productName`), its `variantId` and the
  quantity asked for, never what is left.
- While the inventory module is off, no line is reported as short and orders are
  placed without a stock check.

## Order minimums

The cart applies the catalogue's minimum order quantities — the product's
minimum in pieces and each packaging unit's minimum in units, counted over every
line of the product in the cart (the Catalog module's page defines both).

- **Add and edit** (`POST /api/v1/cart/items`, `PATCH /api/v1/cart/items/:itemId`)
  judge the cart as the change would leave it, after the existing quantity,
  product, channel and packaging-unit checks and before pricing. A change that
  leaves the line below a minimum is refused with
  `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`; the message names the product and
  the minimum in the language the response is answered in (the request's
  `Accept-Language`, q-weights honoured, otherwise the channel's default
  language), and nothing is written. An edit to `0`
  and `DELETE` always remove the line. Editing a line whose product no longer
  exists answers `404 PRODUCT_NOT_FOUND`.
- **The cart view** (`GET /api/v1/cart`) gives each line `minOrderQuantity`
  (the product's minimum in pieces, `null` for none) and `belowMinimum`
  (`{ kind, minimum, packagingUnitName? }` when the line is below a minimum and
  not exempt, else `null`); the storefront flags such a line and blocks
  checkout. A line whose product record is gone is reported
  `unavailable: true` with `unavailableReason: 'not_purchasable'`. So is a line
  whose product is no longer available at the basket's sales channel and
  language (switched off there, outside its publication window or outside the
  channel's audience); such a line keeps its `productName` and `productSku`, so
  the buyer can tell which line it is, and has `productSlug: null` — the
  storefront shows it without a link, because its product page answers
  `404` there. Each line carries `productThumbnailUrl`, the picture a listing
  of the basket's sales channel and language shows of the product, or `null`:
  the product has none, or it is not available there. Placing the order still refuses it. **If the
  catalogue cannot be read the view fails with a `5xx`** instead of answering
  a cart without these flags. The mini view (`?view=mini`) is unchanged.
- **Batch adds** — quote request → cart, shopping list → cart, quick order and
  the admin's and the external API's order creation — go through
  `CartWritePort.addItems`. It resolves every line first with the single add's
  checks: a line whose product is unknown, hidden from the buyer or not in the
  channel gets the unknown-product answer, with no name and no minimum. It then
  judges the resolved lines together with the cart — a product's lines in the
  batch are summed, so `A-red × 5 + A-blue × 5` meets a minimum of 10 — and adds
  only the lines that pass, reporting the rest. Lines already in the cart are
  never rejected. A caller asking for `throw` now fails **before anything is
  added** when a line cannot be resolved; one asking for `report` receives every
  failure as an outcome. A caller may also ask for a line below a minimum to
  refuse the whole batch before anything is written, and — for a customer — for
  the batch to go into a new working basket instead of the active one (see
  *Working baskets*), which is created only once the batch has passed and
  deleted again if writing a line fails: that is how admin order creation,
  one-click buy and the external order API place an order without touching the
  customer's basket. Before the working basket is created, the batch also
  prices every line it is about to write, so a product with no price or one
  sold on request only refuses the request with nothing written. At most 200
  lines per call. `CartWritePort.previewItem` answers the working basket one line
  would make, with the same checks and nothing written.
- **A basket filled from an accepted quote request** keeps the quote's
  negotiated quantities: each line seeded from the quote is exempt from the
  minimums **while its quantity equals the quote's quantity** for that line
  — the quantity its agreed price holds at (`cart_items.agreed_quantity`).
  Changing it makes the line an ordinary
  line until it is set back to the quote's quantity, which is allowed even
  below the minimum. Lines added afterwards are checked as usual, and an exempt
  line's pieces still count toward the product's total when another line of
  that product is checked. The cart takes the basket's quote mark at face
  value; checkout and placement confirm the quote is still valid (the Orders
  module's page). Seeding the basket again — from another quote or a reorder
  — replaces it, and with it every earlier exemption.
- **Submit for approval** (`POST /api/v1/cart/submit-for-approval`) refuses a
  basket that could not be ordered, after the endpoint's existing refusals: a
  line whose product record is gone answers `404 PRODUCT_NOT_FOUND` with every
  such line's `cartItemIds`; a line below a minimum answers
  `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`, every offending line in
  `details.lines` with its `cartItemId`, in the language the response is answered
  in. Nothing is written and the cart stays `not_required`. Unlike the cart view,
  submit does not take the quote mark at face value: a quote-seeded line is
  exempt only once the Orders module confirms the quote is still valid — the
  buyer's organization's, `Approved`, not expired, not yet ordered, an agreed line
  still in the basket — the check the checkout preview makes. While the Quote
  Requests module is off nothing is exempt. A basket whose quote has lapsed is
  therefore refused at submit although the view does not flag it; the storefront
  shows the refusal's message.

## Coupon application

The carts module never owns promotion logic — it plumbs the buyer's coupon
code through `PromotionService.applyToCart(snapshot)`. The
`CartCouponService.apply(cart, code)` method:

1. Looks up the named `Promotion` row.
2. Runs the pre-checks (existence, validity window, organization, customer
   group, sales channel, usage limits, min cart subtotal) and emits a typed `CouponDropReason` on the
   first failure: `wrong_channel` for a coupon the basket's channel does not
   offer, `usage_limit_reached` for one that is used up, `wrong_organization` and
   `wrong_customer_group` for one that is meant for somebody else.
3. If pre-checks pass, calls `applyToCart` and verifies the named promotion
   is in the returned `appliedPromotions[]`.
4. On success: writes `cart.applied_promotion_code = code`, audits
   `coupon_applied`, withdraws an approval or a submission if the code is new to
   the cart.
5. On any failure: returns `{outcome: 'dropped', reason, shortfall?}` and
   does not change the cart.

`GET /api/v1/cart` calls `reevaluateOnRead(cart, items)`: a code that no longer
counts (it expired, its usage limit is used up, the channel no longer offers it,
it is meant for another organization or customer group,
or the cart fell below its minimum spend after a line was
removed) is dropped, the response surfaces `couponDroppedThisRead`, and an approved
cart returns to its approver (see *Lifecycle*). `CartCouponCheck` holds
the rule; the approver's decision and placement ask it too. A coupon that counts
and gives nothing, because another promotion is better for the buyer, stays on
the cart. Placement refuses any cart whose coupon no longer counts and takes the
coupon off (`409 ORDER_COUPON_REMOVED`, or `409 ORDER_CART_APPROVAL_REQUIRED` for
an approved cart), so a buyer never pays more than the cart showed without being
told.

Each entry of the cart's `appliedPromotions[]` carries the `code` it applied by, `null`
for a promotion that applies without one, and never the promotion's name, which is
internal. The cart page, the checkout and the page on which the organization approves
the cart show the coupon with its own discount, which the buyer alone can remove, and
the promotions without a code together on one line, *Promotion*;
`discount.amount` is all of them together, and a single discount row names the code only
when no other promotion takes part.

## Extension points

- **Re-pricing-on-read** — `GET /api/v1/cart` prices every line through
  `CartPricingRecompute`, which runs `CartLinePricing.orderablePrices`; the
  result is kept in `CartRecomputeCache` (30 s Redis TTL), which every cart write
  invalidates. The mutation answers return the stored `unitPrice`.
- **Email dispatch** — the submit-for-approval / approve / reject e-mails go
  out through `transactional_emails` (see *Approval e-mails*). The abandonment
  e-mail is the `cartAbandonmentNotifier` contribution point, which a
  deployment supplies; without one the sweep flips the status and sends
  nothing.
- **Abandonment scheduler** — the sweep is a BullMQ repeatable job
  (`cart-abandonment-sweep-worker.ts`, `startCartAbandonmentSweep`), attached through `ctx.worker` so it stops with the module. The ops CLI
  `pnpm run cli carts abandonment-sweep`, run in the root of an instance, runs
  one extra pass by hand; in a checkout of the Endora Commerce repository it is
  `pnpm --filter backend run cart:abandonment-sweep`.
  It is a manifest-declared command the host runs, so it sweeps through the
  composition's own `cartAbandonmentWorker` — see
  `packages/modules/carts/src/backend/cli/abandonment-sweep.ts` for the body and
  the `cliCommands` export in `packages/modules/carts/src/manifest.ts` for the
  declaration.

## Audit retention

`cart_audit_entries` is the **per-cart action log** (line added/removed,
quantity changed, coupon applied/cleared/dropped, approval submitted /
approved / rejected, sweep marked the cart abandoned, conversion to /
from a Quote Request, conversion from a Shopping List). Every row also
lands in the platform-wide `audit_log_entries` table, in the same
transaction: the Command Bus writes it for a cart sent for approval,
approved, rejected by an approver or rejected by a platform administrator,
for every line added, changed or removed, for the guest basket merged in at
sign-in — one entry per line of a batch — and once for a basket opened with the
lines of a rejected basket or of the previous organization's, and `CartAuditService` for the other actions. The audit-log entry carries the
state codes only; the reason and the details stay on the cart's row here. So
the carts table is the canonical
denormalised view used by the Org-Admin and platform-admin "Cart history"
panel.

Retention policy:

- **Never auto-purge `cart_audit_entries`.** Org admins and the platform
  admin rely on a complete history to defend approval decisions and
  reproduce buyer disputes. The table is append-only — services never
  `UPDATE` or `DELETE` rows, with the one exception below.
- **Anonymisation erases the reasons, and only them.** When the customers
  module's retention sweep anonymises a customer account, the reason an
  operator or an approver gave for rejecting each of that account's carts is
  set to empty: on the cart itself and on every entry of its history. The
  cart keeps its status, when it was rejected and by whom; the history keeps
  every entry, with its action, actor, time and states. Each cart changed gets
  one `cart.anonymized` entry in the platform audit log, with no actor, that
  records only whether the cart had a reason (`hadRejectedReason`). A cart the
  account only approved or rejected for a colleague is the colleague's and
  keeps its reason. A later run finds nothing left and writes nothing; no
  event is sent.
- **Cart deletion cascade.** `cart_audit_entries.cart_id` is `ON DELETE
  CASCADE`. We do not currently delete carts in production; if a future
  GDPR / right-to-erasure workflow ever does, the audit trail follows.
  When that workflow lands, mirror the carts row plus its audit entries
  into a long-term audit-only archive table *before* the cascade fires —
  do not silently lose history.
- **Production data-purges must exclude `cart_audit_entries`.** Any
  scheduled job that prunes carts, customer accounts, or organizations
  for storage hygiene MUST either skip `cart_audit_entries` or archive
  it first. Reviewers: add this table to the exclusion list in
  `packages/modules/audit_logs/src/backend/retention-policy.ts` when that policy
  is introduced.
- **The platform-wide `audit_log_entries` table follows the audit_logs
  module's retention policy** (controlled outside this feature). The
  carts-side mirror in `cart_audit_entries` is the source of truth for
  the carts UI even when the platform-wide table has aged out.

## When organizations are merged {#when-organizations-are-merged}

Open carts move to the organization that stays with their buyers and are repriced in its context
on their next read; a line that loses its price stays in the cart, marked as unpriced. A cart
*Buying for* the duplicate buys for the organization that stays instead, and the setting is
cleared when that is the cart's own organization. See *Merging duplicate organizations* in the
Organizations documentation.
