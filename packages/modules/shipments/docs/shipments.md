---
title: Shipments
description: The retryable Shipment record and its lifecycle — the delivery-side twin of payments
---

# Shipments (`shipments`)

The `Shipment` record and its lifecycle. The
delivery-side twin of `payments`: the shipping-method *catalog* and adapter
registry live in [`delivery_methods`](./delivery_methods.md); this module owns
the first-class, retryable `Shipment` and the `receive_shipment` ingress.

## Entity

`Shipment` — one shipment-generation attempt against an Order:
`orderId`, `deliveryMethodId`, `status` (`pending` → `success` | `failure`, plus
`pending_manual`), `externalReference`, `providerDetails` (JSONB),
`failureReason`, `attemptNo`, timestamps. An Order may have many Shipments
(failed-generation retries; a future split into multiple parcels). The `status`
here is the shipment-process status, distinct from the Order status the method
maps to.

### `pending_manual` — the carrier was never asked

A shipment opens `pending_manual` when the adapter its delivery method names is
contributed by a module that is **not present** — switched off by the operator,
or not available in this deployment. The registry filters that adapter out at
enumeration (the contribution-point policy), so nothing is sent: no label,
no tracking number, no pickup. The row records what happened rather than looking
like every other shipment:

- `status = 'pending_manual'`, which is the same word — and the same instruction
  to the same operator — as a refund the platform could not settle automatically: *a human has to finish this*;
- `failureReason` names the module, e.g. `The "my_carrier" module is not
  switched on here, so the carrier was never asked to create this shipment.
  Switch the module back on and generate the shipment again.`;
- an audit entry `shipment.carrier_not_contacted` on the shipment, written
  co-transactionally with the row;
- **no** `shipment_created` e-mail. The notifier answers
  `{ sent: false, reason: 'carrier_not_contacted' }` and logs it — telling a
  buyer their order has shipped when nothing was handed to anyone is worse than
  telling them nothing, and it is not a message anyone can take back.

It is deliberately **not** `failure` — nothing was rejected, because nothing was
sent — and deliberately not plain `pending`, which means a carrier that knows
about the shipment has yet to report back.

A delivery method whose adapter key **nobody ever contributed** is untouched: it
keeps opening `pending`, because there is no module to switch on and an offline
method has always been finished by hand. The two are told apart by
`ShippingAdapterRegistry.absentOwnerFor`, not by `get()` — which answers
`undefined` for both.

**Recovery is an operator action, not an automatic sweep.** Switching the module
back on changes nothing about the shipments already opened; the operator
generates the shipment again (`POST /api/v1/admin/orders/:id/shipments`), which
appends a new attempt and asks the carrier. Reacting to the activation setting
would mean the platform calling a carrier for parcels an operator may already
have handled by hand, without anyone asking it to. The Delivery tab of the order
surfaces the state, the reason and the button.

There used to be a second endpoint here, `POST .../shipments/retry`, and it
has been deleted: it appended attempt n+1 and contacted no adapter in any state,
so an operator who used it got a fresh `pending` row that nothing had been asked
about. Retrying **is** generating again — the generate endpoint appends the next
attempt, refuses only once one has succeeded (`409 SHIPMENT_ALREADY_GENERATED`,
`details.code: "generate"`), and asks the carrier for it.

`SHIPMENT_ALREADY_GENERATED` carries `shipmentId` and `orderId` in `details`, plus the
shipment's `status` for `mark_failed`. Until issue #637 both refusals were
`409 VALIDATION_FAILED`.

## The shipment e-mail {#shipment-email}

The buyer gets an e-mail when a shipment is created for their order
(`shipment_created`): from **Generate shipment**, the API or automatically after
the payment, but not for a shipment that opens `pending_manual`. It says that
a shipment has been prepared: no carrier has confirmed anything at that moment,
and the e-mail carries no tracking details. Every shipment generated again sends
its own e-mail. Shipments created earlier send nothing later. The e-mail uses
the order's sales channel and the language of the order confirmation
(`orderEmailLanguagePort` of `orders`).

It is switched off on **Transactional emails** in the admin, in the row
**Shipment created**. A deployment that contributes its own
`shipmentEmailSender` sends the e-mail itself; the platform then does not.

**Copies for the shop.** The setting **Shipment e-mail recipients** (`shipments.created_email_recipients`,
for all sales channels or for one) lists up to 10 addresses that get a copy of every shipment e-mail;
a channel's own list replaces the general one. It is empty until you fill it.

- Each address gets its own message, in the language of the customer's. An entry that is not an
  address is skipped and logged, and a copy that fails stops no other.
- The copies go out also when the customer has no e-mail address. Nobody gets one while the e-mail is
  switched off or for a shipment that opens `pending_manual`.
- These people see the customer's data that the e-mail holds. Keep links that work without signing in
  out of its template: the copy has the same content. The template that comes with the platform holds
  none. A `shipmentEmailSender` of your own is called for the copies too, with `meta.copy` set to
  `true`; leave such links out of them.
- The addresses for order confirmations — `orders.confirmation_recipients` and an organization's
  own list — get confirmations only, never this e-mail.

## Lifecycle

| Event | Trigger | Effect |
| --- | --- | --- |
| `order_created` | Order created (storefront / admin / API) | The shipping adapter's `onOrderCreated` fires. Offline adapters are no-ops; **no** Shipment is opened here. |
| `shipment_created` | Admin "Generate shipment" / API | A `pending` Shipment is opened (`attemptNo = max+1`); the adapter's `onShipmentCreated` runs; `shipment.created.v1` is emitted, carrying the state the row opened in. With the adapter's module absent the row opens `pending_manual` and no adapter is called — see above. |
| `payment.received.v1` | A payment for the order settles | When the order's shipping adapter opts in (`shouldAutoCreateOnPaid()`) and the latest attempt is neither `pending` nor `success`, a shipment is generated as above. Best-effort: an adapter failure never blocks settlement and is left to the operator's **Generate shipment** button. |
| `receive_shipment` | Carrier/adapter ingress | The Shipment is resolved; the Order moves to the method's `statusOnSuccess` / `statusOnFailure`; `shipment.received.v1` / `shipment.failed.v1` is emitted. |

`receive_shipment` is **idempotent**: a success after a terminal `success` is a
no-op; a failure after success is rejected (`409 SHIPMENT_ALREADY_GENERATED`,
`details.code: "mark_failed"`, no downgrade); a missing /
already-resolved reference is rejected without corrupting records. A failed
generation is retried by generating again, which opens the next Shipment attempt
and asks the carrier for it, leaving prior attempts intact.

## Public surface

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `POST /api/v1/admin/orders/:id/shipments` | admin (`orders:write`) | Generate a shipment (`shipment_created`) — and retry a failed one, by generating the next attempt |
| `GET /api/v1/admin/orders/:id/shipments` | admin (`orders:read`) | Full shipment history for the order |
| `POST /api/v1/shipments/receive` | adapter/carrier ingress (admin-guarded for MVP) | `receive_shipment` outcome ingress |

## Order-status mapping

On a `receive_shipment` outcome the handler writes `orders.status` directly
(bypassing the `transitionStatus` state graph) to the method's `statusOnSuccess`
/ `statusOnFailure`, validated through the `OrderStatusRegistry` port owned by
`delivery_methods`. Emitted events flow on the in-process `EventBus` inside the
handler's transactional scope, so a rolled-back transaction never dispatches.
