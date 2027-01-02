---
title: Payment methods
description: Configured payment methods
---

# Payment methods (`payment_methods`)

CRUD over the configured payment methods that Customers can pick at
checkout. Each `PaymentMethod` row is backed by a registered **adapter**
(see *Adapter framework* below) and a per-Sales-Channel visibility list.

## Public surface

Admin routes are gated by `payment_methods:read` (reads) and
`payment_methods:write` (mutations) — the module's own codes since 2026-08-28.
They were `catalog:read` / `catalog:write` until then, which meant whoever could
edit a product could also decide how the shop takes money. A role that was
relying on the catalogue codes for this screen has to be granted the new ones on
`/admin-roles`; nothing grants them automatically, deliberately.

**Choosing a method's sales channels needs these codes and no other.** Where a
method is offered is part of configuring the method, so `payment_methods:write` is
sufficient to assign, replace and clear its sales channels, and `payment_methods:read` to
see the channels there are to choose from
(`GET /api/v1/admin/payment-methods/sales-channels`). Neither `sales_channels:read`
nor `sales_channels:write` is required — by decision, not by omission — and
holding the `payment_methods` codes grants nothing on the sales-channel screens.

`GET /api/v1/admin/order-statuses` is the one exception, and it is an any-of
rather than a widening: the route is registered here and accepts either this
module's or the `delivery_methods` read code, because the delivery-method screen
read it too. The second member was `catalog:read` while `delivery_methods` still
borrowed the catalogue's authority; it became `delivery_methods:read` when that
module minted its own pair, so no catalogue holder reaches the list. The
delivery-method screen now reads its own
`GET /api/v1/admin/delivery-methods/order-statuses`, so it keeps its statuses
with this module switched off; this route keeps its gate for API clients.

| Verb + Path | Audience | Gate | Purpose |
| --- | --- | --- | --- |
| `GET /api/v1/payment-methods` | public, buyer-aware | — | Eligible methods for checkout and configuring defaults |
| `GET /api/v1/admin/payment-methods` | admin | `payment_methods:read` | Full config (active + inactive), including `adapter`, `additionalPrice`, `currency`, `statusOn*` and sales channels |
| `GET /api/v1/admin/payment-methods/adapters` | admin | `payment_methods:read` | Registered adapter keys, for the admin adapter picker |
| `GET /api/v1/admin/payment-methods/currencies` | admin | `payment_methods:read` | Active currency codes for the surcharge picker, as `{ data: [{ code }] }`; no separate currency permission is required |
| `GET /api/v1/admin/payment-methods/sales-channels` | admin | `payment_methods:read` | The sales channels a method may be assigned to — `{ id, code, name, active }` for every channel, inactive ones included |
| `GET /api/v1/admin/order-statuses` | admin | `payment_methods:read` **or** `delivery_methods:read` | The shop's order statuses for the `statusOn*` selectors: `{ data: [{ code, name, defaultName, isTerminal }] }` in lifecycle order, `name` holding every language the shop named the status in. `503 ORDER_STATUSES_UNAVAILABLE` while they cannot be read |
| `PUT /api/v1/admin/payment-methods/:code` | admin | `payment_methods:write` | Upsert by code; a positive `additionalPrice` requires `currency` in the same request. `adapter` defaults to `kind`; `statusOn*` is validated against the shop's order statuses — see [Order statuses](#order-statuses) |
| `PATCH /api/v1/admin/payment-methods/:id/status` | admin | `payment_methods:write` | Availability alone — the one write the four gateway screens link to |
| `DELETE /api/v1/admin/payment-methods/:id` | admin | `payment_methods:write` | Delete — blocked with `409 PAYMENT_METHOD_IN_USE` (`details`: `paymentMethodId`, `paymentMethodCode`, `paymentCount`) when a `Payment` references the method, and with `409 PAYMENT_METHOD_USAGE_UNKNOWN` (`details`: `paymentMethodId`, `module: "payments"`) while the `payments` module is off; set it `inactive` instead. Both were `409 VALIDATION_FAILED` until issue #635 |

## Entities

`PaymentMethod` — `code`, `kind`, **`adapter`** (registry key), default +
per-language `name`, `status`, **`additionalPrice`** (flat surcharge, a gross
amount whose VAT follows the goods), **`currency`** (the surcharge's denomination,
or `null` for a free method), and the three Order-status references
**`statusOnPending` / `statusOnSuccess` / `statusOnFailure`**. Sales-channel
scoping via `sales_channel_payment_methods`; per-Organization availability via
`organization_payment_methods`.

## Order statuses {#order-statuses}

The three order-status pickers offer the statuses configured for orders in this shop, in
their lifecycle order and under the names the shop gives them in the admin's language — a
status the shop added included. The form says it in one sentence: stock, credit and the
withdrawal period follow the sent, completed and cancelled statuses, so a status of your own
does not trigger them.

- **A save checks what it changes against that list.** A status sent that differs from the
  stored one, and every status a new method is created with — the defaults `new` / `paid` /
  `on_hold` included — must be one the shop has; otherwise the save is refused with
  `422 VALIDATION_FAILED`, `details` names the field (`statusOnPending`, `statusOnSuccess`
  or `statusOnFailure`), and a refused default is named as the default. The sentence is in
  the reader's language.
- **A deleted status stays visible and blocks nothing else.** A method that stores a status
  the shop has since deleted shows *Deleted status (`code`)* in that picker, with a warning
  under it, and the list of methods marks it *Uses a deleted order status*. A save that
  sends that status back unchanged, or sends none, is not refused for it — a rename or a
  deactivation goes through — but a payment cannot move an order there until you choose
  another status.
- **The pending status cannot be a final one.** A terminal status (*Cancelled*,
  *Completed*, or one of the shop's own that no transition leaves) newly set as
  `statusOnPending` is refused with `422 VALIDATION_FAILED`: an order placed with the method
  would start in it and skip the steps that lead to it. A method that already stores one keeps
  it, with a warning under the picker and the mark *Pending payment ends the order* in the
  list.
- **A method an adapter installs keeps the statuses the adapter names.** A payment module's
  install step writes its method without this check — there is nothing to ask the shop's
  statuses of at install — and never swaps a status for another; one the shop does not have
  is marked in the list as above.
- **A payment that cannot move its order leaves a note.** When a payment is recorded and
  the order cannot be moved to the status the method names — the status no longer exists,
  or the order's lifecycle does not lead there from where the order is — the order stays
  where it is, and the order's history gets an internal note saying so. The note is written
  once per order, method status and starting status; it is not written when the order is
  already past that status. Buyers never see it, and no e-mail is sent about it.
- **While the statuses cannot be read**, `GET /api/v1/admin/order-statuses` answers
  `503 ORDER_STATUSES_UNAVAILABLE`, the pickers are disabled and show the stored codes as
  they are, and a save that changes no status still goes through. A save that sends a
  changed one is refused with the same code and `details.code: "change_status"`.

## Surcharge configuration {#surcharge-configuration}

`additionalPrice` must be finite, non-negative and have at most two decimal places.
When it is positive, send a configured three-letter uppercase `currency` code, for example
`"additionalPrice": 10.25, "currency": "PLN"`. The amount is denominated in that currency;
it is not converted or reinterpreted in the order currency. For zero, omit `currency` or
send `null`. Omitting both fields on an update leaves the existing pair unchanged; setting
the amount to zero clears its currency. An amount with too many decimal places returns
`400 AMOUNT_PRECISION_EXCEEDED`; an invalid amount/currency combination returns
`400 VALIDATION_FAILED`. An unknown currency is also rejected. On update, a
currency-only edit is checked against the saved amount. A stored inactive
currency remains configured and can be retained on update even though it is
not offered in the currency picker.

`PaymentMethodSeedApi.ensureMethodForAdapter` takes the same pair when creating a method:
pass `currency` with a positive `additionalPrice` (the seeder's amount is a string). Legacy
API and seeder callers that omit the amount on creation or supply zero can still omit `currency`.
The Public GET, Admin GET and admin upsert response all include `additionalPrice` and
`currency`; the latter is `null` for a free method.

On `/payment-methods`, the currency picker is required only for a positive surcharge. If
the currency list fails to load, operators can retry in the editor. The method list and
create/edit operations for free methods remain available.

## Catalogue and checkout compatibility {#catalogue-and-checkout-compatibility}

The catalogue applies active status, resolved sales-channel membership, the organization
allow-list (or the validated related payer's allow-list), registered-adapter availability
and `validateUseOnStorefront`. Currency compatibility narrows those results further:

- **Checkout** uses `GET /api/v1/payment-methods`. Forward the buyer session
  for organization and payer eligibility and the sales channel for its resolved default currency.
  Paid methods must match that currency, including for a quote-sourced or stale basket;
  free methods are currency-independent. Order preview and placement still refuse an
  off-currency basket rather than treating it as an order in another currency.
- **Preferences** uses the same `GET /api/v1/payment-methods` catalogue with the buyer
  and channel context. It uses the resolved channel's default currency regardless of the
  current basket and keeps all other eligibility filters. An unavailable saved payment
  preference is retained when saving unrelated changes unless the user explicitly clears
  or replaces it. This catalogue does not determine whether that preference is usable at checkout.

Order preview and placement also validate the surcharge against the resolved order channel. A payment
surcharge mismatch returns `409 ORDER_CURRENCY_MISMATCH` before placement's financial effects.
Payment refusals add `details.code: "payment_surcharge_currency_mismatch"` alongside the existing
`orderCurrency` (the channel's default), `lineCurrencies` (diagnostic basket snapshot),
`paymentCurrency` and `methodType` fields. The delivery mismatch payload remains distinct.
At checkout, refresh the available
methods and select a compatible payment method; handle a delivery refusal separately.

## Adapter framework

A payment method's behaviour is supplied by a **`PaymentAdapter`** registered
in the `PaymentAdapterRegistry`. The platform recognises a module as a
payment-method provider **iff it registers an adapter** — there is no other
condition. The bundled `bank_transfer`, `pickup`, `credit_limit`, and
`gateway` adapters are the reference implementations
(`packages/modules/payments/src/backend/adapters/built-in-adapters.ts`).

### The contract

`PaymentAdapter` (from `@endora-commerce/contracts`) carries:

- `adapterKey` — stable id; matches `payment_methods.adapter`.
- `type` — one of `bank_transfer | pickup | credit_limit | gateway`.
- `validateUseOnStorefront` / `validateUseOnAdmin` / `validateUseInApi` —
  extra eligibility conditions per surface; return a constant `true` when
  there are none.
- `onStorefrontOrderCreated` — runs on **`storefront_order_created`**; returns
  a `StartPaymentResult` (`awaiting_transfer | redirect | none`).
- `onReceivePayment` — interprets a **`receive_payment`** callback into a
  success/failure `PaymentOutcome`.
- `takesAmountDue?` — optional; the adapter has the buyer charged exactly the
  `amount` it is given. See [Taking the rest of an order](#taking-the-rest).
- `renderers?` — optional `{ storefront?, admin?, email? }` renderer keys;
  absent ⇒ the platform default renderer is used.

### Lifecycle

1. **`storefront_order_created`** — `order-service.placeOrder` creates the
   Order at the method's `statusOnPending`, adds `additionalPrice` to the
   total, closes the cart, opens a pending `Payment`, and invokes
   `adapter.onStorefrontOrderCreated`. The cart is compared and locked before the
   call, so a changed cart never reaches the adapter and two orders of one cart
   never both do. The order is **not committed yet**: the shipping adapter, the
   credit reservation, the proforma, a `beforeCommit` hook or the commit itself can
   still fail. The order then never existed, and the buyer's next attempt calls the
   adapter again with a new `orderId`. The adapter's answer is waited for while the
   cart is locked, so give the call to the provider a time limit.
2. **`receive_payment`** — `POST /api/v1/payments/receive` resolves the
   `Payment` (by `paymentId` or `orderId + externalReference`), applies the
   outcome, and maps the Order status through `statusOnSuccess` /
   `statusOnFailure`. Idempotent: a re-success is a no-op; a failure after a
   terminal `paid` is rejected. A failed payment is retried via
   `POST /api/v1/admin/orders/:id/payments/retry`, opening a new `Payment`
   (`attemptNo + 1`) while keeping the prior attempts.

`Payment.status` (the payment-process status: `awaiting_payment → paid |
failed`, plus `deferred` for credit limit) is **separate** from the
order-status mapping. `statusOn*` reference the *Order statuses* configured in the
orders module, read through `OrderReadPort.listStatusDefinitions()`.

### Build your own payment-method module

1. Create a module package (`packages/modules/<your_module>/`) with a
   `src/manifest.ts` declaring `dependencies: ['payment_methods']`, then run
   `pnpm --filter backend run composer:generate` so the generated manifest
   registry picks it up.
2. Implement `PaymentAdapter`: set `adapterKey`, `type`, the three
   `validateUse*` (return `true` if unconstrained), `onStorefrontOrderCreated`
   (return a `redirect` / `awaiting_transfer` / `none`), and
   `onReceivePayment` (map your PSP callback to `success` / `failure`).
3. Contribute the adapter from the module's **boot hook**, naming the module as
   its owner:

   ```ts
   import { paymentAdapterRegistry } from '.../payment_methods/services/registry-singleton.js';

   ctx.onBoot(() => {
     paymentAdapterRegistry.register(myAdapter, 'my_module');
   });
   ```

   The owner id is not decoration: the registry skips an adapter whose module is
   not effectively present, so a gateway an operator switches off stops being
   offered at checkout without anything unregistering it. Boot hooks
   run whatever the module's state is — the *enumeration* answers presence, not
   the registration.
4. Ship the method rows as a **migration** owned by your module. The codes,
   kinds and default names are compile-time constants, so they are static
   reference data, not a per-boot reconcile: `insert … on conflict (code) do
   nothing`, seeded `inactive` so an operator opts in. The four bundled gateways
   do exactly this (`stripe/migrations/…_stripe_seed_payment_methods.ts`).
   `PaymentMethodReconciler.ensureMethodForAdapter` remains available from an
   `installHook` for a module that must create a row from code; it is idempotent,
   never clobbers admin edits, and never touches sales-channel membership.
5. (Optional) register storefront / admin / email renderers under the keys the
   adapter declares; otherwise the defaults render it.
6. Enable the module → a configurable Payment Method appears at
   `/payment-methods`. No core change required.

### Taking the rest of an order {#taking-the-rest}

A return of an unpaid order lowers what is left to pay, so `amount` in
`onStorefrontOrderCreated` can be less than the order's total. Declare
`takesAmountDue: true` when the provider then asks the buyer for `amount` and nothing
else. If you send the order's lines, and they do not add up to `amount`, send one line
of `amount` instead. Report every payment with the `paymentId` you were given: such an
order has attempts of different amounts, and a report with an unknown reference and no
`paymentId` is taken for the latest one. Without the declaration the shop offers no online payment of the
rest.

Check it before you declare it:

1. Place an order with two lines, and do not pay it.
2. Return one of the lines, and settle the return as a refund with
   *Nothing is paid out, and the amount to pay goes down*.
3. Press *Pay* on the order's page in the shop.
4. Compare the amount on the provider's page, and in the request you sent, with *Left to
   pay* on the order. Both have to be equal.
5. Pay it, and check that your report carries the `paymentId` of this attempt. The order is
   marked as paid, and nothing is owed to the customer.

The `paymentAdapterRegistry` is a **process-wide singleton**
(`registry-singleton.ts`): one table of adapters per process, however many times
the platform is composed, wired into the live eligibility, admin and
order-placement paths. Every entry records the module that contributed it, and
every buyer-facing read (`get`, `resolve`, `list`) skips an entry whose owner is
absent. The admin-facing reads (`entry`, `ownerOf`, `isRegistered`, `listAll`)
deliberately do not: switching a module off is not uninstalling it, so the
`/payment-methods` screen keeps the row and shows why it is unavailable.

## Sales channels

Each payment method is offered in the sales channels the operator chooses for
it. On `/payment-methods` the form has a **Sales channels** field, and the list shows
every method's channels.

**An assignment is a restriction, and a method with none is offered in every
channel.** A method assigned to one or more channels is offered in exactly
those. A method assigned to no channel — *All channels* in the form — is offered
in every channel, including channels created later. This is deliberately not the
rule products follow, where a product in no channel is published nowhere:
payment methods exist without an assignment as a matter of course, so reading
"none" as "nowhere" would empty existing checkouts. Where a method that nobody
assigned by hand stands:

- A module that ships its own method seeds it when the module is installed and
  assigns it to **no** channel, so it is offered on every channel — whenever the
  module is installed, on a new instance or on one that has run for years.
  Releases before this rule did otherwise: the seed assigned the method to the
  default channel when that channel existed at installation, which it does on
  any instance that has been started at least once. Methods seeded then keep
  that assignment.
- Demo data assigns none.
- A method created through the API without `salesChannelIds` is assigned to the
  default channel; one created in the admin form with nothing ticked is
  assigned to none.

The assignment is enforced where a buyer meets it:

- `GET /api/v1/payment-methods` lists only the methods offered in the sales channel the request
  resolved (`X-Sales-Channel`, `?salesChannel=`, the host map, else the system
  default). A storefront therefore has to name its channel on this read: the
  reference storefront forwards `X-Sales-Channel`, and one scaffolded from an
  earlier release needs the same change in `lib/api/methods.ts`, or it is
  answered with the default channel's methods.
- Placing an order, and previewing its total, refuses a method that is not
  offered in the order's sales channel with `400 ORDER_PAYMENT_METHOD_UNAVAILABLE` and
  `details.code = "payment_method_not_in_sales_channel"`. That holds for a
  storefront checkout, for one-click buy, for an order an administrator creates
  on a customer's behalf (the channel chosen for the order) and for an API-key
  order (the key's channel). The admin order-creation form narrows its method
  lists to the chosen channel.

`salesChannelIds` on `PUT /api/v1/admin/payment-methods/:code` has three meanings:

| `salesChannelIds` | Effect |
| --- | --- |
| omitted | An update leaves the assignment unchanged. A **new** method is assigned to the system-default channel only. |
| `[]` | Every assignment is removed: the method is offered in every channel. |
| one or more ids | The method is offered in exactly those channels. |

The admin form always sends the field, so a method created there with nothing
ticked is offered in every channel. If the form cannot load the list of sales
channels it says so and sends nothing, and the save leaves the assignment as it
was.

Elsewhere the at-least-one-channel rule still applies: removing a method's
**last** channel from the sales-channel side is refused, and deleting a sales
channel that is a method's only one is refused or rebinds the method to the
default channel. So an assignment is never lost as a side effect of another
operation: a method is offered everywhere only because it was saved with no
channel chosen, or was seeded without one as described above. A save that names
a sales channel which does not exist is refused with `400 VALIDATION_FAILED`
before anything is written. If assigning the channels of a **new** method still
fails, the creation is taken back: the method is removed again — without asking
`payments`, since nothing can reference a method created in the same request, so
this works with `payments` switched off too — and the request answers with the
failure. Should the removal itself fail, the method is left **inactive** rather
than active with no channel, so the worst outcome is a method that is not
offered.

**Upgrading an instance with more than one sales channel: review every method.**
Before this rule the storefront listed every active method on every channel and
ignored the assignment. The **Sales channels** column on `/payment-methods` shows where
each method stands now:

- assigned to the **default channel only**, and so gone from the other channels'
  checkouts until changed — every method created in the admin so far, and every
  method a module seeded **under an earlier release** on an instance that had
  already been started. Nothing widens these automatically: such a row cannot be
  told apart from one restricted on purpose;
- assigned to **no channel**, and so offered everywhere — every method a module
  seeds from this release on, methods a module seeded under an earlier release
  during the instance's first setup, and demo-data methods.

Open each method and choose its channels, or untick all of them to offer it
everywhere. An instance with a single sales channel is unaffected.

Memberships live in `sales_channel_payment_methods` and are read and written only through the
platform's sales-channel membership service.

## Per-Organization availability

`organization_payment_methods` is an **allow-list**: empty ⇒ all
active methods are offered; non-empty ⇒ only the listed methods. Use it to
filter the methods a given Organization may use. Managed through the
organizations restriction service / admin restrictions UI.

## Methods for a related payer {#methods-for-a-related-payer}

`GET /api/v1/payment-methods?payerOrganizationId=` lists the methods for an order paid by a related
payer (the *Related payers* module): the module's policy port first vouches that the buyer may use
that payer, then the **payer's** allow-list applies instead of the buyer's. While the module is off a
request naming a payer answers `503 MODULE_DISABLED`; every other listing is unaffected.
