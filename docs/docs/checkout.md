---
sidebar_position: 20
title: Checkout
---

# Checkout (Kasa)

Checkout is the storefront flow that turns a non-empty **Cart** into an
**Order**. A signed-in Customer confirms a shipping and a billing address,
chooses a shipping method and a payment method, optionally applies a coupon and
adds a comment, and places the order. On success the cart becomes `completed`,
an Order is created at the payment method's pending status (shown to the buyer
as *New*), and the buyer lands on the **Success Page**; on failure the cart is
left untouched and the buyer lands on the **Failure Page** with a retry button.

For billing, a member of a company who may manage its addresses can also choose the
company's **registered address**, as long as it is complete, its country is one the
shop takes and the address book does not hold it yet. It is never chosen beforehand.
Placing the order saves it to the company's address book, as a new address is.

This page documents the two operator-facing aspects most likely to need
configuration: the **business Order ID** and the **eligible method lists**. For
shop authors it also documents the **checkout sections** a module adds to the page.

## Business Order ID

Every order carries two identifiers:

- `id` — the internal database UUID. Used for foreign keys, admin tooling, and
  logs. **Never shown to the Customer.**
- `businessId` — the **customer-facing business Order ID**, shown on the Success
  Page, in the order-confirmation e-mail, and in the storefront order list and
  detail views.

The business Order ID is generated at placement as:

```
<prefix><sequence><suffix>
```

- `<sequence>` is drawn from a dedicated, monotonic Postgres sequence
  (`orders_business_id_seq`). It never resets, so the ID is globally unique
  regardless of any later prefix/suffix change.
- `<prefix>` and `<suffix>` are **admin-configurable** and resolved per Sales
  Channel.

### Configuring the prefix / suffix

In the Admin Settings UI, open the **Orders** group and edit:

| Setting | Default | Example |
|---------|---------|---------|
| `orders.business_id.prefix` | `` (empty) | `ORD-` |
| `orders.business_id.suffix` | `` (empty) | `-2026` |

With the defaults, a business Order ID is just the bare number (e.g. `1042`).
With the example values it becomes `ORD-1042-2026`. Both settings are
Sales-Channel-scopable, so different channels can use different formats.

Changing a value affects **only orders placed afterward** — existing business
Order IDs are immutable.

## Eligible shipping & payment methods

The checkout shipping- and payment-method sections list exactly the methods
that are:

1. **active** (status `Active` in the Admin UI),
2. assigned to the buyer's current **Sales Channel**,
3. allowed for the buyer's **Organization**, and
4. accepted by the adapter's `validateUseOnStorefront` validator.

These rules are owned by the Payment Method and Shipping Method modules; checkout
only renders and submits the buyer's choice. A method's surcharge
(`additionalPrice` for payment, `cost` for shipping) is reflected in the order
total and the confirmation e-mail.

## Coupons

The coupon entered at checkout is applied to the **cart**, which is the source
of truth the order-placement transaction reads. The discount is reflected in the
checkout summary before the order is placed and is stamped onto the Order
(`promotionCode` + `discountTotal`) and the confirmation e-mail. At most one
coupon is active at a time; entering a new code replaces the previous one.

## Failure handling

Order placement runs in a single database transaction. If it fails — empty cart,
out-of-stock line, an ineligible/inactive method, an address that is no longer
owned, an organization that cannot transact, or a payment-gateway initiation
error — the transaction rolls back, **the cart is left unchanged**, and no Order
is created. The buyer is routed to the Failure Page with a reason-appropriate
message and a *Try again* button. A payment that is declined **after** the order
is created (e.g. a failed gateway callback) is handled on the Order via the
payment lifecycle, not by re-running checkout.

## Checkout sections

A **checkout section** is a part of the checkout page that a module owns: a
field, a choice, a statement the buyer agrees to. Since 0.118.0 the storefront
has one place for them, between the customer note and the order summary. The box
for e-mails asking for a review is one (`product_reviews.requestConsent`). This
part is for shop authors: the sections are code in your copy of the storefront,
not a setting.

The contract is `storefront/lib/checkout/sections/contract.ts`. A section has:

- `id` — `<moduleId>.<localName>`, unique. The module decides whether the
  section is there, and its `order.place` hook is the one that receives the
  section's value.
- `order` — its place: lower first, then by `id`.
- `fields` — the form field names it renders and reads. None may be a field of
  the core checkout or of another section.
- `load` — what it needs to render, or `null` for nothing.
- `render` — its markup, rendered on the server.
- `extension` *(optional)* — the value handed to the module, or nothing.
- `afterPlaced` *(optional)* — work once the order exists.
- `refusals` *(optional)* — the wording of the module's refusal codes, as
  storefront message keys.
- `buyerOnly` *(optional)* — shown only to the customer acting for themselves,
  never to an administrator acting for them.

### Adding a section

Add an entry to `storefront/lib/checkout/local-sections.tsx`. The file is yours:
the scaffold writes it empty and nothing regenerates it. The value the section's
`extension` answers reaches its module's hook as
`extensions[<moduleId>][<localName>]` of `POST /api/v1/orders`, so the module
registers a hook on `order.place` — in an overlay module,
`ctx.commandHooks([{ on: ORDER_HOOKABLE_ACTIONS.place, phase: 'beforeCommit', … }])`
in its `backend.ts`. Registering the hook is what lets the placement carry the
module's key; a key no present module hooks is refused with
`422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.

### Removing a section

List its id in `hiddenSections`, exported from the same file. Neither adding nor
removing a section touches the checkout page or the template's list.

### Order

Every section, the template's and yours, takes part in one sort: by `order`, then
by `id`. The review-request consent has `100`, so a section of `50` renders above
it and one of `150` below it.

### When a module is off, and when a section fails

- A section whose module is off is not there at all: nothing is read or
  rendered, no value is sent and its `afterPlaced` does not run. Switched back on,
  it returns. If the storefront cannot read which modules are on, every section
  is tried and its own read decides.
- Every `load` runs together with the rest of the page. One that fails, or takes
  longer than half a second, renders nothing and never holds the page.
- A `render` that fails removes that section only; the checkout renders without it.
- Every section's `afterPlaced` together is waited for three seconds at most —
  not three seconds each — and always before the buyer leaves for a payment
  gateway. It cannot refuse the order: a failure is logged by its code only, and
  the order stands.
- When the backend answers that no present module takes a key (the storefront
  thought the module was on), the order is placed once more without exactly those
  keys, and the code is logged. An optional section never blocks an order.

### What reaches the module, and what does not

- All the sections' values together are at most **16 KiB**, measured on their
  JSON text. A larger body is refused before the order is placed.
- What a section's fields held is **not kept after a refused order**. Checkout
  keeps the buyer's addresses and methods for *Try again*, but the buyer enters a
  section's input again.
- Only the module's hook can refuse the order, with a code of its own. The buyer
  sees the failure page with the section's `refusals` wording; a code no present
  section names reads as the generic failure. The storefront itself decides
  nothing.
- A section the shop must not lose — a statement the buyer has to accept, say —
  enforces itself through its own hook refusing an order without it. **A module
  that is absent enforces nothing**: while it is off, its section and its hook
  are both gone.

### For hook authors

The buyer writes the value your hook receives. Your hook gets only its own
module's slice, unvalidated:

- Parse it with a schema of your own and **trust nothing in it** — no price, no
  permission, no id of another organization. Read anything like that from the
  order or your own tables.
- A missing slice is never a refusal: one-click, reorder, the admin create and
  the API key place orders through the same hook and send none.
- Who placed the order is `data.origin`, decided from who is signed in, never
  from the body. Read an origin you do not know as `integration`.
- Refuse with a `CommandHookRefusal` carrying a code your module declares and
  translates; the order, its stock, its credit and the cart all roll back.
- Never write the slice into a log or an audit entry: the platform does neither,
  and a value the buyer typed is theirs.
