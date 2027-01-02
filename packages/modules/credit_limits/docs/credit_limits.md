---
title: Credit limits
description: Credit-limit grant + atomic reservation
---

# Credit limits (`credit_limits`)

The Credit Limit payment method. Admins grant a per-Organization limit;
Customers consume it at checkout. Reservations are atomic and idempotently
released on invoice paid or order cancellation.

## Public surface

All admin routes are gated by the `credit_limits:manage` permission.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/me/credit-limit` | customer | View granted limit + currently reserved (404 `CREDIT_LIMIT_NOT_GRANTED` if none) |
| `GET /api/v1/admin/credit-limits?page=&pageSize=` | admin | One page of granted limits with their active reservations, newest grant first, with `meta: { page, pageSize, total }`; without `pageSize` the whole roster (issue #1664) |
| `GET /api/v1/admin/organizations/:id/credit-limit` | admin | One organization's limit + reservations |
| `POST /api/v1/admin/organizations/:id/credit-limit` | admin | Grant initial limit |
| `PATCH /api/v1/admin/organizations/:id/credit-limit` | admin | Adjust amount (rejects below active reservations unless `allowOverAllocation`) |

Storefront UX: the Account profile and Checkout page render a
`CreditLimitWidget` (granted / available / reservation breakdown) when
the limit exists; `credit_limit`-kind payment methods are filtered out
of Checkout when no limit is granted or the cart total exceeds the
available credit.

Admin UX: the **Credit limits** screen lists every granted limit; *Grant credit limit* and each
row's *Adjust limit* open one dialog. The Organization screen's **Commerce** tab carries a
read-only *Credit limit* summary — granted, reserved and available amounts and the number of
active reservations, or a note that no limit is granted — whose *Adjust limit* / *Grant credit
limit* link opens that dialog for the organization (`/credit-limits?organizationId=<id>`). The
summary is shown only to someone holding `credit_limits:manage`, and not at all while the module
is off (issue #1544).

Which reservations a customer sees: the limit is shared, so the granted
amount, the available amount and `activeReservationCount` are always the
Organization's figures. The `activeReservations` list holds only the
reservations of orders the customer may read: their own orders, or every
order of the Organization when their organization role holds
`orders.view_organization` (the Administrator role holds it implicitly).
The admin routes always list every reservation.

Every listed reservation carries `orderBusinessId`, its order's customer-facing number (`null`
for an order the `orders` module did not return), on the customer's route and on the three admin
views. The admin credit-limit screen shows that number in its reservation table, linked to the
order.

An order a related buyer placed on this Organization's limit belongs to the buyer's Organization,
so the first read does not return it. The customer's route then asks `orders` for the orders this
Organization pays for, and the reservation carries that order's number and
`placedByOrganizationName`, the buyer's name. The field is `null` for an order the Organization
placed itself. Such a reservation is listed only to a member whose role holds
`orders.view_organization`. The storefront opens that order under *Orders we pay for* for a member
who may read those, and shows its number without a link to anyone else.

A member who holds `related_payers.view_paid_orders` but not `orders.view_organization` does not
see these reservations: the table's totals are the Organization's, and the orders themselves are
listed under *Orders we pay for*, so `credit_limits` checks no permission of `related_payers`. A
member who holds `orders.view_organization` alone sees each such order's number and buyer without a
link, since they show what the Organization's own limit is used for.

## Concurrency model

`CreditLimitService.reserve()` opens a `SELECT … FOR UPDATE` on the
`credit_limits` row, then inserts the reservation. Two simultaneous orders
that would together exceed the limit are serialized; one succeeds and the
other receives `409 LIMIT_INSUFFICIENT`. See
`backend/test/contract/credit_limits/concurrent-race.test.ts`.

## Entities

`CreditLimit`, `CreditLimitReservation` (status: `active | released`).
Index on `(credit_limit_id, status)` keeps the available-balance query fast.

## Returns of an order bought on the limit {#returns-of-an-order-on-credit}

The active reservation of an order is what is still owed for it. A settled return of such an order
lowers that first, by the approved total of the return, delivery and surcharge included (issue
#3377). The granted limit does not change by that part; the available credit grows by it.

- **Settled as store credit**, the return raises the granted limit only by what is left once nothing
  is owed for the order: the part the customer has paid.
- **Refunded, by whichever method**, the return pays out only that part (issue #3395). When nothing is
  left, the refund only lowers the debt.
- If the order is paid for after the refund was decided and before the debt is lowered, nothing is
  changed: the operator is asked again with the new amounts.
- In a deployment that replaces `paymentRefundPort`, a definite refusal to pay that part out makes what
  the return lowered owed again (`credit_limit.refund_from_return_undone`), and the case can be settled
  another way. The platform's own port asks a gateway only for orders paid through one, never for an
  order on a credit limit.
- A return that leaves nothing owed releases the reservation with the reason `returned`. Marking the
  order as paid, or cancelling it, later releases only what is still reserved.
- Each return case counts once, however often its settlement is repeated.
- An order already marked as paid owes nothing: its return raises the limit, or is refunded, in full.
- An amount in another currency than the reservation's lowers nothing.

A return settled before this rule is not changed. If it raised the limit of an Organization that had
not paid for the order, adjust the limit by hand.

## Before you uninstall it {#before-you-uninstall}

Finish every started settlement of a return first (see *A settlement
started and not finished* in *Returns*). A normal `module:uninstall` keeps what a return took off a debt: install the module
again and finish the settlement then. Never uninstall it with `--hard` while a
settlement is started: the record of what was taken off a debt is deleted and cannot be restored.

## Events emitted

`credit_limit.granted.v1`, `credit_limit.adjusted.v1`. These are events on the
in-process event bus. `credit_limit.adjusted.v1` is also offered to outbound
webhooks (next section); `credit_limit.granted.v1` is not. Releasing a
reservation emits no event.

## Event offered to outbound webhooks

The module contributes one event type to the `webhooks` module's
`webhookEventRegistry`, so a webhook subscription can name it while both
modules are switched on. The payload is sent whole; the strict schema is
`CreditLimitAdjustedEventV1Schema` in `@endora-commerce/contracts`.

| Event | Sent when | Payload, beside `eventId` and `occurredAt` |
| --- | --- | --- |
| `credit_limit.adjusted.v1` | An administrator adjusts an Organization's limit, or a settled return raises it. A return that only lowers what is owed sends nothing. | `organizationId` (UUID) — the Organization that holds the limit; `amount` (number) — the granted limit **after** the change. |

- **`amount` is the new total**, not the difference, in the limit's own
  currency. The currency is not in the payload, and neither are the reserved
  or available amounts, the reason given, or who made the change.
- **One Organization's data.** A platform-wide subscription receives every
  Organization's events. A subscription bound to an Organization receives only
  the events whose `organizationId` is that Organization — never another's. An
  Organization that *inherits* a parent's limit is not named: the event names
  the Organization the limit was granted to.
- **After the commit.** The event is sent for an adjustment that was committed.
  An adjustment that is refused (below the active reservations) or rolled back
  sends nothing, and a return that was already credited is not announced a
  second time.
- **While the module is switched off** the type is not offered and a new
  subscription to it is refused; stored subscriptions are kept and receive
  nothing until it is back on.

## Orders paid by a related payer {#orders-paid-by-a-related-payer}

An order placed with a related payer (the *Related payers* module) reserves the **payer's** credit,
or its credit owner's when the payer shares a parent's pool; the buyer's credit is untouched.
`credit_limits` publishes `creditAvailabilityReadPort`, through which the checkout reads the payer's
available credit to decide whether to offer the credit-limit method.

## In the audit log

Granting, adjusting and crediting a limit from a return are each one entry in the
platform-wide audit log (`credit_limit.grant`, `credit_limit.adjust`,
`credit_limit.credit_from_return`, `credit_limit.refund_from_return` for a refund that lowered what is
owed), recorded against the Organization. The audit
log is read by everybody holding `audit_log:read` whatever Organizations they may
see, so an entry names what changed — `changedFields` (`grantedAmount`, `reservationAmount`), and the
ids of the return case and of the reservation it lowered — and holds no amount. The current limit is on the
Organization's credit-limit screen. Entries recorded before this change keep the
amounts they were written with.

## Extension points

- **Release reasons** — `releaseByOrder(reason)` accepts
  `'invoice_paid'`, `'order_cancelled'` and `'admin_revocation'` today. `'returned'` is recorded by a
  return that leaves nothing owed. New reasons (e.g.
  `'manual_override'`) are added by extending the enum and wiring the
  caller.

## When organizations are merged {#when-organizations-are-merged}

The organization that stays keeps its own credit limit; if it has none, it takes the
duplicate's. Open reservations and return top-ups move to its exposure, which may take it over
its limit: the merge preview warns about that, and the merge is not refused for it.

If both have a limit and the two are in different currencies, the merge is refused while an order is
still owed on the duplicate's limit: amounts are neither converted nor added. Merge once those orders
are paid or cancelled. Reservations already settled stay on the duplicate's limit. See *Merging
duplicate organizations* in the Organizations documentation.
