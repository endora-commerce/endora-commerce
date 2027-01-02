---
title: Payments
description: Payment driver dispatch + settlement events
---

# Payments (`payments`)

Payment driver dispatch + settlement events. The module owns the `Payment`
record and the four built-in payment adapters
(`src/backend/adapters/built-in-adapters.ts`), which it contributes to the
`payment_methods` module's `paymentAdapterRegistry`; per-vendor
adapters live in dedicated gateway modules.

## Drivers

| Adapter key | Behaviour |
| --- | --- |
| `bank_transfer` | Returns `NextAction.kind='awaiting_transfer'` with an `ORDER-…` reference; settlement happens out-of-band when the operator marks the order paid |
| `pickup` | `NextAction.kind='none'` for cash-on-pickup |
| `credit_limit` | `NextAction.kind='none'`; the reservation itself is made by `orders` (`order-service.ts#placeOrder()` calls `credit_limits`' `CreditLimitService.reserve`) inside the order-placement transaction |
| `gateway` | Placeholder returning `NextAction.kind='none'`; a gateway module registers its own adapter that returns the redirect |

## Public surface

Five admin routes, gated on this module's own permission codes:

| Verb + Path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/orders/:id/payments` | `payments:read` | Full payment history for one order, including each attempt's provider payload |
| `POST /api/v1/admin/orders/:id/payments/retry` | `payments:write` | Opens the next `Payment` attempt on an order |
| `POST /api/v1/admin/orders/:id/payments/:paymentId/refund-anomalies/:anomalyId/check` | `payments:write` | Marks [a refund to check](#refund-anomalies) as checked |
| `POST /api/v1/admin/orders/:id/payments/:paymentId/close` | `payments:write` | Closes an attempt that has no result yet |
| `POST /api/v1/payments/receive` | `payments:write` | The `receive_payment` settlement ingress: declares a payment succeeded or failed |

The pair is deliberate. Reading an order's payment history is support and
finance work; opening a retry and declaring a settlement are money operations,
and an operator organisation separates the two. There is no third code for the
settlement ingress even though it is the most dangerous of the three, because
that route is transitional pending a signed PSP-webhook auth path — see the
reasoning in `manifest.ts`.

Until `payments` declared these, all three routes were gated on `catalog:read`
and `catalog:write`, so an operator who could edit a product could read every
payment's provider payload and mark an arbitrary payment settled. **Upgrading:
a role that was reading payment data through `catalog:read` must be granted
`payments:read` explicitly on `/admin-roles`** — there is no migration, because
one granting `payments:read` to every holder of `catalog:read` would reproduce
exactly the over-grant this change removes.

The ingress body bounds its `providerDetails` to a flat map of scalars
(`operatorProviderDetailsSchema`): the column is persisted verbatim and served
back in full, so what an operator may write into it is bounded by our schema
rather than by the caller's payload. Gateway integrations build the payload in
code and are not subject to that bound.

Beyond the routes, orders dispatch to the adapters via
`order-service.ts#placeOrder()`, and admin payment-status mutations go through
`/api/v1/admin/orders/:id/payment-status`, which `orders` owns.

The buyer's own retry (`POST /api/v1/orders/:orderId/payments/retry`) is a
customer route and authorises through `requireCustomer`, not a permission.

### Paying what a return left to pay {#paying-the-rest}

A return of an unpaid order lowers the amount to pay. A new attempt then takes that
amount, for the buyer and for the operator. The shop shows it on the button (*Pay
120.00 PLN*), and the buyer's order reply says with `restPayableOnline` whether it is
offered. It needs all of this:

- the order's payment is *awaiting payment* or *failed*, and the account that asks placed
  the order;
- the order is not cancelled. Every other status is no obstacle, *Completed* and a final status
  you added included, because goods are returned only then;
- the gateway's adapter declares `takesAmountDue` (see [Payment
  methods](payment_methods.md#taking-the-rest));
- the provider reported no money for the order that was not booked. Check such a
  payment with the provider first: it may be the customer's.

Otherwise the retry answers `409 PAYMENT_AMOUNT_LOWERED`, and the shop asks the
customer to contact you. With nothing left to pay it answers `409 PAYMENT_NOT_DUE`.

The amount is read again while the order is locked, so a return settled at the same moment
counts. The request can carry `shownAmount`, the amount on the button. When the amount to
pay is higher than that, or changed in another way that needs a second look, the answer is
`409 PAYMENT_AMOUNT_CHANGED` and no payment starts.

An open attempt of another amount is closed when the buyer presses the button, as an
operator closes one, and the audit log names the buyer. The platform cannot withdraw
the page the gateway already opened, so the customer can still pay there. That payment
is recorded, and the order says what is owed to the customer. The operator's retry
never closes an attempt by itself: it asks the operator to close it first.

### Coming back to a started payment

While an attempt is open, the buyer's retry starts nothing at the gateway. It
answers `opened: false` and the page the attempt was started on
(`nextAction.kind = 'redirect'`), so a buyer who closed the gateway's page can
finish the payment. The platform keeps the address its adapter answered, at
placement and at a retry, and forgets it when the attempt is paid or fails, or
the order is over. How long the gateway's page works is up to the gateway.

- The address is given only to the buyer who may open a new attempt, after the
  same checks. It is in no admin answer, event, audit entry or log.
- When a return lowered what is left to pay, the buyer is not sent back to a page that
  asks for the first amount: see below.
- `nextAction.kind = 'none'` with `opened: false` means that the address is not
  known: the attempt was started before this release, by an operator, or by an
  adapter that answers no address. The shop then asks the buyer to finish on the
  page that is still open, or to contact it.

### Closing an attempt that stays open {#closing-an-attempt}

A gateway's page may stop working while the attempt is still open. On the order's
**Payment & invoices** tab an operator with `payments:write` closes such an attempt, and the
buyer's next try starts a new one. Only an attempt at a gateway has the button.

- The gateway is not told. The buyer may still finish the payment on its page, and
  the platform then records it: the attempt becomes `paid`, and so does the order.
- The order keeps its payment status, and the buyer gets no e-mail. A decline
  reported after the close is kept on the attempt and changes nothing else.
- An attempt that already has a result is refused with `PAYMENT_ATTEMPT_ENDED`, one of a
  method without a gateway with `PAYMENT_ATTEMPT_NOT_AT_GATEWAY`.
- The audit log records the close on the order (`order.payment_attempt.close`).

### When an order is paid twice {#paid-twice}

A payment reported for an order that was already paid is recorded on its attempt.
Everybody whose role has `payments:write` gets one entry in the bell for each such
payment. The entry says which it is: another payment of the order holds money, the order
was cancelled or refunded before, or an operator had marked it as paid by hand. One
payment reported twice makes no entry.

A decline that the gateway reports for a payment already given back, in part or whole, is
kept with the attempt and acknowledged. It changes nothing else.

While more came in from the order's payments than it comes to, the **Payment & invoices** and
**Overview** tabs say how much was received, how much was to pay and how much is owed
to the customer. That goes away in either of two ways:

- You refund the extra payment at the gateway. The order stays paid, because the other
  payment still holds its money. Where that is less than the order comes to, the order
  is left as after a partial refund. It becomes refunded, and is held for review, only
  when no payment holds any.
- You return the money another way and record it on the **Overview** tab, under the
  order's status (`orders:write`). An invoice counts a recorded return as money given back.

A sum that a settled return took off the order is shown apart, so each is said once; the
record covers that sum first. For a payment that arrives after the order was refunded or
cancelled, the tabs say how much came in since and is owed. An order an operator had marked as paid by
hand has one payment on it, so only the bell tells of the second one. With the
`admin_notifications` module off, only the two tabs say it.

## Refusals

A retry or a settlement the payment's own state refuses has its own code and a
sentence in English and Polish, read in the operator's language (the buyer's,
on the buyer's retry). Until issue #630 these were `409 VALIDATION_FAILED`; the
status is unchanged.

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `PAYMENT_ALREADY_PAID` | `409` | a retry of a paid order (`code` `retry`), or `POST /api/v1/payments/receive` with `outcome: "failure"` for a paid payment (`code` `mark_failed`; nothing is downgraded) | `orderId`, `paymentId`, `status` |
| `PAYMENT_ATTEMPT_ENDED` | `409` | an operator closes an attempt that is paid, failed or refunded already | `orderId`, `paymentId`, `status` |
| `PAYMENT_ATTEMPT_NOT_AT_GATEWAY` | `409` | an operator closes an attempt of a method without a gateway, such as a bank transfer | `orderId`, `paymentId` |
| `PAYMENT_REFUNDED` | `409` | a retry of a refunded or partially refunded payment | `orderId`, `paymentId`, `status` |
| `PAYMENT_SETTLED_OUT_OF_BAND` | `409` | a retry of an order settled out of band (`deferred`) | `orderId`, `paymentId` |
| `PAYMENT_AMOUNT_LOWERED` | `409` | a retry of an order whose settled returns lowered what is left to pay, when the rest [cannot be paid online](#paying-the-rest) | — |
| `PAYMENT_REFUND_EXCEEDS_REMAINING` | `422` | a gateway refund above what the payment can still refund (see *Gateway refunds*) | `requested`, `maximum`, `currency`, and `unconfirmedKeys` when it would fit without the refunds nothing confirms |
| `PAYMENT_REFUND_AMOUNT_CHANGED` | `422` | a gateway refund whose idempotency key was already used for another amount | `requested`, `recorded`, `currency` |
| `PAYMENT_REFUND_REPORTED_AGAIN` | `409` | [a refund to check](#refund-anomalies) is marked as checked with a `seenCount` lower than the number of identical reports; without `seenCount` nothing is compared | `seen`, `current` |

The buyer's retry answers `PAYMENT_NOT_DUE`, `PAYMENT_ORDER_CLOSED` or
`PAYMENT_ADAPTER_UNAVAILABLE` from its own gates first; it reaches the three
above only when the latest attempt changed after those gates read the order.

## When the order refuses the move

The order's payment status follows the transition graph the `orders` module
documents, and settlement follows it too. When a gateway reports something the
order's current payment status does not allow — a decline for an order an
operator has already marked paid, a success for a refunded order, a full refund
for an order that was never paid — the payment still records what the gateway
reported, and the order keeps its payment status. The method's status on success
or on failure is then not applied, so a paid order is not put on hold by a late
decline. The refusal is logged with the payment, the order and both statuses. A
full refund for an unpaid order still puts the order on hold, for an operator to
review.

The `payment.received.v1` and `payment.failed.v1` events are still emitted,
because they describe the payment. The buyer's payment-status e-mail is sent
only when it matches the order: "paid" while the order is paid, "failed" while
it is failed.

## The payment e-mail {#payment-email}

The buyer gets an e-mail when a payment for their order is received or fails
(`payment_status_changed`). It is sent for the event, so an order that was paid
earlier gets nothing later. It uses the order's sales channel and the language
of the order confirmation (`orderEmailLanguagePort` of `orders`).

It is switched off on **Transactional emails** in the admin, in the row
**Payment status changed**. A deployment that contributes its own
`paymentEmailSender` sends the e-mail itself; the platform then does not.

**Copies for the shop.** The setting **Payment e-mail recipients** (`payments.status_email_recipients`,
for all sales channels or for one) lists up to 10 addresses that get a copy of every payment e-mail;
a channel's own list replaces the general one. It is empty until you fill it.

- Each address gets its own message, in the language of the customer's. An entry that is not an
  address is skipped and logged, and a copy that fails stops no other.
- The copies go out also when the customer has no e-mail address. Nobody gets one while the e-mail is
  switched off or when the order's payment status differs.
- These people see the customer's data that the e-mail holds. Keep links that work without signing in
  out of its template: the copy has the same content. The template that comes with the platform holds
  none. A `paymentEmailSender` of your own is called for the copies too, with `meta.copy` set to
  `true`; leave such links out of them.
- The addresses for order confirmations — `orders.confirmation_recipients` and an organization's
  own list — get confirmations only, never this e-mail.

## When the settled amount differs from what was owed

A settlement is applied only when its amount and currency match what the payment
attempt was owed. A gateway reports both with the settlement (`amount` and
`currency` on `receivePaymentPort.receive`, or in the body of
`POST /api/v1/payments/receive`), and they are compared with the attempt's own
amount and currency. The amount is compared exactly and **never rounded**: a
reported `100.004` does not match `100.00`, while `100` and `100.00` are the same
amount. The currency code is compared without regard to case.

When returns lowered the [amount to pay](orders.md#the-amount-to-pay-after-a-return), a settlement of that
amount matches too, and the attempt then holds it, so no more than that can be refunded. A settlement of the attempt's first amount is
still applied, because a payment opened before the return takes it.

A settlement whose amount or currency differs is not applied. The payment stays
pending, the order keeps its payment status and its status, no
`payment.received.v1` is emitted and no "paid" e-mail is sent. The difference is
recorded on the attempt for follow-up — the amount and currency owed, the amount
and currency reported, the gateway's reference and when it was recorded — as
`providerDetails.settlementMismatches`, oldest first and the last twenty of them, which the payment history
serves as `settlementMismatches`; `settlementMismatch` beside it is the latest one. The order's **Payment &
invoices** tab shows them on the attempt while it is unsettled, and so do the dialog that marks the order as paid
and the settlement of a return of it. It is also logged. An operator checks the payment with the gateway
and settles it by hand, or waits for a matching settlement, which is applied as
usual. The record stays when the attempt is paid or declined later, because that money did arrive somewhere.

The call answers normally, with the attempt's unchanged status and a
`settlementMismatch` field in the result, so a gateway's webhook acknowledges the
provider and is not sent the same notification again. A repeat of the same
notification answers `idempotent: true` and records nothing new; a different one
is added to those recorded before. A settlement that reports neither the amount nor the
currency is applied as before, so a gateway module should pass both.

## Gateway refunds

A gateway reports each refund — made from its dashboard or by a return
settlement — through its webhook, with the cumulative refunded amount, and the
payment records it. An amount with more than two decimal places is **refused,
not rounded**: the payment's refunded amount and status stay as they were, the
refusal is logged with the payment, the order, the reported amount and the
gateway's refund reference, and the staff are asked to check it, as below. The
webhook is still acknowledged, so the gateway does not deliver it again; an
operator checks the refund with the gateway and settles it by hand.

### Refunds that somebody has to check {#refund-anomalies}

Some reported refunds cannot simply be booked. Each of them is kept on the
payment and shown as a warning above the payments in the order's *Payment & invoices* tab:
what was reported, when, and what to do. Administrators with `payments:read`
also get an entry in the bell that opens that tab; it goes once the payment has
nothing left to check. An administrator limited to some organizations may get the
entry for an order they cannot open: its text names neither the order nor an amount. There is no filter for them
in the order list: the list belongs to another module, which would have to ask
for the payments of every order it shows.

| `reason` | What happened | What the payment records |
| --- | --- | --- |
| `amount_precision_exceeded` | The reported amount has more than two decimal places | Nothing |
| `refunded_more_than_paid` | The provider reports more refunded than the payment took | The amount as reported |
| `refund_failed_after_issue` | The provider accepted a refund and then reported that it failed | Up to the gateway module |
| `refund_amount_missing` | A refund was reported without its amount | Up to the gateway module |

Compare the refunds with the provider's panel, correct what differs, then press
**Mark as checked** (`payments:write`). The warning goes; the report stays on
the payment with the time it was checked, and the audit log says who did it. It
changes no amount and no status. When an identical report came after you opened
the order, the check is refused, and the warning shows the new number.

**For a gateway module.** Write the report under `REFUND_ANOMALY_KEY`
(`refundAnomaly`) with `paymentReferencePort.mergeProviderDetails`, or in the
`providerDetails` of `receivePaymentPort.reflectRefund`. Its shape is
`refundAnomalyReportSchema` of `@endora-commerce/contracts`. Only `reason` is
required, and any text is allowed: one the panel does not know gets a general
sentence. Give `externalRefundId` or `reportedAt` as well, so that a notification
sent twice is taken for one report. Without both, a report that
says the same as one still open adds no warning and no bell entry; the open
warning shows how many such reports came, because two refunds may have the same
amount. Once that one is checked, the next report is a new warning. Every report is
kept in `refundAnomalies`, oldest first, the last twenty; `refundAnomaly` is the
latest. A module that keeps the list itself writes it as it read it, with the
`id`s, plus its new entry with its `reportedAt` and the provider's
`externalRefundId`. Only entries the payment has not seen are added; one the limit
dropped does not come back, and a list entry with no `id`, time or reference
counts as one more only when the list has more like it than the payment knows. A reason the
platform does not know is written to the audit log as `other`.

### What a refund may ask for

A refund the platform asks of a gateway — a return settlement's lines, delivery
cost and payment surcharge together — goes through `paymentRefundPort`, with
an idempotency key (the return case's id). Before the gateway is called, the
order's paid payment is locked and the key is looked up in the refund records
(`payment_refund_records`, one row per key):

- **A new key** is capped at what the payment can still refund: its amount less
  the larger of the refunded amount the gateway reported and the refunds the
  platform has already issued or asked for under other keys. Above it, the
  refund is refused with `422 PAYMENT_REFUND_EXCEEDS_REMAINING`, `maximum` says
  what can still be refunded, the gateway is not called and nothing is written.
  Within it, the key is recorded as pending.
- **A key already refunded** for the same amount is not refunded again: the
  gateway's earlier answer is returned and the gateway is not called. This is
  what lets a return settlement retried after a later step failed — the
  corrective invoice, say — settle, although the payment has nothing left to
  refund.
- **A key already used for another amount** is refused with
  `422 PAYMENT_REFUND_AMOUNT_CHANGED`; `recorded` is the amount asked for first.
- **A key still pending** — the gateway call ended without an answer, or with a
  failure nothing confirms — is sent to the gateway again with the same key, so
  a gateway module recognises it. Unless the provider has reported the refund
  since: its webhook raises the payment's refunded amount. When that holds the
  whole refund, nothing was reported before it and the payment has no other
  recorded refund, the key counts as refunded and the gateway is not asked. In
  every other case the amount may be another refund's, whose report came late or
  twice, and an operator who checked with the provider states what became of it.
- **A key whose refund is confirmed as not made** is capped again like a new one.

A refund nothing confirms holds its whole amount against its payment, one that an
earlier version stored as failed included, until somebody confirms the outcome.
When another refund would fit without such ones, its refusal lists their keys in
`unconfirmedKeys`; the key of a return's refund is the id of the return, and the
return page links them.

A gateway module answers `failed` only when the gateway definitely refused the
refund before any money moved, and then sets `nothingMoved: true`. For anything
it does not know — a timeout, a lost connection, an error after the gateway
accepted the refund — it throws. A `failed` without `nothingMoved` is kept
pending, because it may hide a refund that was made. So is any `failed` answer
to a repeated request: the gateway may refuse it exactly because the first one
went through. A failure stored by an earlier version is read as pending too.
Such a refund ends when the gateway confirms it, when the provider reports it,
or when an operator who checked with the provider states on the return what
became of it: that it was made, with the provider's reference and the date
(`paymentRefundPort.stateMade`, audited as `payment.refund_stated_made`), or that
it was not (`stateNotMade`, `payment.refund_stated_not_made`). The second is not
taken while the provider has reported a refund that may be this one. On a return
that has ended the operator states it once, with a reason, which is kept on the
refund's record with who and when and never in the audit log (see *Returns*).
`returns` has the reason cleared when the customer's data is erased
(`eraseStatementReasons`, audited as `payment.erase_refund_statement_reason`).

What the provider reports after the statement that a refund was not made goes before
the statement (issue #3342). The refund is pending again (`reportedAfterStatement`), never
made by itself, because a report names no refund; a repeated request asks no gateway until an
operator states that the refund was made, and the amount counts against the payment. A report
that a confirmed refund of the payment explains, or that was there when the statement was made, changes nothing. `returns`
runs the statement inside its own Command (`stateNotMadeCommand`) when it takes a started
settlement back, so both happen or neither does.

An operator who finishes a return without its corrective invoice can state that they paid
the refund by hand (`paymentRefundPort.statePaidByHand`, `payment.refund_stated_paid_by_hand`).
A gateway refund that was waiting to be paid by hand, was never recorded or was not made then
counts as issued: nobody pays it again, and it lowers what the payment can still refund. It is
not taken while a gateway may have made the refund.

`paymentRefundRouteReadPort` answers how an order's payment can be given back, so a consumer's
withdrawal asks for a bank account number only where the refund needs one: the way it came (a
gateway that refunds, also while it is switched off, or a credit limit), by bank transfer, or not
that way at all (cash on delivery, a gateway without refunds).

None of this needs the gateway's module. While it is switched off or uninstalled,
a refund already made is still answered from its record. A pending one of an
uninstalled gateway stays pending, and is not put on the platform's books, where
it could be paid by hand a second time.

The gateway is called after the payment is released, and its answer is stored
on the key's record. The record's claim and its outcome are written in the
audit log as `payment.refund_claim` and `payment.refund_record`, with the
record's id, the key and the state, and no amount.

A gateway order with no paid payment row has nothing to cap against: its
refund is sent to the gateway without the cap. It is recorded all the same, so
a retry with the same key is recognised, and it counts against the payment once
the order has a paid one.

## Before you uninstall it {#before-you-uninstall}

Finish every started settlement of a return first (see *A settlement
started and not finished* in *Returns*). A normal `module:uninstall` keeps what was refunded: install the module
again and finish the settlement then. Never uninstall it with `--hard` while a
settlement is started: the record of what was refunded is deleted and cannot be restored.

## Events emitted

`payment.received.v1`, `payment.failed.v1`, `payment.refunded.v1`. These are
events on the in-process event bus; none of them is delivered to outbound
webhooks.

## Orders with nothing to pay {#nothing-to-pay}

An order whose total is 0, for example after a discount of the whole basket, is paid at the moment
it is placed, with every payment method:

- its payment is recorded with an amount of 0 and the status `paid`;
- the order stands at the method's `statusOnSuccess` if the order lifecycle leads there from
  `statusOnPending`, and otherwise at `statusOnPending`;
- the payment adapter is not called, nothing is drawn from a credit limit, and the buyer gets no
  transfer details. The credit-limit method still needs a credit limit in the order's currency;
- `payment.received.v1` is emitted once the order is saved, so a shipment that waits for the payment
  is created. The payment e-mail is not sent;
- the buyer can cancel it only while it stands at the initial order status. A method moves a paid
  order to **paid** unless you set another `statusOnSuccess`, and from there only the shop cancels it.

## Extension points

- **New gateway** — ship a module that implements `PaymentAdapter` and
  contributes it to `paymentAdapterRegistry` from its boot hook, as described
  on the `payment_methods` module's page (*Build your own payment-method
  module*).
- **Fraud / 3DS hooks** — slot in front of the adapter's start call
  before the order-placement transaction commits.
