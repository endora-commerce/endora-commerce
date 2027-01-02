# @endora-commerce/mod-orders

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/email-components@0.118.1
  - @endora-commerce/mod-carts@0.118.1
  - @endora-commerce/mod-credit-limits@0.118.1
  - @endora-commerce/mod-inventory@0.118.1
  - @endora-commerce/mod-promotions@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- 80431b0: **Breaking.** `orderCommandPort.place`, and the deprecated `orderPlacementPort.placeOrder` that runs it, refuse an administrator who is not impersonating a customer with `403 FORBIDDEN`. A job that acts for an administrator (`withSystemScopeActingFor`) is refused as well, and naming the administrator in `impersonatorAdminUserId` does not lift the refusal. The method places whatever the basket holds and never checked the lines against the administrator's product visibility. Code of your own that places this way moves to `POST /api/v1/admin/orders`, which checks each line, or runs in an impersonation session of the customer. Buyers, API keys and workers under `withSystemScope` place as before (#2389).

  `CartWritePort` now states what its caller owes: a module that writes basket lines for an administrator checks them first with `adminProductVisibilityPort.assertLinesInCategory`. The port itself refuses nobody, as before.

- 5a03445: An order line records the product's name in every language of the order's sales channel, as it stood when the order was placed (`order_items.product_names`, `OrderItemRecord.productNames`, optional). So do the packaging unit (`packagingUnitSnapshot.names`) and the payment method (`paymentMethodSnapshot.names`). A line placed before this holds `null` and keeps its one name.
- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- 901c115: `POST /api/v1/orders` takes an optional `extensions` and hands it to the `order.place` command hooks, each present hook module receiving its own module's slice inside the placement (#2681). A key no present hook module on `order.place` takes is refused with `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written, the basket intact; a body without `extensions` is placed exactly as before. The buyer writes these values: a hook on `order.place` parses its slice with its own schema and takes nothing in it as a price, a permission or the id of another organization. Who placed the order is still decided from the signed-in actor, never from the body.
- 55f63ea: A return's settlement that failed half-way is finished with what it decided, and never pays twice (issue #2903).

  - `returns` stores what a refund or credit settlement decided on the case right before its money moves. A retry repeats it: the same amounts, documents and day. Other choices are refused with `409 RETURN_SETTLEMENT_DECIDED`. Until it is finished, the order's other cases, the case's own changes and the workflow step it needs are refused with `409 RETURN_SETTLEMENT_UNFINISHED`. A stored decision that cannot be read is refused with `409 RETURN_SETTLEMENT_DECISION_UNREADABLE`.
  - A case an earlier version left behind is finished with the amounts of the corrective invoice it issued, or as the refund or credit it recorded.
  - While a module that would know of such an attempt is switched off, a case filed before the upgrade is settled only on the operator's statement that nothing was done (`nothingDoneEarlier`, else `409 RETURN_EARLIER_ATTEMPT_UNKNOWN`), which the audit log records.
  - The case page shows a started settlement read-only, says whether the refund may already have gone out, and offers _Finish the settlement_. The settlement read carries it as `decision`.
  - `invoices` refuses an order's first VAT invoice while a return of it is being settled, with `409 INVOICE_RETURN_UNFINISHED`. An automatic invoice waits and is issued by itself once the return is finished; the order page and `GET /api/v1/admin/orders/:orderId/deferred-invoice` show the wait, and why it is still not issued once the return is finished. Its sale date is the day it was due.
  - `contracts` adds the five error codes, `unfinishedSettlementReadPort`, `settlementDecisionViewSchema` and `deferredInvoiceSchema`.
  - `payments` records a gateway refund also when the order has no paid payment row, so a retry with the same key is recognised. It is still not capped.

- facefdb: An order marked _refunded_ by mistake can be put right. The order page has _Withdraw the refunded mark_ for whoever may set it (`orders:write`): the order is paid again, the audit log records who did it (`order.refund_mark_withdraw`), and `order.payment_status_changed.v1` is announced with `from: refunded`, `to: paid`. A handler of that event that assumed nothing follows `refunded` should allow for it. An order whose payment was refunded in full through the gateway is refused.

  Before the mark is set, the dialog shows what was received, what was refunded, what a return kept as damages or a fee, and what the mark adds. It warns when something was kept or the goods were not all returned. The mark itself means what it did: the whole amount received was given back.

  New routes: `GET` and `DELETE /api/v1/admin/orders/:id/refund-mark` (#2904).

- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 7ca0b99: `orderReadPort.findIdsByBusinessId` answers the orders with exactly the given number, whatever its case (#3020).
- 6c75fd3: The orders CSV export starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. A program that reads the file finds the mark before the first column's name, and must read it as UTF-8 with a byte order mark (#3046).
- cbf8f61: **Breaking.** For a deployment that replaces or decorates `debitNotePort`: `DebitNotePort` gains the required `emailForReturn(input)`. Code that only calls the port changes nothing.

  The buyer sees how a return or a complaint was settled, and is told by e-mail (issue #3284).

  - `returns`: the storefront's read of a case carries what was withheld on each line with its reason, whether the parcel was refused, and the issued debit note; a guest's tracking view carries `resolutionType`. The reason typed for a refused parcel and the internal note stay with the shop.
  - `returns`: settling a case sends one e-mail, `return_settled` or `return_guest_settled`, in place of the status e-mail of that transition. **Buyers begin to get it after the upgrade**; an operator edits or switches it off under Transactional emails.
  - `invoices`: `invoices.email.send_on_issue` covers corrective invoices (`invoice_correction_issued`) and debit notes (`debit_note_issued`) too. Nothing is sent for documents issued before the upgrade. The debit note's e-mail leaves once the return is settled, and links the return only for a buyer who can open it; otherwise it carries the PDF.
  - `debitNotePort.emailForReturn({ returnCaseId, buyerReadsReturn })` is asked once the return is settled. What to write in a replaced port: e-mail the return's note to the buyer of the order, once, and leave out the link to the return when `buyerReadsReturn` is `false`; a port that sends no e-mail returns without doing anything. A decorator forwards the call.
  - `returns`: a credit for an organization without a credit limit promises the buyer no credit: the page and the e-mail (`outstandingCredit`) say that the shop settles it, and `creditDebt.restOutstanding` is set without a debt too.
  - `invoices`: `GET /api/v1/orders/:id/debit-notes/:noteId/pdf` gives the debit note of a return to whoever may see the order.
  - `orders`: the invoices of an order one pays for carry their `kind`, so the shop names a correction as a correction.

- 02ea9ae: The confirmation e-mail of an order paid by bank transfer says how to pay, under the payment method: the ready proforma, or else the account from the _Seller company data_ setting of the order's sales channel with the order's number as the title of the transfer, or else that the shop sends the details. An edited template needs no change as long as it shows the payment method. `invoices` publishes `orderTransferDetailsPort` for it, and `@endora-commerce/contracts` has `orderAwaitsTransfer`.
- 179b5a8: **Breaking.** An order placed from a quote is paid by the payer the quote names. An order naming another payer, or none, is refused with `422 QUOTE_PAYER_NOT_USABLE`, and so is every order whose quote names a payer that cannot pay any more: its payer link is gone, it is a head office named without a link, or _Related payers_ is off. A quote that names no payer is ordered as before. The checkout preview answers the payer as `quotePayer` (#3309).
- 45d71ee: An order records the language it was placed in (`orders.language`), and its e-mails are written in it: the storefront pages' language at checkout; for an order an operator, an integration or a job places, the buyer's account language when the channel offers it, else the channel's default. The external order API also takes the language from `Accept-Language`. The names of the products and methods are stored in the same language. An order placed before this gets the account's language, by the same rule, when a message is sent.
- 880bfd9: **Breaking.** A bundle or a grouped product can no longer be put into a cart as one line of the set itself. `POST /api/v1/cart/items`, one-click buy, an order created in the admin and an order sent through the API answer `422 CART_PRODUCT_COMPOSITE` (`details.productId`, `details.productType`); until now the line was accepted and the order did not say what to ship. A client that sent the set sends a line for each product it contains, as the storefront's product page does. Lines already in a cart and lines from an accepted quote stay.

  - Quick order reports the line as `refused` with this code and adds the others.
  - A shopping list, a reorder and a quote turned into a cart leave the line out with the new reason `composite_product`; `CartWritePort.replaceItemsForCustomer` answers the reason `composite`.

  A buyer whose role in their new organization does not allow creating a cart is told so on the cart page: `previousOrganization` has a new field `creationNotAllowed` (issue #3375).

  Issue #3376.

- **Breaking.** A return of an order bought on a credit limit first lowers what is still owed for the order (issue #3377). Before, store credit raised the granted limit by an amount nobody had paid, and a refund to the credit limit left the whole order owed.

  - Settled as store credit, the return raises the limit only by the part the customer has paid. Refunded to the credit limit the order was bought on, only that part is left to pay out.
  - A return that leaves nothing owed releases the reservation with the new reason `returned`. Marking the order as paid later releases only the rest. Each return case counts once.
  - `CreditTopupPort` gains `lowerDebtFromReturn`; `CreditTopupInput` gains the optional `owedOrderId`, `CreditTopupResult` gains `lowered`, and `OrderReturnContext` gains `owedOnCreditLimit`. A deployment that replaces these ports answers the new members.
  - `ReturnCreditTopup` tells a credit from a refund (`resolution`) and says how much lowered the debt (`reservationLowered`).
  - `credit_limit.adjusted.v1` is sent only when the granted limit rose.
  - Returns settled before the upgrade are not changed.

- cce7e16: Placing an order no longer writes an empty proforma. The order's _More_ menu has _Issue proforma_, which says before it issues that a number is used and whether the customer gets an e-mail. The menu names the proforma's PDF _Proforma PDF_; _Invoice PDF_ is always the VAT invoice.
- 74aee09: The confirmation e-mail of an order paid by bank transfer names the proforma the shop has just issued, where the shop issues proformas by itself (issue #3448). The order's page says what the seller's data lacks when the shop could not issue the proforma by itself.
- c3f2714: **Breaking.** A product sold in variants (`configurable`) is ordered as one of its variants. A line that names none is refused with `422 PRODUCT_VARIANT_REQUIRED`, and one whose variant was deleted or belongs to another product with `422 PRODUCT_VARIANT_NOT_FOUND`; until now both were accepted and the order did not say what to ship. This applies to the basket, the batch add, quick order, one-click buy, shopping lists, a customer's quote request, an order created in the admin and an order sent through the API. A client that sends `productId` alone sends `variantId` as well; an integration that orders through `POST /api/v1/external/orders` sends the variant's SKU. `details` names the product, its SKU and every such line.

  - Lines already in a basket stay and are marked: `unavailableReason` has the new values `variant_required`, `variant_unavailable`, `no_variants` when the product has none left, and, on a line priced by a quote, `awaiting_seller`. Placing the order is refused until they are replaced.
  - A shopping list and a reorder leave such a line out with the reason `variant_required` or `variant_unavailable`. In quick order, a file row with the SKU of the product alone takes its variant when the product has exactly one and is rejected as `variant_ambiguous` when it has several.
  - The external order API finds a line's SKU among variants too, orders that variant and charges its price; the SKU of a product with exactly one variant orders that one. `POST /api/v1/external/catalog/prices` answers the price of a variant's SKU, which was `sku_not_in_assortment`.
  - `POST /api/v1/cart/items/batch` adds several lines together or, when one of them cannot be ordered, none. The storefront adds a grouped product or a bundle with it. In-process, `CartWritePort.addItems` with `onLineError` and `onBelowMinimum` both `'throw'` refuses the batch before the first line is written also for a line without a price and for a full basket.
  - A reorder says how many lines went into the basket (`addedCount`). A buyer's copy of an order to a quote request leaves such a line out and names it in the new `unavailableItems`; an operator's copy keeps it, and the quote waits for its variant.
  - A grouped product or a bundle whose member is sold in variants asks for that member's variant on its page, and adds nothing while one is missing. In the storefront's product reply such a member carries `variants` and, when they have prices of their own, `priceVariesByVariant`. A required member with no variant left makes the set not for sale.
  - The quick-order search marks a product sold in variants with `variantRequired`.
  - A quote whose line has no variant cannot be shared, approved or put into the customer's basket by an operator (`409 QUOTE_LINE_VARIANT_MISSING`), nor ordered by the customer (`409 QUOTE_AWAITING_SELLER`). The operator sets the variant of such a line on the quote's detail screen, or with `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant`, also on a quote the customer already accepted; the price, the quantity and the status stay. With it they may move the validity date to a later one. The customer gets one message when the last variant is set (new e-mail template `quote_request_customer_variant_completed`).
  - The quote replies carry `awaitingSeller` and, on each line, `needsVariant`.
  - A new order in the admin asks for the variant of such a line.

  **Closed sets that gain a member** (ruling D-307): code that switches over one of them without a default branch has to handle the new values.

  | Set                                                                                                | New members                                                                 |
  | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
  | Basket line `unavailableReason`                                                                    | `variant_required`, `variant_unavailable`, `no_variants`, `awaiting_seller` |
  | Dropped basket line, and `reason` of a line a seeded basket leaves out (`CartSeedUnorderableLine`) | `variant_required`, `variant_unavailable`                                   |
  | Reorder `unavailableItems[].reason`                                                                | `variant_required`, `variant_unavailable`                                   |
  | Shopping list `skipped[].reason`                                                                   | `variant_required` (`variant_unavailable` was there)                        |
  | Quote history entries                                                                              | `variant_completed`                                                         |
  | Quote events and notification changes                                                              | `variant-completed`, `variant_completed`                                    |

  `CatalogQuickSearchHit` gains the required `type`.

  Issue #3558.

- 3daab38: **Breaking.** An implementation of the port `CatalogProductReadPort` in an overlay adds the method `describeVariants(variantIds, languages)`, which is required; and `variantLabel` of a quote line reads `Colour: Red`, the names of the attributes and options, where it read their keys, `color=red`. An integration that takes the old form apart has to read `variantId` in its place. Lines stored before keep theirs.

  An order line of a product sold in variants names the variant that was ordered, in the shop, in the admin, in the confirmation e-mail, on the invoice and in a return.

  - `variantSnapshot` of an order line, until now always `null`, holds the `{ sku, label }` the variant had when the order was placed, for example `Colour: Red · Size: M`. `productSnapshot.sku` stays the product's.
  - The details of one order answer `variantCurrent` on a line placed before: the SKU and the label the variant has today, or `null` when it was deleted.
  - A cart line and a line of an organization's cart answer `variantSku` and `variantLabel`.
  - The name of an invoice line and of a return line ends with the variant's label. In the order confirmation e-mail the name of a line ends with it too, and its SKU is the variant's.
  - A line of the order confirmation's `order.items` has `productName`, `productSku` and `variantLabel` too, for a template of your own that prints them apart.

  Issue #3558.

- 8e092e1: An order whose total is 0 is paid when it is placed, with every payment method (#3575). Its payment row is opened as `paid` with an amount of 0, the order stands at the method's `statusOnSuccess` when the lifecycle leads there from `statusOnPending`, no credit is reserved, and `PaymentAdapter.onStorefrontOrderCreated` is not called for it. `order.status_changed.v1` and `payment.received.v1` are emitted after the commit, so a subscriber of `payment.received.v1` can now meet a payment of 0. The payment-status e-mail is not sent for it.

  The buyer can cancel such an order while it stands at the initial order status, as one they still owe. With the shipped payment methods it does not: `statusOnSuccess` is `paid`, and an order that moved on is cancelled by the shop.

  `PaymentPlacementApplyPort.openForOrder` takes an optional `settled`: `true` opens the row as paid. A module that provides `paymentPlacementApplyPort` itself has to follow it.

- 167c9e6: An order from an approved cart whose coupon no longer counts is refused with `409 ORDER_CART_APPROVAL_REQUIRED` and the new `details.code` `cart_approval_coupon_dropped`, and the cart goes back to its approver (#3610).
- ee1c9ae: **Breaking.** `orderCommandPort.place` and `POST /api/v1/orders` refuse an order from the customer's own cart when the cart's coupon no longer counts, with `409 ORDER_COUPON_REMOVED`. Until now the order went through at the higher price without a word. The coupon is off the cart by then. `details` carries `couponCode`, `reason`, `total`, `currency` and `cartId`. A caller, an overlay's included, reads the new total, and then places the order again: it goes through at that total.

  The same answer replaces `409 PROMOTION_USAGE_LIMIT_REACHED` when another order takes the last use of the cart's coupon. An approved cart answers `409 ORDER_CART_APPROVAL_REQUIRED` as before (#3638).

- 08626f9: New customer routes `GET`, `PUT` and `DELETE /api/v1/checkout/draft` (#3642). A signed-in buyer's session keeps one checkout draft (`checkoutDraftSchema`: methods, pickup point and carrier details, addresses, invoice data, payer) for one hour after it was written: a read does not extend or consume it, and it is scoped to the buyer's Organization and session. A body over 32 KiB is refused with `413`. The storefront writes it when an order is refused and clears it when one is placed.
- 82e26a9: `POST /api/v1/orders` and `orderCommandPort.place` compare the order's total with `expectedTotal` when the request names one. An order that costs more, or is in another currency, is refused with `409 ORDER_TOTAL_INCREASED`, and `details` carries the total it costs now. Nothing is reserved or written, and the same request with the new total goes through. A lower total goes through. A request without the field is placed as before. A checkout of your own should send the total it shows (#3654).
- 995642e: **Breaking.** `orderCommandPort.place` and `POST /api/v1/orders` also answer `409 ORDER_COUPON_REMOVED` when the coupon on the customer's own cart is meant for another organization or customer group, with the reason `wrong_organization` or `wrong_customer_group`. Until now the order went through without the discount. A caller, an overlay's included, reads `details.total`, and then places the order again (#3663).
- b756dc9: The confirmation e-mail of a company's order with more than 100 lines is no longer cut off by mail programs that stop at about 102 KB (#3670). It shows the first 100 lines, how many more there are, and a link to the order in the buyer's account, then the totals and the addresses. An order of up to 100 lines, and any order placed on a personal account, shows every line.

  Texts that were changed and use the _Order summary_ block do the same without being edited. A text with its own loop over `order.items` still gets every line. The new variables `order.firstItems`, `order.moreItemsCount`, `order.moreItemsText`, `order.moreItemsLinkText` and `order.moreItemsUrl` let it shorten a long order the same way.

  On a consumer's order of more than 100 lines, the button to withdraw from the contract stands above the products instead of at the end, where a mail program may no longer show it. It is there once. **A shop that changed the text of the order confirmation places the button itself**, with `order.withdrawalUrl`, which is filled on every consumer's order. Two new variables hold the place of the shipped text: `order.withdrawalUrlAboveItems` on an order of more than 100 lines, `order.withdrawalUrlBelowItems` on any other.

- 0823a44: **Breaking.** `PaymentPlacementApplyPort` in `@endora-commerce/mod-orders/ports` gains the required method `keepGatewayUrl`. A module of yours that provides this port must add it; no other module is affected.

  A buyer who left the payment gateway's page can go back to it (#3796). While an attempt is open, `POST /api/v1/orders/:orderId/payments/retry` still answers `opened: false`, and `nextAction` is now `{ kind: 'redirect', url }` with the page the attempt was started on, instead of always `none`. It is `none` when the address is not known: an attempt started before this release, by an operator, or by an adapter that answers no address. If your storefront sends the buyer to a `redirect` whatever `opened` says, as ours does, it needs no change.

  - The platform keeps the address a payment adapter answers, at placement and at a retry, in the new column `payments.gateway_url`, and clears it when the attempt or the order is over. Only the buyer who may pay the order is given it.
  - The storefront does not offer to pay for a cancelled or completed order, and says what to do when the started payment cannot be opened again. The texts under `order.payment.retry.*` and `checkout.paymentFailure.retryHint` changed.

- e74cc7f: The order page says what is true of the payment, the shipment and the invoice (#3838). _Payment & invoices_ names an order that was marked as paid or refunded without a payment attempt, with the date; a pending shipment explains that its status is the carrier's answer. _Issue invoice_ is no longer offered on an order that has an invoice, nor to a role that may not issue one, and the refusal behind it names the existing invoice (`409 VERSION_CONFLICT`, `details.code: "invoice_exists"`).

  `GET /api/v1/admin/orders/:id/payments` answers `order: { paymentStatus, changedAt }` beside `data`.

  The e-mail about an order staff placed for a buyer (`admin_created_order`) says who placed it and links to the order (new variable `order.url`) instead of sending the buyer to pay at checkout. A template the shop has edited keeps its text; _Reset to default_ brings the new one.

- f8c2122: **Breaking.** The warehouses assigned to an organization bind its orders (issue #3840). Before, they changed only the stock shown on the product page, and an order took its stock from any warehouse of the sales channel.

  - An order takes stock from the channel's warehouses that are assigned to the organization, whoever places it: checkout, one-click buy, an accepted quote, an administrator, the external API. No warehouse assigned: as before.
  - A list with none of the channel's warehouses leaves nothing that tracks stock to order there. The organization's page warns about it, and an administrator who places such an order reads the reason (`details.code`: `no_warehouse_for_organization`).
  - `InventoryStockReadPort` gains `listOrderWarehouses(salesChannelId, organizationId)`. A deployment that replaces this port answers the new method.
  - Orders already placed, and their reservations, are not changed.

- 0a6235e: **Breaking.** A sent order's pieces now leave the stock by default (#3841). When an order enters the status in the new setting `orders.stock.sent_status` (default `shipment_sent`), or `completed`, which always counts, from a status that is not sent, its follow-up `stock.consume` takes its pieces off `on_hand` and `reserved` in `inventory`; moving between sent statuses takes nothing. Cancelling an order whose pieces were taken off, also one moved back from sent first, gives nothing back to the stock, and the admin cancel dialog lists what to add back by hand when the parcel returns. An order in a sent status whose pieces were never taken off (sent before the upgrade, created straight in a sent status, or sent while the switch was off) keeps its reservation until it is sent again from a status that is not sent, and a cancellation releases it as before. Where the dialog has nothing to list, as for such an order or one a source system confirmed, it says in one sentence that the pieces do not come back by themselves. An order a source system confirmed is left to that system's stock synchronisation in the warehouses it synchronises: neither sending nor cancelling it takes off or releases those allocations, and the system's next completed run releases them. With the switch off, a cancellation releases the reservation as before, whatever status the order is cancelled from. The new setting `orders.stock.consume_on_sent` (default on) turns all of this off: switch it off before the upgrade's first order is sent to keep the old behaviour. The sent status cannot be `cancelled`: saving it is refused, and a stored `cancelled` counts as `shipment_sent`. While `inventory` is off, an order sent meanwhile is taken off when the module is back; until then its waiting follow-up is not shown as outstanding work on the admin order, and the cancel dialog lists nothing.

  Orders sent before the upgrade are not taken off by themselves: moving one to `completed` takes nothing, and cancelling it releases its reservation. Settle them once after the upgrade on the screen `/orders/stock-settlement` (#3898). Nothing is settled until an operator applies it there.

  Also new: `orders.sent_at`, the first entry into a sent status from one that is not, stamped once (an order moving only between sent statuses stays unstamped); `orderReadPort.listSentLines` now also answers the lines of an order with `sent_at` set; and the refund mark reads the sent status from the setting. A cancellation that releases stock still tells who waits for the product (#377).

- 79a5373: **Breaking.** `orderReadPort` implements the new `listSentLines`, which answers the lines of orders in _Shipment Sent_ or _Completed_ of the products asked for, in one statement. An overlay that replaces `orderReadPort` must implement it too. The refunded mark reads the same two statuses as before (#3841).
- abc224b: The `STOCK_UNAVAILABLE` refusal of an order names the variant of the line in its details (`variantId`), and ordering again reports a sold-out line as `out_of_stock` (#3842).
- a339cef: The product page shows what a one-click order costs before it is placed: the products, a discount, the delivery, a payment surcharge and the total, all gross, for the variant, quantity and unit chosen. The total is calculated by the code that places the order. The button of a private customer can be pressed only while the total is shown; the button of a company keeps working while it loads or when it cannot be calculated. An order that would cost more than the total shown is refused, and the page shows the new total.

  - `GET /api/v1/quick-order/one-click/eligibility` takes `packagingUnitId`, and with a `quantity` its answer has the new `total`, or `total: null` and `totalRefusal` with the error code. Nothing is written or reserved.
  - `POST /api/v1/quick-order/one-click` takes an optional `expectedTotal`, as `POST /api/v1/orders` does, and answers `409 ORDER_TOTAL_INCREASED` when the order costs more.
  - The guide no longer advises shops that sell to consumers to leave `quick_order.one_click_buy_enabled` off.

  Issue #3892.

- d364b82: A stored stock settlement of sent orders can now be applied (#3898). `pnpm run cli orders stock-settlement --apply --settlement=<id>` executes that preview and nothing else, then prints what it wrote. It cannot be undone, so read the preview first.

  **What it writes.** For each batch it reads the orders, the systems that confirmed them and when they were sent after locking them, then asks `inventory` again, under the locks, and writes what it finds at that moment, not what the preview stored. An item whose order was cancelled or moved out of a sent status, or whose row was counted or synchronised since the preview, is left as it is and marked `changed_since_preview`. The same goes for a consume whose row now holds too few pieces. For each order it settles it records a completed `stock.consume` follow-up of origin `repair`, with the lines taken and the settlement's id, so the cancel dialog lists them. It sets `sent_at` once the order holds no open allocation but those left to a stock run, and never overwrites one already set.

  **What it reports.** The result and the stored totals hold what was written per outcome, what changed since the preview, what was no longer open, and the change per product. Where the result differs from the preview, they hold the difference per outcome and say so.

  **How it runs.** It runs in batches of up to 200 orders or 2,000 items, each in one transaction. A batch that fails rolls back whole and records its error. Running the command again carries on, and never takes anything twice. On a finished settlement it changes nothing.

  **When it refuses or pauses.** It refuses while `orders.stock.consume_on_sent` is off and while `inventory` is switched off. If either turns off during a run, it pauses before the next batch.

  **At the finish.** One low-stock digest for the products the settlement took to their threshold, and none on a rerun. Whoever waits for a product that a freed reservation made orderable again is told once, as after a cancellation.

  The preview now ends with a reminder: goods that came back and were not entered into stock have to be entered by hand after the settling.

  Also new:

  - the queue `orders.stock_settlement`, with a consumer of concurrency 1 in processes that run workers, for the admin screen to start an apply;
  - the audited action `order.stock_settlement.apply`, at the start and at the finish of an apply.

- cde2115: Orders sent before their pieces were taken off the stock can now be previewed for settling (#3898). `pnpm run cli orders stock-settlement` prepares the preview, stores it and prints it. It writes no stock.

  **What it selects.** The selection is per allocation: every open allocation of an order in a sent status. That covers orders sent before 0.118.0, orders sent while `orders.stock.consume_on_sent` was off, and orders placed straight into a sent status. A partly consumed order is selected for its open lines only. An order whose consume is still owed is not selected.

  **When it takes each order to have been sent.**

  - An order sent once is dated by its `sent_at`.
  - Where `sent_at` is not set, it is dated by its recorded entry into a sent status.
  - With no such entry, the sending is a window from the placement to the first completion or the 0.118.0 upgrade.
  - An order moved back out of a sent status and sent again gets a window from its first sending to its last.

  **What it stores.** It asks `inventory` what settling each allocation would do, and stores the answer as a settlement in `previewed`. The settlement holds one item per allocation, and totals per outcome and per product, including how much _can be ordered_ rises where a reservation is freed.

  **How it runs.** The preview is built in batches of up to 200 orders or 2,000 order lines. A preview that broke off is carried on by running the command again, and two runs at once share one preview. Only one settlement is open at a time. `--abandon` closes the open preview, whether it is finished or broken off, so that another can be prepared.

  **When it refuses.** It refuses while `orders.stock.consume_on_sent` is off and while `inventory` is switched off.

  Also new:

  - the tables `order_stock_settlements` and `order_stock_settlement_items`;
  - the audited actions `order.stock_settlement.preview` and `order.stock_settlement.abandon`;
  - the `./test-support` export, whose `volatileTables` names the two tables.

- c73fc55: A screen now settles the stock of orders sent before the 0.118.0 upgrade (#3898), at `/orders/stock-settlement`. It is not in the sidebar. The command palette's _Settle stock of orders sent before the upgrade_ (`stock-settlement`) opens it, the _Sent, not yet taken off_ figure of a product's inventory tab links to it, and so does a notice beside `orders.stock.consume_on_sent`. The notice shows while that switch is on, `inventory` is on, an order sent before the upgrade exists and no settlement has finished. Every route needs `inventory:write`, which this module now declares as well. An item names its order only for a role that also holds `orders:read`.

  **Preview.** **Prepare a preview** queues the preview on `orders.stock_settlement`; the worker now builds previews as well as applies. The screen shows the totals per outcome, the products whose _can be ordered_ rises, and the sentence that goods which came back and were not entered into stock have to be entered by hand after the settling. It also lists every line, filterable by outcome and by reason. On the _Listed_ tab, **Free the reservation (on hand matches the shelf)** stores a listed line, or a selection, as `free` with reason `operator_confirmed` and its moment. It never consumes. The apply frees such a line while the rules still list it, on the same rows, and nothing counted the row since the confirmation; otherwise it leaves it as `changed_since_preview`.

  **Apply.** **Apply…** says how many pieces on hand loses, how many reserved loses and across how many products, that listed lines not confirmed and lines left to the ERP keep their reservation, and that it cannot be undone. A preview that would write nothing says so and offers no apply. It refuses until its box is ticked, then queues the apply and shows a progress bar. After a failed batch, **Continue applying** carries on. The result shows what was written, what changed since the preview, whether anything differs from the preview, and when the low-stock e-mail went.

  **Refusals.** While `inventory` is off, every route answers `503 MODULE_DISABLED`. While the switch is off, a start, a confirm and an apply answer `409 STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF`. A second open settlement answers `409 STOCK_SETTLEMENT_OPEN`, and acting on one that is not previewed answers `409 STOCK_SETTLEMENT_NOT_PREVIEWED`. Where no queue runs, a start answers `503 STOCK_SETTLEMENT_QUEUE_UNAVAILABLE` and opens nothing. A settlement covers every customer's orders, so every route answers `403 STOCK_SETTLEMENT_SCOPE_REFUSED` to an administrator who sees only some customers, and the notice beside `orders.stock.consume_on_sent` is not shown to them. A confirmed line keeps the reason it was listed for (`listed_reason`).

- ef8991f: **Breaking.** The personal address book of `customers` is removed (release 2 of 2, issue #762). Every customer has one address book, their Organization's, served by `organizations` at `/api/v1/organizations/mine/addresses`.

  - `@endora-commerce/contracts`: `customerAddressSchema`, the type `CustomerAddress`, `CUSTOMER_ADDRESS_AUDIT_KEEP_KEYS` and the error code `CUSTOMER_ADDRESS_BOOK_RETIRED` are removed. `customerAddressBookSchema` is `{ organization }`: the `personal` key is gone. `updateCustomerDefaultsRequestSchema` is strict and holds only `paymentMethodId` and `deliveryMethodId`, so a body with `billingAddressId`, `shippingAddressId` or any other key fails to parse.
  - `@endora-commerce/mod-customers`: the migration `20261227T163343_customers_drop_customer_addresses` drops `customer_addresses`. It refuses while any live row is left, a row the release-1 job refused included, names both counts and the 0.118.0 upgrade note, and changes nothing. An instance older than 0.110.0 must first run one of 0.110.0 to 0.117.0 with `customers` switched on until the job has finished. The former `/api/v1/me/customer/addresses` routes and `POST /api/v1/admin/customers/:id/addresses` answer `404`. `GET /api/v1/admin/customers/:id/addresses` answers `{ organization }`. `PUT /api/v1/me/customer/defaults` with an address field answers `400 VALIDATION_FAILED`. The entity `CustomerAddress` is gone and `entities` is empty. At boot, a process that runs workers removes the `customers.address-book-retirement` queue from Redis. Audit entries about the removed rows stay readable.
  - `@endora-commerce/mod-orders` and `@endora-commerce/mod-quick-order`: the admin order-create page and the default-preferences panel read the customer's Organization book only.
  - `@endora-commerce/demo-composition`: the demo reset no longer deletes from `customer_addresses`.
  - `@endora-commerce/platform`: a comment only.

- 850941a: A consumer's withdrawal is refunded the way they paid, and waits only for goods that were sent (issue #905).

  - A refund by another payment method than the order was paid with needs the consumer's consent, given in the shop or recorded by an operator with its date and source. Without it the settlement answers `422 RETURN_REFUND_METHOD_CONSENT_REQUIRED`; an id that names no payment method answers `422 RETURN_REFUND_METHOD_UNKNOWN`. The settlement form says what is missing and records the consent. When the order's own method cannot carry money back, the form says that choosing it means cash handed back in person. A settlement already started can be finished.
  - The refund deadline waits for the goods unless nothing had left the shop: nobody had worked on the order and it had no shipment. Before, it did not wait on any order that was not completed yet, also when its parcel was on the way.
  - _No goods are coming back_ on the case, with a reason, and _Goods are coming back_ correct it. New: `PUT /api/v1/admin/returns/:id/goods-not-expected`, `reimbursement.goodsStatement` of the admin's return detail, and the action `return_case.goods_not_expected.set` in the audit log.
  - Two days before the deadline the bell asks once whether goods are coming back, while nobody has said and none are recorded as received.
  - The customer sees on the page of the case that they have nothing to send back (`nothingToSendBack`), and the e-mail about its approval follows the same fact.
  - The order's return context answers `notStartedByShop`.

- 180a4cd: The confirmation e-mail of a consumer's order has a button that opens the form to withdraw from the contract for that order (#905). Its address is the new variable `order.withdrawalUrl`, empty for a company's order.

  **A shop that changed the text of the order confirmation adds the button itself:** a _Button_ block labelled _Withdraw from contract here_ (_Odstąp od umowy tutaj_) with the address `{{var order.withdrawalUrl}}`. The button is left out while the variable is empty.

  An order records whether a personal account placed it and whether a tax ID was given. Nothing is filled in for older orders.

- c25addc: **Breaking.** The delivery and the payment surcharge of a new order take the VAT rate of its goods (issue #904). Their prices do not change: they are gross, and the VAT is taken out of them. When the goods have several rates, each price is split in proportion to the net value of the goods at each rate. Goods sold without VAT are delivered without VAT. A promotion that makes the delivery free or cheaper now lowers the delivery itself, so there is no VAT on it.

  An order placed before the upgrade keeps both without VAT, on its pages and on every invoice, correction and return, whenever they are issued.

  What changes in the data:

  - `taxTotal` is the order's whole VAT. It used to leave out the delivery and the surcharge, because they carried none.
  - `deliveryTotal` is what the buyer pays for the delivery, and `discountTotal` what was taken off the goods. A delivery discount used to be in `discountTotal`.
  - **Add up the net rows or the gross rows, never a mix.** `subtotal + taxTotal + deliveryTotal + paymentSurcharge - discountTotal` no longer makes `total`. `subtotal + deliveryNet + paymentSurchargeNet + taxTotal - discountTotal` does, and so does `subtotalGross + deliveryTotal + paymentSurcharge - discountTotal`.
  - Every order reply and both total previews carry `subtotalGross`, `deliveryNet`, `paymentSurchargeNet` and `vatRows`, the VAT per rate, so that a client computes none of them. `vatRows` is `null` on an order whose lines do not reproduce its VAT, one placed before 0.108.0.
  - **The orders CSV export** follows the same meaning: `tax_total` holds the VAT of the delivery and the surcharge, `delivery_total` is what was charged and `discount_total` is without the delivery discount. Adding `subtotal`, `tax_total` and `delivery_total` counts the VAT of the charges twice. The new last column `vat_method` says which rule a row follows: `per_rate_charges` for this one.
  - `appliedPromotions[].amount` still holds what each promotion took off, a free delivery included, so these amounts no longer add up to `discountTotal`.
  - When the products are free, or cost too little to take a rounding difference, a charge can be lowered by it. The previews and the order carry the lowered amount.
  - `chargeLines` holds the split of both charges as the order stored it, and `orders.vat_method` is `per_rate_charges`.
  - An invoice, a proforma or a correction can hold several lines of the kind `delivery` or `payment_surcharge`, one per rate. Every line of a correction now records its `lineKind`; its goods, price reduction and discount lines used to carry `null`.
  - `OrderRecord.vatMethod` is new and optional.
  - `OrderReturnContext.chargeLines` is new and required: an overlay that builds this context must set it. `null` says the charges carry no VAT. `OrderReturnContext.vatMethod` stays `per_rate` for the new orders.

  The checkout, the order pages and the confirmation e-mail show net rows to a buyer who sees net prices and gross rows to one who sees gross prices only, with the VAT per rate. The administration panel shows net rows. `OrderTotalsLabels` gains `subtotalGross`, `taxIncluded`, `net` and `gross`, with their `emailComponents.orderTotals.*` keys, and the `core` keys `orderCreate.summary.delivery`, `.discount`, `.paymentSurcharge`, `.subtotal`, `.tax` and `.total` are removed: the screen uses the `orderDetail.totals.*` keys.

- c7bf6fa: **Breaking.** A coupon or a promotion now lowers the VAT of the goods it applies to (issue #926). A discount is a gross amount, as before, and the buyer pays the same total, except for a grosz where rounding allows no other. What changes is the VAT inside it: 10 % off goods of 100.00 net at 23 % and 50.00 net at 5 % leaves 90.00 and 45.00 net with 22.95 VAT, 157.95 together. Until now the whole VAT stayed on the order, and the invoice took the discount off on a line at 0 %.

  **An integration that reads invoice lines has to change.** The separate discount line at 0 % is gone, and a goods line's `netValue` is now after the line's discount. One that sends `unitNetPrice x quantity` to an external system loses the discount, or sends lines that do not add up to the invoice. Send `netValue` as the line's net, with `discountNet` as its discount: `quantity x unitNetPrice - discountNet = netValue`. Example: 1 x 100.00 at 23 % with 10 % off is `unitNetPrice` 100.00, `discountNet` 10.00, `netValue` 90.00, `grossValue` 110.70.

  An order placed before the upgrade keeps its discount without VAT, on its pages and on every invoice, correction and return, whenever they are issued.

  What changes in the data:

  - `taxTotal` of an order is the VAT after the discount.
  - **To add up the net rows, take off `discountNet`, not `discountTotal`.** `subtotal - discountNet + deliveryNet + paymentSurchargeNet + taxTotal` makes `total`. The gross rows still take off `discountTotal`. Every order reply and both total previews carry `discountNet`.
  - Each order line carries `discountAmount` and `discountNet`, what the discount takes off it, gross and net. `lineTotal` stays the line's gross before the discount. `orders.vat_method` is `per_rate_discount`.
  - An invoice of an order placed under the new rule has no line of the kind `discount`. One of an order placed before still has it.
  - The delivery and the payment surcharge are split over the VAT rates by the goods' net **after** the discount.
  - A discount never goes beyond the lines it applies to. A promotion on products that an earlier promotion made cheaper takes only what is left of them, and its amount in `appliedPromotions` is what it really took. It used to take the rest off other products. `DiscountResult.lineWeights` names the lines.
  - A free unit's gross is computed on its line's net rounded to two places, as the order stores it. This can move a discount by 0.01 where unit prices have four places.
  - The basket's `grandTotal` is the goods' net after the discount's net, and its `vat` carries `discountNet`. The basket used to take the gross discount off the net subtotal. The admin basket's `total` changes in the same way.
  - In the orders CSV export `tax_total` is the VAT after the discount, and `vat_method` says `per_rate_discount`.
  - `PromotionApplication` gains the optional `lineDiscounts`, the discount of each line of the snapshot, gross. An overlay's own promotion engine that does not answer it keeps working: the order spreads its discount over the lines by their gross. `DiscountResult` gains the optional `lineWeights`.

  A buyer who sees net prices reads the discount net in the basket, the checkout, the order pages and the confirmation e-mail, with the coupon's gross amount beside its code. A buyer who sees gross prices reads it gross.

- 7859271: An order whose returns lowered the amount to pay (issue #3765):

  - An operator records on the order that the difference a customer paid above the lowered amount was returned: `POST /api/v1/admin/orders/:id/overpayment-returns` with `amount` and `returnedOn`, and `DELETE …/overpayment-returns/:returnId` to withdraw the record (`orders:write`). It lowers what is owed, and an invoice and the figures of the _refunded_ mark count it once. `OrderAmountDue` gains `overpaymentReturned` and `overpaymentReturns` for the admin; a refusal is `409 ORDER_OVERPAYMENT_RETURN_REFUSED`. The return's page only says that a difference is owed and links to the order: `owedAfterPayment` of a return is `true` in place of the amounts.
  - Once a return of the order was settled as paid for (`payment_received`), a later one cannot be settled with `amount_due_lowered`: `409 RETURN_PAYMENT_STATED_RECEIVED`. The settlement read answers `paymentStatedReceivedBy`.
  - A refund of a later return that a person sends is no longer taken for a part of what the gateway gave back.
  - Money a payment provider reported in an amount other than the one due is kept in a list, `providerDetails.settlementMismatches` (the last twenty), and shown when an order is marked as paid and when its return is settled. `providerDetails.settlementMismatch` stays the latest one. The order's reads for the admin and the settlement read gain `unmatchedPayments`.
  - The organization that pays for the order sees the lowered amount on the order, and the cancellation e-mail gets the variable `order.amountDue`. A text you saved yourself does not show it until you add it.
  - The panel shows the amount to pay only until the order is paid.

- 966adf5: An order keeps the names of its delivery and payment method in the language it was placed in, the one its product names are kept in. Before, it kept the first name in the record, so a Polish order said _Courier_ and _Cash on delivery_ on its page, in its e-mails and on its invoice. A method without a name in that language falls back as at checkout: its `default` name, then English, then any other. Orders already placed keep the names they have.

  `@endora-commerce/contracts` gains `pickMethodName`, the rule that checkout, the buyer's preferences and placement now share.

- a3e2976: An order says how much its payment surcharge is (issue #3253). The surcharge was part of the total and shown in no row, so the rows did not add up to it.

  - `orderSchema` and `paidOrderDetailSchema` carry `paymentSurcharge`, a number: the payment method's additional price as the order stored it, `0` when there is none or when an older server does not send it. Every order reply carries it: the buyer's, the admin's, the external order API's, and the order an Organization pays for. No amount changes.
  - The admin's order page and the order confirmation e-mail show it in a row of its own when it is above zero.
  - The confirmation e-mail's summary now names the subtotal as net and the total as gross. `OrderTotalsLabels` gains `paymentSurcharge`, read from the new `core` key `emailComponents.orderTotals.paymentSurcharge`; the texts of `emailComponents.orderTotals.subtotal` and `emailComponents.orderTotals.total` change to "Subtotal net" and "Total gross". A shop's own text of either label is kept as it is.

- bae1050: **Breaking.** `PaidOrderReadPort` gains a required `numbersByIds`: an overlay that implements the port adds it. A payer's credit-limit table shows an order a related buyer placed on that limit by its number, and names the buyer.

  - `PaidOrderReadPort` gains `numbersByIds(payerOrganizationId, orderIds)`, which returns the number and the buyer of each asked order that names the payer. An implementation of the port adds this method.
  - `GET /api/v1/me/credit-limit` answers such an order's `orderBusinessId`, which was `null` before, and a new `placedByOrganizationName` on each listed reservation (`null` for the Organization's own orders). Only a member whose role holds `orders.view_organization` sees these rows.
  - The storefront opens such an order under _Orders we pay for_ for a member who may read those. Anyone else sees its number without a link.

- 1eebf22: Requests that were accepted until now are refused with 422 when they carry a new Polish tax ID whose last digit does not match the other nine, through the HTTP routes and through the ports and Commands alike. The refusal says "Check the tax ID: the last digit does not match." at the field: at registration, in New organization (also a connector's `create`), Convert to company, Change tax ID and a new payer organization (`422 ORGANIZATION_TAX_ID_INVALID`); as the billing tax ID typed at checkout (`422 ORDER_BILLING_TAX_ID_INVALID`); and in a buyer's payer request or a payer's invitation (`422 RELATED_PAYER_TAX_ID_INVALID`). At registration and in a payer request the digit is checked from what was sent alone, before the tax ID is looked up, so the reply is the same whether a company holds that number or not. A tax ID that is already stored is never checked, nor is another country's, nor a branch's tax ID that is its parent's stored one.
- 0798444: **Breaking.** A return of an order with no recorded payment (_awaiting payment_ or _failed_) is no longer paid out without asking (issue #3757). `POST /api/v1/admin/returns/:id/settlement` refuses its settlement as a refund or a credit with `422 RETURN_PAYMENT_NOT_RECORDED` until the request says `paymentNotRecorded`:

  - `amount_due_lowered` (a refund only): nothing is paid out, and what the customer has to pay for the order goes down by the amount settled. It is refused with damages withheld (`422 RETURN_DAMAGES_WITHOUT_PAYOUT`), and when the order has been paid since (`409 RETURN_PAYMENT_RECORDED`).
  - `payment_received`: the money did arrive, so it is refunded or credited as before. The order is not marked as paid by it. Ignored on an order whose payment is recorded.

  The settlement read answers `paymentNotRecorded: true` for such an order, and the return's page in the panel offers the choice. An order on a credit limit, a paid order and cases settled before are not affected.

  - An order carries `amountDue` (`lowered`, `due`, and for the admin `overpaid`, when a payment still took the full total), a return `amountDueLowered` and, for the admin, `owedAfterPayment`. `OrderReturnRefund` gains `amountDueLowered`, and `OrderReturnContext` gains the optional `paymentRecorded`.
  - `orders` publishes `orderAmountDueReadPort`, and `orderPaymentStatusLockPort` in `@endora-commerce/mod-orders/ports`.
  - An invoice and the figures of the _refunded_ mark count such a return as less received, never as a refund. A sum of `OrderReturnRefund.amount` of your own must leave out the rows with `amountDueLowered`; `totalLessLowered` in the contracts gives what an order marked as paid received.
  - A payment reported for the lowered amount is applied, and the payment then holds that amount. A report of the first amount is still applied. Any other amount is a mismatch, whose `expectedAmount` is the lowered one.
  - A started settlement that pays nothing out can be replaced by other choices, because no money has moved.
  - A new payment of such an order is refused with `409 PAYMENT_AMOUNT_LOWERED`, because it would take the full total.
  - The settlement e-mails get the variable `amountDueLowered`. A text you saved yourself does not show it until you add it.

### Patch Changes

- 6595548: **Breaking.** When `PUT /api/v1/admin/payment-methods/:code` writes a positive `additionalPrice`, API callers must now send its configured `currency` (for example, `"PLN"`) in the same request. A currency-only update is validated against the saved amount, and unknown currency codes are refused. The same denomination requirement applies to callers of `PaymentMethodSeedApi.ensureMethodForAdapter` when creating a method with a positive surcharge. Legacy zero-surcharge callers can still omit `currency`; free methods have no denomination. An admin update that omits both surcharge fields leaves the existing pair unchanged.

  Checkout and payment-method preferences use the resolved sales channel's `defaultCurrency`; free methods remain currency-independent, subject to the existing eligibility rules. Order preview and placement refuse a directly submitted paid method whose surcharge currency mismatches the channel before financial effects with `409 ORDER_CURRENCY_MISMATCH` and `details.code: "payment_surcharge_currency_mismatch"`; off-currency basket lines and incompatible delivery retain their existing refusals. The admin editors display surcharge currencies and use the payment-method currency options when configuring a positive surcharge.

- 22b0faa: Issue #3375: the cart in use belongs to the buyer's current organization. After a join request, an assignment or a detachment, the next cart read closes the cart of the organization the buyer left (`abandoned`, no notification) and opens one for the current organization with the same products, checked and priced again. A cart made from a quote is not carried over. A cart that is already in the wrong organization corrects itself on the next read.

  - `GET /api/v1/cart` answers `previousOrganization`, `null` in every other case.
  - An order placed from the old cart is refused with `409 VERSION_CONFLICT`, `details.code` `cart_organization_changed`.
  - The cart history has two new actions, `closed_organization_changed` and `lines_carried_over`.

  Issue #3378: the cart opened after a rejection and the restored lines are written together, so no read answers it empty first. The audit log has one `cart.lines_restored_from_rejection` entry for them instead of one more per line; the cart's own history still lists every line.

- 8440cff: The API description publishes what the routes of this module accept where they parse the request themselves, among them every route of the partner API (`/api/v1/external/*`) (#3432). What they accept and answer has not changed.
- 1db1070: **Breaking.** `CartPlacementApplyPort` gains the required method `closeForOrder(em, { judged, orderId })`. It locks the cart, compares it with `judged`, the cart as `readActiveForPlacement` or `readWorkingForPlacement` answered it, and closes it, or throws `409 VERSION_CONFLICT` (`details.code: 'cart_changed'`) when the cart is another by now, or with `'cart_ordered'` when another order was placed from it. An implementation or a test double of the port outside this repository no longer compiles until it has the method. It replaces `completeForOrder`, which closes the cart without the comparison and is deprecated for one release. A caller of that one moves to `closeForOrder` and calls it before it starts a payment.

  An order no longer fails with `500` after its payment was started because the cart changed while it was being placed, and two orders placed from one cart at once no longer start two payments (#3526). A product added meanwhile goes into the buyer's next cart. Any other change is refused with `409` before a payment is started, and the buyer can order again. A second order from the same cart is told that the order is already placed. The abandonment sweep skips a cart that is being ordered from.

  For gateway adapters: `onStorefrontOrderCreated` is called after the cart was compared and locked, so never for a changed cart and never for two orders of one cart. The shipping adapter, the credit reservation, a `beforeCommit` hook and the commit still follow and can roll the order back. So a payment started for an order that then fails is still possible: that order does not exist, and the buyer's next attempt calls the adapter again with a new `orderId`. An adapter recognises it by that: a payment whose `orderId` has no order. The cart stays locked while the adapter runs. A buyer's or an operator's change of the cart waits for it for at most 10 seconds and is then refused with `409 VERSION_CONFLICT` (`details.code: 'cart_busy'`).

- 8ec73a1: An order for a variant takes it from the product's stock while the variants share it, and two variants of one product in an order are counted together (#3558).
- 474bb84: Shorter admin field hints: every English `…Hint` text is now at most 80 characters, and its Polish counterpart is shortened to match. The keys and their interpolation placeholders are unchanged; the longer explanations remain on the modules' documentation pages (#3583).
- d243d97: Placement accepts a cart within the organization's approval limit, judged inside the order's transaction (#3611).
- 4214455: The refusal `cart_approval_not_submitted` also says that a cart changed after it was approved must be sent for approval again (#3633).
- edb08ac: A customer who has used up a promotion's limit per customer can order again, at the price without the promotion. Until now every further order was refused with `409 PROMOTION_USAGE_LIMIT_REACHED` while the promotion ran, also an order placed by an operator, over the order API or in one click.

  An order that loses the last use of a promotion without a coupon to another order is still refused once. The refusal now carries what the order costs without the promotion, in `details.total` (a decimal string) and `details.currency`; placed again, the order goes through at that total.

- cb5fa7f: The tabs of the order detail page stay mounted when the sidebar appears: their requests go out once and typed text is kept (#3717).
- c5e5d64: The external catalogue API, the product feeds and the back-in-stock message go by the pieces an order can still take, on hand less reserved, in the warehouses that orders on the channel are placed against. The product page does so already.

  **Other systems receive other values.** `availability` of the external catalogue API and the availability of a feed item turn to `out_of_stock` as soon as every piece is reserved, not when the pieces leave the warehouse, and back when a reservation is released. A warehouse that is switched off no longer counts, and a channel without a warehouse is answered for the default one, not for all. The fields and their possible values stay the same. An API key bound to an organization is answered by the warehouses that organization's orders take stock from. `inventoryAvailabilityPort` answers accordingly, and `resolveAvailabilityBands` takes an optional `organizationId`.

  A customer who waits for a product is told when an order can take it again: after new stock, after a cancelled order and after a stock synchronisation that releases reservations. Nobody is told while every piece is reserved. `POST /api/v1/storefront/inventory/notify-when-available` asks the same warehouses as the product page, so every product whose page offers the message accepts a request.

  `InventoryReservationApplyPort` gains `announceRelease({ productIds })`, called after the transaction of `releaseForOrderItems` has committed. An overlay that replaces the port has to add it.

  Part of #377.

- da8aa8d: The amount, percentage and rate fields of the admin take a comma and a dot as the decimal sign in every browser (#3817). They were the browser's own number field, which drops the sign the browser's language does not use, so `150,50` became `15050`. Text that is not a number, or has too many decimal places, is refused at the field.

  `@endora-commerce/admin-kit/ui` gains `DecimalInput`, the field to use for an amount in a module's screen, and `focusInvalidDecimal` for a screen that saves without the browser's form validation. The controls `platform.number` and `platform.decimal`, a number in a custom field, a number setting and a product attribute of the type _number_ or _price_ use it.

- 601e63a: The order confirmation writes its amounts as the shop does in the e-mail's language: `246,00 zł` in Polish, `PLN 246.00` in English (#3822). The Polish refusal of a credit limit in another currency uses the name the shop uses, _Limit kredytowy_.
- d2fc964: An admin screen no longer offers what a switched-off module serves. The product editor has no _Inventory_ tab without Inventory; the order rules and the packaging units are then at the end of _Details_. The order page has no _Delivery_ tab without Shipments, no _Clone to quote_ without Quote Requests and no invoice action without Invoices. The customer page has no quote requests on _Activity_ without Quote Requests and no _Reset two-step verification_ without two-step verification (#3845).
- 0358cd9: The order's return context names the kind of the payment method the order stored (`paymentMethodKind`), so a return's settlement can say who pays a refund out (issue #3859).
- c972972: On a phone, each card of the returns list and of the orders list has one check box, named after its case or order. The box that selects the whole page stands once above the cards instead of on every card (#3869). Both lists use the admin kit's `selectionColumn` and `SelectionBar`; the texts `list.selection.selectAll` and `list.selection.selectRow` of `returns` and `orders`, and `returns.bulk.selected` and `orders.bulk.selected`, are gone.
- 930e959: A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
- b8adcac: On a phone nothing of these is cut off any more (#3882, #3869): a page's description wraps instead of ending in "…"; the lines of an order and of a quote request show the product and the amount, with the other figures under the product; the _Refresh_ button of the webhooks screen and the address buttons of a new order wrap. A table wider than the screen shows a shadow on the side where more columns are.
- 3e7d693: The panel writes every amount, count and rate in its own language: `PLN 1,234.56` in English, `1234,56 zł` in Polish, on the quote request screens too. It used to follow the currency, the browser or the screen. A tax rate shows no trailing zero and keeps its decimals (`23%`, `5.5%`). Fields, exports and the API are unchanged (#3882).

  The history of a quote request writes each price with its currency (`PLN 110.00 → PLN 105.00`), and the difference from the reference price reads `−16.67%`. In the `core` bundle, `rfq.detail.history.change.line_agreed_unit_price` and `rfq.detail.history.change.line_proposed_unit_price` no longer have the `{currency}` placeholder: `{before}` and `{after}` carry it. An override that still has `{currency}` keeps working; there it is empty. `rfq.detail.history.money` is no longer used and is gone.

- 0df88b9: The shop's stock answer, the basket check, the placement, the feeds and the external catalogue API use one rule for a product that may be ordered below zero (issue #3884). The external catalogue API marks such a product with `backorder: true` when nothing is left; `inStock` keeps its meaning.
- 072dedb: A return or a complaint of an order with no recorded payment no longer names an expected refund. The buyer's list and case page and the admin's list say that no payment was received, as they do for a consumer's withdrawal, until the case is settled (issue #3889).
- 9275328: The stock settlement routes now answer an unknown settlement id, or a value that is not a uuid, with `404 NOT_FOUND` before anything else about it (#3898). `POST /api/v1/admin/orders/stock-settlement/:id/apply` used to answer `503 STOCK_SETTLEMENT_QUEUE_UNAVAILABLE` for such an id where no queue runs. An apply now refuses a settlement in a state no apply starts from with `409 STOCK_SETTLEMENT_NOT_PREVIEWED`, and only then asks whether a queue runs. A confirm answers an unknown id with its 404 while `orders.stock.consume_on_sent` is off, too.
- 8120aea: A finished stock settlement says that the settlement is finished, not that the orders were settled: the lines it left as they were may still hold their reservation.
- f6be176: In the admin panel the keyboard focus is no longer lost when a control is pressed at the moment its data appears: removing a refused filter from the lists of orders and quote requests, adding a condition to a form's rule, removing the last condition of a website rule, saving a translation with errors, _Use all-channels value_ on the e-mail branding screen, and moving a task to another status.
- 6e0a100: The screen that settles the stock of orders sent before the 0.118.0 upgrade says what it did with the lines it left alone (#3898).

  - On a finished settlement, the _Listed_ tab shows the lines nobody confirmed. It counted them and showed none. The tab is read again when the apply ends.
  - Such a line, and a line left to the ERP, now reads _Left as it was_. It read _No longer open_, although it may still hold its pieces.
  - The result says when low stock was checked, and that an e-mail is sent only when a product fell to its threshold. It said the e-mail was sent even when none was due.
  - On a phone, the button that frees the selected lines no longer runs off the screen.

- 7682b1b: A refund that a person sends counts as given back from the moment an operator marks it as paid out, on an invoice, a proforma and in the figures of the _refunded_ mark (issue #3819). For an order paid through a gateway it was counted nowhere; a bank transfer was counted from the settlement on, before the money went out. A refund settled before the platform recorded payouts counts as it did.

  - `OrderReturnRefund` gains the optional `payout`: `due` or `paid_out`.
  - `PaymentRecord` gains the optional `reportedOfPaidByHand`, given by `paymentReadPort.listByOrderId`: the part of `refundedAmount` that is the provider's report of a refund paid by hand. `refundedThroughPayments` and `refundsOutsidePayments` in the contracts count the same money once.

- 5884d47: A new invoice or proforma lists the products in the order's own order, as the order page does: group by group, each group's lines by their position, then the lines in no group. Before, lines saved in the same moment came out in a random order. An invoice already issued keeps the order it was issued with.
- 0202451: An order bought on a credit limit, returned in part before its VAT invoice and then paid, is invoiced with what the customer paid (issue #3764). The invoice stated the full total as paid. The figures of the _refunded_ mark count the same way.

  - `OrderReturnRefund` gains the optional `creditDebtLowered`: the part of `amount` that lowered a debt on a credit limit. A sum of the refunds of your own must leave it out; `amountGivenBack` in the contracts gives the rest.
  - On a return whose settlement was started and not finished, focus moves to the form with _Settle again with other choices_, and back to the started settlement with _Back to the started settlement_.

- 387b3e5: Orders placed at the same time are handled in the order they came, whether it comes from the storefront, an operator, the order API or `orderCommandPort.place`. A buyer whose order waits longer than 10 seconds reads that nothing was ordered or charged and can try again.
- db53a97: A quote shows each line at the VAT rate an order placed now would charge for its product, so the gross a customer accepts is the gross the order charges. Before, an open quote used one rate, that of a simple product, for every line. The agreed net prices do not change and nothing stored is rewritten, but the gross of an open or accepted quote that holds products at other rates changes on the quote page, in the administration panel and in the PDF.

  In the API an open quote can now answer `taxRateStatus: 'mixed'`: `taxRate` is then `0` and each line carries its own rate. Until now only a quote that became an order did. A client that computes a gross as `total × (1 + taxRate)` must read the status first.

  `@endora-commerce/contracts` gains `taxRatesByProductType` and `createProductTypeRateReader`, the one rule that placement, the order previews, the basket, the catalogue and quotes now share. `QuoteRequestsModuleOptions.resolveTaxRate` is replaced by `productTaxRates`.

- 9f6ddef: A return refunds the discount of the line that comes back (issue #3406). A line paid in full is refunded in full, a free one refunds nothing, and a coupon on the whole order counts on each line in proportion to the units returned. Example: 3 x 312.34 net free and 1 x 9.53 net paid, both at 23 %. Returning the paid item refunds 11.72, and returning a free one 0.00. It was 0.12 and up to 11.61.

  The refund, the corrective invoice and a proforma issued after the return now agree, with several VAT rates and with the VAT of the delivery and the payment surcharge. So does the first invoice of an order with a refused parcel. Where only the delivery and the payment surcharge are left at a VAT rate, that rate's VAT is counted from the gross: 5.27 at 23 % is 4.28 net and 0.99 VAT. An integration has to take a rate's VAT from `vatSummary` and not work it out from the net.

  An amount withheld on a return is now placed on the proforma beside the delivery and the surcharge of its VAT rate. The total could be 0.01 off.

  A free line that comes back refunds 0.00, and a proforma issued afterwards stays at what was paid. It could be 0.01 more.

  An order placed before the upgrade is refunded as before: its record does not say which products a discount came from.

  `OrderReturnContextLine` gains the optional `discountAmount`, what the discount took off the line, gross. An overlay that builds this context and does not set it keeps the old split by value. `OrderReturnedQuantity` gains the optional `refund`, the default refund of the line; without it a proforma after a return can be 0.01 more than the money kept.

- 38a4e8b: _Stock of orders sent before the upgrade_ shows the SKU of a line's variant. Before, the lines of all variants of a product looked the same, so it was not visible which one a confirmation frees.
- 71d789a: Distinguish failed API fetches from HTTP refusals in the admin client. Let administrators submit valid orders when the pricing preview is unavailable, with a retry option, while keeping server refusals blocking.
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [611d440]
- Updated dependencies [dfb73a8]
- Updated dependencies [bf8f9f4]
- Updated dependencies [bf8f9f4]
- Updated dependencies [5beb1b7]
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [ec5cb3b]
- Updated dependencies [1a235b2]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [33cb9fd]
- Updated dependencies [acce14b]
- Updated dependencies [6231a3e]
- Updated dependencies [4b0fc24]
- Updated dependencies [d6d518d]
- Updated dependencies [f93e636]
- Updated dependencies [4263807]
- Updated dependencies [d8eb5d2]
- Updated dependencies [869a9c4]
- Updated dependencies [c73778c]
- Updated dependencies [80431b0]
- Updated dependencies [6595548]
- Updated dependencies [ef874f0]
- Updated dependencies [61a0340]
- Updated dependencies [5a03445]
- Updated dependencies [d7c3468]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c55ccd8]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [087363d]
- Updated dependencies [b1a95f1]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [6c75fd3]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [cc92d64]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [50661cf]
- Updated dependencies [36b6296]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [68482aa]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [60db89e]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies
- Updated dependencies [93983c2]
- Updated dependencies [93983c2]
- Updated dependencies [5c59e90]
- Updated dependencies [2515c60]
- Updated dependencies [485b5cb]
- Updated dependencies [3fbd7d0]
- Updated dependencies [5dc86af]
- Updated dependencies [3bd8666]
- Updated dependencies [57bfb3d]
- Updated dependencies [a4b5bfe]
- Updated dependencies [cbf8f61]
- Updated dependencies [b804746]
- Updated dependencies [02ea9ae]
- Updated dependencies [65a48a9]
- Updated dependencies [179b5a8]
- Updated dependencies [dff033e]
- Updated dependencies [fe6ec4d]
- Updated dependencies [bae5e94]
- Updated dependencies [1026cbb]
- Updated dependencies [c9c67e8]
- Updated dependencies [45d71ee]
- Updated dependencies [8de0da1]
- Updated dependencies [8de0da1]
- Updated dependencies [d1d97bb]
- Updated dependencies [22b0faa]
- Updated dependencies [880bfd9]
- Updated dependencies
- Updated dependencies [df57155]
- Updated dependencies [eb771b2]
- Updated dependencies [f30aa02]
- Updated dependencies [fc367e3]
- Updated dependencies [c3ee7fe]
- Updated dependencies [20afdcc]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
- Updated dependencies [0f01448]
- Updated dependencies [a3e3b4d]
- Updated dependencies [442f3fd]
- Updated dependencies [ae21e58]
- Updated dependencies [da2268d]
- Updated dependencies [9af5841]
- Updated dependencies [1db1070]
- Updated dependencies [4196b7b]
- Updated dependencies [00f2d65]
- Updated dependencies [c3f2714]
- Updated dependencies [921c262]
- Updated dependencies [8ec73a1]
- Updated dependencies [8ec73a1]
- Updated dependencies [3daab38]
- Updated dependencies [adde73b]
- Updated dependencies [0f0a3a7]
- Updated dependencies [711c615]
- Updated dependencies [711c615]
- Updated dependencies [f929574]
- Updated dependencies [7057cfc]
- Updated dependencies [1db4c9b]
- Updated dependencies [32ea4ec]
- Updated dependencies [b7210f3]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [167c9e6]
- Updated dependencies [c6017f8]
- Updated dependencies [d243d97]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [88e2273]
- Updated dependencies [d9337f5]
- Updated dependencies [4214455]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [ee1c9ae]
- Updated dependencies [ee1c9ae]
- Updated dependencies [edb08ac]
- Updated dependencies [edb08ac]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [995642e]
- Updated dependencies [995642e]
- Updated dependencies [b756dc9]
- Updated dependencies [fa139d3]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f430163]
- Updated dependencies [b51913d]
- Updated dependencies [b51913d]
- Updated dependencies [0316daf]
- Updated dependencies [f2a8165]
- Updated dependencies [f2a8165]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [25bd7b2]
- Updated dependencies [ef69b26]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [7a8df9d]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [146e19c]
- Updated dependencies [92cb2cd]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [da8aa8d]
- Updated dependencies [601e63a]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [5a7e023]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [78b63f2]
- Updated dependencies [d27354f]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [eac2002]
- Updated dependencies [79a5373]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [abc224b]
- Updated dependencies [abc224b]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [853d460]
- Updated dependencies [7c930a2]
- Updated dependencies [930e959]
- Updated dependencies [88be8e6]
- Updated dependencies [88be8e6]
- Updated dependencies [b8adcac]
- Updated dependencies [3e7d693]
- Updated dependencies [3e7d693]
- Updated dependencies [fc43ef6]
- Updated dependencies [0df88b9]
- Updated dependencies [0df88b9]
- Updated dependencies [566b963]
- Updated dependencies [072dedb]
- Updated dependencies [9b3460e]
- Updated dependencies [a339cef]
- Updated dependencies [07ee6ed]
- Updated dependencies [2058b59]
- Updated dependencies [28c2b68]
- Updated dependencies [dd161dd]
- Updated dependencies [dd161dd]
- Updated dependencies [9275328]
- Updated dependencies [300377d]
- Updated dependencies [584cd38]
- Updated dependencies [b65617f]
- Updated dependencies [aa4820c]
- Updated dependencies [9031b0e]
- Updated dependencies [9031b0e]
- Updated dependencies [5f08c88]
- Updated dependencies [15656a5]
- Updated dependencies [2fae849]
- Updated dependencies [2b235ff]
- Updated dependencies [7069578]
- Updated dependencies [7069578]
- Updated dependencies [e72f6ed]
- Updated dependencies [f4d4643]
- Updated dependencies [59253be]
- Updated dependencies [ef8991f]
- Updated dependencies [6052e83]
- Updated dependencies [dd308c9]
- Updated dependencies [705d295]
- Updated dependencies [8f93222]
- Updated dependencies [850941a]
- Updated dependencies [974f6fd]
- Updated dependencies [2e3eea7]
- Updated dependencies [850941a]
- Updated dependencies [39685e7]
- Updated dependencies [ef03383]
- Updated dependencies [1ec84f0]
- Updated dependencies [53de46f]
- Updated dependencies [180a4cd]
- Updated dependencies [c237dff]
- Updated dependencies [d95825c]
- Updated dependencies [e4a91f0]
- Updated dependencies [3728817]
- Updated dependencies [0612654]
- Updated dependencies [563a5a6]
- Updated dependencies [5575762]
- Updated dependencies [5a41cdd]
- Updated dependencies [bfbcb1f]
- Updated dependencies [94684fb]
- Updated dependencies [94684fb]
- Updated dependencies [6356ab7]
- Updated dependencies [760094a]
- Updated dependencies [8120aea]
- Updated dependencies [8120aea]
- Updated dependencies [343da23]
- Updated dependencies [343da23]
- Updated dependencies [fe32fc9]
- Updated dependencies [4c29476]
- Updated dependencies [fe5a24c]
- Updated dependencies [c25addc]
- Updated dependencies [77352a8]
- Updated dependencies [f98209f]
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [1ac6ec7]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
- Updated dependencies [6e0a100]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [8b10357]
- Updated dependencies [194a67f]
- Updated dependencies [c99c368]
- Updated dependencies [f168d4f]
- Updated dependencies [7859271]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [387b3e5]
- Updated dependencies [b6755ca]
- Updated dependencies [aaabbde]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [f166b11]
- Updated dependencies [a6ba23e]
- Updated dependencies [76a2ca2]
- Updated dependencies [48398d5]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [850f583]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [5dcdbf8]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [a948973]
- Updated dependencies [b617ea2]
- Updated dependencies [b29438e]
- Updated dependencies [38a4e8b]
- Updated dependencies [71d789a]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
- Updated dependencies [25b730c]
  - @endora-commerce/admin-kit@0.118.0
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/platform@0.118.0
  - @endora-commerce/mod-promotions@0.118.0
  - @endora-commerce/mod-carts@0.118.0
  - @endora-commerce/mod-credit-limits@0.118.0
  - @endora-commerce/email-components@0.118.0
  - @endora-commerce/mod-inventory@0.118.0

## 0.117.0

### Minor Changes

- 4cc5573: `orders` adds an index on `order_items (product_id, order_id)`, `order_items_product_id_order_id_index`, which serves the read of one product's orders behind the _Verified purchase_ marker of product reviews. The migration builds it without `concurrently`, so writes to `order_items` wait until the upgrade's migrations finish; on a large table, create it beforehand under that name with `create index concurrently`, and the migration then does nothing.
- f4db2ce: New in-process event `order.payment_status_changed.v1` (`ORDER_PAYMENT_STATUS_CHANGED_EVENT`, payload `OrderPaymentStatusChangedEventV1` with its Zod schema): `{ eventId, occurredAt, orderId, organizationId, salesChannelId, from, to, actor }`, where `from` and `to` are `PaymentStatus` and `actor` is `'admin' | 'system'`. `orders` emits it once an operator's payment-status change (the `order.payment_status_transition` Command, reached by `POST /api/v1/admin/orders/:id/payment-status` and `orderCommandPort.applyPaymentStatus`) has committed and moved the status. A no-op request and a refused change emit nothing; payment-gateway settlement stays announced by the `payments` events. Not offered to outbound webhooks.
- f4db2ce: **Breaking.** `OrderReadPort` gains the required method `listPurchasesOfProductForCustomer(customer, productId, options)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

  `OrderReadPort` gains `listPurchasesOfProductForCustomer(customer, productId, { placedAtOrBefore, limit, includeRefunded?, orderId? })`, answering `OrderProductPurchase[]` (new type: `orderId`, `placedAt`, `refunded`, `lines: { orderItemId, quantity }[]`). It returns the orders the customer may read under the same rule as `findByIdForCustomer` that hold a line of the product (itself or a variant), are not cancelled, have payment status `paid` or `deferred`, and were placed no later than `placedAtOrBefore`; newest first, at most `limit`, which must be an integer from 1 to 20 (anything else throws a `RangeError`). With `includeRefunded` it also answers orders refunded as a whole, marked `refunded: true`; with `orderId` it answers about that one order by the same terms. Under an ambient scope that is not the customer's own (a system or admin scope) the read is kept to the customer's Organization.

- 6d8d995: `orderQuoteSourcePort.lockForSupersession({ quoteRequestId, tx })` takes, on the caller's transaction, the
  advisory lock placement takes on a quote, and answers whether an Order names it. Placement now takes that
  lock once for the sorted, distinct set of its basket's mark and every quote a line relies on, before reading
  any of them. A basket relying on a `Superseded` quote is refused `410 QUOTE_VALIDITY_ENDED` with
  `details.code: 'superseded'`, in placement and in the preview total.

  Migration `Migration20261223T082202OrdersSourceQuoteRequestIndex` adds the partial index
  `orders_source_quote_request_id_index` (`where source_quote_request_id is not null`), so the count taken
  under that lock reads by index. It sets a three-second lock timeout and holds a `share` lock on `orders`
  while it builds: stop every API and worker process first, and run it again after a timeout. It is
  `create index if not exists`: on a large table, build the index `concurrently` under that name before
  the upgrade, as the 0.117.0 upgrade note shows, and the migration changes nothing.

- 97bfa99: **Breaking.** An implementation of `OrderExternalReferencePort` outside this package must add the new method `listItemsSyncedBy` (see the `@endora-commerce/contracts` note). Ruled under D-307.

  `orderExternalReferencePort.listItemsSyncedBy(system, orderItemIds, notAfter)` answers, for the given order lines, those whose order has a `synced` external reference from `system` recorded at or before `notAfter`, with their `productId` and `variantId` (`specs/219-erp-stock-sync/`). It reads under the caller's tenant context: the system context sees every organization, a single-organization one only its own. `inventory`'s stock synchronisation uses it to release the allocations of orders an ERP already holds.

  Order placement now locks every stock row it can take before planning the lines, ascending by (product, variant, warehouse) — the order a stock synchronisation's completion and a cancellation's release take them in — so a basket whose lines are in the opposite order no longer deadlocks with either. The answer of a placement is unchanged.

- 3bf88ff: The products on a customer's order link to their product pages again. The storefront linked an order's lines by the product's id, and the product page answers such an address with _not found_.

  Every line of `GET /api/v1/orders/:id` and `GET /api/v1/account/paid-orders/:id` now carries `productSlug`: the product's URL key on the sales channel and in the language of the request. It is `null` when the product cannot be opened there, because it was deleted, switched off, is not in the channel or is not offered to this customer; the storefront then shows the name without a link. The field is optional in `orderItemSchema` and absent on the order lists, the admin and the external API.

  `PaidOrderReadPort.find` takes an optional third argument, `reader`, which asks for the field. An implementation that does not know it stays valid.

- 63fb6f3: `orderEmailLanguagePort` answers the language of the buyer's e-mails about an order, by the rule the order confirmation uses. The language itself does not change (#3109).
- a6bc077: The order status that asks for a review is chosen from the shop's order statuses in the settings, instead of typed as a code: a mistyped code was saved without a warning and no request was ever sent. A saved code that no status has stays, shown as _Unknown status_ with what follows from it, until another status is chosen. `orders` contributes the list to `settings.setting.input` for any `string` setting declared with `referenceSource: 'orders.status'`, for administrators with `orders:read`.

### Patch Changes

- b76747f: **Breaking.** `CartReadPort` gains the required method `findPriceDrift({ cart, items, organizationId })`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change. It answers `CartLinePriceDrift[]`, the basket lines whose stored price or currency is no longer current, without changing the cart; an empty array means none.

  Orders use the sales channel's default currency. Checkout offers matching delivery methods and refuses incompatible delivery or pricing-confirmed line currencies; placement retains price-change recovery for stale baskets. Currency-mismatch responses include `deliveryMethodCurrency` when the delivery method is the mismatch. `GET /api/v1/delivery-methods` lists only methods matching the channel currency. Preview remains read-only and never reprices the basket. Existing open quotes in another currency cannot be ordered after a channel currency change; no currency conversion occurs.

  Checkout review now shows delivery, VAT and gross amount rows before placement for every storefront buyer. A preview that cannot be read never blocks placement, which checks the amounts itself.

- d6bd074: Issue #2602: the last order sites name channels and methods in the admin's language.

  - `GET /api/v1/admin/orders` names each row's sales channel (`salesChannelName`) in the response language (`request.responseLanguage()`), any enabled one. The order is `pickLocalized`'s: exact tag, same primary language, English, any stored name. It used to read English first for every reader. `OrderListService.list(query, scope, language?)` takes the language as an optional third argument, and the exported `orderListChannelName(name, language)` is the rule.
  - _New order_ names the sales channel, payment method and delivery method choices in the admin's language through the kit's `useAdminName`. It used to read `en-US` first.

- ea9bc8c: **Breaking.** A module that implements `InventoryReservationApplyPort` must add `lockStockForPlacement` (below). Order placement reads and locks its stock rows with one statement instead of one per line and candidate warehouse, twice (issue #2898). A basket of 100 stock-tracked lines over 10 candidate warehouses sent 2101 statements to `stock_levels` while it held the locks; it now sends 2, one locking read and one update.

  - New `InventoryReservationApplyPort.lockStockForPlacement(em, { lines, warehouseIds })` (`@endora-commerce/mod-inventory/ports`): one `select … for update` over every line and warehouse, ascending by (product, variant with product-level rows first, warehouse) — the order a stock synchronisation's completion and `releaseForOrderItems` lock rows in. It answers one `PlacementLineStockSnapshot` (`productId`, `variantId`, `warehouseId`, `available`) per distinct line and warehouse, `0` where no row exists, from the values read under the lock. A basket above 1000 lines is read in several statements in the same order. `em` must be inside the caller's open transaction.
  - `reserveForPlacement` on the same `em` writes to the rows `lockStockForPlacement` read without reading them again. Before, every allocation ran a `findOne` of its own: the identity map is keyed by the primary key, so a lookup by product, variant and warehouse always went to the database.
  - `orders` plans each line against what the lines before it took, so two lines of the same product and variant still see each other's reservation. Planning, refusals (`409 STOCK_UNAVAILABLE` and its details) and answers are unchanged, and a product that does not track stock locks nothing.
  - `InventoryReservationApplyPort.lockAvailabilityForPlacement` is deprecated: `orders` no longer calls it. Call `lockStockForPlacement(em, { lines: [{ productId, variantId }], warehouseIds })` instead. Until it is removed, it answers through the same ordered read.
  - A module that implements `InventoryReservationApplyPort` itself, for example a test double or an overlay that binds its own `inventoryReservationApplyPort`, must add `lockStockForPlacement`, because order placement now calls it and no longer calls `lockAvailabilityForPlacement`. A module that only calls the port is not affected. Ruled under D-307.

- d8f51ba: Global search shows orders and quote requests the way their lists do, with `#` before the number, and a quote request made in the admin as _Shared_ or _Not shared_ instead of _Created from admin_. Dates of quote requests and orders in the results are written in the admin's language (_Nov 26, 2026_) instead of `2026-11-26`.
- ccf6bbc: The documentation says which amounts on the buyer's order are net and which gross.
- bd7f4e8: A quote request that became an order shows the VAT its order was placed with, in the buyer's and the
  administrator's detail and list replies and in the PDF. It showed the buyer's present rate, so a later
  change of the organization's VAT status changed what an ordered quote said. Where the order charged
  several rates, the detail prints a VAT row per rate and the PDF each line at its own; where the
  order's rates cannot be read, the quote shows net amounts and no VAT.
- a1f84dc: The admin's order and quote pages label the VAT status of a private person who is charged VAT _VAT
  charged_ instead of _VAT payer_.
- Updated dependencies [52ff837]
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [334a426]
- Updated dependencies [ed3136a]
- Updated dependencies [8bc3c27]
- Updated dependencies [5a0ebd4]
- Updated dependencies [cdb5750]
- Updated dependencies [c05a398]
- Updated dependencies [544f9ef]
- Updated dependencies [0192828]
- Updated dependencies [8f69932]
- Updated dependencies [ea3b990]
- Updated dependencies [5651d98]
- Updated dependencies [5beb916]
- Updated dependencies [3bee2d4]
- Updated dependencies [6da0df0]
- Updated dependencies [d992447]
- Updated dependencies [f4db2ce]
- Updated dependencies [f4db2ce]
- Updated dependencies [09e352b]
- Updated dependencies [71cb327]
- Updated dependencies [78b7002]
- Updated dependencies [9192f49]
- Updated dependencies [2d74e2e]
- Updated dependencies [e559439]
- Updated dependencies [1b36f88]
- Updated dependencies [f4db2ce]
- Updated dependencies [b76747f]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [41b6e87]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [3bf88ff]
- Updated dependencies [20ae0f3]
- Updated dependencies [a6cbea7]
- Updated dependencies [f4367cd]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [b1d363e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [9fa8af2]
- Updated dependencies [f160c0a]
- Updated dependencies [b65fdbf]
- Updated dependencies [e42de28]
- Updated dependencies [32cab32]
- Updated dependencies [058e1fd]
- Updated dependencies [00fed78]
- Updated dependencies [62074c4]
- Updated dependencies [5aa6ae0]
- Updated dependencies [e1ed942]
- Updated dependencies [5181a5a]
- Updated dependencies [bed8a2e]
- Updated dependencies [342e48a]
- Updated dependencies [77e1d33]
- Updated dependencies [52c8a1b]
- Updated dependencies [cd58730]
- Updated dependencies [c23145e]
- Updated dependencies [09527c1]
- Updated dependencies [572b331]
- Updated dependencies [dd80c03]
- Updated dependencies [02f3921]
- Updated dependencies [76c7bfd]
- Updated dependencies [4974914]
- Updated dependencies [faf4824]
- Updated dependencies [6f0a2f9]
- Updated dependencies [55d9e7d]
- Updated dependencies [738cd2a]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [c4331bf]
- Updated dependencies [1eb9eaf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [b478396]
- Updated dependencies [ca55f0e]
- Updated dependencies [bc7b1e9]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [8976fb5]
- Updated dependencies [ea9bc8c]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [eb1d53d]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [9af5fc7]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [3aa2bd8]
- Updated dependencies [8221ec4]
- Updated dependencies [32a4c01]
- Updated dependencies [ff70b4c]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [7f9317e]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [65b4002]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/mod-carts@0.117.0
  - @endora-commerce/mod-inventory@0.117.0
  - @endora-commerce/mod-invoices@0.117.0
  - @endora-commerce/mod-promotions@0.117.0
  - @endora-commerce/email-components@0.117.0
  - @endora-commerce/mod-credit-limits@0.117.0

## 0.116.0

### Minor Changes

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` gains its Admin UI (`specs/202-product-visibility-rules/`): an `./admin` layer with the configuration screen at `/product-visibility` (visibility categories, the price book designated for each currency's catalogue price, each admin role's mapping — read-only without `product_visibility:manage` or for a caller who is not unrestricted) and the website rules screen at `/product-visibility/website-rules` (product rules; attaching a rule to a sales channel through a preview the administrator confirms; detaching), a sidebar entry under _Access_, and a second palette action `open-website-rules`. The module's description on `/platform/modules` now says that switching it on applies at once to unmapped quote-handling roles and that switching it off lifts every product restriction. `@endora-commerce/contracts` adds two read-only zones, `admin_users.roles.list.columns` and `admin_users.roles.editor.aside` (props `AdminRoleZoneProps { roleId }`), which `@endora-commerce/mod-admin-users`' role screen now mounts; the visibility module contributes each role's effect to both. `@endora-commerce/mod-catalog`'s product list shows a banner when the list answer carries `visibility` (a restricted role's category, or that a role with no category sees no products); with the module off the field is absent and nothing changes.

  `@endora-commerce/mod-admin-users` refuses the start of an impersonation to an administrator whose product visibility is restricted — their role is mapped to a visibility category, or fail-closed (`specs/202-product-visibility-rules/` FR-099, FR-100): `403 FORBIDDEN` with `details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' }`, asked after the caller's own checks and before any customer is looked up, naming no category. With `product_visibility_rules` absent, disabled or switched off nobody is refused. Sessions already running are not ended. `GET /api/v1/admin/me` answers `productVisibilityRestricted: true` for such an administrator and leaves the field out otherwise, so an Admin UI can disable the actions the server refuses; a failure to read it omits the field and never blocks sign-in.

  For implementers and compositions:

  - `ImpersonationPort` in `@endora-commerce/contracts` gains `assertMayStart({ adminUserId }): Promise<void>` — the same refusal alone, for a route that looks the target up itself. An implementation of the port outside `admin_users` must add it.
  - `ImpersonationService`'s constructor takes two new required parameters after `auditLog`: before, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog)`; now, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog, restriction, log)`, where `restriction` is an `AdminProductVisibilityRestriction` (`{ isRestricted(adminUserId): Promise<boolean> }`) and `log` the module logger. It also gains `assertMayStart(adminUserId)`.
  - `AdminModuleOptions` gains the required `productVisibilityRestriction: AdminProductVisibilityRestriction`. The module's own composition answers it from `adminProductVisibilityPort` through `createDegradingAdminProductVisibility` and `isRestrictedAdmin`; a composition that builds the module itself passes the same, never a constant.
  - `adminMeResponseSchema` in `@endora-commerce/contracts` gains `productVisibilityRestricted: z.literal(true).optional()`.

  For the product visibility rules (`product-visibility-rules`), `@endora-commerce/mod-orders`' **Create order** and `@endora-commerce/mod-quote-requests`' **Create quote request** and quote **Modify** show a line refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`: the server's sentence once (the order preview's polite status region, or the alert beside the actions, which drops it once no marked line would still be sent; any other refusal stays), and under each line the refusal names "Outside your visibility category. Remove this line to continue." (pl "Poza Twoją kategorią widoczności. Usuń pozycję, aby kontynuować.", `visibility.line.outside`) with an icon, tied to the line's field (`aria-invalid`, `aria-describedby`). After a refused save the focus moves to the first marked line, scrolled clear of the sticky action bar; a refused order preview moves nothing. Save and Create stay disabled while a marked line remains on the form, with the always-visible reason "Remove the marked lines to continue." (pl "Usuń oznaczone pozycje, aby kontynuować.", `visibility.refused.hint` in both modules) as the bar's note describing the button; **Modify**'s save cannot be started from elsewhere (the leave dialog) either. Removing the line (or, in **Modify**, choosing another product or setting its quantity to 0, which leaves it out of the request) lifts the mark; on **Create order** the next preview decides. The order preview's message — its failure or a refusal — is now said in a `role="status"` region mounted from the first render instead of an interrupting alert. Nothing else changes for an administrator the server does not refuse.

- f3c2d7c: Order and quote lines are checked against an administrator's visibility category (`specs/202-product-visibility-rules/`). `AdminProductVisibilityPort` in `@endora-commerce/contracts` gains `assertLinesInCategory(scope, lines)`, the one raise site of the new `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` (its `details` are `[{ path: 'items.<i>' }]`, one entry per refused line and nothing else), and `noFixedPrice(scope, productIds)`, the read behind the "no fixed price" marker; `createDegradingAdminProductVisibility` answers both and `checkLines` without the port for an absent module or a scope that narrows nothing. `@endora-commerce/mod-orders` refuses such a line on the admin create, preview, reorder and clone-to-quote before anything is written; the buyer's reorder and clone and the API-key order intake are unchanged. `@endora-commerce/mod-quote-requests` refuses it on the operator's create (before the business id is numbered) and on a modify for a new line or a line whose variant changes, through the admin route and `quoteRequestCommandPort` alike, and the share re-checks nothing. `quoteRequestCommandPort` now decides its caller as the first step of every method, before its input is parsed: an administrator — an impersonating one as the real administrator, never as the customer — is checked against their own category; an API key, a worker or another system context acts with the explicit system scope and is not checked; an administrator context with no administrator id fails; and a customer context that is not an impersonating administrator is refused `403 FORBIDDEN` (no `details`) for every method — create on behalf, line changes, approve, cancel, assign, send a document, custom fields — with nothing read or written, whatever the state of `product_visibility_rules`. A caller that used the port from a customer context must move that call to an administrator or system context. Both modules declare `adminProductVisibilityPort` `degrades-without`: with `product_visibility_rules` off nothing is checked. `@endora-commerce/contracts` adds `AdminLineCheckOperator` (`{ kind: 'system' }` or `{ kind: 'admin', adminUserId }`) and `lineCheckScope(shell, operator)`: a line check names the system scope explicitly and never infers it from a missing administrator id. An admin order route, an operator's reorder or clone-to-quote, or a `quoteRequestCommandPort` call made in an administrator's context without an administrator id fails rather than being checked as the system. For a restricted administrator the category refusal (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`) now comes before `404 PRODUCT_NOT_FOUND` and `409 PRODUCT_ARCHIVED` on the operator's quote create and modify and on the admin order create, so a missing, hidden or hidden archived product answers alike; those codes stay for products the administrator may see and for lines already on a quote. `OrderCreationAdminService.create` in `@endora-commerce/mod-orders` now requires `adminUserId: string` (no `null`). A composition that builds the modules' services itself passes the new required `productVisibility` option: `OrdersModuleOptions.productVisibility: OrderLineVisibility` (`commerceModule(options)`) and `QuoteRequestsModuleOptions.productVisibility: QuoteLineVisibility` (`quoteRequestsModule(options)`), each built over the `degrades-without` shell — leaving it out does not turn the check off, it fails to compile. `OrderReorderService.reorder` and `OrderCloneToQuoteService.clone` take a required `lineCheck` option — `{ kind: 'admin', adminUserId }`, `{ kind: 'system' }` or `{ kind: 'buyer' }` — that says whose lines are checked; `operatorAdminUserId` is removed, `notifyCustomer` no longer decides the check, and a clone with `actor: 'operator'` and the buyer's line check is refused.
- bd05b02: Issue #2672 — a write through these modules' aggregate ports records the caller's `source` as the audit entry's `callerSource`, no longer as `stateAfter.source`. A record field named `source` keeps its value (a CRM Opportunity's origin on `crm.opportunity.create`), and a removal written through a port records a `null` after-state again. Each module's own `withCallerOptions` copy is gone in favour of `@endora-commerce/platform/commands`.

  - `quote_requests`: the admin Commands and the `assign` child of a buyer submission set `callerSource` (the hook's module id for `assign`); `source` is no longer a recorded audit key. A hook module id that is not a valid caller code is mapped to one (lower-cased, other characters replaced with `_`, leading non-letters dropped, at most 64 characters), so the buyer's submission is not refused for it.
  - `orders`: the status-authorship reader takes an entry's `callerSource`, and falls back to `stateAfter.source` for entries recorded before 0.116.0.
  - `customer_accounts`: `customer_account.set_preferred_language` keeps `source` in its state for `self_service` and `sign_in` only; another caller's code is the entry's `callerSource`.
  - `catalog`: `product.scoped_values.import` keeps `source` in its states and sets `callerSource` as well.
  - `projects`: the link a quote request's origin makes records `quote_request_origin` as `callerSource`.
  - `crm`: the Opportunity history's `withoutCallerSource` now matters only for entries recorded before 0.116.0.

- f3c2d7c: The "no fixed price" marker of the product visibility rules (`product-visibility-rules`) reaches the admin API. An administrator restricted to a visibility category sees `noFixedPrice: true` on a product they see only because a "≥ 0" condition of their category is met at price 0 — no condition of the category is met with a price above 0. The field is additive and optional, and it is **absent** for every unrestricted administrator (their answers are unchanged byte for byte), with `product_visibility_rules` off or absent, and in every customer reply.

  - `@endora-commerce/mod-product-visibility-rules`: `adminProductVisibilityPort.noFixedPrice(scope, productIds)` now answers the marked products in one read of the catalogue-price flags at the generations the scope is narrowed by (in-force designations only); it was an empty set. It is empty for every scope that is not restricted, and for a category with no "≥ 0" condition.
  - `@endora-commerce/mod-catalog`: `GET /api/v1/admin/catalog/products` rows and `GET /api/v1/admin/catalog/products/:id` carry `noFixedPrice: true` on a marked product, read once per page. Variant rows, `batch-by-id` and the write answers do not carry it. The detail, like the list, is now sent `Cache-Control: private, no-store`.
  - `@endora-commerce/mod-quote-requests`: every admin answer of the full quote — `GET`, `POST` and `PATCH /api/v1/admin/quote-requests[/:id]`, `PATCH /api/v1/admin/quote-requests/:id/parties`, the share, approve, cancel and assign answers — carries `noFixedPrice: true` on a line whose product (or its variant) is marked for the requesting administrator, read live, whatever the line's agreed price. It never affects `QUOTE_INCOMPLETE` or the share. When the read fails after a write has committed (create, modify, parties change, share, approve, cancel, assign), the write answers the quote without the field instead of an error, and the failure is logged in full at error level; `GET` still fails. `RfqAdminServiceDeps` gains the required `log: PlatformLogger`: a composition that constructs `RfqAdminService` itself must pass one (before: `new RfqAdminService({ …, productVisibility })`; now: `new RfqAdminService({ …, productVisibility, log })`). `quoteRequestsModule(options)` passes `options.log`, or a console logger when it is absent, so the failure is never swallowed. `QuoteLineVisibility` gains `noFixedPriceLines(operator, lines)`; a composition that builds `quoteRequestsModule(options)` with its own `productVisibility` must implement it (one built with `createQuoteLineVisibility` already does). `QuoteRequestAdminCommandDeps.productVisibility` now asks only for `assertLinesInCategory`.
  - `@endora-commerce/contracts`: `quoteRequestItemSchema` gains the optional `noFixedPrice: true` (admin replies only), and `adminProductNoFixedPriceSchema` / `AdminProductNoFixedPrice` describe the field on the admin product row and detail.

  The Admin UI shows the marker. A restricted administrator sees the words "no fixed price" (pl "brak ustalonej ceny", `productBrowser.marker.noFixedPrice` in `@endora-commerce/mod-i18n`) as a neutral outline badge under a marked product in the product picker and the product browser of the quote screens, and on a quote line — **Create quote request** and the quote's overview and **Modify** — while the line has no agreed price above 0; typing a price above 0 hides it. On **Modify** a kept or split line follows its stored agreed price until the operator edits the field (the field opens with the customer's desired price, which is not agreed); an added or switched line follows the typed price. The badge carries a small decorative tag icon and a darker border, so it is not read as the _Inactive_ outline badge. The order create screen never shows it. An unrestricted administrator sees nothing new.

- f3c2d7c: The sales team's purchase paths of the product visibility rules (`product-visibility-rules`): a product that a sales channel's website rule alone leaves out of the channel stays purchasable through an accepted quote and the administrator's order paths, judged as if it were on the channel. Its publication window, its audience and its channel status still apply; a status set for one language of the channel does not count. Nothing changes while `product_visibility_rules` is off, or for a channel no rule governs.

  - `@endora-commerce/contracts`: `ProductAvailabilityScope` gains the optional `admitRuleExcluded?: true`. `CartWritePort.addItems` options gain `admitRuleExcluded?: true`, and `CreateForCustomerOptions` gains `admitRuleExcluded?: true`. All additive.
  - `@endora-commerce/mod-catalog`: `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` also answers the products that `productRuleGovernancePort.excludedOnlyByRule` names for that channel. Those products are re-judged without the membership clause, with the channel status (the channel cell, else the global status) in place of the per-language one. Without the flag, the answer is unchanged.
  - `@endora-commerce/mod-product-visibility-rules`: `productRuleGovernancePort.excludedOnlyByRule` now reads each product's stored channel status through `catalogProductReadPort.listChannelStatuses`. A product whose stored channel status is `inactive` stays `false`. A product with an `active` stored status, or with none, can answer `true`.
  - `@endora-commerce/mod-carts`: the cart view (`GET /api/v1/cart`) and submit-for-approval keep a line seeded from an accepted quote whose product only the rule leaves out, while the line is bound to the basket's own source quote. The line reads available and is judged on its minimums, and its `productSlug` is `null`, because the product page still answers 404. `addItems` passes `admitRuleExcluded` to its availability read.
  - `@endora-commerce/mod-orders`: placement and the checkout total preview keep such a line when it is bound to the basket's source quote, and only once that quote vouches for the basket. The quote is now vouched before the basket's products are read. Admin order create accepts such a product, and so do the admin preview (`POST /api/v1/admin/orders/preview`) and the admin clone to a quote request. The option stays internal to placement: `OrderPlaceOptions`, `OrderPlacementPort` and `orderCommandPort.place` do not carry it.
  - `@endora-commerce/mod-quote-requests`: `createForCustomer` honours `CreateForCustomerOptions.admitRuleExcluded` on its create path only. It is never read from `minimums: 'warn'`.

  The buyer's own add, listings, search, the product page, `POST /api/v1/cart/from-quote-request/:id`, the one-click buy and the API order intake answer as before.

### Patch Changes

- 37645e9: Permissions that open a screen with a shared customer, organization, product, category,
  administrator or asset picker name, in their manifest `requires`, the read permission the picker
  lists through, so the role editor on `/admin-roles` lists it as missing with a one-click add.
  `rfqs:handle` adds `customers:read` and `catalog:read`; `orders:read` and `invoices:read`,
  `integrations:manage` (in `api_keys` and `webhooks`) and `credit_limits:manage` add
  `customers:read`; `orders:write` and `price_lists:read` add `customers:read` and `catalog:read`;
  `audit_log:read` adds `admin_users:read` and `customers:read`; `catalog:write` adds `assets.read`
  and `customers:read`; `megamenu.write` adds `catalog:read` and `assets.read`; `blog.write`,
  `cms.write`, `cms.brand`, `settings:write`, `transactional_emails:write`, `newsletter:write` and
  `document_templates:write` add `assets.read`. `orders`, `audit_logs`, `credit_limits` and `blog`
  now re-declare their core catalogue codes to carry them, which adds no owner and no label. The
  requirements are advisory: no route, guard or role save reads them.
- 9e65edd: Every admin date field is entered with the admin kit's `DateInput`, so it shows and reads the day
  in the admin UI language instead of the browser's locale (`DD.MM.RRRR` for a Polish admin,
  `MM/DD/YYYY` for an English one) and offers the kit's calendar:

  - the kit: declared forms' date controls, the custom-field values panel and the custom-field list
    filters;
  - CRM: the opportunity filters and board filters, the event dialog's date, the calendar's
    _Go to date_, the analytics range, the new-opportunity page and the opportunity's expected close;
  - forms: the entries filter range; invoices and orders: the list filters;
  - projects: the stage deadline, the analytics range, the new-project page and the overview's
    start date;
  - tasks: the due and start dates on the new-task form, the task's facts and the list filters.

  The values sent are unchanged (`YYYY-MM-DD`). The CRM and projects analytics range names an
  inverted range once, for both days, rather than each day adding a bound error of its own. Date
  and time fields (`datetime-local`) and time fields stay native.

- e511c7a: Issue #1989 — documentation only. The JSDoc on `CommandOutcome.after` states that `null` is not a removal marker: a removal's after-state may come out as `{ source }` or `{ extensions }`, and a reader tells a removal by the entry's action. Each module's `withCallerOptions` notes that it turns a `null` after-state into `{ source }`. Behaviour is unchanged.
- 0493170: Built with TypeScript 6.0 (`typescript` `^6.0.3`, was `^5.9.3`). No exported symbol, signature
  or type changes. What the published files differ in:

  - **Declarations, `@endora-commerce/contracts` only.** A few `z.ZodEnum<…>` object types — in
    `megamenu`, `page-builder-props`, `product-feeds` and `promotions`, `megamenuPresentationSchema`
    among them — list their members in another order (`link` before `catalog`, for example).
    TypeScript treats the reordered object types as the same type, so code compiled against 0.115.0
    compiles unchanged. No other package's `.d.ts` changes.
  - **JavaScript, every package listed here.** TypeScript 6 drops comments written inside JSX
    expressions, such as an `eslint-disable-next-line` before an element. Nothing else in the emitted
    code differs.

  The declarations still compile under TypeScript 5.9, so a consumer does not have to move to read
  them. One thing a TypeScript 6 consumer can meet that it did not before, though the files are as
  0.115.0 shipped them: `PageBuilderEditor` (`@endora-commerce/mod-cms/admin-ui`) and the email
  editor (`@endora-commerce/page-builder-admin`) import `@puckeditor/core/puck.css` and
  `@endora-commerce/cms-components/styles.css` for their side effect, and `tsc` copies those imports
  into the emitted `.d.ts`. TypeScript 6 checks them (`noUncheckedSideEffectImports`), so a program
  compiling those declarations with `skipLibCheck: false` and no `*.css` declaration reports TS2882
  there. A Vite program has one through `vite/client`; any other declares
  `declare module '*.css';`.

  The four module admin layers that import a stylesheet for its side effect (`cms`,
  `document_templates`, `forms`, `newsletter`) declare it for their own build in a
  `src/admin/stylesheets.d.ts`, which `tsc` does not emit.

- 2c3993f: Messages composed outside a request follow every enabled language, not only English and Polish:
  the order status push (`pwa`) and the quote request push (`quote_requests`), the order
  confirmation written in code (`orders`), the contact-form e-mail (`cms`), the shop and submitter
  e-mails of a form (`forms`) and the sample values of the transactional e-mail preview
  (`transactional_emails`) are worded in the primary language of the reader's language when that is
  enabled, and in English otherwise. An order status in a push is named in the operator-text order:
  the push's language, the same primary language, the status's default name, English, then the
  code; the contact-form e-mail names the channel the same way. The invoice PDF labels take any
  enabled language too (`invoices`); invoices are still printed in Polish.
- e5dcb66: The order confirmation e-mail writes its totals lines, the "no discounts" line and the address tax ID label in the order's language, from the `core` bundle and with the wording of the order's sales channel. This covers the `order.summaryText`, `order.discountsText` and address variables of the editable template, and also the built-in message. A German buyer therefore gets German labels once German is enabled and translated. A label the bundle does not carry, and a bundle that cannot be read, keep the built-in English or Polish label. The new `resolveOrderTotalsLabels(translateCore, language, salesChannelId)` resolves the labels. `buildOrderConfirmationVariables` and `buildOrderConfirmationEmail` take them as an optional last argument, which defaults to the built-in labels for the order's language.
- d28c4ba: The order create screen (`/orders/new`) reads its `returnTo` through the admin-kit `readReturnTo` helper instead of an inline copy of the old rule. A return address that carries a control character or whitespace now names none: the Back and Cancel links lead to Orders, and a created order opens itself. Addresses the admin builds are percent-encoded and unaffected.
- 52deae1: A record's history now carries its record's tenancy classification instead of none:
  `CartAuditEntry` is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestEvent` and
  `QuoteRequestRevision` are `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, and
  `OrderComment` is `@TransitivelyScoped('Order', 'orderId')`. They were `@GlobalEntity`. The
  classification attaches no query filter, so no table, column or reply changes: every history is
  still read only after its cart, quote request or order has been loaded through the module's
  scoped read, and only by that record's id.
- b4522a8: A record's child rows now carry their record's tenancy classification instead of none: `CartItem`
  is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestItem` is
  `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, `OrderItem` and `OrderAppliedPromotion`
  are `@TransitivelyScoped('Order', 'orderId')`, and `ReturnCaseComment`, `ReturnCaseItem`,
  `Refund` and `ReturnShipment` are `@TransitivelyScoped('ReturnCase', 'returnCaseId')`. They were
  `@GlobalEntity`. The classification attaches no query filter, so no table, column or reply
  changes: the rows are still read only after their cart, quote request, order or return case has
  been loaded through the module's scoped read, and only by that record's id. A guest return case's
  rows follow the case's empty organization.
- f539269: `order_comments.order_id` and `order_applied_promotions.order_id` now reference `orders(id)` (`order_comments_order_id_foreign`, `order_applied_promotions_order_id_foreign`), `on update cascade on delete cascade`: deleting an order deletes its comments and its applied-promotion breakdown, and a row naming an order that does not exist is refused when its transaction commits (`deferrable initially deferred`), so an order and its rows may still be written in one transaction in any order. The migration `Migration20261217T180424OrdersChildForeignKeys` deletes nothing and does not stop: a table with no row naming a missing order gets a validated reference; a table with such rows keeps them, gets the reference `NOT VALID`, which checks every new or changed row, and the migration raises a `NOTICE` with the table and the count, which `migrate` does not print. The 0.116.0 upgrade note gives the query that lists a reference left `NOT VALID`, the query that finds those rows and the `validate constraint` statement to run once they are removed. A second run changes nothing; `down()` drops both references.
- 89fe864: Admin lists, pickers and filters name sales channels, payment and delivery methods, blog posts, tags and categories, attribute sets, attributes, attachment types and comparison attributes in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see the English or Polish name although a German one was stored, and a record named only in another language showed its code.

  The order is the language's own name, a name of the same primary language, the record's default where it has one, English, any stored name, then the code.

  - `catalog`: the bulk-edit dialog's channels, attribute sets and attributes (an attribute's `labelDefault` comes before English), and the product's attachment types.
  - `organizations`: the restrictions' payment and delivery methods, and the sales-channel checklist and panel.
  - `payment_methods`, `delivery_methods`: the default list renderer. The stored `default` name comes before English, and a method with no name shows its code.
  - `blog`: the post and tag lists, the tag and related-post pickers and the category tree.
  - `sales_channels`: the channel list and an entity's channel membership.
  - `orders`: the channel, payment-method and delivery-method filters and their chips.
  - `settings`: the channel context. `document_templates`: the _New template_ scope choice. `quick_order`: the ordering-defaults panel. `pwa`: the push audience picker. `comparisons`: the comparison detail's attribute rows.

- 18e5e64: Admin responses name sales channels, products and order statuses in the language the admin reads the response in, any enabled one. A German admin used to read the English or Polish name although a German one was stored, and a record named only in another language showed its code.

  The order is the language's own name, a name of the same primary language, English, any stored name, then the code or SKU.

  - `audit_logs`: the recent-activity card's product names, from the catalog's live name and from the entry's own per-language name.
  - `catalog`: the product editor's channel names and, at the Global scope, the media library's alternate text; a product's name on the recent-activity card.
  - `document_templates`: a template's channel name in the list, the detail and every write's answer.
  - `invoices`: the channel named when an issued invoice number is already used by another channel.
  - `settings`: the channel names a setting's write check reads, such as the invoice numbering pattern's refusal.
  - `orders`: an order's status in the admin search results.

- 49e3bb1: `order.external_reference.set` (the Command `orderCommandPort.setExternalReference` runs) records
  the change by name. `stateBefore` is `{ system, state }`, or `null` for a first entry; `stateAfter`
  is `{ system, state, changedFields }`, where `changedFields` lists, sorted, what changed among
  `system`, `reference`, `state` and `message`. The outside system's reference and the message are
  no longer in the entry; they stay on the order and are read through `orderExternalReferencePort`
  or the admin order detail. `ORDER_AUDIT_KEYS` gains `system`, `state` and `changedFields`. Entries
  recorded before this release are left as they are. A write that changes nothing still records
  nothing.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [37645e9]
- Updated dependencies [7ee8d55]
- Updated dependencies [5831227]
- Updated dependencies [12847a1]
- Updated dependencies [9e65edd]
- Updated dependencies [e511c7a]
- Updated dependencies [e511c7a]
- Updated dependencies [abbf2c1]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [530ef9e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [b1ee0f1]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [e5dcb66]
- Updated dependencies [2c3993f]
- Updated dependencies [2c3993f]
- Updated dependencies [bddf732]
- Updated dependencies [b0374f1]
- Updated dependencies [2f21f1e]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [b3c1651]
- Updated dependencies [d9057e9]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [7491325]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [52deae1]
- Updated dependencies [7a022dd]
- Updated dependencies [3a61e36]
- Updated dependencies [b4522a8]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [40d3506]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [a202da3]
- Updated dependencies [ddf86ac]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [295d8b2]
- Updated dependencies [381d7d8]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/mod-invoices@0.116.0
  - @endora-commerce/mod-credit-limits@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
  - @endora-commerce/mod-inventory@0.116.0
  - @endora-commerce/mod-carts@0.116.0
  - @endora-commerce/mod-promotions@0.116.0
  - @endora-commerce/email-components@0.116.0

## 0.115.0

### Minor Changes

- f0f1e2c: The order detail draws tabs other modules contribute to `order.detail.tabs`, and its tabs gain an
  address (`specs/197-universal-record-tabs/`, WP-4). With no contribution the screen's tabs, their
  order and their behaviour are unchanged, and an address without `?tab=` opens Overview, as before.

  - Contributed tabs follow Comments, the screen's last tab, ordered by weight, then module id, each
    with its label, count and `data-module="<module>"`. Their panels receive `orderId` and write
    their own data immediately, through their own module's routes; no order route, Command or write
    changes.
  - `?tab=<id>` selects a tab — Payment, Delivery, Comments or a contributed one — on first paint;
    selecting a tab replaces the history entry and keeps the other query parameters (`returnTo`) and
    the navigation state. Overview is the bare address. An id nobody may see now (Payment while
    nothing fills it, a contributed module off on either axis, a permission missing) opens Overview
    and leaves the address alone.
  - `order.detail.payment`, the body of the Payment tab, is unchanged.
  - The create form offers no contributed tab.

- 427d4e2: **The Node.js floor is 22.22.2** (issue #2326): every package's `engines.node` moves from
  `>=22.18.0` to `>=22.22.2`, so a deployment on Node.js 22.18 to 22.22.1 has to move to 22.22.2 or
  later before it takes this release. The admin and storefront
  test environment moved to jsdom 31, which supports Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`,
  and CI now runs on 22.22.2; the floor states the oldest release that is tested. No exported API
  changes with it.

  `@endora-commerce/cli` and `create-endora-commerce`: the installer refuses to start on a Node.js
  older than 22.22.2, and the root `package.json` that the installer and `endora new` write declares
  `engines.node` `>=22.22.2`. An existing instance raises its own root `engines.node` by hand;
  `endora upgrade` does not rewrite it. The upgrade notes for 0.115.0 list the steps.

### Patch Changes

- bd6b5ee: Each module's documentation page now says that other modules may add tabs to its record screen,
  names the record-tab zone (`product.editor.tabs`, `order.detail.tabs`, `organization.detail.tabs`,
  `customer.detail.tabs`, `quote_request.detail.tabs`, `project.detail.tabs`, `task.detail.tabs`),
  what the zone hands a contribution and where contributed tabs go, and points to the _Admin record
  tabs_ guide (`specs/197-universal-record-tabs/`, WP-10). The Projects page no longer says a project
  takes no contributed tab. Documentation only; no code changes.
- 87fe1f4: Counted sentences in these modules' admin screens select their plural form through the admin kit's
  `tPlural` (`specs/206-module-translation-overrides/`, WP-5): an admin language without the group
  reads the whole English group, with English rules, instead of an English form picked by its own
  rules. `quote_requests`' internal `translatePlural` helper and its `shareConfirmMessage(t, input)`
  signature change: `shareConfirmMessage(t, plural, input)` takes the kit's `tPlural` bound to
  `quote_requests`. Neither is exported from the package.

  `@endora-commerce/mod-admin-search`, `@endora-commerce/mod-admin-users` and
  `@endora-commerce/mod-settings` take any admin language: `admin_search`'s screens ask its endpoints
  in the admin language, and the permission and setting label
  resolvers accept a `TranslationLanguage`.

- 1474442: Backend consumers of operator-edited translations (`specs/206-module-translation-overrides/`, WP-6).

  - `contracts`: `GetAdminActionsQuerySchema`, the palette reply's `meta.language`,
    `AdminSearchCapabilityQuerySchema`, `AdminSearchQuerySchema` and
    `AdminSearchProviderQuery.language` take a `TranslationLanguage` instead of `'en' | 'pl'`. A
    global-search provider that switches on the two values must handle any language code.
  - `contracts`: `TranslationsChangedEventPayloadSchema` gains a second shape, `{ scope: 'all' }`, with
    no `language` and no `surface`; a consumer narrows on `scope` before reading them.
  - `mod-i18n`: every full drop of the translation snapshots — a subscriber reconnect, an unreadable
    message, a reset after a reconcile — announces `i18n.translations.changed` with `scope: 'all'`.
  - `platform`: `isEnabledTranslationLanguage(code)` on `./kernel` — whether a route may answer in a
    language code; the rule the `_i18n` bundle route applies to `?language=`.
  - `mod-admin-actions`: `GET /api/v1/admin/admin-actions` accepts any enabled translation language
    (400 for one that is not enabled). The palette asks for instance wording and, on
    `i18n.translations.changed` with `scope: 'instance'`, drops the snapshots of that language — every
    language's for English — and everything on `scope: 'all'`; channel and storefront changes leave it
    alone. A palette built while a change arrived is not kept, and a snapshot expires after five
    minutes (`ADMIN_ACTIONS_CACHE_TTL_MS`).
  - `mod-admin-search`: the capability, search and configuration routes accept any enabled translation
    language and hand it to providers.
  - `mod-cms`: the contact-form e-mail looks its sentences up with `translateRich` and renders them
    with the contracts' `renderHtml` (HTML part) and `renderPlain` (text part and subject), at
    instance scope: it is addressed to the shop's recipients.
  - `mod-customer-notifications`: an entry is worded for the reader's resolved channel.
  - `mod-forms`: the confirmation e-mail is worded for the entry's channel, the shop notification at
    instance scope; the notification dispatch's `translate` dependency takes the channel as a fourth
    argument.
  - `mod-pwa`: an order status push is worded for the channel it is sent on.
  - `mod-quote-requests`: a quote push is worded for the request's channel, or for the system default
    channel of a request raised with none.
  - `mod-organizations`: the new-registration e-mail to the shop's recipients asks for instance
    wording (it is sent inside the buyer's registration request); `organizationsProse` and
    `OrganizationsTranslate` take optional translate options. An invitation's role label is worded for
    the channel the invitation is for (its accept link's), also when an operator invites.
  - `mod-orders`: the in-code order confirmation is worded for the order's channel;
    `ordersProseTable` and `OrdersTranslate` take optional translate options.
  - `mod-catalog`, `mod-crm`, `mod-customers`, `mod-organizations`, `mod-projects`, `mod-tasks`: their
    global-search providers take any translation language.

- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- c68fde0: `%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
- a31752e: Order placement refuses an approved basket whose lines or payer differ from those approved, with the existing `409 ORDER_CART_APPROVAL_REQUIRED`; the comparison runs on the placement transaction.
- c68fde0: Every CSV writer writes its cells through one shared `csvCell(value, { separator?, numeric? })`, new in `@endora-commerce/contracts`: a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with an apostrophe so a spreadsheet does not read it as a formula, then quoted per RFC 4180. A column the writer marks `numeric` keeps a plain number such as `-12.50` or `-3,00` as it is. `readCsvCell(value)` is the inverse an import applies: it drops that apostrophe. `neutraliseSpreadsheetCell` moves to the same file and is still exported from `forms-logic`. The writers: the order and return exports, the newsletter subscriber export, the import and export centre (whose products file keeps its own guard, `ImportExportAdapter.guardsOwnCells`), a product feed's run issues, a coupon batch export, the forms entry export, the price-book export and refused rows, and the dictionary orphan list. The categories, stock and price-book imports read the prefix back off.
- Updated dependencies [e8de3cb]
- Updated dependencies [b752e4d]
- Updated dependencies [b752e4d]
- Updated dependencies [4115dc6]
- Updated dependencies [c1d7c84]
- Updated dependencies [18d8d1f]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [902205c]
- Updated dependencies [ab3b096]
- Updated dependencies [9aa4a71]
- Updated dependencies [c2fd547]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
- Updated dependencies [e417e92]
- Updated dependencies [6aae166]
- Updated dependencies [227b229]
- Updated dependencies [8e24692]
- Updated dependencies [b259bef]
- Updated dependencies [898c25b]
- Updated dependencies [633dad8]
- Updated dependencies [8fba6df]
- Updated dependencies [85549e7]
- Updated dependencies [96f664f]
- Updated dependencies [96f664f]
- Updated dependencies [02d7930]
- Updated dependencies [77f973e]
- Updated dependencies [87fe1f4]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [23af52e]
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b7775f6]
- Updated dependencies [b921632]
- Updated dependencies [8099ebb]
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [e8e4564]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [28d99dc]
- Updated dependencies [50b79e4]
- Updated dependencies [a31752e]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [19d9ab3]
- Updated dependencies [19d9ab3]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [6562e7f]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
- Updated dependencies [e051499]
- Updated dependencies [17bb992]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [17bb992]
- Updated dependencies [ecb5878]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [55de05f]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
  - @endora-commerce/contracts@0.115.0
  - @endora-commerce/admin-kit@0.115.0
  - @endora-commerce/mod-carts@0.115.0
  - @endora-commerce/platform@0.115.0
  - @endora-commerce/email-components@0.115.0
  - @endora-commerce/mod-credit-limits@0.115.0
  - @endora-commerce/mod-inventory@0.115.0
  - @endora-commerce/mod-invoices@0.115.0
  - @endora-commerce/mod-promotions@0.115.0

## 0.114.0

### Minor Changes

- 3efb1be: **The owner modules stop registering the narrow write ports deprecated in 0.113.0** (`specs/186-aggregate-ports/` US12), together with the implementations that delegated to the aggregate ports.

  **Breaking change.** Resolving one of these container names now fails, as for any name nobody registers; resolve the replacement and rename the manifest dependency edge that named the old port:

  - `organizations`: `organizationWritePort` → `organizationCommandPort` (`create`, `update`) and `organizationDetailsPort` (`findByTaxId`); `organizationCustomFieldWritePort` → `organizationCommandPort.setCustomFieldValues`.
  - `customer_accounts`: `customerAccountLifecycleWritePort` keeps only `setOrganization` and `detachToPersonalOrganization`, and `customerAccountMemberWritePort` only `attachToOrganization`; every other method is `customerAccountCommandPort`'s, and `listDueForAnonymization` / `hasDueForAnonymization` are `customerAccountReadPort`'s.
  - `orders`: `orderTransitionPort` → `orderCommandPort.applyStatus` and `orderReadPort.isTerminal`; `orderExternalReferencePort.set` → `orderCommandPort.setExternalReference` (the port keeps its reads).
  - `catalog`: `catalogProductWritePort` → `catalogProductCommandPort`, `catalogAttributeCommandPort` and `catalogAttributeReadPort`; `catalogProductScopeWritePort.applyScopes` → `catalogProductCommandPort.applyScopedValues`; `catalogCategoryWritePort` → `catalogCategoryCommandPort` and `catalogCategoryReadPort.listAll({ liveOnly: true })`.
  - `crm`: `opportunityTransitionPort` → `opportunityCommandPort.transition`.
  - `tasks`: `taskWritePort` → `taskCommandPort.createMany` / `.deleteInContext`.

  `organizations` itself now creates the account of an accepted invitation with `customerAccountCommandPort.create` and stamps a verified e-mail with `customerAccountCommandPort.markEmailVerified`, the Commands the removed methods delegated to; the entries are unchanged.

- 5208d76: `orderCommandPort.place` (`specs/186-aggregate-ports/` US11) places an order for a customer through
  the buyer checkout's own `order.place` Command. There is one placement path: the same stock, credit,
  promotion, payment and proforma writes, the same command hooks, announcements and confirmation
  e-mail, and the same related-payer check. The caller's `source` is recorded in the `order.place`
  entry beside the ambient actor, and `extensions` reach the `order.place` hooks. A malformed `source`
  or an unclaimed extension key is refused with `422` before anything is written.

  - The entry and the hook origin follow who is acting, never the entry point or `source`:
    `order.place_on_behalf` (`on_behalf`) when the customer context names an administrator in
    `impersonatorAdminUserId`; else `order.place`, with origin `storefront` under a `customer` actor
    and `integration` under any other (a worker's `system` actor, or `withSystemScopeActingFor`).
  - A request refused with `422 VALIDATION_FAILED` before the placement (a malformed `source`, a body
    outside the checkout's schema) removes the working basket `workingBasketId` named, as a refused
    placement does. `OrderService.discardRefusedWorkingBasket` is that cleanup.
  - **`orderPlacementPort.placeOrder` is deprecated and delegates to `place`.** Its request is now
    parsed with the checkout's schema (`placeOrderRequestSchema`), so a request outside that schema,
    such as a payer together with a billing override, is refused with `422 VALIDATION_FAILED` instead
    of reaching the placement.
  - `OrderService.placeOrder` takes a `caller` option (`source`, `extensions`) for the port.

- 45e57a2: Placing an order is one Command, `order.place` (issue #1887). Every path — a buyer's checkout,
  one-click and reorder, an administrator's create or impersonated checkout, and the API-key intake —
  commits the order, its stock and credit, the promotion usage rows, the payment row, the proforma,
  the cart's completion, its audit entry and its outbox rows in one transaction.

  - **A buyer's own order now records an audit entry**, `order.place`. An administrator's order
    records `order.place_on_behalf` and an API key's `order.place_via_api_key`, each written once, in
    the placement's transaction, with the actor of the ambient context. `order.place_via_api_key` is no
    longer a best-effort write after the commit. An order created on the admin screen no longer names
    the customer in its entry's impersonated-customer column.
  - **The manifest declares the hookable action `order.place`** (`ORDER_HOOKABLE_ACTIONS.place`). All
    three audit actions run as it; the hook data's `origin` says which. A `beforeCommit` hook runs after
    the usage rows are written, and its refusal rolls the whole placement back.
  - **The origin is decided by who is acting**, never by the entry point: `api_key` when the order is
    placed with an API key, else `on_behalf` when an administrator impersonates the buyer (or creates
    the order), else `storefront` under a `customer` actor, else **`integration`** — a `system` actor,
    or a job run under `withSystemScopeActingFor` with no impersonation. An `integration` placement
    records `order.place`.
  - `order.created.v1` and `promotion.used.v1` are still emitted after the commit.
  - **`OrderService.placeOrder` requires the Command Bus** (the `commandBus` its composition passes) and
    an ambient tenant context. Code that builds an `OrderService` by hand and places orders must pass
    one; a test placing from a bare body wraps the bus in `withSystemScope`.
  - `OrderApiIntakeDeps.auditLogService` is removed: the intake no longer writes the entry itself.

- cf63b2d: **Quote request parties: conversion on the quote's channel and the order currency guard** (`specs/199-quote-request-parties/`, T037 – T038, FR-024).

  `@endora-commerce/mod-quote-requests`: `POST /api/v1/quote-requests/:id/convert-to-order` seeds the buyer's basket of the quote's sales channel (a quote recorded on no channel keeps the request's channel). When that channel is not the request's, `checkoutUrl` is the absolute checkout on that channel's own `sales_channels.storefront_url`; `STOREFRONT_BASE_URL` is not used for it. A storefront that passes `checkoutUrl` to its own router must accept a full address. The URL must be an `https://` origin (`http://` outside production), with no user name, path, query or fragment; a channel with no such URL answers `409 RFQ_CHANNEL_MISMATCH` (`{ salesChannelId, salesChannelName }`, or token `unnamed` with `salesChannelName: null` for a channel with no name) and writes nothing. To keep cross-channel conversion working, set each channel's **Storefront URL**. On the request's own channel, `checkoutUrl` stays relative.

  `@endora-commerce/mod-orders`: `POST /api/v1/orders` for a basket made from a quote answers `409 ORDER_CURRENCY_MISMATCH` (`{ orderCurrency, lineCurrencies }`) when a line's currency differs from the order currency (the delivery method's), before totals and before stock is reserved. A basket counts as made from a quote when it is marked so or any of its lines names the quote it was agreed on. Other baskets are unchanged ([endora-commerce#2151](https://github.com/endora-commerce/endora-commerce/issues/2151)).

### Patch Changes

- 681ee91: An admin-created order now logs a failed cleanup of the inline addresses it wrote to the
  Organization's address book (issue #1949). When the order is refused, every inline address the
  request saved is removed again; after a placed order, the one-time addresses are removed. A
  removal that fails is still tolerated, and is now a structured warning on the module's logger:
  `{ organizationId, addressId, reason, error }`, where `reason` is `order_refused` or
  `one_time_address`. A switched-off `addresses` module still reaches the caller unchanged and is not
  logged. `OrderCreationAdminService` gains an optional trailing constructor parameter,
  `log?: PlatformLogger`; without it the failure is tolerated and not reported, as before. No route,
  response, setting, permission or migration changes.
- 5b23acb: **Quote request parties: the contract vocabulary** (`specs/199-quote-request-parties/`). A quote request is gaining a stored payer, an explicit branch and contact, and a stored document currency. This release publishes the shapes; the routes and rules that use them follow.

  `@endora-commerce/contracts` (all additive; a reply written before it still parses):

  - **Admin create:** `adminCreateQuoteRequestSchema` takes an optional `payerOrganizationId`. `QuoteRequestCommandPort.create` documents the same field and its one difference from the route: with several payer links and none named, the port creates the draft with an empty payer instead of refusing.
  - **Change parties:** `adminChangeQuoteRequestPartiesSchema` (strict, at least one of `customerAccountId`, `organizationId`, `payerOrganizationId`) and the type `AdminChangeQuoteRequestParties`.
  - **Party candidates:** `adminQuoteRequestPartyCandidatesQuerySchema`, `adminQuoteRequestPartyCandidatesResponseSchema` and `quoteRequestContactEligibilitySchema`.
  - **Branch search:** `adminQuoteRequestBranchSearchQuerySchema` and `adminQuoteRequestBranchSearchResponseSchema`.
  - **Detail replies:** `quoteRequestSchema` gains optional `currency` and `parties` (`quoteRequestPartiesSchema`, with `quoteRequestPayerKindSchema`, `quoteRequestContactRoleSchema`, `quoteRequestContactStatusSchema` and `quoteRequestPayerChangeableSchema`).
  - **Admin list:** the query takes `payerOrganizationId`, `customerAccountId` and `currency`; the row gains `payerOrganizationId`, `payerName` and `contactDisplayName`.
  - **History:** the event types `'parties-changed'` and `'parties-filled'`, and the entry kinds `parties_changed` and `parties_filled`.
  - **Related payers:** the record type `LinkedPayer`.
  - **Error codes:** `ERROR_CODES.RFQ_PAYER_REQUIRED`, `RFQ_PAYER_NOT_CANDIDATE`, `RFQ_PARTY_CHANGE_NOT_ALLOWED`, `RFQ_CHANNEL_MISMATCH` and `ORDER_CURRENCY_MISMATCH`. `RFQ_SHARE_CUSTOMER_UNAVAILABLE` documents the new token `no_rollup`.

  `@endora-commerce/mod-quote-requests` and `@endora-commerce/mod-orders` declare the new codes with an English and a Polish sentence for each code and token. `@endora-commerce/mod-i18n` adds the Admin UI history labels for the two new entries.

- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [a73c1bc]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [2ba9886]
- Updated dependencies [8fa4c6c]
- Updated dependencies [e78df9b]
- Updated dependencies [1ca6cce]
- Updated dependencies [dfe5374]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [1283e79]
- Updated dependencies [7f311d8]
- Updated dependencies [32c1fb4]
- Updated dependencies [32c1fb4]
- Updated dependencies [b616b85]
- Updated dependencies [67944e2]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [438e82a]
- Updated dependencies [034e150]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [ea46501]
- Updated dependencies [ad40d0c]
- Updated dependencies [ea46501]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [df70557]
- Updated dependencies [a983ff0]
- Updated dependencies [72fae14]
- Updated dependencies [9c0e686]
- Updated dependencies [5b23acb]
- Updated dependencies [b8c7ee2]
- Updated dependencies [7c8fec3]
- Updated dependencies [c6b2b9c]
- Updated dependencies [0e3f0cd]
- Updated dependencies [3194732]
- Updated dependencies [9bd0490]
- Updated dependencies [611092c]
- Updated dependencies [b0e02a5]
- Updated dependencies [575864d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [d12ef9a]
- Updated dependencies [f2715a9]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [06fe853]
- Updated dependencies [74de9d9]
- Updated dependencies [9be0de8]
- Updated dependencies [f85c47b]
- Updated dependencies [f85c47b]
- Updated dependencies [438fdff]
- Updated dependencies [18549a1]
- Updated dependencies [08c7034]
- Updated dependencies [f61881c]
- Updated dependencies [de0e9c6]
- Updated dependencies [de0e9c6]
- Updated dependencies [38c65c7]
- Updated dependencies [abbb71e]
- Updated dependencies [a03438d]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [3180880]
- Updated dependencies [3180880]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [1762e6f]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [c5e298e]
- Updated dependencies [56c9c78]
- Updated dependencies [ffb5695]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [8dbb5ac]
- Updated dependencies [202a350]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/platform@0.114.0
  - @endora-commerce/mod-carts@0.114.0
  - @endora-commerce/admin-kit@0.114.0
  - @endora-commerce/mod-inventory@0.114.0
  - @endora-commerce/mod-credit-limits@0.114.0
  - @endora-commerce/mod-invoices@0.114.0
  - @endora-commerce/mod-promotions@0.114.0
  - @endora-commerce/email-components@0.114.0

## 0.113.0

### Minor Changes

- 7db432c: **`orderCommandPort` — server-side writes on an Order** (issue #1823, `specs/186-aggregate-ports/` US4). Another module, an overlay or an integration worker changes an order's status and payment status, its custom-field values, comments and external references through the published port, with the ambient actor (the system actor under `withSystemScope`) and an optional `source` code recorded in the audit entry. Each method runs the Command its admin endpoint runs, with the same refusals, follow-ups, notices and events; a status change answers refusals as an outcome. `orderTransitionPort` and `orderExternalReferencePort.set` are deprecated and delegate to it; `orderReadPort.isTerminal` replaces `orderTransitionPort.isTerminal`, and order records carry `payer`.

  The status change (`order.status_transition`) and the operator's payment-status change (`order.payment_status_transition`) are now Commands: the change, its entry and what it owes still commit together, and the action strings and audit state are unchanged. Their entries now record the ambient actor rather than the actor a caller passed: a buyer's own cancellation is recorded as the customer acting for themselves (`actorCustomerAccountId`) where it used to fill the impersonation column, and an entry may carry a `source` code. The buyer's cancellation rules read both, so who may cancel is unchanged.

  Order comments are now the audited Command `order.comment.add`, for the operator and the buyer alike: the entry records the comment's id and its visibility and notify flags, never its text. Requests, responses and the customer notice are unchanged.

  For code that builds the services by hand: `OrderTransitionService` takes the Command Bus as its fourth constructor argument, in place of the audit port (now after it come the effect service and the logger); `OrderCommentService` takes the Command Bus as its fourth argument; `OrderService` takes `commandBus` in its options object and refuses a payment-status change without it; `OrderReadService` takes a graph accessor as its third argument; `OrdersModuleOptions.commandBus` is required and `orderTransitionPort` is gone from it.

- 77387fc: `OrderReadPort.findById`, `findByIdForCustomer`, `findByIds` and `listAll` accept a trailing `options?: EntityExtensionReadOptions` and return `WithEntityExtensions<OrderRecord>` (`specs/187-side-table-extensions/` B2). `include: ['extensions.<moduleId>']` attaches that module's side-table values for `orders.Order` to the orders found under the caller's scope, through the platform's `entityExtensionReads`: a loader is handed only the orders the port already returned, so an order of an Organization the caller may not reach never reaches it. Additive: without `include` every method answers exactly what it answered before.
- dae6119: **Breaking: MikroORM 7.** The platform and every module package now run on MikroORM 7.2.11
  (issue #1866). Their `@mikro-orm/core`, `@mikro-orm/postgresql` and `@mikro-orm/migrations` peers
  move from `^6` to `^7.2.11`, and every package that declares an entity gains a
  `@mikro-orm/decorators` `^7.2.11` peer: MikroORM 7 moved the entity decorators out of
  `@mikro-orm/core`, and the packages now import them from `@mikro-orm/decorators/legacy`. An instance
  raises its own `@mikro-orm/*` ranges to `^7.2.11` and adds `@mikro-orm/decorators` before upgrading;
  `docs/docs/upgrading-an-instance.md#mikro-orm-7` lists the API changes for an instance's own code.

  No migration comes with the switch, the migration history is read as before, and the platform's ORM
  configuration keeps MikroORM 6's `joined` loading, `forceUtcTimezone: false` and late `onCreate`
  hooks, so queries send the statements they sent on 6.

- 533f9f8: Orders take part in an Organization merge (issue #1907): the duplicate's orders — as buyer and as
  payer — their external references, transition effects and settled placement intents follow the
  organization that stays, through the audited, irreversible Command `order.merge_reassign` (no
  per-order event). A merge cannot start while the duplicate has an unsettled placement intent or a
  gateway payment awaiting the provider from the last 24 hours (`409 RECORD_MERGE_BUSY`, retryable).

  Recording a transition's follow-up asks the merge freeze first: for an order of an Organization being
  merged or merged away it is refused, as the transition itself is.

### Patch Changes

- 9f8567e: Raw SQL no longer goes through `getKnex()` (issue #1864, preparing MikroORM 7). The modules'
  knex query builders and `getKnex().raw(…)` calls are now `em.execute(sql, params)` statements
  with `?` / `??` placeholders, which MikroORM 6 fills in client-side with escaping
  (`Platform.formatQuery`); a JavaScript array given to one `?` expands to a comma-separated list,
  so id sets use one placeholder per id or a PostgreSQL array literal. The two order-lock
  transactions (`invoices`' issuing lock and `returns`' settlement lock) use the connection API
  (`getConnection().transactional` with `execute(…, trx)`). Results are unchanged; reads that used
  to take a pooled connection of their own now run on the EntityManager's transaction context when
  one is open.

  `@endora-commerce/platform`: the foreign-schema guard now judges a package migration's
  `execute(sql, params)` as the ORM renders it (`Platform.formatQuery`), so a table named through
  a parameter is refused like a literal one.

- 4dfcfe1: A refused admin-created order (issue #1937) no longer leaves its inline addresses in the Organization's address
  book. An address typed on the create-order form with "save to address book" was written before the
  basket and placement checks ran, and only the one-time addresses were removed when the order was
  refused, so every refused attempt added a saved address to the book. Now a refused order removes
  every inline address it wrote; a placed order keeps the saved ones, as before.
- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [16901b6]
- Updated dependencies [16901b6]
- Updated dependencies [21c6326]
- Updated dependencies [d840c69]
- Updated dependencies [77387fc]
- Updated dependencies [ca23912]
- Updated dependencies [77387fc]
- Updated dependencies [76b51f4]
- Updated dependencies [76b51f4]
- Updated dependencies [ca23912]
- Updated dependencies [ca23912]
- Updated dependencies [21c6326]
- Updated dependencies [4a2d43b]
- Updated dependencies [4a2d43b]
- Updated dependencies [ddc7558]
- Updated dependencies [8f34079]
- Updated dependencies [4ec838b]
- Updated dependencies [223cec6]
- Updated dependencies [9ba6c77]
- Updated dependencies [0de7d8b]
- Updated dependencies [9f8567e]
- Updated dependencies [dae6119]
- Updated dependencies [dae6119]
- Updated dependencies [8c4cf3b]
- Updated dependencies [abf09ea]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [a3e5547]
- Updated dependencies [3a15aa6]
- Updated dependencies [4ca3caf]
- Updated dependencies [4ca3caf]
- Updated dependencies [85bc834]
- Updated dependencies [bc3c341]
- Updated dependencies [24d63e2]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [24d63e2]
- Updated dependencies [6cc31b6]
- Updated dependencies [24d63e2]
- Updated dependencies [3086641]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [24d63e2]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [7150080]
- Updated dependencies [18c3122]
- Updated dependencies [a610930]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [8b80bd6]
- Updated dependencies [8c2920c]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [ee5c111]
- Updated dependencies [dca8dc0]
- Updated dependencies [24ed8a1]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [a7ef81c]
- Updated dependencies [b5da776]
- Updated dependencies [17a4fe7]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [c197958]
- Updated dependencies [3b6b9cc]
- Updated dependencies [a99e377]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/platform@0.113.0
  - @endora-commerce/mod-inventory@0.113.0
  - @endora-commerce/mod-promotions@0.113.0
  - @endora-commerce/mod-carts@0.113.0
  - @endora-commerce/mod-invoices@0.113.0
  - @endora-commerce/mod-credit-limits@0.113.0
  - @endora-commerce/admin-kit@0.113.0
  - @endora-commerce/email-components@0.113.0

## 0.112.0

### Minor Changes

- 074f500: Admin zone contributions now choose a tab or a sidebar by naming the zone for that place (issues #1452 and #1526). Four zones are new: `organization.detail.sales` is the body of the organization's Sales tab, after the sales representatives, and carries `{ organizationId }` with no save session; `order.detail.sidebar`, `quote_request.detail.sidebar` and `opportunity.detail.sidebar` are sidebar cards, and each contribution is a section of the card. The order and quote request screens draw their sidebar only while something fills it. The organization's Sales tab is shown to someone who may assign sales representatives or who sees one of its panels. CRM opportunities and projects moved from the organization's Commerce tab to its Sales tab. The linked opportunity, the project and the tasks moved from the end of the order, quote request and opportunity screens into their sidebars. No zone was removed or renamed: contributions to the `.detail.after` zones keep working unchanged.
- 4e668b5: **Breaking change:** `POST /api/v1/admin/orders/:id/payment-status` now enforces the payment-status transition graph (issue #1574). Before, it set the asked-for status from any current status, so a refunded order could be marked paid again.

  The route now refuses these moves with `409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED` and writes nothing:

  - `paid` for a `refunded` order (`details.code` `payment_refunded`).
  - `refunded` for an `awaiting_payment`, `failed` or `deferred` order (`details.code` `payment_not_paid`).

  `details` also carries `from` and `to`. The message is translated to the operator's language (English and Polish). An order outside the caller's scope still answers `404` first.

  Asking for the status an order already has now answers `200`, changes nothing and writes no `order.payment_status_transition` audit entry. Before, it wrote one, and marking a credit-limit order paid twice recorded a second credit release.

  `OrderPaymentStatusApplied`, the answer of `orderPaymentStatusApplyPort.applyPaymentStatus`, gains `outcome: 'applied' | 'unchanged' | 'refused'`. Settlement follows the same graph, plus `awaiting_payment` to `failed`. A refused move is an answer, not a throw, and `paymentStatus` is the status the order is at after the call.

  **What to do:** an API client that sends `refunded` for an unpaid order, or `paid` for a refunded one, now gets `409`. Use `paymentStatusTargets(current, 'operator')` from `@endora-commerce/contracts` to know what is accepted. A consumer of `orderPaymentStatusApplyPort` should read `outcome` before acting on the move it asked for.

- 815578e: Record the credit-release obligation when a credit-limit order is settled through `POST /api/v1/payments/receive`, using the settlement transaction, and attempt the release after commit through the existing retryable order follow-up mechanism.

  The orders `applyPaymentStatus` operation records the obligation on the settlement transaction and returns `owesEffects: true` for an applied move that owes a follow-up, even if the obligation already exists. The new `OrderPaymentSettlementEffectsPort` in `@endora-commerce/mod-orders/ports` drains outstanding follow-ups after commit.

  **Upgrade:** Credit-limit orders previously settled through `POST /api/v1/payments/receive` may retain active credit reservations without a `credit.release` follow-up. Run the existing repair in dry-run mode with `pnpm run cli orders transition-effects-repair`, review the results, then add `--apply` to release the reservations.

- 8b29aae: Orders can name a related payer. `placeOrderRequestSchema` and the preview request accept an optional `payerOrganizationId`; with it, billing address, billing company data, tax, the payment-method allow-list and the credit reservation follow the payer, while the order stays the buyer's. Sending it together with a billing company override is refused (`400 VALIDATION_FAILED`, issue `PAYER_BILLING_OVERRIDE_CONFLICT` = `payer_billing_override_conflict`). Orders carry `payer` (`orderPayerSchema`, `null` when the buyer pays), the admin order list accepts `?payerOrganizationId=` and the admin screens show and filter the payer. `OrderReturnContext` gains an optional `payerOrganizationId`. New port `paidOrderReadPort` (`PaidOrderReadPort`, `paidOrderSummarySchema`, `paidOrderDetailSchema`) serves the payer's read-only view. A new migration adds the payer columns to `orders`. Without `related_payers` an order naming a payer is refused; every other order is unaffected.

### Patch Changes

- c878440: Un-awaited Promises found by the typed lint rules now enabled for the whole repository (issue #1027) are awaited, handled or marked as deliberate fire-and-forget. No behaviour changes:

  - `resumeWorkersFor` no longer awaits BullMQ's synchronous `Worker.resume()`; the API interceptor pre-handler is typed as Fastify's async hook.
  - The breakpoint video hook ignores a refused autoplay through `Promise.resolve(video.play()).catch(...)`.
  - Admin screens wrap async form and button handlers in `void` (each handler catches its own errors), and the admin-search matchers of catalog, orders and quote requests are typed as returning `unknown`, because a Knex builder is thenable.

- a680315: **Order placement judges availability in the language the basket was judged in** (issue #1320). `POST /api/v1/orders` now passes the channel language the request's `Accept-Language` asks for (`requestScopeLanguage`) to the placement, as `POST /api/v1/cart/items` judges its lines; it used to pass the message language only, so a channel language the interface does not offer (`de-DE` where messages are en/pl) was judged at the channel's default and a line the basket admitted was refused with `404 PRODUCT_NOT_FOUND`. `POST /api/v1/admin/orders` now places at the channel's default language, the language its basket add already used; it used to follow the operator's interface language, so a product on at the default and off in `pl-PL` was refused for a Polish-speaking operator. A checkout request without the header behaves as before.
- 3872f3d: Order invoice PDF downloads serve the issued invoice, rendered from its template (issue #1341):

  - `GET /api/v1/orders/:id/invoice` serves the order's newest ready document of kind `invoice`. It no longer serves a proforma or a correction issued after it, and an order with only a proforma answers `404 INVOICE_NOT_READY`. The PDF is rendered from the invoice template, the same as `GET /api/v1/orders/:id/invoices/:invoiceId/pdf`, instead of a one-page summary with the number and total.
  - `InvoicePdfPort` gains `renderInvoice(invoiceId)`, which returns the template-rendered PDF of one document. An implementation of the port outside `mod-invoices` must add it. `renderMinimal` is deprecated and no route calls it any more.
  - The admin order screen's Payment tab links each ready invoice to `GET /api/v1/admin/invoices/:id/pdf`. It used to link to the customer-only route, which refused the operator's session.

- bbfcd80: Issue #1350: percent-off and free-unit promotions now compute on the gross the buyer pays. They used to compute on net prices while the discount came off the gross total.

  **Behaviour change on upgrade.** A buyer pays less than before for the same promotion. Before, "10 % off the cart" at 23 % VAT took about 8.1 % off what the buyer paid, and a "free" unit still cost its VAT. Now 10 % off is 10 % of the goods gross, and a free unit is free VAT included. Fixed-amount promotions take off the same amount as before. Orders placed before the upgrade are not changed.

  - `percentage_off_cart`, `buy_x_units_percent_off`, `spend_x_percent_off`, `every_nth_product_percent_off` and the legacy `percentage_off` kind take their percentage of the gross. The gross is VAT per rate on the sum of the line nets (`vatByRate`), the same figure the cart and the order charge.
  - `buy_x_get_y_free` and `buy_x_units_y_free` take off the free units' gross. They also pick the cheapest or most expensive unit by its gross price, which only differs from before in a cart that mixes VAT rates.
  - Unchanged: `amount_off_cart`, `buy_x_units_amount_off`, `spend_x_amount_off`, the legacy `amount_off` kind and `free_delivery`. They take the same amount, still capped at the net subtotal. The "spend X" steps, `minCartSubtotal` and the rule builder's cart total still compare the net subtotal.
  - `CartLine` (`cartLineSchema`, the line of `CartSnapshot`) gains an optional `taxRate`, the line's VAT rate as a fraction (`0.23`). A line without it carries no VAT, so its gross is its net. The cart read, the admin cart detail, the checkout preview and order placement all pass the rates they charge, so all four show the same discount. A caller of `POST /api/v1/admin/promotions/preview` must send `taxRate` on each line to get the discount an order would take.
  - `PromotionApplication.total` is now the goods gross left after the discount plus the delivery left. `subtotal` stays the net subtotal.

- 1211d28: **The checkout preview judges availability in the language the basket was judged in** (issue #1373). `POST /api/v1/orders/preview-total` now judges the basket's lines in the channel language the request's `Accept-Language` asks for (`requestScopeLanguage`), as `POST /api/v1/cart/items` does; it used to use the message language only, so on a channel language the interface does not offer (`de-DE` where messages are en/pl) a line the basket admitted could be reported as `product_unavailable`. A request without the header behaves as before.
- e78d27d: Admin screens show translated labels (EN and PL) where they used to show raw codes:

  - Quote requests: the status badge in the list and the detail, the status filter and its chips. The status keys are now `rfq.status.<value>` in the `core` catalogue, which replace the unused `rfq.list.statusFilter.<value>` keys. `rfq.list.statusFilter.all` stays.
  - Cart detail: the actor, the action and both states in the history feed (`carts.audit.actor.*`, `carts.audit.actionLabel.*`).
  - Customer detail: the status of each order, quote request and cart in the history panels, and the address kind.
  - Availability notifications: the status badge. Asset detail: the kind of each record that references the asset.

  Technical values are gone from the order, quote request and cart screens. The order and quote request detail headers no longer repeat the UUID next to the copyable business ID. The order detail names the delivery and payment methods instead of showing their codes. When the Organization or customer details are missing, it says so instead of printing a UUID (`orderDetail.org.unavailable`, `orderDetail.customer.unavailable`). The carts list starts each row with the cart's owner, linked to the cart, instead of the first eight characters of its UUID. The cart detail header names the owner and the Organization, and an anonymous owner is now labelled "Guest" (`carts.owner.anonymous`). The `carts.column.id` key is removed.

- 596ce81: A status is no longer changed by a select that writes as soon as an option is picked (issue #1435).

  - `@endora-commerce/admin-kit/components` exports `StatusChangeControl` and the types `StatusChangeControlProps` and `StatusChangeOption`. It shows the current value as a badge with a "Change…" button. The button opens a dialog that lists only the allowed targets as radio options. The write runs only after a confirmation step that names the change from one value to the other. `onConfirm(to)` does the write. If it rejects, the dialog stays open and shows `errorMessage(error)`. While the write runs, the dialog is busy. With no targets, or with a `disabledReason`, the button is disabled and the reason is shown as its description.
  - `@endora-commerce/mod-i18n` ships the control's strings under `common.statusChange.*` (en, pl), and the order detail screen's under `orderDetail.statusChange.*`.
  - `@endora-commerce/mod-orders`: the order detail screen changes the order status and the payment status through this control (issue #1470). The order status dialog offers the configured transition graph's outgoing transitions. The payment status dialog offers the values `POST /api/v1/admin/orders/:id/payment-status` accepts, except the current one. The payment status stays editable by hand when the `payments` module is on, for bank transfers. Both changes are disabled, with the reason shown, for an administrator without `orders:write`. The routes, their permissions and their audit entries are unchanged. Status names follow the admin language. The helper `paymentStatusOptions` in the module's admin layer is replaced by `paymentStatusTargets`; it was not exported from the package.

- 988436f: Sales admin screens drop the page descriptions that repeated their title or addressed developers (issue #1436, UX audit 2026-11-17, DS-02). The Orders, Customers, Returns, Quote requests, Carts and Organizations lists, the order and quote-request create screens, Order statuses, Return statuses, Payment methods, Credit limits, the promotion editor, Promotion statistics, Order on behalf, New organization, Change tax ID and Convert to company no longer show a description. The payment and delivery method Integrations cards drop their one-line intro.

  Kept descriptions are now one line: Return delivery methods ("A return cost of 0 means the shop pays for the return."), Delivery methods ("Price changes don't affect orders already placed."), Promotion rules, Online customers and Customer groups ("A customer's own group overrides their organization's."). New organization says that members are invited from the organization's page beside its Save, as `create.hint.inviteMembers`.

  Translation keys removed from both `en` and `pl`: `core` `orders.page.description`, `orderCreate.description`, `orderStatusConfig.description`, `rfq.list.description`, `rfqCreate.description`, `organizations.page.description`, `returns.description`, `returns.statuses.description`, `legacyMethods.payment.description`, `legacyMethods.integrations.description`, `legacyMethods.integrations.shippingDescription`, `creditLimits.page.description`, `promotions.edit.description`, `promotionStats.description`, and the unused `rfq.detail.convert.description` and `rfq.detail.approveDescription`; customers `list.description`; carts `carts.page.description`; quick_order `onBehalf.page.description`; organizations `create.description`, `changeTaxId.page.description` and `convertToCompany.page.description`. A deployment that overrides one of these keys can drop the override.

- 932821f: Editor panels render as sections of the card they sit in, not as cards inside it (issue #1437, UX audit DS-03).

  New in `@endora-commerce/admin-kit/ui`: `EditorSection`, a heading (`h2` by default, `as` like `CardTitle`), an optional one-line `description`, an `action`, and a rule between consecutive sections. It has a `chrome` prop: `'section'` (the default) or `'card'` for a section that stands alone on a page. Also new: `EditorSectionChromeProvider`, `useEditorSectionChrome`, and the types `EditorSectionChrome`, `EditorSectionHeading`, `EditorSectionProps` and `EditorSectionChromeProviderProps`. `Section` now renders through `EditorSection` without the divider; it looks and reads as before.

  **Breaking visual change for modules (0.x, so released as a minor):**

  - `CustomFieldValuesPanel` no longer draws its own `Card`. It renders as a section of the host's card. A panel mounted on its own, between cards, must pass `chrome="card"` to keep its card: `<CustomFieldValuesPanel chrome="card" … />`. It also takes `titleAs` (`'h3'` inside a titled card).
  - `RecordHistory` and `CommentThread` list their entries as rows divided by a rule instead of a bordered box per entry. Both take `chrome="card"` to draw a titled card around themselves.
  - `<AdminZone>` takes `chrome`. A contribution built on `EditorSection` renders as a section by default, and as a card of its own under `<AdminZone … chrome="card" />`. Use that prop for a zone mounted at page level. A contribution that draws its own `Card` is unchanged.

  The CRM, Projects, Tasks, quote-request and quick-order panels contributed to the order, quote-request, opportunity, task, organization and customer screens are now built on `EditorSection`. Those screens mount their zones with `chrome="card"`, so the panels look as they did. The custom-field panels on the customer, organization, order-create, quote-request-create, opportunity-create, project-create and task screens keep their card. Project stages, template stages and project-create members are listed as divided rows.

- ced3b46: More admin screens follow the DS-03 rule that a frame inside a card is a defect unless it is a field (issue #1437, UX audit 2026-11-17).

  - **Form builder** (`forms`): the _Settings_ and _Notifications_ tabs and the field inspector are built on the kit's `EditorSection`, which draws the rule between groups, in place of a `Separator` between them. A notification channel list, an address field's parts and the published versions are rows divided by a rule, not a bordered box each; a form with no published version says so with the kit's empty state.
  - **Account security** (`mfa`): with two-step verification on, the card holds two titled sections, _Recovery codes_ first and _Switch off two-step verification_ last, so the destructive form sits away from the routine one.
  - **Asset detail** (`assets_library`): the drawer is one card of titled sections — _Links_, _Details_, _File_ (with the previous version inside it) and _Referenced by_ — in place of blocks fenced off by hand-drawn rules.
  - **Order statuses** (`orders`): the new-status form is a titled section (_New status_) of the statuses card, and every field on the page is the kit's `Input` / `Checkbox`.
  - **Tax ID scope** (`organizations`): each scope option is drawn as a choice field — the chosen one marked, keyboard focus ringed.
  - **Page builder section presets** (`cms`): the presets list in the block drawer has no box around it; one rule sets it off from the blocks below.

- 28181ed: One card implementation with density tokens (issue #1438, UX audit DS-04; SHELL-18 #1502). This
  changes how every admin card looks, including the cards third-party modules render.

  - `theme.css` declares `--card-pad` (16px), `--card-pad-sm` (12px), `--card-gap` (16px),
    `--section-gap` (24px), `--fs-page-title` (20px), `--fs-section-title` (14px) and `--fs-hint`
    (12px). A client can redeclare them after the import like any other token.
  - `Card`, `CardHeader`, `CardContent` and `CardFooter` pad with `--card-pad` (16px) instead of
    `p-6` (24px). `CardContent` drops its top padding only when it follows a `CardHeader`, so a
    card without a header no longer needs `className="pt-6"`. Every part carries a `data-slot`.
  - `CardTitle` renders an `h2` by default and takes `as` (`h2`–`h6`, or `div` to stay out of the
    heading outline); its size is `--fs-section-title` (14px, was 16px). A `CardTitle` that wrapped
    its own `<h2>` now nests a heading in a heading: pass the `id` to `CardTitle` and drop the inner
    element. A test that found a card title with `getByText` still does; one that counted headings
    now counts the card titles too.
  - `<Card flush>` removes the content padding and clips the corners, for a table that runs to the
    card's edge. New types: `CardProps`, `CardTitleProps`, `CardTitleElement`.
  - `.b2b-card`, `.b2b-card--clickable` and `.b2b-card__head` / `__title` / `__sub` / `__body` /
    `__body--flush` / `__foot` are **deprecated** but still published; they read the same tokens.
    The only visible change there is the header's vertical padding, 14px to 12px. Use `Card`.

  Every module's card call sites drop the `pt-6` workaround and the redundant `text-base` on
  `CardTitle`, and the 14 titles that wrapped their own `<h2>` carry the `id` themselves.

- cec9beb: The orders list (`/orders`) uses the kit's list toolbar (issue #1440). The **Filters** button is now **More filters**. It shows how many hidden filters are in use, as **More filters (2)**, and no longer turns into a filled primary button when filters are applied. **Clear all** is now **Clear all filters**, and each applied-filter chip is named "Remove filter: …". Every hidden filter is now named by its own label, where before several labels pointed at controls that did not exist.
- d4bda8d: In-editor "Add" buttons are outline, not filled, so they no longer compete with the screen's one primary action (issue #1441): the transition graph's "Add transition" (`StatusTransitionGraph`), the channel membership panel's "Add" and the CMS hook panel's "Add". The order status configuration no longer draws its new-status form open under the table: "Add status" in the Statuses card header opens a dialog (issue #1439). The newsletter tags and fields screen does the same for "Add tag" and "Add field", and an empty tag or field list shows an empty state with an icon and a line of explanation instead of a grey sentence (issue #1448).
- 61bdc2a: The order and quote-request detail screens draw their sections with the kit's `RecordTabs` instead of hand-written tab strips (issue #1445, UX audit DS-12). The strip is named ("Order sections", "Quote request sections"). Only the selected tab is in the tab order. ←/→ move between tabs and select them, Home/End jump to the first or last tab, and every tab is linked to its panel. The ids are `order-detail-tab-*` / `order-detail-tabpanel` and `rfq-detail-tab-*` / `rfq-detail-tabpanel`. The quote request's Modify draft still stays mounted across tab switches.

  `TabItem` gains `unsaved?: string`. It draws a dot after the label and adds the words to the tab's accessible name, so the colour is never the only signal. The Modify tab now uses it.

  The status-graph toolbar's Connect toggle and its layout buttons, and the order-create address source buttons (saved or new), now report their state with `aria-pressed`. The layout buttons are a group named "Layout". New copy: `core` `orderStatusConfig.graph.layout`, `orders` `detail.tabs.label`, `quote_requests` `detail.tabs.label`, in English and Polish.

- 75ba2c5: The order create screen ends with the kit's sticky save bar (issue #1449, DS-19). _Cancel_ comes first and _Create order_ last, and the bar stays in view while the form scrolls. A refused create is shown in the bar, beside the button, instead of at the top of the page.
- e9af4f0: The bulk order-status dialog, the order-status delete confirmation, the quote-request cancel dialog, the organization moderation reason dialog and the credential configuration preview are the kit's `ModalDialog` / `ConfirmDialog` instead of hand-drawn overlays (issue #1474, SALES-09; #1444): each is named by its title, holds focus and returns it to the control that opened it, and closes on Escape. The bulk status dialog opens with no status chosen each time and announces a failure inside the dialog; the cancel dialog keeps a typed reason on a stray click on the scrim and shows a refused cancellation inside the dialog; the moderation reason field has a visible label, is marked required for a rejection, and a refusal is announced inside the dialog; the delete confirmation opens on _Cancel_; the credential preview's button reads _Close_.
- 89dc3b1: Screen readers now read the admin's visible labels, in the admin's language, instead of developer ids (issue #1475). Before, some controls had an `aria-label` that replaced their visible label, such as `customerNote`, `select-all` or `deliveryAddress-street`.

  - **New order** and **new quote request**: the customer, sales channel, payment and delivery method pickers, the customer note and the new-address fields are now named by their labels through `FormField`. Each address side is a group named "Delivery address" or "Billing address", and its saved-address picker carries the same name.
  - **Order detail**: the comment box has a visible label, "Add a comment".
  - **Orders** and **Returns** lists: the selection checkboxes read "Select all orders on this page" and "Select order ORD-…", with the returns equivalents.
  - **Order statuses**: the edit and delete icon buttons read "Edit status …" and "Delete status …". The actions column has a hidden heading, and the delete confirmation is named by its title.

  A new lint rule (`no-restricted-syntax` in the root `eslint.config.js`, admin sources only) rejects an `aria-label` or `ariaLabel` written as a camelCase or hyphenated id. The two sites left in the catalog attribute manager are tracked in #1590.

  Tests that found these controls by their developer ids now find them by their accessible name, or by `id` where two controls share a name.

- 7329865: The order, invoice, quote request, organization and customer detail screens and the promotion editor no longer replace the whole page with "Loading…" when they re-read their record after an action (issue #1496, UX audit SALES-06). The first load shows a skeleton of the page; a status change, a payment change, a custom-field save, an approve or cancel, a regenerated PDF or a member change keeps the page, its open tab, the scroll position and the focus on screen and marks the content `aria-busy` while it re-reads. A first load that fails now shows its error and a Retry button instead of "not found", and the promotion editor no longer shows an empty form over a promotion it could not read. On the organization screen a member change refused as stale now keeps its explanation on screen after the re-read. New string: `orderDetail.errors.load` (en, pl).
- 447e829: The order and quote-request headers have one primary action (issue #1497, UX audit SALES-12).

  - `@endora-commerce/admin-kit/components`: `DetailHeaderActions` takes `moreBusy`, which disables the "More" trigger, marks it `aria-busy` and shows a spinner while an entry of the menu runs. An entry that opens a dialog (a `useConfirmDialog` question, a `ModalDialog`) now runs only after the menu has given focus back to its trigger, as `RowActionMenu` already did, so the dialog keeps focus and returns it to "More" when it closes. Before, focus went back to the trigger behind the dialog.
  - `@endora-commerce/mod-orders`: on the order detail, **Issue invoice** is the one filled button while the order has no invoice, and the header has no primary once it has one. **Reorder**, **Clone to quote**, the **Invoice PDF** download and a repeat **Issue invoice** are in the "More" menu. While one of these requests runs, every header action is disabled and the control that started it shows a spinner, so a double press no longer sends the request twice.
  - `@endora-commerce/mod-quote-requests`: on the quote-request detail, the next step of the status is the one filled button: **Approve** on a Pending request, **Prepare the customer's basket** on an Approved one, none otherwise. **Export PDF**, **Send PDF** and **Cancel RFQ** are in the "More" menu, with Cancel last, after a separator. **Approve** now asks for confirmation first, because it locks the agreed prices and notifies the customer.
  - `@endora-commerce/mod-i18n`: `core`'s `rfq.detail.approveConfirm.title` and `rfq.detail.approveConfirm.message`, in English and Polish.

- 0eae592: Sales screens draw no frame inside a card (UX audit SALES-13, #1498). On the order detail, the comments tab lists the comments as rows divided by a rule. The quote-request history tab does the same with its entries. Neither draws a bordered box per item any more. On order create, a new address's fields sit in the Parties card with no frame around them. The order's comment and note boxes use the kit `Textarea`.
- 2040ae9: Action results beside the control that caused them, and at most one banner above a detail screen (issue #1499, UX audit SALES-17; owner decision DEC-12 a).

  - `@endora-commerce/admin-kit/components`: `DetailHeaderActions` takes `status` — normally `useInlineStatus().props` — and mounts an always-present polite `InlineStatus` before the header's buttons, so the last header action's result is said there. Given `status`, the group renders even when the record has no action left. `@endora-commerce/admin-kit/ui`: `InlineStatus` gains a `warning` tone (icon and warning colour) for a result that went through only in part.
  - `@endora-commerce/mod-quote-requests`: the quote-request detail no longer stacks up to six banners. Approve, Cancel, the customer's basket, the PDF outcome and a copied number are said beside the header's buttons; a stored revision in the Modify save bar. The cancellation reason leads the header's meta line. Above the tabs there is at most one banner: an error, else the lapsed deadline with its remedy, else the unsaved draft — the last only away from the Modify tab, where the save bar already says "Unsaved changes".
  - `@endora-commerce/mod-orders`: Issue invoice (a warning when the e-mail was not sent), Reorder, Clone to quote and a copied order number are said beside the header's buttons. A status or payment-status change adds no banner: the control announces it and its badge shows it.
  - `@endora-commerce/mod-organizations`: "Saved" and the results of the header's dialogs are said beside the header's buttons, a member write right above the Members section.
  - `@endora-commerce/mod-i18n`: `core`'s `rfq.detail.validity.lapsed.remedyEditable` and `remedyLocked` shortened to one sentence; `orderDetail.messages.orderMoved` and `orderDetail.messages.paymentMoved` removed.

- 25f30c4: More sales screens show an action's result beside the control that caused it, not as a success banner at the top of the page (issue #1499, UX audit SALES-17; owner decision DEC-12 a). Each result is an `InlineStatus`, a polite status region that is mounted before it has any text, so screen readers announce it. Errors are still a page-level banner, and an error clears the result.

  - Orders and Returns lists: the result of a bulk status change or a bulk authorization appears beside the header's actions. The bulk bar goes away with the selection, so the header is what is still on screen. A result that skipped orders or cases is shown as a warning.
  - Customers list: the result of resetting two-step verification for an organization appears beside the reset button. It is a warning when some accounts were not reset.
  - Credit limits: a granted or adjusted limit appears under the organization's panel. Opening another organization clears it.
  - Invoice detail: "PDF regenerated" and the result of resending the e-mail appear beside the header buttons. The screen shows at most one banner above the invoice: an error first, then "PDF not ready".

- fc7f669: The six sales lists now have one shape (issue #1500, UX audit SALES-24). Each is the kit `ListPage` with the kit `ListToolbar`, so the toolbar is a named `search` landmark in a plain row, not a card. Below it is one results card that holds the bulk bar, the table and the pager. The kit `EmptyState` tells "nothing here yet" apart from "nothing matches these filters", and the second one offers _Clear filters_.

  - **Orders**: _New order_ is in the header for an operator holding `orders:write`. The toolbar, bulk-bar and results cards are now one card. While rows are selected, the bulk _Change status_ button is outline, so _New order_ stays the one filled primary. Each row has a menu with _Change status…_ and _Print invoice_ for that one order, plus _Open organization_. The pager offers only the page sizes the endpoint serves.
  - **Quote requests**: the hand-built toolbar, filter toggle and chips are replaced by the kit toolbar, so the advanced filters sit behind _More filters (n)_. Each row's menu has _Open organization_.
  - **Returns**: the four configuration links (workflow, reasons, return methods, clauses) are one _Settings_ menu next to _Export CSV_. The search is no longer listed as a chip. _Clear all filters_ empties the search too. When a case has an order, its row menu has _Open order_.
  - **Customers**, **Organizations**, **Carts**: these use the kit toolbar and the kit empty state. Each filter is named by its label, and its first option says what it is ("All statuses"). Customers and Carts rows have _Open organization_.

  Removed unused translation keys: `orders.open`, `orders.loading`, `orders.empty`, `rfq.list.open`, `rfq.list.loading`, `rfq.list.filter.toggle`, `rfq.list.filter.clearAll`, `returns.loading`, `returns.empty`, `returns.action.open`, `returns.filter.clearAll`, `organizations.filter.all` (core); `list.search.chip` (returns); `list.clearFilters` and `list.filter.all` (customers); `list.clearFilters` (organizations); `carts.clearFilters` and `carts.filter.all` (carts). The admin-kit README documents how the two compose.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- 5f55850: The order detail's Overview tab leads with the items (issue #1545, UX audit 2026-11-17 SALES-21).

  - **Items** and the totals are the first section, followed by the buyer's note, then one **Customer and addresses** section, then **Status**, the external references and the custom fields. Before, the items came last.
  - Organization, customer, delivery address and billing address are one section with a two-column list. They used to be four separate cards.
  - The **Payment** tab is now **Payment & invoices** (_Płatności i faktury_), because the order's invoices are listed there.
  - The **Comments** tab shows how many comments the order has, and nothing while it has none.

  New translation key (orders): `detail.sections.parties`.

- b03619a: New order now goes back through the page header's back link above the title, like every other admin screen (issue #1549), instead of an outline Back button among the header actions. Opened from the order list it reads "Orders"; opened from another screen it reads "Back" and returns there.
- 7ea72af: The way back from a detail, create or settings screen is now always the page header's back link above the title (issue #1549). Organization, New organization, Tax ID scope, Change tax ID, Convert to company, Order statuses, Return, Form entry, Category content, Product content and Comparison drew it as an outline Back button among the header actions, an arrow link above the header, or a button at the bottom of the page. Order statuses now goes back to "Orders" rather than a bare "Back". A form entry that is missing or cannot be loaded shows a "Form entry" heading with the same back link. The admin-kit README names `PageHeader` `back` as the one pattern.
- bfc21d3: Shorter admin copy on the order, quote-request, organization, promotion, invoice and return screens (UX audit text-to-cut pass, issue #1567):

  - Removed lines that repeated what the screen already shows: the description on the invoices list, the line under the customer's price-negotiation override, the line above the default payment / delivery / address fields, and the description of the organization's Roles section.
  - Shortened to one line: the read-only note on price negotiation, the warehouse-precedence hint, the order-confirmation e-mails hint, the parent-organization hint, the empty sales-reps note, the sales-channel hints on order and quote-request creation, the saved-rule copy hint on promotions, and the pending-effects notice on an order.
  - Shortened notices: the "carrier not contacted" shipment notice and the "different refund method" warning on a return.

  Removed translation keys (EN and PL): `invoices.description`, `defaultPreferences.description` (core bundle), `negotiation.customer.description` (quote requests), `roles.tab.description` (organizations). A theme or overlay that overrode them can drop the override.

- 4e668b5: The admin order page's payment-status "Change…" dialog offers exactly the statuses the server accepts (issue #1574): `paid` for an unpaid order, `refunded` for a paid one, and nothing for a refunded one. Choosing `refunded` shows a warning that this only records the refund, moves no money and cannot be changed afterwards (new key `orderDetail.statusChange.paymentConsequenceRefunded`, English and Polish).
- 0d4c134: Accessibility follow-ups from the UX audit (issues #1599, #1600, #1607).

  - **Scope picker** (CMS pages, blocks and templates; blog posts and categories): the _Languages_ heading now names the group of language checkboxes, so a screen reader announces "Languages, group" when focus enters it. It used to be a label attached to nothing.
  - **New order — delivery and billing address**: the _Pick existing_ / _Enter new_ buttons are a group named _Address source_, and pressing the option already chosen no longer clears a typed address or a picked one.
  - **Pricing settings — Show the list price beside the buyer's price**, and the **Private** setting on a new task and on a task's page, are now the standard on/off switch rather than a checkbox announced as a switch. A task's _Private_ switch that cannot be turned on (other people are assigned) stays focusable and says why.
  - The unused, never-displayed _Quote requests_ settings tab component in the Settings module, and its strings, are removed. The quote-request settings are unchanged.

- 2d0537e: The admin orders list (`GET /api/v1/admin/orders`) now orders every sort by `id` after the chosen key, so orders sharing a placement time, total, status or number no longer repeat or go missing across pages (#1760).
- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [d908737]
- Updated dependencies [4b483d8]
- Updated dependencies [1042e2a]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [f5b8275]
- Updated dependencies [03dcd65]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [84b89ed]
- Updated dependencies [b2cd2d3]
- Updated dependencies [e5b17ae]
- Updated dependencies [e78d27d]
- Updated dependencies [e78d27d]
- Updated dependencies [596ce81]
- Updated dependencies [b2b41eb]
- Updated dependencies [b2b41eb]
- Updated dependencies [988436f]
- Updated dependencies [932821f]
- Updated dependencies [28181ed]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [cec9beb]
- Updated dependencies [d4bda8d]
- Updated dependencies [8e7684c]
- Updated dependencies [39e7301]
- Updated dependencies [87fb9c3]
- Updated dependencies [998ac87]
- Updated dependencies [d0a6c2c]
- Updated dependencies [35e0829]
- Updated dependencies [3f66b6f]
- Updated dependencies [61bdc2a]
- Updated dependencies [649d662]
- Updated dependencies [38adf84]
- Updated dependencies [7329865]
- Updated dependencies [d7de1ac]
- Updated dependencies [84ed7b6]
- Updated dependencies [1064839]
- Updated dependencies [d2d9d79]
- Updated dependencies [f687479]
- Updated dependencies [074f500]
- Updated dependencies [7624db6]
- Updated dependencies [cec9beb]
- Updated dependencies [7be07f6]
- Updated dependencies [c2bd458]
- Updated dependencies [cec9beb]
- Updated dependencies [2614e4f]
- Updated dependencies [90320fd]
- Updated dependencies [87fb9c3]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [998ac87]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [cb75825]
- Updated dependencies [a4455db]
- Updated dependencies [f3b2ec8]
- Updated dependencies [f093a02]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [7329865]
- Updated dependencies [447e829]
- Updated dependencies [2040ae9]
- Updated dependencies [25f30c4]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [eeed5c8]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [50d451b]
- Updated dependencies [df16345]
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [b2c1723]
- Updated dependencies [ab0ad24]
- Updated dependencies [c1a8885]
- Updated dependencies [9b1157f]
- Updated dependencies [e6451ff]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [bfbcac2]
- Updated dependencies [ee6062c]
- Updated dependencies [820f089]
- Updated dependencies [f33ffed]
- Updated dependencies [bfc21d3]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [0d4c134]
- Updated dependencies [3f7b5ae]
- Updated dependencies [b98739c]
- Updated dependencies [6155f4b]
- Updated dependencies [bdcc9a4]
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
- Updated dependencies [f915a24]
- Updated dependencies [8688a1f]
- Updated dependencies [95e5082]
- Updated dependencies [31c0430]
- Updated dependencies [2d0537e]
- Updated dependencies [2d0537e]
- Updated dependencies [0686447]
- Updated dependencies [691414b]
- Updated dependencies [8a06dc5]
- Updated dependencies [e118ee4]
- Updated dependencies [5fb3cd3]
- Updated dependencies [9eee781]
- Updated dependencies [bd47236]
- Updated dependencies [bd47236]
- Updated dependencies [79d15cf]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [398e6d2]
- Updated dependencies [51c5072]
- Updated dependencies [0e81803]
- Updated dependencies [2e287a5]
- Updated dependencies [fbc6c7c]
- Updated dependencies [9d6f006]
- Updated dependencies [49328cf]
- Updated dependencies [b3d4843]
- Updated dependencies [f74fe34]
- Updated dependencies [19eb7c0]
- Updated dependencies [0fbf186]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
- Updated dependencies [497d011]
- Updated dependencies [8a0ec92]
- Updated dependencies [81fcc3f]
- Updated dependencies [12c63fa]
- Updated dependencies [2d6d031]
- Updated dependencies [72637e0]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/mod-promotions@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/mod-inventory@0.112.0
  - @endora-commerce/mod-invoices@0.112.0
  - @endora-commerce/mod-carts@0.112.0
  - @endora-commerce/mod-credit-limits@0.112.0
  - @endora-commerce/email-components@0.112.0

## 0.111.0

### Minor Changes

- e9df6b5: Issue #1030 — a module that hands orders to another system (an ERP, a warehouse system, a fulfilment connector) can now record that system's number for an order, where the hand-over stands, and the other system's words on a refusal, **on the order**, through a new published port.

  - **`@endora-commerce/contracts`** adds `OrderExternalReferencePort`, registered as `orderExternalReferencePort` (also exported as `ORDER_EXTERNAL_REFERENCE_PORT`), with `set(orderId, system, { state, reference?, message? })`, `get(orderId, system)`, `listForOrder(orderId)` and `findOrderIds(system, reference)`. Beside it: `OrderExternalReference`, `OrderExternalReferenceState` and `ORDER_EXTERNAL_REFERENCE_STATES` (`pending`, `synced`, `error`), `orderExternalReferenceSystemSchema`, `orderExternalReferenceWriteSchema`, `ORDER_EXTERNAL_REFERENCE_MESSAGE_MAX` (1000) and `ORDER_EXTERNAL_REFERENCE_MAX` (255). `adminOrderDetailSchema` gains `externalReferences` (`AdminOrderExternalReference[]`), which defaults to `[]` so a reply from an older server still parses.
  - **`@endora-commerce/mod-orders`** implements the port. Each change is one Command, `order.external_reference.set`, audited with the calling actor; a write that changes nothing records nothing and does not move `updatedAt`. An order the caller cannot see is refused `404 ORDER_NOT_FOUND`; a malformed system key, state, reference or message `400 VALIDATION_FAILED`. Entries are org-scoped and outlive the module that wrote them. The admin order page shows an _External systems_ section (system, reference, state badge, message; an empty state when none has reported), `GET /api/v1/admin/orders/:id` carries the entries, and the admin orders list's search (`q`) also matches a reference fragment, case-insensitively.

  **On upgrade.** Migration `20261110T143322_orders_order_external_references` creates the empty `order_external_references` table. Nothing existing changes; buyer-facing reads do not carry the entries.

- f39d37f: The admin order create accepts custom-field values (`specs/175-buyer-input-custom-fields/`).

  - `POST /api/v1/admin/orders` validates `customFieldValues` with the administrator's rules before the working basket or any inline address is written; a refusal answers the existing `422 CUSTOM_FIELD_VALUE_INVALID` (`details` entries `{ path, issue }`) and creates no order. The validated bag is stored on the new order by the placement, in its transaction, and the `order.place_on_behalf` audit after-state names its keys, sorted, as `changedCustomFields` — never the values (`specs/conventions/audit-state.md`). The admin create now enforces `required` order definitions, **also when the request sends no values**. Storefront checkout, one-click and API intake placements are unchanged.
  - `OrderService.placeOrder` gains the option `customFieldValues` (an already-validated bag, this module's own admin create path only), written over values carried from a quote request.
  - _New order_ embeds the custom-field panel (shown with `custom_fields:read`), sends its bag as `customFieldValues` and shows a refusal at the field it names (read through `@endora-commerce/admin-kit`'s `customFieldErrorsOf`).
  - The manifest exports `customFieldWrites`: the order create and the values patch `PATCH /api/v1/admin/orders/:id/custom-fields`.

- 7642cb7: Issue #470 (D-288): an order's audit entries carry names and structure, never its values. The platform audit log is one table read under `audit_log:read` without organization reach, so a tenant's order data no longer reaches it.

  - `order.custom_fields.update` and `order.custom_fields.carry` record the changed custom field keys as `changedCustomFields` instead of the custom field values before and after.
  - `order.place_on_behalf` no longer records the order's `total` and `currency`, and its `groups` hold each group's `lineCount` without the group's `name`.
  - `order.place_via_api_key` no longer records `organizationId` and `customerAccountId` (the order's tenant anchor). It keeps `apiKeyId` and `businessId`.
  - `ORDER_AUDIT_KEYS` lists the keys an Order audit state may hold, and a sentinel test per audited write holds it to that list.
  - No order history reads values back from the audit log, so no value store is added: the order row holds the values. Audit entries written before the upgrade are not rewritten.

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new order entries show field names instead of values. See _Order values leave the platform audit log_ in the upgrade guide.

- fc08f90: The admin's order-status configuration and the external API order intake answer their refusals
  with error codes of their own instead of `VALIDATION_FAILED`, and a sentence in English and Polish
  (issue #627, part of #86; the slice #621 left). **A caller that matches on `VALIDATION_FAILED`, or
  an API integration retrying on `details.code` `intake_busy`, now sees the specific code.** The HTTP
  status is unchanged. Until now an operator working in Polish read English, because the error
  envelope never replaces the message of `VALIDATION_FAILED`.

  | Route                                        | Was                                                                                    | Is                                          | `details`                                               |
  | -------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------- |
  | `POST /api/v1/admin/orders/statuses`         | `409 VALIDATION_FAILED`, _Status "X" already exists._                                  | `409 ORDER_STATUS_CODE_TAKEN`               | `statusCode`                                            |
  | `PATCH /api/v1/admin/orders/statuses/:code`  | `409 VALIDATION_FAILED`, _Cannot mark "X" terminal while it has outgoing transitions._ | `409 ORDER_STATUS_TERMINAL_HAS_TRANSITIONS` | `code: 'mark_terminal'`, `statusCode`, `outgoingCount`  |
  | `PUT /api/v1/admin/orders/transitions`       | `422 VALIDATION_FAILED`, _Terminal status "X" cannot have outgoing transitions._       | `422 ORDER_STATUS_TERMINAL_HAS_TRANSITIONS` | `code: 'add_transition'`, `statusCode`, `toStatusCode`  |
  | `DELETE /api/v1/admin/orders/statuses/:code` | `409 VALIDATION_FAILED`, _The initial status cannot be deleted._                       | `409 ORDER_STATUS_NOT_DELETABLE`            | `code: 'initial'`, `statusCode`                         |
  | `DELETE /api/v1/admin/orders/statuses/:code` | `409 VALIDATION_FAILED`, _System status "X" cannot be deleted._                        | `409 ORDER_STATUS_NOT_DELETABLE`            | `code: 'system'`, `statusCode`                          |
  | `DELETE /api/v1/admin/orders/statuses/:code` | `409 VALIDATION_FAILED`, _Cannot delete status "X" while N order(s) use it._           | `409 ORDER_STATUS_IN_USE`                   | `statusCode`, `orderCount`                              |
  | `POST /api/v1/external/orders`               | `422 VALIDATION_FAILED`, _One or more order lines were refused._                       | `422 ORDER_INTAKE_LINES_REFUSED`            | unchanged: the per-line array of `{ path, issue, sku }` |
  | `POST /api/v1/external/orders`               | `409 VALIDATION_FAILED`, `details.code` `intake_busy`                                  | `409 ORDER_INTAKE_BUSY`                     | none                                                    |

  The status code travels as `details.statusCode`, because `details.code` is the slot for a
  refusal's token. The intake's per-line array keeps its shape, so an integration reading each
  line's `issue` needs no change beyond the code; its sentence names no count, since only scalar
  `details` fill a sentence. A transition naming a status that does not exist stays
  `VALIDATION_FAILED`. The six codes are members of `ERROR_CODES` in `@endora-commerce/contracts`,
  declared by the `orders` manifest; the module's documentation page and the API access page list
  them. No setting, permission or migration changes.

- 42a9a4b: One sales-representative reach rule on every admin surface (issue #305, owner ruling 2026-11-07). A sales representative reaches every Organization not governed by another representative — the ones assigned to them (with `organizations:rollup`, their subtrees, the nearest assignment winning) and every Organization nobody is assigned to. `adminTenantScopePort` answers that reach as its complement, computed in one statement per request (`SalesRepAssignmentService.reachOf`), so the tenant-scoped reads and writes of every module, the Organizations list and its pickers, admin search and the Organization screens answer by the same rule. Every module that read the reach as a list of assigned ids now reads it through the platform's helpers.

  `mod-orders`: `resolveAdminOrdersScope` answers `{ allowAll: boolean }` (was `{ allowAll: false, allowedOrganizationIds }`); the list's reach is the ambient tenant context's. `mod-customers`: `ResolveModerationActor` answers `{ adminUserId, isPlatformAdmin }` (was with `allowedOrganizationIds`).

  **Behaviour change on upgrade.** Every sales representative gains the tenant data of every unassigned Organization — members, customers, orders, invoices, carts, returns, quote requests and customer-level settings — and, since no representative can be assigned to a personal Organization, of every B2C customer (confirmed by the owner on 2026-11-08). The Organizations list, its pickers and admin search stop showing Organizations assigned to other representatives. A sales representative with no assignment used to be treated as a platform administrator by the quick-order default-preference routes; they now manage only the Organizations they reach, and a write naming an Organization that does not exist answers `404 NOT_FOUND`. The read-only query in _Upgrading an instance_ ("One sales-representative reach rule on every surface") counts, per representative, what they gain and what leaves their lists.

### Patch Changes

- 70fdc8d: **A buyer's clone of an order into a quote request judges its lines in the channel language `Accept-Language` asks for, read as a q-weighted list** (issue #1011). `POST /api/v1/orders/:id/clone-to-quote` took the header's first tag alone, so `Accept-Language: en;q=0.2, pl-PL;q=0.9` asked about English and `de-DE, pl;q=0.5` about the channel default, and an order holding a product available only in Polish could not be cloned (`404`). The language is now resolved through `requestScopeLanguage` from `@endora-commerce/contracts`, as the catalogue does since #397: the tags in descending `q`, each matched against the channel's languages (exactly, then by base language), the first one the channel offers winning, else the channel's default. The language messages are worded in is unchanged. A request without the header behaves as before.
- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- 8e7f794: **One-click buy judges its product in the request's language** (issue #1308). `POST /api/v1/quick-order/one-click` wrote its line into the working basket and placed the order without the request's scope language, so the product was asked about at the sales channel's default language whatever the buyer browsed in: a product switched off in the default language but on in the buyer's was refused with `404 PRODUCT_NOT_FOUND`. The route now passes the channel language `Accept-Language` asks for, resolved through `requestScopeLanguage` as `POST /api/v1/cart/items` does since #1011, to `CartWritePort.addItems` and `OrderPlacementPort.placeOrder` through their new `languageTag`; `mod-carts` honours it on the port, and `mod-orders` judges the working basket and names the order's lines in it. A request without the header behaves as before.
- b918cf6: Readers of an organization's tax ID handle a personal organization, which has no tax ID since this release (`taxId: null`). An order placed by a personal organization carries no `billingAddress.taxId`, a quote document prints no tax ID for its buyer, and the push-audience organization picker shows no hint for it — each as before, now by data rather than by recognising the old placeholder. The demo composition finds the demo organisation by its tax ID with the tree's root first, as `organizationDetailsPort.findByTaxId` does, so a branch sharing that tax ID is never taken for it.
- aec841a: Response contracts for replies #128's survey did not reach (issue #599, sections 3–5):

  - `@endora-commerce/contracts` publishes `adminCustomerListResponseSchema` / `AdminCustomerListResponse` for `GET /api/v1/admin/customers`. The rows were already described; the `meta: { page, pageSize, total }` envelope was not.
  - `GET /api/v1/cart/upsells` now answers `unitPrice: null` on every row, as `upsellProductSchema` declares. The key used to be absent. The strip resolves no price, and the storefront shows its "no price" label either way. `CartUpsellCandidate` in `@endora-commerce/mod-carts` is now the contract's `UpsellProduct`.
  - `mod-orders` builds order comments as the contract's `OrderComment`, so a key the contract does not declare is a compile error. The customer reply still leaves out `authorAdminUserId` and `systemNote`. The admin customer list route now returns the contract's `AdminCustomerListResponse` type.

- 888758a: The admin orders list no longer applies a sales representative's reach twice per statement (issue #955): `orderListScopeFor()` with no argument — the ambient scope — answers `where: {}`, because the `@OrgScoped` filter already carries that predicate. With an explicit constraint (`orderListPort.list(query, { allowedOrganizationIds })`) it still narrows; `sql` (for the knex search) and `empty` are unchanged.
- 49b43de: **Breaking (0.x, so `minor`):** a sales representative's reach is no longer computed on every admin request (issue #955, owner ruling of 2026-11-10). `@endora-commerce/platform/tenancy` removes `isOrgInScope(id, ctx?)` and `ruleVisibleForScope(ids, ctx?)` — use `await orgInScope(id, ctx?)` and `await ruleInScope(ids, ctx?)`, or `const inScope = await orgScopeTest(ctx?)` for a synchronous predicate over rows you already hold — and `assignedOrganizationIdsForRanking(ctx?)` now returns a promise. They were removed rather than retyped because `if (!isOrgInScope(x))` over a promise is always false.

  `AdminTenantScope`'s `excluding` member (`@endora-commerce/contracts`) replaces `excludedOrganizationIds` / `assignedOrganizationIds` with `loadReach(): Promise<{ excludedOrganizationIds, assignedOrganizationIds }>`, beside `excludedOrganizationsQuery`; the platform memoises it once per tenant context, and a failure rejects every helper that awaits it. `OrgConstraint`'s `excluded` arm and `AdminScopeInput` follow. `PreferenceActor`'s `salesperson.reaches(id)` returns `Promise<boolean>`, and `canManagePreference` (`quick_order`) is async. `adminTenantScopePort` (`organizations`) answers without calling `reachOf`. The listed modules move their call sites to the async helpers.

- 4efb051: The module page documents custom-field values on the admin Create order screen and describes the older `GET /api/v1/orders/:id/invoice` download accurately. Documentation only.
- ca24e44: Issue #399 — `PATCH /api/v1/admin/orders/:id/custom-fields` no longer drops a value another writer of the order's custom fields commits at the same moment. The route now reads the order `FOR UPDATE` inside its Command and merges the request into the bag it holds under that lock, so a concurrent writer — such as the system carry that fills an order's empty fields from its Sales Opportunity right after the order is created — is waited for and its value kept.

  The request semantics are unchanged: keys the request leaves out are kept, a key sent empty (`null`, `''` or `[]`) clears an optional field and is refused for a required one, and the `order.custom_fields.update` audit entry carries the same before and after state as before, now read under the lock.

- Updated dependencies [baa0dae]
- Updated dependencies [fcfc995]
- Updated dependencies [249305a]
- Updated dependencies [e72d21d]
- Updated dependencies [ee0698d]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [1937bed]
- Updated dependencies [3254098]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [644739b]
- Updated dependencies [48f21ff]
- Updated dependencies [f8b29e1]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [097b599]
- Updated dependencies [761d9c4]
- Updated dependencies [8a4aae1]
- Updated dependencies [a859fae]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [3f95d1c]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [f5caa4e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
- Updated dependencies [52831b7]
- Updated dependencies [a2d306f]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [2e603f7]
- Updated dependencies [2e603f7]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [d591709]
- Updated dependencies [577e94c]
- Updated dependencies [e435bad]
- Updated dependencies [7bdf512]
- Updated dependencies [5c148de]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [577e94c]
- Updated dependencies [036865c]
- Updated dependencies [0beb869]
- Updated dependencies [020c3aa]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
- Updated dependencies [20cda0c]
- Updated dependencies [96ac13d]
- Updated dependencies [aed2d58]
- Updated dependencies [48b2505]
- Updated dependencies [c24bd3c]
- Updated dependencies [6b664cd]
- Updated dependencies [cd05402]
- Updated dependencies [91272e6]
- Updated dependencies [eb4dbc6]
- Updated dependencies [e2669cd]
- Updated dependencies [aec841a]
- Updated dependencies [da2b459]
- Updated dependencies [77904b3]
- Updated dependencies [4ab926c]
- Updated dependencies [a3b1da5]
- Updated dependencies [28fc1c7]
- Updated dependencies [2b12d58]
- Updated dependencies [9110863]
- Updated dependencies [2905024]
- Updated dependencies [ae1cedf]
- Updated dependencies [6f0debc]
- Updated dependencies [d6e7a55]
- Updated dependencies [62d3e2d]
- Updated dependencies [0b2f558]
- Updated dependencies [dc9bbea]
- Updated dependencies [0822c59]
- Updated dependencies [1acf873]
- Updated dependencies [edf46c9]
- Updated dependencies [ef656f9]
- Updated dependencies [71ec1f8]
- Updated dependencies [7a3673f]
- Updated dependencies [1c3366d]
- Updated dependencies [ea965bb]
- Updated dependencies [fc08f90]
- Updated dependencies [d34fe02]
- Updated dependencies [59b5246]
- Updated dependencies [c55dcf5]
- Updated dependencies [3e7b0b6]
- Updated dependencies [d68aa70]
- Updated dependencies [0b991d6]
- Updated dependencies [9af7a64]
- Updated dependencies [ecbebe2]
- Updated dependencies [e61a12b]
- Updated dependencies [d362c3c]
- Updated dependencies [ef9630f]
- Updated dependencies [b7a9c8e]
- Updated dependencies [75f89d2]
- Updated dependencies [ca66684]
- Updated dependencies [b6fd6df]
- Updated dependencies [6658f0f]
- Updated dependencies [877477b]
- Updated dependencies [767d5de]
- Updated dependencies [d0c5dc8]
- Updated dependencies [ac094f5]
- Updated dependencies [61a6edf]
- Updated dependencies [848847d]
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [de28088]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [b064fec]
- Updated dependencies [4efb051]
- Updated dependencies [51b4e5c]
- Updated dependencies [51b4e5c]
- Updated dependencies [42a9a4b]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/mod-carts@0.111.0
  - @endora-commerce/mod-inventory@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/platform@0.111.0
  - @endora-commerce/email-components@0.111.0
  - @endora-commerce/mod-credit-limits@0.111.0
  - @endora-commerce/mod-invoices@0.111.0
  - @endora-commerce/mod-promotions@0.111.0

## 0.110.0

### Minor Changes

- c0bf059: A colleague's order is visible by permission (`specs/170-organization-roles/` FR-049, owner ruling OR-5). The manifest declares the organization permission `orders.view_organization` ("View the organization's orders", not member-default; _Administrator_ holds it implicitly), labelled in English and Polish. `OrderAccessService` asks `organizationPermissionPort.can(…, 'orders.view_organization')` instead of reading `role === 'organization_admin'`: a holder sees every order of the Organization (its subtree for a roll-up login), anyone else only the orders they placed, and a colleague's order answers `404` to the list, the detail, reorder, clone to a quote request and the invoices read through `OrderReadPort.findByIdForCustomer`.

  Constructor shapes change. `OrderAccessService(customerAccountRead: CustomerAccountReadPort)` becomes `OrderAccessService(organizationPermissions: OrganizationPermissionPort)`; `OrderReadService(emFactory, customerAccountRead)` becomes `OrderReadService(emFactory, organizationPermissions)`; `OrderCloneToQuoteService(emFactory, getRfqService, customerAccountRead)` becomes `OrderCloneToQuoteService(emFactory, getRfqService, organizationPermissions)`; `OrderReorderService` takes `organizationPermissions: OrganizationPermissionPort` as a new fifth parameter, after `customerAccountRead`. The orders plugin options gain the required `organizationPermissions`. `OrderService` no longer builds an `OrderAccessService` from `neighbours.customerAccountRead` when none is passed: a service built without one refuses its scoped reads (`getById`, `listForCustomer`).

- 9bfb0b8: The legacy two-value organization role is removed (`specs/170-organization-roles/`, WP-12). Breaking for every consumer that still names it. A member holds a role **id**, and what they may do follows from that role's permissions. Old → new:

  - `organizationRoleSchema` and `OrganizationRole` (`'organization_admin' | 'regular_user'`, from `common.ts`) are removed. Use `OrganizationRoleRef` (`{ id, name, kind }`) and `OrganizationRoleKind` (`administrator`, `member`, `custom`) instead.
  - `CustomerAccountRole` is removed, and so are `CustomerAccountRecord.role` and `CustomerAccountCreateInput.role`. Read and write `organizationRoleId` instead; it is required on create.
  - `CustomerAccountReadPort.countByOrganizationRole(organizationId, role, options)` is removed. Use `countAdministrators(organizationId, options)`, which takes the same options. `listByOrganization` still answers the Organization's _Administrator_ holders first, then by creation date.
  - `CustomerRolePort.changeRole(organizationId, customerAccountId, newRole)` is removed. Use `customerAccountRoleCommandPort.changeRole({ organizationId, customerAccountId, roleId })`, the `customer_account.change_role` Command. `customerRolePort` keeps `listMembers` and `removeMember`.
  - `RfqCustomerContext.isOrgAdmin` is removed. Ask `OrganizationPermissionPort.isAdministrator(subject)` instead (research R-30). `carts`, `orders`, `quick_order` and `shopping_lists` no longer pass it.
  - `OrganizationRecord.requiresCartApproval`, `OrganizationCartApprovalWritePort` (the container name `organizationCartApprovalWritePort` is no longer registered), `CartApprovalPolicyWriteResult`, `setCartApprovalPolicySchema` / `SetCartApprovalPolicy` and `cartApprovalPolicyResponseSchema` / `CartApprovalPolicyResponse` are removed, together with the `organization.set_cart_approval_policy` Command. Approval now follows the member's `carts.order_without_approval` permission (OR-3), and the policy endpoints were already removed.
  - On responses, `role` is no longer described on `customerAccountSchema`, `customerLoginResponseSchema`'s `customerAccount` or `impersonationStartResponseSchema`'s `impersonatedCustomerAccount`. `organizationRole` is now **required** on all three, and `permissions` is required on the first two: every producer sends them. `POST /api/v1/admin/organizations/:id/impersonate` (`admin_users`) no longer sends `role` and now sends `organizationRole`, read through `organizationRoleReadPort` (an acknowledged dependency on `organizations`); `POST /api/v1/admin/customers/:id/impersonate` (`customers`) always sends it.
  - The request schemas `inviteMemberRequestSchema` (`{ email, role? }`), `changeMemberRoleRequestSchema` (`{ role }`), `adminDirectMemberRequestSchema` (`role?`) and `adminPatchMemberRoleRequestSchema` (`{ role, expectedUpdatedAt? }`) are removed. Use `inviteMemberToRoleRequestSchema`, `assignMemberRoleRequestSchema`, `adminDirectMemberToRoleRequestSchema` and `adminAssignMemberRoleRequestSchema`, which take `roleId`. They stay strict, so a body that still sends `role` is refused with `400`.
  - The customers CSV export (`import_export`) carries `organization_role_name` (a predefined role's English label, or a custom role's name) and `organization_role_kind` (`administrator`, `member`, `custom`) in place of its `role` column. It reads them through `organizationRoleReadPort`, a new non-binding `degrades-without` edge on `organizations`. The export is export-only, so no import is affected.
  - `carts`' published bundles (`i18n/en.json`, `i18n/pl.json`) drop five unread keys that described the removed policy and the administrator-only approval: `approval.banner.pending`, `approval.banner.rejected`, `approval.banner.policy_on`, `approval.banner.policy_off` and `reject.email.body`.
  - The `CustomerAccount` entity loses `role`. `Organization` loses `requiresCartApproval`, and `OrganizationInvitation` loses `role`, so its `organizationRoleId` is now required. Nothing writes the legacy value any more.
  - New migrations `Migration20261104T094535OrganizationsDropLegacyRoleColumns` (M4) and `Migration20261104T094540CustomerAccountsDropLegacyRoleColumn` (M5):
    - M4 drops `organizations.requires_cart_approval`, `organization_invitations.role` and the invitation default trigger that read it.
    - M5 drops `customer_accounts.role` with its index.
    - M5 also redefines the account default: an account inserted without a role holds _Administrator_ in a personal Organization, else _Member_.
    - Each `down()` re-derives the dropped values from the role reference.

- ed5cf6a: The description of the organization permission `orders.view_organization` (manifest and the English and Polish bundles) now names starting a return or complaint from a colleague's order, which `returns` allows a holder of `returns.create` from this release (`specs/170-organization-roles/` FR-054, owner ruling OR-11). No behaviour of `orders` changes; the module page says the same.
- bc1045a: The buyer's order actions are judged by what they build (`specs/170-organization-roles/`, WP-16). `POST /api/v1/orders/:id/reorder` replaces the active basket and now refuses a member whose organization role lacks `carts.create` with `403 ORGANIZATION_PERMISSION_REQUIRED` (`details.permission = 'carts.create'`); `POST /api/v1/orders/:id/clone-to-quote` creates a quote request and now refuses a member lacking `quote_requests.create` the same way. Both refusals come after `requireCustomer` and before the order is read, so the answer is the same for the member's own order, a colleague's and an unknown id; a member holding the code then meets the order scope as before (`404 ORDER_NOT_FOUND` for a colleague's order without `orders.view_organization`). While `quote_requests` is switched off, its code grants nothing, so the buyer's clone is refused by the guard (`403`) instead of the service's `503 MODULE_DISABLED` (owner ruling of 2026-11-04). The operator routes `POST /api/v1/admin/orders/:id/{reorder,clone-to-quote}` are unchanged. The three `ORDER_CART_APPROVAL_REQUIRED` sentences (`cart_approval_not_submitted`, `cart_approval_pending`, `cart_approval_rejected`) now say that the member's role requires approval and that an approver in the organization decides, not the organization administrator. No member loses access on upgrade, because _Member_ and _Administrator_ hold both codes.
- 6f19230: **BREAKING — `POST /api/v1/admin/orders` and `POST /api/v1/admin/orders/preview` for a sales channel that is not one of the customer's Organization's active assigned channels now answer `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`: a channel the Organization is not assigned to, or an inactive one, where they answered `201` / `200`, and a channel id that does not exist, where they answered `404 NOT_FOUND`. `GET` and `PUT /api/v1/admin/organizations/:id/sales-channels` for an Organization outside a sales representative's reach now answer `404 NOT_FOUND` where they answered `200`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range (issue #515).

  An order an operator creates on a customer's behalf is placed only on one of the customer's Organization's active assigned channels — the rule a quote request created on a customer's behalf has followed since the product data scopes release. The refusal comes before anything is written: no working basket, no inline address, no order. The order's `salesChannelId` stays required, so there is no defaulted channel to check; a request without it is still `400 VALIDATION_FAILED`.

  - `@endora-commerce/contracts`: `ERROR_CODES.ORDER_SALES_CHANNEL_NOT_ALLOWED`, declared by `orders` with an English and a Polish sentence.
  - `@endora-commerce/mod-orders`: `OrderCreationAdminService` takes the Organization channel read (`SalesChannelMembershipPort.listChannelsForEntity`) as a new sixth constructor argument, before `mailer`; composed without it, `create` fails closed with `500 INTERNAL`, as the preview already did. The _Create order_ screen offers the customer's Organization's active channels, read from `GET /api/v1/admin/organizations/:id/sales-channels` — the only one preselected, else a choice; a `salesChannelId` in the link kept only when it is one of them; a notice and a retry when the Organization has none or they cannot be read — instead of every active channel.
  - `@endora-commerce/mod-organizations`: the Organization sales-channel read and replace apply the request's tenant scope. A platform administrator reaches every Organization, as before; a sales representative only the ones assigned to them. The response shape is unchanged.
  - `@endora-commerce/mod-i18n`: the _Create order_ screen's channel notices (`orderCreate.channelsLoadError`, `orderCreate.noChannelWarning`, `orderCreate.hint.salesChannel`), in English and Polish.

  An instance whose operators create orders on channels their customers' Organizations are not assigned to will see those requests refused once it upgrades: assign the Organization to the channel first (the Organization's _Sales channels_ panel), or create the order on one of its channels.

- 65104b8: **Breaking:** order placement now enforces cart approval (issue #648). In an Organization that requires cart approval (`requiresCartApproval`), a member's basket that is not `approved` — never sent for approval, awaiting the Organization administrator, or rejected — is refused by `POST /api/v1/orders` (and so by the storefront checkout page, which calls it) with `409 ORDER_CART_APPROVAL_REQUIRED`, before anything is reserved or written; the basket is kept as it was. Such baskets were placed until now: only the storefront's call to action stood in the way. An Organization administrator's own basket and every basket of an Organization without the policy are placed as before, and so are orders placed from a working basket (admin order creation, one-click buy, the external order API).

  - `@endora-commerce/contracts`: `ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED`. Its `details` are `{ code, cartId, approvalStatus }`, with `code` one of `cart_approval_not_submitted`, `cart_approval_pending`, `cart_approval_rejected`; `orders` declares the code with English and Polish sentences per token.
  - `@endora-commerce/mod-carts`: `CartPlacementApplyPort` (`@endora-commerce/mod-carts/ports`) gains a required `awaitsApproval({ cart, organizationId })`, answering whether the basket still awaits its Organization's approval. A hand-written implementation of the port must add it; `CartPlacementApplyService` takes the reads it is judged from (`{ organizations, customerAccounts }`) as a new fourth constructor argument.
  - `@endora-commerce/mod-orders`: `OrderService.placeOrder` asks it for the customer's active basket and refuses as above.

  An instance whose members order without sending baskets for approval will see those orders refused once it upgrades: such a member now sends the basket for approval and the administrator approves it, or the Organization switches the policy off (`PATCH /api/v1/organization/policies/cart-approval`).

- 7acaa33: `OrderReadPort` gains `findByIdForCustomer(id, { customerAccountId, organizationId })`. It answers
  the order only when that customer may read it under the rule `GET /api/v1/orders/:id` applies — a
  regular member reaches the orders they placed, an `organization_admin` every order of their
  Organization — and `null` otherwise, which the caller answers as 404. `orders` implements it with
  the same access service its own order reads use, so a module serving a customer an order-scoped
  resource no longer restates the rule.

  The method is required on the interface, so a hand-written `OrderReadPort` (a test fake, for
  example) has to add it.

- 29d7e90: An archived product now gets its own reason on the operator's order paths (issue #829):

  - **`POST /api/v1/admin/orders/preview`** reports the line as `PRODUCT_ARCHIVED` on every channel, whoever may see the product. Before, it was reported as `PRODUCT_NOT_IN_SALES_CHANNEL`. The order create screen shows the line as _Archived product_ / _Produkt zarchiwizowany_ and keeps **Create order** blocked.
  - **Behaviour change for API clients:** `POST /api/v1/admin/orders` refuses a line whose product is archived with `409 PRODUCT_ARCHIVED` ("Product is archived."), naming the archived products in `details.productIds`. Nothing is written. Before, it answered `404 PRODUCT_NOT_FOUND`. This is the answer an operator's quote request already gives. A product id that does not exist, or a soft-deleted product, still answers `404 PRODUCT_NOT_FOUND`.

- 7a73cc8: Migration `Migration20261108T073238OrdersChargeLines` adds a nullable `orders.charge_lines` (jsonb) and lets `orders.vat_method` hold `per_rate_charges` (issue #904). `Order.chargeLines` and `OrderReadPort`'s `OrderRecord.chargeLines` expose the column. Nothing writes either value yet: orders are still placed `per_rate`, with delivery and the surcharge at 0 %. Nothing is backfilled.
- 71a7a6a: Orders record when they were completed (#905). A new column, `orders.completed_at` (`Order.completedAt`), is stamped once, in the same transaction as the status write, when an order first enters `completed`, and is never rewritten; an order created directly in `completed` is stamped on insert. `OrderReturnContextPort.getReturnContext` now reports it as `completingStatusEnteredAt` instead of the order's `updatedAt`, so the return window and the consumer's withdrawal period no longer move forward when a completed order is edited. The interface is unchanged. The migration backfills every order already in `completed` with its `updated_at`, which is exactly the anchor it was judged by before, so no existing order changes behaviour on upgrade. A completed row without the stamp reports `null` (not started) rather than `updatedAt`. Nothing in the anchor reads `shipments`. `ORDER_STATUS_COMPLETED` is exported from the orders status-graph domain module beside the other status constants.
- 5ff8302: `OrderReturnContextPort.getReturnContext` reports the order's `paymentMethodId` (#905), so the refund of a consumer's withdrawal can propose the order's own payment method. Additive: nothing else in the context changes.
- 3355e60: Refusals on the buyer-facing and admin order paths have an error code of their own instead of
  `VALIDATION_FAILED`, and a sentence in English and Polish (issue #86). **A client that matches on
  `VALIDATION_FAILED` for these cases now sees the specific code.** The HTTP status of each is
  unchanged. Until now each was answered with an English sentence in every language, because the
  error envelope never replaces the message of `VALIDATION_FAILED`.

  | Was                                                                                                                              | Is                                                           | `details`                                                                                |
  | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
  | `400 VALIDATION_FAILED`, `details.code = "delivery_method_not_allowed_for_organization"`                                         | `400 ORDER_DELIVERY_METHOD_UNAVAILABLE`, same `details.code` | `deliveryMethodId` (unchanged)                                                           |
  | `400 VALIDATION_FAILED`, `details.code = "delivery_method_not_in_sales_channel"`                                                 | `400 ORDER_DELIVERY_METHOD_UNAVAILABLE`, same `details.code` | `deliveryMethodId`, `salesChannelId` (unchanged)                                         |
  | `400 VALIDATION_FAILED`, _"Delivery method is not active."_ or _"The selected shipping method is not available for this order."_ | `400 ORDER_DELIVERY_METHOD_UNAVAILABLE`, no `details.code`   | `deliveryMethodId` (new)                                                                 |
  | `400 VALIDATION_FAILED`, `details.code = "payment_method_not_allowed_for_organization"`                                          | `400 ORDER_PAYMENT_METHOD_UNAVAILABLE`, same `details.code`  | `paymentMethodId` (unchanged)                                                            |
  | `400 VALIDATION_FAILED`, `details.code = "payment_method_not_in_sales_channel"`                                                  | `400 ORDER_PAYMENT_METHOD_UNAVAILABLE`, same `details.code`  | `paymentMethodId`, `salesChannelId` (unchanged)                                          |
  | `400 VALIDATION_FAILED`, _"Payment method is not active."_ or _"The selected payment method is not available for this order."_   | `400 ORDER_PAYMENT_METHOD_UNAVAILABLE`, no `details.code`    | `paymentMethodId` (new)                                                                  |
  | `422 VALIDATION_FAILED`, `details: { code: "order_below_minimum", minimum, subtotal }` (numbers)                                 | `422 ORDER_BELOW_MINIMUM_VALUE`                              | `minimum`, `subtotal` as two-decimal **strings**, and `currency`; `details.code` is gone |
  | `409 VALIDATION_FAILED`, _"Commenting is closed for completed or cancelled orders."_                                             | `409 ORDER_COMMENTS_CLOSED`                                  | `orderId`                                                                                |
  | `409 VALIDATION_FAILED`, _"Order has no line items to clone."_                                                                   | `409 ORDER_CLONE_NO_LINES`                                   | `orderId`                                                                                |
  | `503 VALIDATION_FAILED`, _"Quote Requests module is not available."_                                                             | `503 MODULE_DISABLED`                                        | `module: "quote_requests"`                                                               |

  The method refusals are answered by `POST /api/v1/orders`, `POST /api/v1/orders/preview-total`,
  `POST /api/v1/admin/orders`, `POST /api/v1/admin/orders/preview`, `POST /api/v1/external/orders`
  and every other caller of order placement; the minimum order value by placement (checkout and
  admin create); the comment refusal by `POST /api/v1/orders/:id/comments` and
  `POST /api/v1/admin/orders/:id/comments`; the two clone refusals by both clone-to-quote routes.
  The `details.code` tokens of the method refusals are unchanged, and each now picks its own
  sentence. The five new codes are members of `ERROR_CODES` in `@endora-commerce/contracts`,
  declared by the `orders` manifest; the `delivery_methods` and `payment_methods` documentation
  pages name the new codes. No setting, permission or migration changes.

### Patch Changes

- a29965b: Placing an order from one's own basket passes the placer's organization role, off the request's actor, to `carts`' approval rule, so placement no longer reads the placer's account for it (`specs/170-organization-roles/` FR-080). `CustomerContext` and the `resolveCustomerContext` option gain an optional `organizationRoleId`; a composition that does not pass it is served as before.
- 3f020ba: Product names, descriptions, alt texts, attachment and packaging-unit names are read at the document's sales channel and language — Channel × language → Channel → Global — through `catalogProductAvailabilityPort.effectiveTexts`, or as the Global string where there is no channel (feature 174). Basket, quote and order snapshots take the effective name when the line is created; a deliberately empty packaging-unit name at the scope keeps the Global name. The back-in-stock e-mail shows the Global name.
- 45c9893: The organization role form, on the storefront and in the admin Roles tab, heads the Addresses, Carts, Orders, Quote Requests and Returns permission groups in the reader's language. The five modules now ship `module.name` in English and Polish ("Adresy", "Koszyki", "Zamówienia", "Zapytania ofertowe", "Zwroty"); before this, Polish pages showed the English manifest name.
- 75b053f: A customer record read by an id that is not a UUID answers `404` with the route's own not-found code, exactly as a well-formed id that names nothing does, instead of `500` (issue #753). This covers `GET /api/v1/orders/:id` (`ORDER_NOT_FOUND`), `GET /api/v1/returns/:id`, `GET /api/v1/quote-requests/:id`, `GET /api/v1/shopping-lists/:id` and `GET /api/v1/organization/carts/:id` (`NOT_FOUND`), and every other route that reads its record through the same lookup.
- 6c7ddc7: An order placed by a personal (B2C) Organization is billed to the person (issue #759). Its billing snapshot no longer falls back to the Organization's tax id, which for a personal Organization is an internal placeholder, nor to the Organization's name as the company name: without company data typed at checkout, `billingAddress.companyName` and `billingAddress.taxId` are absent, so the invoice, its PDF, the order confirmation e-mail and the admin order screen print no company and no tax-id line. Company data the buyer types is kept as before, and a company Organization still defaults to its legal (or display) name and tax id. Orders placed before this change keep the snapshot they were placed with.
- d591bbe: A personal (B2C) Organization is labelled for what it is rather than by its placeholder tax id (issue #767, owner ruling of 2026-11-05). The admin Organizations list and the Organization detail header show "Personal account" ("Konto osobiste") in place of the tax id. The admin order and quote request screens' _Organization_ panel show "Individual customer" ("Klient indywidualny") where the tax-id line was. The three strings are new core keys: `organizations.personalAccount`, `orderDetail.org.individualCustomer` and `rfq.detail.org.individualCustomer`.
- 5bbb389: A personal (B2C) Organization's placeholder tax id is no longer shown anywhere outside `organizations` (issue #767). The quote request PDF prints the person as the buyer, with no tax-id line and no placeholder head office. `GET /api/v1/admin/orders/:id` and `GET /api/v1/admin/quote-requests/:id` answer `organization.taxId: null` for it, and the admin order and quote request screens' _Organization_ panel then print no tax-id line. The price-book (`…/price-books/targets/organizations`) and push audience (`…/pwa/rule-targets/organizations`) organization pickers answer `taxId: null` for it, so the picker shows no hint. A company Organization's tax id is shown as before.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- f8b7319: `POST /api/v1/admin/orders/preview` reports a soft-deleted product as `PRODUCT_NOT_FOUND` on every channel (issue #820). It used to report `PRODUCT_NOT_IN_SALES_CHANNEL` on a channel that still listed the product. The preview now reads products with `liveOnly`. A soft-deleted product has been unavailable everywhere since feature 163, and `POST /api/v1/admin/orders` refuses it with `404 PRODUCT_NOT_FOUND`, so the preview now gives the same answer as create. Other lines in the same preview are priced as before.
- 6bd2ab7: Issue #876 — `OrderReturnContextProvider` (`orderReturnContextPort`) reports the order's `deliveryTotal` and `paymentSurcharge` (the surcharge captured at placement), as stored, so `returns` can refund them on a consumer's withdrawal from the whole order.

  **Behaviour change on upgrade.** None in `orders`: it reports two more facts and changes no order. What `returns` does with them is described in the `@endora-commerce/mod-returns` changeset.

- ca120cc: Every settings group a module declares now has a translated heading on the Settings screen (#884). Each module's bundle gains `settingGroups.<group code>.name` in English and Polish, so a Polish operator no longer reads group headings such as _Orders_, _Carts_ or _Security / MFA_ in English. `@endora-commerce/mod-admin-notifications` and `@endora-commerce/mod-shipments` ship translation bundles for the first time: their manifests declare `i18n: { bundlesDir: 'i18n' }` and their tarballs carry `i18n/`.
- 48b5b94: The external order API (`POST /api/v1/external/orders`) now refuses an order whose API-key channel is not one of the bound Organization's active sales channels, with `422 ORDER_SALES_CHANNEL_NOT_ALLOWED` — the rule admin order creation already follows (issue #699). It is checked at placement, so a key keeps working only while its Organization stays assigned to the channel, and nothing is written when it refuses.

  **Behaviour change on upgrade.** An existing integration whose Organization is not assigned to its key's channel stops placing orders and gets `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`. Before upgrading, list those keys with the read-only query in _Upgrading an instance_ ("API-key orders are placed only on the Organization's channels"). Then either assign the channel to the Organization, or issue a new key bound to one of the Organization's channels and revoke the old one.

- 54fb38f: Security fix (issue #665): cloning an order into a quote request and reordering it now resolve the
  order through the same access rule as reading it. A member who is not an Organization administrator
  can clone or reorder only the orders they placed. An Organization administrator can still act on
  every order of the Organization. Any other order is answered `404 ORDER_NOT_FOUND`, the answer
  `GET /api/v1/orders/:id` gives. This applies to `POST /api/v1/orders/:id/clone-to-quote` and
  `POST /api/v1/orders/:id/reorder`. Before this change, the rule was enforced by those two routes
  only, not by the services behind them.

  The admin routes `POST /api/v1/admin/orders/:id/clone-to-quote` and
  `POST /api/v1/admin/orders/:id/reorder` behave as before. A cloned quote request is no longer
  created with the caller marked as an Organization administrator: the flag is now stated as
  `false`, as every other caller that creates a quote request states it. No setting, permission,
  migration or contract changes.

- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [0f1717c]
- Updated dependencies [9cc9aa0]
- Updated dependencies [86e8761]
- Updated dependencies [9bfb0b8]
- Updated dependencies [0ab9c96]
- Updated dependencies [8b5f126]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [bf1cc2d]
- Updated dependencies [6459048]
- Updated dependencies [ff60e93]
- Updated dependencies [a0bba32]
- Updated dependencies [6f19230]
- Updated dependencies [06cf85b]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [7acaa33]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [45c9893]
- Updated dependencies [248bf1b]
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [d24be0e]
- Updated dependencies [a9398c8]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [cea1470]
- Updated dependencies [d46d414]
- Updated dependencies [73e2eec]
- Updated dependencies [29d7e90]
- Updated dependencies [7f2fa6e]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [e46d233]
- Updated dependencies [58a1632]
- Updated dependencies [b476f44]
- Updated dependencies [14fe4fb]
- Updated dependencies [76d89ab]
- Updated dependencies [5cbffb9]
- Updated dependencies [a3502c0]
- Updated dependencies [6bd2ab7]
- Updated dependencies [6bd2ab7]
- Updated dependencies [ca120cc]
- Updated dependencies [a3502c0]
- Updated dependencies [a3502c0]
- Updated dependencies [2fd4bde]
- Updated dependencies [7a73cc8]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [fc7db4c]
- Updated dependencies [c34b405]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [de01fbb]
- Updated dependencies [87bed2b]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [bf1f8a3]
- Updated dependencies [6d1d284]
- Updated dependencies [974be57]
- Updated dependencies [99c075e]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/platform@0.110.0
  - @endora-commerce/mod-carts@0.110.0
  - @endora-commerce/mod-invoices@0.110.0
  - @endora-commerce/admin-kit@0.110.0
  - @endora-commerce/mod-promotions@0.110.0
  - @endora-commerce/mod-inventory@0.110.0
  - @endora-commerce/email-components@0.110.0
  - @endora-commerce/mod-credit-limits@0.110.0

## 0.109.0

### Minor Changes

- 9a38360: **BREAKING — `cartViewLineSchema.productSlug` is `string | null | undefined`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range. A basket line whose product is unavailable carries `productSlug: null`, so a reader that typed it as `string | undefined` must handle `null` (render the line without a product link); `productSku` is new beside it.

  Product data scopes reach the basket view and the two external API seams that did not follow them yet.

  - **Basket view:** a line whose product is no longer available at the basket's sales channel and language keeps its `productName` and `productSku`, reads `unavailable: true` (`unavailableReason: 'not_purchasable'`), and has `productSlug: null`, so the storefront shows it without a link to a product page that answers `404` there. Placing the order still refuses it. `cartViewLineSchema` types `productSlug` as nullable and gains `productSku`.
  - **External order intake** (`POST /api/v1/external/orders`): after the existing per-line checks, every line's product must be available at the key's sales channel (its default language) to the calling key's Organization — not switched off there, inside its publication window, admitted by the channel's audience rule. A product that is not answers what a product hidden from the bound Organization already answered: `404 PRODUCT_NOT_FOUND`, no name, nothing placed. An unknown or unpublished SKU keeps its per-line `422 VALIDATION_FAILED` (`SKU_NOT_IN_ASSORTMENT`), which takes precedence. The availability rule decides the status, so the SKU read no longer drops a product that is off globally: one that is on in the key's channel is orderable, one that is off there answers the `404`. `OrderApiIntakeService` takes `catalogAvailability`, and `place` takes the caller's `audience`.
  - **External bulk prices** (`POST /api/v1/external/catalog/prices`): a product not available to the calling key's Organization at the key's channel gets no price and reads `sku_not_in_assortment` — before, a product restricted away from that Organization was priced. `resolveBulkPrices` takes the caller's `audience`; the external catalogue namespace is mounted only with `catalog`'s own availability port.

- eba4fd8: A quote's validity date now binds order placement, not only the conversion into a basket (issue #167). A basket line filled by `convert-to-order` names its quote (`CartItemRecord.quoteRequestId`, column `cart_items.quote_request_id`, backfilled from the basket's `source_quote_request_id`), and placement refuses every line still priced at its agreement with `410 QUOTE_VALIDITY_ENDED` once that quote's `expiresAt` has passed (`details.code: 'lapsed'`), once it no longer applies — re-opened, cancelled, expired or gone (`'withdrawn'`) — or while `quote_requests` is off and nothing can confirm the prices (`'unavailable'`, fail-closed; this used to place the basket at the agreed prices). The order-total preview answers the same verdict as `quoteCommitmentRefusal` (`quoteCommitmentRefusalSchema` in `@endora-commerce/contracts`), `null` when nothing is refused. `QUOTE_VALIDITY_ENDED` declares the three reasons as refusal tokens, with sentences in English and Polish.
- 87af080: Saving `orders.min_order_value` with more than two decimal places still answers `400 AMOUNT_PRECISION_EXCEEDED`, but the setting's code now travels as `details.setting`; `details.code` no longer carries `orders.min_order_value`, and the error has no `details.code` at all. The envelope read that value as a refusal token and answered the validator's English in every language; the message is now the translated sentence every money field shares (`Kwota może mieć najwyżej dwa miejsca po przecinku.` in Polish). A client that read the setting from `details.code` reads `details.setting` instead.
- 5114576: `orders.min_order_value` is a typed money amount: a settings write with more than two decimal places is refused with `400 AMOUNT_PRECISION_EXCEEDED` (a `SettingWriteValidator` the module contributes), never rounded. A line group's summary on the admin order screen (`orderSectionTotals`) takes the VAT per rate on the group's net amounts and no longer adds up a placed order's line totals, which could be a cent away from the order's VAT; `OrderSummaryLine.gross` is removed (a type-level break: drop the field where a caller passed it).

### Patch Changes

- bdd04a7: The acquisition seams ask `catalogProductAvailabilityPort` (product data scopes per sales channel and language) instead of testing membership, audience or status themselves.

  - **Behaviour change for API clients — basket:** adding a product to the basket (single add and the batch add behind quick order, shopping-list and quote conversions) is refused with `404 PRODUCT_NOT_FOUND` — the answer an absent product gets — when the product is not effectively available at the basket's channel and the request's language (switched off there, outside its publication window, or outside the channel's audience rule). The add path used to test no status at all, so a `draft` member product could be put in a basket. A line whose product goes off after it was added stays in the basket and reads `unavailable` (`unavailableReason: 'not_purchasable'`); submitting the basket for approval and placing the order refuse it with `404 PRODUCT_NOT_FOUND` and its `cartItemIds`, and the checkout preview lists it as `product_unavailable`. The cart's up-sell strip shows only available products.
  - **Orders:** the admin order preview reports a member product that is not available in the chosen channel (at its default language) as `PRODUCT_NOT_IN_SALES_CHANNEL`. Reorder and quote conversion are unchanged (their lines are refused at placement as above).
  - **Quote requests:** a buyer's request (create, draft edit, resubmit) naming a product not available at the request's channel and language is refused with `404 PRODUCT_NOT_FOUND`. `POST /api/v1/admin/quote-requests` still accepts such a line and answers `warnings: [{ productId, code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }]` beside `data` (only when there is one).
  - **Comparisons and shopping lists:** a product not available at the request's channel and language cannot be added or saved (`404 PRODUCT_NOT_FOUND`); a comparison column reads `available` from the same answer; a saved line whose product went off is skipped on conversion as `product_not_found`.
  - **Quick order:** a pasted SKU of a product not available in the request's channel is rejected as `product_not_found`; the operator's import arm is unchanged.
  - **Effective names (FR-017):** basket line names and batch below-minimum outcomes, quote-request line snapshots (buyer: request language; operator: channel default) and comparison names and compared values follow the channel's overrides at the request language.

- e03e6a9: **BREAKING — the admin screens follow the `active` | `inactive` status model, with Archive / Restore and an Archived filter.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range.

  - **admin-kit product browser.** `ProductBrowserStatusFilter` is `'all' | 'active' | 'inactive' | 'archived'` (was `'all' | 'active' | 'draft' | 'inactive'`) and `ProductBrowserCounts` is `{ all, active, inactive, archived }` (was `{ all, active, draft, inactive }`). The browser no longer sends `includeArchived=1`: its first three tabs list products that are not archived, and the new Archived tab sends `archived=only`.
  - **admin-kit `ProductBrowserItem`** gains an optional `archivedAt` (absent reads as not archived), and **`ProductBrowserRules`** gains `blockArchived`: an archived product is then shown but not selectable, with the reason `archived` (`productBrowser.reason.archived`), whatever its status, and the browser offers no Archived tab. `ProductSelectabilityReason` gains `'archived'`; the new `isProductArchived(row)` reads `archivedAt`. With `rules`, `ProductPicker` names an archived product beside its status.
  - **`@endora-commerce/mod-i18n` (`core`)**: `productBrowser.tab.draft` and `productBrowser.status.draft` are removed; `productBrowser.tab.archived`, `productBrowser.status.archived` and `productBrowser.reason.archived` are added, in English and Polish.
  - **page-builder-admin** `CatalogPickers`' product status filter offers All, Active and Inactive; `Draft` is gone.
  - **catalog admin.** The product editor's status selector and the scope controls offer Active and Inactive; a new product starts Inactive and the create request carries the selected status. The editor offers **Archive** or **Restore** (with `catalog:write`) behind a confirmation, shows an archived product's state beside its status, and says that setting Active does not restore it. The product list has _All · Active · Inactive · Archived_ with the counts above, hides archived products unless the Archived tab is chosen, shows an Archived badge beside the status, and asks `resolve-ids` for the same population; a saved view stores the Archived tab as `archived: 'only'`, and a view saved with `status: 'draft'` opens as All. The bulk dialog's _Set status_ offers Active and Inactive, and the dialog offers bulk **Archive** (or **Restore** on the Archived tab) as its own confirmed action, with a per-product result and a link to the operation, where it can be undone.
  - **orders** — creating an order refuses archived products in the browser and the quick search. **blog** — the related-products picker names inactive and archived products separately. **product feeds** — the criteria's status rule no longer offers `draft`.

- 07f3764: Minimum order quantity and "returnable" per sales channel (product data scopes, FR-100).

  - **Behaviour change:** a product's channel override of its minimum order quantity or its returnable flag (`product_channel_scopes`, written through `PATCH /api/v1/admin/catalog/products/:id/scopes`) now applies in that channel. Adding to the basket (single, batch and quick-order build), the basket view, submitting a basket for approval, the checkout preview, placement, the admin order preview, quote requests (create, draft edit, resubmit, the operator's per-line warning) and the buyer's quick-order import judge the minimum of the basket's, order's or request's channel; a channel minimum of 1 means no minimum there. Placement stamps `order_items.returnable_at_purchase` from the order channel's flag, so returns follow it. Without an override nothing changes.
  - **Storefront read model:** `minOrderQuantity` on the product detail and listing summaries is the request channel's value.
  - **Contracts:** new `withChannelOrderRules(records, rules)` puts the rules of `catalogProductAvailabilityPort.effectiveOrderRules` into a set of product records for one seam; `CatalogProductRecord.minOrderQuantity` / `returnable` keep meaning the global values.

- dd6deb2: "Archived" is read from the product's archived time, never from its status (the catalogue's status is now `active` | `inactive` and `inactive` no longer archives).

  - **Product import:** a `status` of `draft` or `archived` is refused per record with `invalid status: <value>`; `inactive` switches the product off without archiving it.
  - **Quick-order import:** `product_archived` is reported for an archived product whatever its status. A product merely switched off is not `product_archived`; for a buyer it is the channel's `product_not_found`.
  - **Shopping-list conversion:** an archived product is skipped as `product_archived` whatever its status; a product switched off is the availability answer's `product_not_found`.
  - **Reorder:** an archived product is reported `discontinued` and left out; a product merely switched off is seeded and left to the basket and to placement to refuse.

- 57dd598: A shopping list or an order converted into a quote request by a buyer is judged at the request's channel and scope language, like every other buyer quote path. `ShoppingListService.convertToRfq`'s options gain `languageTag` and `salesChannelId` — its partition asks `catalogProductAvailabilityPort` at the scope language the tag resolves to, where it used to ask at the channel's default language — and `OrderCloneToQuoteService.clone`'s `CloneOptions` gain `language`, `languageTag` and `salesChannelId`; both forward them to `RfqCustomerPort.createForCustomer`. The buyer routes pass the request's first `Accept-Language` tag and resolved channel; the operator's clone still passes only `minimums: 'warn'`.
- b7baf8a: Admin order creation, one-click buy and the external order intake no longer empty and close the
  customer's active basket (issue #169). They place the order from a separate **working basket**
  written from the request's lines, through the same `placeOrder`; the customer's basket — one
  filled from an accepted quote request included — is left exactly as it was, whether the order is
  placed or refused.

  - **`@endora-commerce/contracts`** — `CartWritePort.addItems`' option `replaceExisting` is
    replaced by `workingBasket`. Old: `addItems(actor, lines, { onLineError: 'throw', replaceExisting: true })`
    emptied the active basket and wrote the lines into it. New:
    `addItems(actor, lines, { onLineError: 'throw', workingBasket: true })` writes them into a new
    cart in status `working` and returns it; the active basket is not touched. Pass the returned
    `cart.id` as `OrderPlacementPort.placeOrder`'s new option `workingBasketId` to place from it.
    `cartStatusSchema` gains `'working'`.
  - **`@endora-commerce/mod-carts`** — migration `cart_status_working` widens `carts_status_check`
    to `working`. `CartPlacementApplyPort` gains `readWorkingForPlacement(em, ctx & { cartId })` and
    `discardWorkingBasket({ cartId, customerAccountId })`; an implementation of the port has to
    provide both. A working basket ends `completed` with `completed_order_id` set, or is deleted
    when the placement is refused; it is never listed (admin carts list, organization carts list,
    the customer's carts panel) and never swept.
  - **`@endora-commerce/mod-orders`** — `OrderService.placeOrder` accepts `workingBasketId`; admin
    order creation and the external intake place from a working basket.
  - **`@endora-commerce/mod-quick-order`** — one-click buy places from a working basket.

- bd7968e: Every sidebar screen of these eight modules can now be found from the command palette (⌘K / CTRL+K), with English and Polish labels and search keywords. Each action carries the permission code of the screen it opens, so the palette never offers a screen the operator is refused.

  - `@endora-commerce/mod-catalog` declares `open-attribute-sets`, `open-attachment-types` and `open-bulk-operations` (`catalog:read`).
  - `@endora-commerce/mod-crm` declares `open-crm-tags` and `open-crm-workflow` (`crm:configure`).
  - `@endora-commerce/mod-inventory` declares `open-warehouses`, `open-low-stock` and `open-stock-notifications` (`inventory:read`), and `import-stock` (`inventory:write`).
  - `@endora-commerce/mod-newsletter` declares `open-newsletter-tags` and `open-newsletter-blocks` (`newsletter:read`), and `open-newsletter-provider` (`newsletter:write`).
  - `@endora-commerce/mod-orders` declares `new-order` for the order-entry form (`orders:write`).
  - `@endora-commerce/mod-projects` declares `open-project-roles` and `open-project-loss-reasons` (`projects:configure`).
  - `@endora-commerce/mod-promotions` declares `open-promotion-rules` (`promotions:read`).
  - `@endora-commerce/mod-settings` declares `open-setting-groups` (`settings:read`) and `clear-cache` (`settings:write`).

- c73366c: The command-palette actions of `credentials`, `orders`, `organizations`, `quick_order` and `returns` keep only English `keywords` in their manifests; their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #560). A Polish operator finds the same screens by the same words. The template-variable samples `order.shippingAddressText` (`order_confirmation`) and `statusLabel` (`new_org_registration`) are English in the manifest and carry their Polish form under a `sampleValueKey`.
- 58ed220: The in-code order-confirmation e-mail (sent when no `order_confirmation` template applies)
  takes its sentences from the module's bundle in the sales channel's language instead of a
  Polish-or-English choice made line by line in code. The Polish and the English e-mail are
  unchanged; a language no bundle ships for is written in English, as before.
  `buildOrderConfirmationEmail` takes an optional third argument, the sentences to write
  (`resolveOrderConfirmationProse(translate, language)`), and writes English without it.
  New bundle keys: `email.orderConfirmation.*`.
- Updated dependencies [42b1038]
- Updated dependencies [5d192d3]
- Updated dependencies [bdd04a7]
- Updated dependencies [9b45768]
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [c3165da]
- Updated dependencies [0e33ca9]
- Updated dependencies [e64ed74]
- Updated dependencies [e03e6a9]
- Updated dependencies [50338a6]
- Updated dependencies [3f046c8]
- Updated dependencies [0e33ca9]
- Updated dependencies [22604fa]
- Updated dependencies [0e33ca9]
- Updated dependencies [9ff8307]
- Updated dependencies [0e33ca9]
- Updated dependencies [07f3764]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [ea892d5]
- Updated dependencies [678fed1]
- Updated dependencies [dcbd154]
- Updated dependencies [a76d6ee]
- Updated dependencies [473ef09]
- Updated dependencies [22604fa]
- Updated dependencies [9a38360]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [bdef54c]
- Updated dependencies [1b4f2b7]
- Updated dependencies [d560d58]
- Updated dependencies [dd6deb2]
- Updated dependencies [3f697a3]
- Updated dependencies [df0a90e]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [774d23e]
- Updated dependencies [4cb0a7d]
- Updated dependencies [0e33ca9]
- Updated dependencies [f148418]
- Updated dependencies [3ea1249]
- Updated dependencies [476c5aa]
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [1b1c43e]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [bec2e83]
- Updated dependencies [a166cfd]
- Updated dependencies [1a88646]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [fdd026b]
- Updated dependencies [bd7968e]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [c99b4cd]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [5898b0e]
- Updated dependencies [42189ce]
- Updated dependencies [d9053a7]
- Updated dependencies [23489bf]
- Updated dependencies [f40ce92]
- Updated dependencies [55864a1]
- Updated dependencies [ed85493]
- Updated dependencies [3174251]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
- Updated dependencies [1846755]
  - @endora-commerce/admin-kit@0.109.0
  - @endora-commerce/platform@0.109.0
  - @endora-commerce/mod-carts@0.109.0
  - @endora-commerce/contracts@0.109.0
  - @endora-commerce/mod-inventory@0.109.0
  - @endora-commerce/mod-invoices@0.109.0
  - @endora-commerce/mod-promotions@0.109.0
  - @endora-commerce/mod-credit-limits@0.109.0
  - @endora-commerce/email-components@0.109.0

## 0.108.0

### Minor Changes

- 0bd5a2b: Placement enforces minimum order quantities, records whether each line was returnable, and admin and API order intake are bounded to 200 lines.

  - **Behaviour change for API clients — placement refuses a basket below a minimum.** Checkout, one-click buy, reorder, a basket filled from a quote request, admin Create order and the external order API answer `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` with `details.lines[]`, checked right after the basket is read and **before** the order value and credit checks, the order number and any stock or credit reservation — a refusal writes nothing. A line whose product record is gone answers `404 PRODUCT_NOT_FOUND` with `details.cartItemIds`.
  - **Quote exemption only while the quote is valid.** Lines seeded from an accepted quote request are exempt only while that quote request still exists, belongs to the buyer's organization, is `Approved` and within its validity, is recorded by no order, and still has a line at the agreed price in the basket. With `mod-quote-requests` switched off no line is exempt.
  - **Product names in the response language.** Every minimum refusal (placement, preview, admin create, the external API) names products in the language its sentence is written in — an admin's stored preference, otherwise the q-sorted `Accept-Language`. `OrderPlacementPort.placeOrder` takes an optional `{ language }`.
  - **New port `orderQuoteSourcePort` (`OrderQuoteSourcePort`).** `quoteSourceHonoursExemptions({ organizationId, quoteRequestId, basketLines })` answers whether a basket's quote-seeded lines keep their exemption — the checkout preview's lock-free check, published so `mod-carts` judges submit for approval as placement does. Advisory: placement confirms the source again. `false` while `mod-quote-requests` is off.
  - **Checkout preview:** `POST /api/v1/orders/preview-total` answers `belowMinimumLines[]` with the same exemptions (`kind: 'product_unavailable'` for a vanished product).
  - **Admin order preview:** a line whose product total is below its minimum is unavailable at zero price with the message code `BELOW_MINIMUM_QUANTITY` and its `minimum`, judged after the four existing codes.
  - **Behaviour change for API clients — 200-line bound.** `POST /api/v1/admin/orders`, `POST /api/v1/admin/orders/preview` and the external `POST /api/v1/external/orders` refuse more than 200 lines with `422 VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum: 200 }`, before any line is evaluated. On the external API this is a public API change: it is checked before the `Idempotency-Key` header is required and leaves no idempotency record. Admin create and the external API also refuse a request whose product total is below the pieces minimum, `details.lines[]` keyed by `index`. Both refusals — below a minimum, or a product the customer may not see — are decided **before** the customer's basket is replaced, so a refused request leaves the basket exactly as it was (it used to be cleared, or partly re-seeded with the lines that passed).
  - **Returnable at purchase.** Every placement path stamps `order_items.returnable_at_purchase` from the product's **Returnable** flag (fail-closed: a product that cannot be read is recorded not returnable). Older lines hold `null`. `OrderReturnContextPort` lines carry it as `returnableAtPurchase`.
  - **Create order screen** shows a below-minimum line's reason; `mod-i18n`'s `core` bundle gains `orderCreate.line.belowMinimum` and `orderCreate.line.belowMinimumUnknown` in English and Polish.
  - Migration `20261016T082022_orders_order_item_returnable_at_purchase.ts`.

- 21bae01: The admin Orders list and its CSV export accept `customFieldFilters`, a JSON object of filters keyed by Order custom-field key (`contains`, `in`, `is`, `min`/`max`, `from`/`to`, by the field's type). The page, the total, both count maps and the export all narrow by it, and it combines with every other filter as AND. A key the list does not offer — unknown, defined on another entity, or with its list-filter option off — is refused with 400 `CUSTOM_FIELD_FILTER_UNAVAILABLE`, whose `details` name the first refused key and all of them; more than 10 keys or 100 chosen values in total, a malformed bound, or the parameter given twice is 400 `VALIDATION_FAILED`. An operator that does not apply to a field's type, or an inverted range (a minimum above its maximum, a start date after its end), is refused with 400 `VALIDATION_FAILED` rather than ignored or answered empty.

  `GET /api/v1/admin/orders/custom-field-filters` (`orders:read`) lists the Order custom fields the list offers as filters: key, value type, labels and options.

- 73699ad: Custom-field filters on the admin Orders and Quote Requests lists. The fields marked as list filters appear among each list's filters, labelled in the operator's language, and are applied on the server. They are deep-linkable (`cf.<key>.<operator>` in the address), shown as removable chips and kept in saved views. A saved filter on a field that is no longer offered is dropped when the view is loaded, with a notice naming it. A filter the server refuses, for instance one carried in an old link, is reported by the field's name with a button that removes it. The Orders CSV export follows the same filters, and is not offered while a refused filter stands.
- cf7a9c0: The Order and the Quote Request detail screens honour `?returnTo=`: opened with a path of the application, their _Back_ leads there and says only "Back" — the convention their create screens already had. Without it, _Back_ still leads to the list.
- c8aa175: Orders store line groups and answer their lines in display order.

  - **Migration** `20261020T172007_orders_order_item_groups.ts` creates `order_item_groups` and adds `order_items.group_id` (on delete set null) and `position` (default 0, no backfill).
  - **Replies.** Every order reply — admin, customer and external — answers `itemGroups` (default `[]`) and each item's `groupId` and `position`, with `items` in display order (the read had no order before). Order confirmations, reorder, order-to-quote cloning and the return context read the lines in the same order.
  - New orders store each line's basket order as its `position`.
  - **Carry-over from quotes.** An order placed from a basket whose accepted-quote source placement vouches for takes the quote's grouping inside the placement transaction: each order line takes the group and place of the quote line it matches (same product, variant, agreed quantity and agreed unit price first, then product, variant and price, then product, variant and quantity, then product and variant — so one product split over several quote lines at one price keeps each line's group whatever the basket's order), unmatched lines are ungrouped after them, and quote groups that receive no line are not created. The lines are the ones the source judgement already read — the read port is asked once. A refused source, or `quote_requests` switched off, places the order without groups.
  - **Admin order creation.** `POST /api/v1/admin/orders` accepts `groups` (`{ key, name }`) and a per-line `groupKey`; the order is created with that grouping in the same transaction, and a group no line names is not created. One product and variant may sit on several lines, in different groups or in one: the basket is seeded with `keepRepeatedLines`, so each request line becomes an order line of its own, priced at its own quantity (minimums are still judged per product on the total). The `order.place_on_behalf` audit entry's `stateAfter` gains `groups: [{ name, lineCount }]` when the order has groups.
  - **Admin preview.** `POST /api/v1/admin/orders/preview` answers `taxRate` on every priced line.
  - **Admin screens.** The create-order screen groups its lines with the line groups editor (summaries of item count, net, VAT and gross per group from the preview), keys its lines per line — a product already a line can be added again — and offers _Split line_ on every line of quantity 2 or more; the order screen shows the groups read-only with the same summaries, then _Other items_. An order's grouping cannot be changed after placement. New `lineGroups.*` texts in the module's bundle, English and Polish.

- 14bcf1d: Every consumer prices on price books (feature 160, D-287 P1), through the one batched resolution chain.

  - **carts** — `cart_items.price_source` (migration `…_carts_cart_items_price_source`) records which tier priced a line (`agreed | base | catalogue | buyer | sale`). `CartLinePricing.orderablePrices` drops the product's own price step, passes the variant, and stores the source.
  - **orders** — `order_items.price_source` (migration `…_orders_order_items_price_source`) is copied from the cart line at placement. The admin order preview and the external order intake price through `resolveLinePrices` instead of one `resolveLinePrice` per line; a line no price book prices is refused, with no `defaultPrice` fallback.
  - **organizations** — the effective price lists of an organization are its effective **price books**: `PriceListReadPort.listForOrganization({ organizationChain, customerGroupId })` answers the books whose audience holds the organization, an ancestor or its group, each with `reason` and `depth`. Old: `listActive()` plus `evaluateApplicationRule` per list. New: one `listForOrganization` call.
  - **product_feeds** — a feed pinned to a price book publishes that book's rows over the channel's catalogue price (`namedListPrices` takes the feed's `salesChannelId`); a product the book does not price is absent.
  - **search** — hits and suggestions price through the batched listing resolution; suggestions pass the request currency.
  - **quote_requests** — reference prices are resolved in the request's currency; the RFQ create prefill and the reference probe call `POST /api/v1/admin/price-books/resolve` instead of `GET /api/v1/admin/products/:id/resolved-price`.

- b0e1abd: A custom-field value that was not carried is recorded with the field's label, so its history line can name the field.

  - **`customFieldCarryPort`** names every skipped key with the **source** definition's label as
    it reads at that moment — `label: { labelDefault, labels }` — a `target_missing` skip
    included.
  - **Records keep the label.** The Order system note (`systemNote.skipped`), the Quote Request
    `custom-field-carry-skipped` event and its `custom_field_carry_skipped` history entry, and the
    Sales Opportunity audit member `customFieldCarry.skipped` store each skip's label next to its
    key and reason. It is a snapshot: renaming the field later does not change history. Skips
    recorded earlier have no label and read as before.
  - An administrator who cannot read custom-field definitions can now be shown which field was
    not carried and why. The values themselves stay visible only to readers with
    `custom_fields:read`.

- b52f453: An Order placed from a vouched Quote Request receives the request's carried custom-field values.

  - **Carry at placement.** When the basket's quote source is vouched, every value whose Quote
    Request definition carries to Orders goes into the new Order's `customFieldValues`, read at
    placement under the request's lock. Nothing about the carry can refuse a checkout, and the
    carried values are not re-validated against unrelated Order fields (a required field the buyer
    never saw does not fail placement). An impersonated placement's `order.place_on_behalf` audit
    entry names the carried keys in `stateAfter.carriedCustomFieldKeys`.
  - **System notes in the Order's comments.** A value that cannot be carried — no matching field,
    another value type, an internal value into a customer-visible field, or a value the field does
    not accept — is named in one author-less, internal, non-notifying system note. New column
    `order_comments.system_note` (migration `Migration20261021T164807OrdersOrderCommentSystemNote`).
    `GET /api/v1/admin/orders/:id/comments` gives every comment `systemNote` (`null` for an ordinary
    comment); `GET /api/v1/orders/:id/comments` never lists a system note and its shape is unchanged.
  - `OrderServiceNeighbourPorts` and `OrdersModuleOptions` gain the required `customFieldCarry`
    accessor (`() => CustomFieldCarryPort`); a composition building them by hand must supply it.

- 9e0d759: An Order created from a Sales Opportunity receives the Opportunity's carried custom-field values.

  - **`orderCustomFieldCarryPort`** (`CustomFieldCarryReceiverPort` from `@endora-commerce/contracts`)
    carries a Sales Opportunity's values into an Order's **empty** fields in one
    `order.custom_fields.carry` Command, attributed to the system. A value the Order already holds is
    kept. A missing Order and one of another Organization both answer `not-found`, and nothing is
    written; when nothing is carried and nothing skipped, no audit entry is written.
  - A value that cannot be carried is named in one internal, author-less, non-notifying system note
    in the Order's comments, as at placement.
  - The Order is read `for update` inside that Command and the carry is planned over the values read
    under the lock, so a concurrent write that holds the Order is waited for and its values are kept.

- 61a1188: A reorder reports the lines that no longer have a price (issue #166).

  - **Behaviour change — reorder.** `POST /api/v1/orders/:id/reorder` and the admin reorder seed every line at the price the buyer may order it at now, and leave out a line nothing prices for this buyer (or that is sold on request only), reporting it in `unavailableItems` with `reason: 'no_price'` beside the discontinued products. Such a line used to be seeded at the old order's price without being reported, and placement then refused the basket.
  - **`CartSeedOptions.dropUnorderable`** (contracts): `CartWritePort.replaceItemsForCustomer` leaves out the seed lines that have no orderable price and names them in the answer's new optional `unorderable` (`CartSeedUnorderableLine[]`: `productId`, `variantId`, `reason: 'unpriced' | 'quote_only'`). Ignored for an agreed seed. Absent, behaviour is unchanged.
  - **`CartService.repriceLinesForCustomer`** (carts) now answers the lines it could not price, by cart item id, with the reason; it still prices them all in one batched call.

- b71f10c: Orders compute every amount in exact decimal arithmetic (issue #417). The rules are unchanged; only the rounding is.

  - **Placement, the checkout preview and the admin preview** share one computation, `orderTotalsMoney` (new, `services/order-money.ts`): the subtotal is the sum of the lines' nets; the tax is the sum of the lines' **exact** taxes, rounded half-up once; delivery, the payment surcharge and the discount are added on the gross; the total is rounded once. On doubles, 0.70 at 5 % taxed 0.03 instead of 0.04.
  - **An order line's `lineTotal` (its gross)** is `orderLineMoney(...).gross`: `net × (1 + rate)` rounded half-up on the exact product. `(29.5 * 1.23).toFixed(2)` stored 36.28 instead of 36.29.
  - **`OrderReturnContextPort`** answers `paidUnitAmount` and `paidLineAmount` from `paidAmounts(...)`: the paid unit gross, half-up, times the quantity (16.50 at 23 % was 20.29 a unit, now 20.30).
  - The channel minimum-order-value gate compares exactly; the payment opened at placement, the proforma, the credit refusal and the on-behalf audit carry the stored two-place total.
  - The admin section summaries (`orderSectionTotals`) compute the same way and accept a net or gross as a decimal string.
  - Orders already placed are not rewritten.

- 0071cd7: Orders take VAT per rate on the sum of the nets at that rate, rounded half-up once (owner ruling of 2026-10-24, issue #417; `vatByRate`), in placement, the checkout preview and the admin preview. This replaces the sum of every line's exact tax across all rates rounded once: 29.50 at 23 % with 4.30 at 5 % now carries 7.01 VAT and a total of 40.81 — the figure the invoice carries — where it carried 7.00 and 40.80. The paid amount, the proforma, the credit reservation and the order total are that one figure. A line's stored `lineTotal` is its net plus its share of its rate's VAT, so the line totals add up to the products' gross; `orderLineMoney` is removed and `orderTotalsMoney` answers each line's amounts under `lines`.

  `OrderReturnContextPort` answers `paidLineAmount` under the same method over the whole order — what the order line and the invoice charged (9.05 × 3 at 8 % is 29.32, not 29.31) — `paidUnitAmount` as that over the quantity, and two new fields on `OrderReturnContextLine` (`@endora-commerce/contracts`): `unitNetPrice` and `taxRate`, so a return prices a returned quantity under the same method.

- 3e949eb: Orders record the VAT method they were placed under, and report what an order charged from what it stored (issue #417, review of PR #423, owner ruling of 2026-10-24).

  - New nullable column `orders.vat_method` (migration `Migration20261024T145147OrdersVatMethod`, no backfill): placement writes `per_rate`; `null` is an order placed before 0.108.0, whose totals followed the rule of their day.
  - A new order line's stored `lineTotal` is the line's own rounding of its gross, `round(net × (1 + rate))`; the order's VAT and total are still per rate on the net sums, so the line totals may differ from the total by a cent.
  - `OrderReturnContextPort` no longer recomputes what was paid: `paidLineAmount` is the stored `lineTotal`, `paidUnitAmount` that over the quantity, and `OrderReturnContext` (`@endora-commerce/contracts`) gains `vatMethod` and `productsPaidTotal` (stored subtotal + tax total). `paidAmounts` is removed.

- e6f3a78: An order line carries its unit price at four decimal places, unrounded (owner ruling of 2026-10-25): `order_items.unit_price` is `numeric(14,4)` (`Migration20261025T031732OrdersUnitPriceFourPlaces`, lossless), copied from the cart line as it is; the line's net is `unit price × quantity` rounded half-up to two places once, and VAT stays per rate on the summed line nets (`vatByRate`). The admin create-order preview answers a line's `unitPrice` as the four-place decimal string the cart would store (`0.0125`, `29.4950`) instead of rounding it to two. The order screens and the order-confirmation e-mail's `unitPrice` variable show a unit price with its significant places, up to four (`0.0125 PLN`, `40.00 PLN`); line values and totals keep two.

### Patch Changes

- ee26beb: Documentation for custom-field list filters, in English and Polish.

  - `@endora-commerce/mod-custom-fields` ships its first documentation page: the records that take
    custom fields, creating and editing a field and the limits of editing, the _Use as list
    filter_ option, how each type filters, and the list APIs.
  - The `orders`, `quote_requests` and `crm` pages describe the custom-field filters on their admin
    lists. The `quote_requests` page also says that its fields follow the module's activation. The
    `crm` page explains how the Opportunities list's filters differ from the board's card-field
    filters.

- 8d62ff8: Documentation only (feature 160, FR-048): the module pages describe how prices are determined with price books.

  - `price_lists` ships three pages instead of one: _Price books_ (what a book is, base prices, the four resolution steps, the default precedence, variants, where prices appear, the demo's worked examples, permissions, known limitations and a migration note), _The price-book editor_ (every admin screen) and _Pricing for developers_ (data model, resolver, the batched read path, caching, the price surface, the admin and storefront API, the ports and the conversion from the old model).
  - The pages of `catalog`, `carts`, `orders`, `organizations`, `product_feeds`, `quick_order`, `quote_requests` and `search` describe their prices as resolved from price books, with no product-owned price and no fallback. No code changes.

- 87ac085: A price is rounded to two places the same way everywhere: half-up on its decimal digits.

  - **`@endora-commerce/contracts`.** New `roundAmountHalfUp(value: string | number): string` — an amount at two places, half-up on its decimal digits (half away from zero when negative). A number is read as the shortest decimal that round-trips it.
  - **`@endora-commerce/mod-carts`.** The basket line stores the resolver's four-place amount through `roundAmountHalfUp`, and the placement drift check (`storedPriceDiffers`) compares with it. `Number(amount).toFixed(2)` rounded the binary double, so a 9.0450 price was stored and charged as 9.04 while the card showed 9.05, and 1.0050 as 1.00 against 1.01.
  - **`@endora-commerce/mod-orders`.** The admin order preview rounds its line prices the same way.
  - **`@endora-commerce/mod-quote-requests`.** A quote line's stored reference price is rounded the same way.
  - **`@endora-commerce/mod-product-feeds`.** Feed prices (`123.45 PLN`) are rounded the same way.

- cec838d: The order detail's _Comments_ tab reads a custom-field carry system note in the operator's language: _System_ as its author, the _Internal_ marker, the quote request or sales opportunity the values came from, and one line per value not carried — the field's label where the Order definition can be read, else its key — with the reason. A note this screen cannot read shows its stored text.
- 52884d6: `OrderReturnContext.productsPaidTotal` takes the order-level discount off: subtotal + tax total − discount total, which is what the products were charged (issue #417, review of PR #423). An order of 100.00 net + 23.00 VAT with a 50.00 discount and 10.00 delivery charged 83.00, of which 73.00 for the products; a full return used to read 123.00. `OrderReturnContext` gains `discountTotal` (`@endora-commerce/contracts`), the stored discount a return credits back in part.
- Updated dependencies [0bd5a2b]
- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
- Updated dependencies [291ec86]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
- Updated dependencies [897a759]
- Updated dependencies [c8aa175]
- Updated dependencies [1284428]
- Updated dependencies [1df7a5e]
- Updated dependencies [14bcf1d]
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [e47b84b]
- Updated dependencies [8d62ff8]
- Updated dependencies [6865b14]
- Updated dependencies [9434cbc]
- Updated dependencies [87ac085]
- Updated dependencies [87f673d]
- Updated dependencies [ad341ed]
- Updated dependencies [e1b173f]
- Updated dependencies [ef1318e]
- Updated dependencies [f42bbaf]
- Updated dependencies [c781cd6]
- Updated dependencies [301a69f]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [172597c]
- Updated dependencies [6f1e0ec]
- Updated dependencies [0d0a1c6]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [53e88c7]
- Updated dependencies [53e88c7]
- Updated dependencies [8e10ba1]
- Updated dependencies [eda7da8]
- Updated dependencies [359ee2b]
- Updated dependencies [8f0fd0e]
- Updated dependencies [fd4b8db]
- Updated dependencies [24c2005]
- Updated dependencies [849ed50]
- Updated dependencies [cc98507]
- Updated dependencies [ced7b20]
- Updated dependencies [f3598cd]
- Updated dependencies [efaf8a3]
- Updated dependencies [6177c81]
- Updated dependencies [2effab9]
- Updated dependencies [c8b20f6]
- Updated dependencies [e0ee513]
- Updated dependencies [65daee2]
- Updated dependencies [161e9d3]
- Updated dependencies [97617df]
- Updated dependencies [29180cd]
- Updated dependencies [0f09369]
- Updated dependencies [52884d6]
- Updated dependencies [0071cd7]
- Updated dependencies [3e949eb]
- Updated dependencies [432405b]
- Updated dependencies [403ccc1]
- Updated dependencies [2b8bd26]
- Updated dependencies [8a2fc1b]
- Updated dependencies [cb35881]
- Updated dependencies [ec14b96]
- Updated dependencies [a4cd906]
- Updated dependencies [3a9dc6e]
- Updated dependencies [9979afb]
- Updated dependencies [9fbb437]
- Updated dependencies [5bddd11]
- Updated dependencies [5bddd11]
- Updated dependencies [4a05f32]
- Updated dependencies [9b02fe7]
- Updated dependencies [a8919dc]
- Updated dependencies [e6f3a78]
  - @endora-commerce/mod-carts@0.108.0
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/platform@0.108.0
  - @endora-commerce/admin-kit@0.108.0
  - @endora-commerce/mod-invoices@0.108.0
  - @endora-commerce/mod-credit-limits@0.108.0
  - @endora-commerce/mod-promotions@0.108.0
  - @endora-commerce/mod-inventory@0.108.0
  - @endora-commerce/email-components@0.108.0

## 0.107.0

### Minor Changes

- 708a3e3: The admin order preview says why a line cannot be ordered, and refuses a sales channel that does not exist.

  **Two new message codes on `POST /api/v1/admin/orders/preview`.** A line is now also unavailable
  when the customer's Organization may not see the product (`PRODUCT_NOT_VISIBLE_TO_CUSTOMER`) or
  when the product is not in the assortment of the sales channel named by the request body's
  `salesChannelId` (`PRODUCT_NOT_IN_SALES_CHANNEL`). Each unavailable line carries exactly one
  `messages` entry, the first that applies in the order `PRODUCT_NOT_FOUND`,
  `PRODUCT_NOT_VISIBLE_TO_CUSTOMER`, `PRODUCT_NOT_IN_SALES_CHANNEL`, `QUOTE_ONLY`
  (`ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE` in `@endora-commerce/contracts`). An unavailable line
  keeps the existing shape — `unitPrice: '0'`, `lineTotal: 0`, `unavailable: true` — and adds
  nothing to the subtotal or VAT. The request and response schemas are unchanged; `messages[].code`
  stays a string, so a client that does not know a code keeps parsing the response. A soft-deleted
  product is priced as before.

  **Behaviour change: an unknown `salesChannelId` is now refused.** The preview used to fall back
  silently to any active channel when the body's `salesChannelId` named none, and priced the
  basket on that other channel. It now answers **404 `NOT_FOUND`** (the route's existing
  not-found error) before any line is evaluated, so the channel a preview is priced on
  and the channel its assortment is checked against are always the one the operator chose. The
  route is admin-only (`orders:write`); an admin client that sends a stale channel id now receives
  the error instead of a preview priced on a different channel. Order creation
  (`POST /api/v1/admin/orders`) is not changed by this release.

  **Create order adds products through the product browser.** Inside **Items** — shown once the
  customer and the sales channel are chosen — **Browse products** opens the shared picker on the
  Active tab, where grouped and bundle parents, draft and inactive products, and products already on
  the order are listed with their reason and cannot be ticked; up to 200 ticked products, across
  pages and filters, are added in one step as lines of quantity 1. Beside it a quick search by name
  or SKU appends one product under the same rules. The per-line product search and **Add item** are
  gone: each line shows the product's name and SKU, an editable quantity (a whole number of 1 or
  more — anything else marks the line, keeps it out of the preview and blocks submit), the unit
  price, the line total and a remove action. A line the preview reports unavailable shows that
  cause's reason instead of a price — "The customer cannot see this product" for
  `PRODUCT_NOT_VISIBLE_TO_CUSTOMER`, "Not in this sales channel's assortment" for
  `PRODUCT_NOT_IN_SALES_CHANNEL`, and **No price** for `PRODUCT_NOT_FOUND`, `QUOTE_ONLY` and any code
  the screen does not know — and blocks submit until it is removed; a refused preview (such as a
  sales channel deleted meanwhile) shows **Could not calculate prices** and marks no line. The
  created order still carries exactly the lines and quantities on screen, in the unchanged payload
  shape. The `core` bundle gains `orderCreate.items.browse`, `orderCreate.items.quickSearch`,
  `orderCreate.items.empty`, `orderCreate.line.notVisible`, `orderCreate.line.notInChannel` and
  `orderCreate.line.quantityInvalid` in English and Polish, and loses `orderCreate.addItem`, which
  nothing reads any more.

- 05d0650: `orderReadPort` implements `findStatusDefinition(code)`: the configured order status with that
  code — its per-language names and default name — or `null` for an unknown code. Consumers use it
  to label a status the way the shop does.
- bf9881f: Each module contributes its record type to admin global search (`@endora-commerce/mod-admin-search`).

  | Package              | Record type                           | Fields offered (default in bold)                                                 | Permission                             |
  | -------------------- | ------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
  | `mod-orders`         | `orders.order`                        | **number**, **organizationName**, **customer**, billingCompanyName, billingTaxId | `orders:read`                          |
  | `mod-quote-requests` | `quote_requests.quote_request`        | **number**, **organizationName**, **customer**, customerNote                     | `rfqs:handle`                          |
  | `mod-crm`            | `crm.opportunity`                     | **number**, **title**, **organizationName**, description                         | `crm:read`                             |
  | `mod-organizations`  | `organizations.organization`          | **name**, **taxId**, legalName                                                   | `customers:read` or `customers:manage` |
  | `mod-customers`      | `customers.customer`                  | **email**, **name**                                                              | `customers:read`                       |
  | `mod-catalog`        | `catalog.product`, `catalog.category` | **sku**, **name**, slug, quickSearchAttributes; **name**, **slug**               | `catalog:read`                         |

  Every provider applies its own admin list's visibility: sales representatives see only their
  organizations' orders, quote requests, opportunities and customers; organizations follow the
  Organizations list, with a representative's assigned organizations ranked first. Each module declares
  a `contributes-to` edge on `adminSearchProviderRegistry`, so none of them depends on global search and
  none loses its switch. `mod-quote-requests`, `mod-organizations`, `mod-customers` and `mod-catalog`
  now declare `_i18n` in `dependencies` (status labels in the admin's language), and each module's
  bundle gains `adminSearch.*` keys in English and Polish.

- 4469ca2: `order.cancelled.v1` is emitted. It was declared in `OrderEvents` and documented, and nothing emitted it, so a subscriber written against it never ran. An order moved to `cancelled` is now announced as `order.cancelled.v1` after `order.status_changed.v1`, once the cancelling write has committed, whichever path cancelled it — an administrator, the customer, or `payments` / `shipments` through `orderStatusAnnouncePort`.

  The payload grows from `{ orderId }` to `orderId`, `organizationId`, `salesChannelId`, `from` (the status it was cancelled from), `actor`, `reason` and `businessId`. The event stays on the in-process event bus: outbound webhooks keep delivering a cancellation as `order.status_changed.v1` and do not offer `order.cancelled.v1`.

- 3acae57: Behaviour change for API clients of the order list's saved views (`/api/v1/admin/orders/list-views`).

  - Names are stored trimmed. One admin can no longer hold two saved views on the order list whose names differ only by letter case or surrounding spaces: `POST`, and a `PATCH` that changes a view's name, answer `409 ORDER_SAVED_VIEW_NAME_TAKEN` with a translated message (English and Polish). The rule binds the view's owner — a platform admin renaming a colleague's shared view is refused when the colleague already uses that name. Duplicates saved before this release are kept, and a `PATCH` that does not change the name is never refused for one.
  - Every item returned by `GET`, `POST` and `PATCH` carries two booleans computed for the caller: `ownedByCaller`, and `canModify` (the caller owns the view, or the view is shared and the caller is a platform admin).
  - A `PATCH` that changes nothing — an empty body, or every value as already stored — writes nothing and logs nothing; it answers `200` with the current view. It is still refused (`403`/`404`) to a caller who may not modify the view.
  - `PATCH` and `DELETE /api/v1/admin/orders/list-views/{id}` answer an `id` that is not a UUID with the same `404 NOT_FOUND` as a view that does not exist, instead of `500`.
  - All four routes answer `401 UNAUTHORIZED` when no admin session resolves, instead of acting under an empty owner id.
  - Who counts as a platform admin for saved views is now read from the request's tenant context (`mode === 'all'`: any role except `sales_representative`), as on the product and quote request lists. It fails closed: an admin whose reach cannot be resolved — no admin tenant scope composed, or no resolvable role — is no longer treated as a platform admin, so `canModify` is `false` on other admins' shared views and modifying or deleting one answers `403`.
  - When a platform admin changes or deletes another admin's view, the `orders` module logs one `info` record (`event: 'saved_view.updated' | 'saved_view.deleted'`, `list`, `viewId`, `ownerAdminUserId`, `actorAdminUserId`).

  `@endora-commerce/contracts` gains the `ERROR_CODES.ORDER_SAVED_VIEW_NAME_TAKEN` member.

- 882e88f: The order list's saved views now run on the admin kit's `SavedViewsControl` (#288).

  - Saving a view opens one in-app dialog that asks for the name and whether to share the view, instead of two browser prompts. The name is checked as it is submitted — empty, too long, containing characters that cannot be used, or already used by one of your own views — and a server refusal is shown inside the dialog with what you typed kept.
  - Deleting a view asks for confirmation in an in-app dialog that names the view and, for a shared view, warns that it disappears for every admin who can open the list. _Delete view_ is offered only for a view you may delete.
  - Both dialogs are keyboard-operable (focus moves into the dialog, stays there and returns to the control afterwards; Escape cancels) and translated in English and Polish. A shared view is announced as shared in the selector, in words rather than a star.
  - Loading a view saved without a sort applies the list's default sort (newest first) instead of failing.
  - Loading a view returns the list to its first page and clears the row selection, without first requesting the old page under the view's filters.

  `@endora-commerce/mod-i18n` drops the four `orders.views.*` keys the replaced component read; the control reads the `savedViews.*` keys added earlier in this feature.

### Patch Changes

- 519fecb: **Create order** shows **Items** and **Order summary** only once both the customer and the sales
  channel are chosen — the two inputs pricing needs; payment method, delivery method and addresses
  do not gate them. Until then one hint names what is missing. The summary still appears only after
  the first priced line. Clearing either field hides both sections without discarding the lines,
  which come back when the field is set again and still count as unsaved work for the
  leave-the-page prompt. A page opened with `customerAccountId` and `salesChannelId` in the query
  string shows **Items** at once.

  The `core` bundle gains `orderCreate.gate.missingCustomer`, `orderCreate.gate.missingChannel` and
  `orderCreate.gate.missingBoth` in English and Polish. No existing key changes.

- 34f97ae: An order is placed from the customer's basket of the order's sales channel
  (`specs/154-sales-channel-access/`, User Story 6). A basket recording another channel is refused
  with 422 `ORDER_SALES_CHANNEL_MISMATCH` inside the placement transaction, before anything is
  reserved or written, and the basket is kept. The total preview reads the basket of the previewed
  channel. Reorder seeds the basket of the storefront request's channel, and an operator's reorder
  the basket of the order's own channel; admin order creation and the API-key intake seed the
  basket of the channel the order is placed on.
- 248a9df: Declares the `ORDER_SALES_CHANNEL_MISMATCH` error code with English and Polish sentences, for
  order placement with a basket of another sales channel.
- edac0be: `POST /api/v1/admin/orders` now honours the sales channel the operator chose for the order.

  - A `salesChannelId` that names no sales channel is refused with `404 NOT_FOUND` before anything is written; the customer's basket is left as it was. It used to be accepted and the order was placed on the system-default channel.
  - The ordered products are checked against the assortment of the order's channel rather than the channel the admin request itself resolved (the system default, unless a channel header is sent). A product the chosen channel sells is now accepted even when the default channel does not sell it, and a product the chosen channel does not sell is refused with `404 PRODUCT_NOT_FOUND` even when the default channel sells it.

  `CartWritePort.addItem` accepts an optional `salesChannelId` in its input: the channel whose assortment decides whether the product may be added. Without it the request's resolved channel decides, as before. Buyer-facing cart, shopping-list and quick-order paths do not pass it and behave exactly as before.

- 7d2d00f: Order placement refuses a cart whose stored line prices are no longer current.

  `OrderService.placeOrder` asks `carts` (`cartPlacementApplyPort.findPriceDrift`) whether every
  line's stored unit price is still the price it may be ordered at for its current quantity,
  organization and the agreed quantity of a quote line. When one is not, the placement answers
  `409 CART_PRICE_CHANGED` with `details.lines` (`productId`, `variantId`, `quantity`,
  `previousUnitPrice`, `currentUnitPrice` — `null` when the line may no longer be ordered —
  and `currency`), writes nothing, and has the cart brought up to date, so placing again after
  reviewing the cart succeeds at the current prices.

- Updated dependencies [97d24cf]
- Updated dependencies [fcf4d09]
- Updated dependencies [09e72a3]
- Updated dependencies [70bb5e5]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [34f97ae]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [649fe8d]
- Updated dependencies [248a9df]
- Updated dependencies [b8adc7f]
- Updated dependencies [86a88fd]
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [2933bf0]
- Updated dependencies [edac0be]
- Updated dependencies [fe48d6d]
- Updated dependencies [a57515b]
- Updated dependencies [4f9daef]
- Updated dependencies [5865c59]
- Updated dependencies [7d2d00f]
- Updated dependencies [7d2d00f]
- Updated dependencies [31175b7]
- Updated dependencies [e9a92b9]
- Updated dependencies [d76291d]
- Updated dependencies [1525d86]
- Updated dependencies [ad55813]
- Updated dependencies [4e82450]
- Updated dependencies [ecd23de]
- Updated dependencies [0472475]
- Updated dependencies [dd9ab59]
- Updated dependencies [30c61d9]
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/admin-kit@0.107.0
  - @endora-commerce/contracts@0.107.0
  - @endora-commerce/mod-carts@0.107.0
  - @endora-commerce/platform@0.107.0
  - @endora-commerce/mod-invoices@0.107.0
  - @endora-commerce/email-components@0.107.0
  - @endora-commerce/mod-credit-limits@0.107.0
  - @endora-commerce/mod-inventory@0.107.0
  - @endora-commerce/mod-promotions@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0
  - @endora-commerce/admin-kit@0.106.0
  - @endora-commerce/mod-carts@0.106.0
  - @endora-commerce/mod-credit-limits@0.106.0
  - @endora-commerce/mod-inventory@0.106.0
  - @endora-commerce/mod-invoices@0.106.0
  - @endora-commerce/mod-promotions@0.106.0
  - @endora-commerce/email-components@0.106.0

## 0.105.0

### Minor Changes

- 31a2c0b: A custom field declares who reads its values, and customer-facing order and quote-request replies
  stop naming administrators. **Three breaking changes**, all described below.

  **Every custom-field definition has an `audience`: `customer` or `internal`.** Until now a
  definition had none, and whatever an administrator stored on an order or a quote request was
  answered to the customer (`GET /api/v1/orders`, `GET /api/v1/orders/:id`, the replies to placing
  and cancelling an order, `GET /api/v1/quote-requests/:id`) and to integrations
  (`/api/v1/external/orders`) as `customFieldValues`. An operator who modelled an internal note, a
  credit assessment or a risk flag as an order custom field was showing it to the buyer.

  - `internal` values are answered on admin routes only. `customer` values are also answered on
    the non-admin replies above. A stored value whose definition no longer exists is treated as
    internal. Admin replies are unchanged and carry every stored value.
  - **Existing definitions keep today's behaviour.** The migration
    `Migration20261010T090000CustomFieldsDefinitionAudience` adds
    `custom_field_definitions.audience` and sets every existing row to `customer`, so upgrading
    hides nothing. Review your definitions after upgrading and move to `internal` whatever was
    never meant to be shown.
  - **Breaking: a new definition is `internal` unless it says otherwise.**
    `POST /api/v1/admin/custom-fields/definitions` without `audience` used to create a field whose
    values the customer could read; it now creates one they cannot. Send `"audience": "customer"`
    to keep the old behaviour. `PATCH …/definitions/:id` accepts `audience` and leaves it alone
    when the key is absent. The same patch no longer resets a definition's `config` to `{}` when
    the body does not name it (`updateCustomFieldDefinitionSchema` carried the create default).
  - The definition screen (Custom Fields) shows the choice with an explanation, defaulting to
    internal, and lets the audience of an existing field be changed. Six keys join the module's
    `en` and `pl` bundles under `customFields.audience.*`.

  In `@endora-commerce/contracts`: new `customFieldAudienceSchema` / `CustomFieldAudience`;
  `customFieldDefinitionSchema` and `CustomFieldDefinitionRecord` gain a required `audience`;
  `createCustomFieldDefinitionSchema` defaults it to `internal`, so the inferred
  `CreateCustomFieldDefinitionRequest` — the input of `CustomFieldDefinitionApplyApi.applyCreate` —
  now requires it; and `CustomFieldValuePort` gains
  `projectForCustomer(entityType, bag)`, which returns only the keys a non-administrator may read.
  An implementation of that port must add the method. A host module that answers custom-field
  values to a non-administrator calls it in its serialiser; `mod-orders` and `mod-quote-requests`
  do. `mod-catalog` creates product attributes with `audience: 'customer'`; the audience is not
  consulted for product attributes, whose storefront visibility stays with the catalog's own flags.

  **Breaking: buyer-facing and external order replies no longer carry
  `placedOnBehalfByAdminUserId`.** It was the UUID of the administrator who placed the order for
  the customer, answered to the customer and to API-key callers. Those replies now carry
  `placedOnBehalf: boolean` instead. Admin order replies carry both. In `orderSchema`,
  `placedOnBehalf` is a new required key and `placedOnBehalfByAdminUserId` becomes optional
  (present on admin replies only). Replace `order.placedOnBehalfByAdminUserId !== null` with
  `order.placedOnBehalf` in a storefront or an integration; the reference storefront did not read
  the field.

  **Breaking: customer-facing replies carry no administrator identifier at all.** The same rule,
  applied to the other places it was broken:

  - Quote-request replies to a customer (`GET /api/v1/quote-requests/:id` and the replies to
    creating, patching, resubmitting a quote and to accepting or rejecting a revision) no longer
    carry `createdByAdminUserId` and `assignedAdminUserId`, and their `events[]` no longer carry
    `actorAdminUserId` (it was already always `null` there; the key is now absent).
    `actorRoleLabel` still says who acted.
  - Order-comment replies to a customer (`GET` and `POST /api/v1/orders/:id/comments`) no longer
    carry `authorAdminUserId`. A comment whose `authorCustomerAccountId` is `null` was written by
    staff.

  Admin replies are unchanged. In `quoteRequestSchema`, `quoteRequestEventSchema` and
  `orderCommentSchema` those four keys become optional (present on admin replies only). No boolean
  replaces them: the reference storefront declared the fields and read none of them.

  **Re-creating a deleted field.** Deleting a definition keeps its stored values. A
  `POST …/definitions` with `audience: "customer"` for a key that still has stored values is now
  refused with `409 CUSTOM_FIELD_DEFINITION_INVALID`, because it would answer those old values to
  customers at once. Create the field as `internal`, then change its audience. Product attributes
  (created through the catalog) are not affected.

  The definitions cache no longer stores a list that was read before an invalidation and arrived
  after it. A change of audience still takes up to 5 seconds to reach an API process that missed
  the invalidation message; the docs page says so.

  In `mod-orders`, `serializeOrder` is replaced by `serializeOrderForAdmin` and
  `serializeOrderForCustomer` (internal to the module).

- 8ca54eb: Delivery and payment methods are offered per sales channel, and the choice is enforced.

  The admin API already stored a channel assignment for each method, but nothing read it: the
  storefront listed every active method on every channel, the two admin screens offered no way to
  choose channels, and an order could be placed with any active method.

  **The rule.** An assignment is a restriction. A method assigned to one or more sales channels is
  offered in exactly those; a method assigned to **no** channel is offered in every channel. That
  differs from products on purpose — methods exist without an assignment as a matter of course (a
  module that ships its own method seeds it with none, and so does demo data), so "none" cannot mean
  "nowhere".

  **Upgrade note for an instance with more than one sales channel: review every method.** The new
  **Sales channels** column on `/delivery-methods` and `/payment-methods` shows where each one stands.

  - **Created in the admin so far** — assigned to the **default channel only** (the screens offered
    nothing else), and so gone from the other channels' checkouts until changed.
  - **Seeded by a gateway or carrier module under an earlier release, on an instance that had already
    been started** — also assigned to the **default channel only**: that release's seed bound the
    method to the default channel whenever it existed. They do not appear on other channels until an
    operator widens them.
  - **Seeded by a module from this release on** — assigned to **no channel**, and so offered on every
    channel, whenever the module is installed. The same holds for methods a module seeded under an
    earlier release during the instance's first setup, before its first start, and for demo data.

  Open each method and choose its channels, or untick all of them to offer it everywhere. No data is
  migrated: a method bound to the default channel by an earlier seed cannot be told apart from one an
  operator restricted on purpose, so none is widened automatically. An instance with a single sales
  channel is unaffected.

  **For authors of a gateway or carrier module.** `bindToDefaultChannel` is removed from
  `DeliveryMethodSeedApi` and `PaymentMethodSeedApi` (`@endora-commerce/mod-delivery-methods/ports`,
  `@endora-commerce/mod-payment-methods/ports`, and the seeders their `./install` subpaths create).
  An install hook that called it after `ensureMethodForAdapter` must delete the call, and needs no
  replacement: the seeded method is offered on every channel until an operator restricts it. Two
  things follow for a module that still calls it. Its **source** no longer compiles against this
  release. And a **build published earlier** does not fail at compile time at all: the seeder object
  simply has no such method, so the module's install hook throws a `TypeError` the first time it
  creates its method — on a new instance, or on any instance where the method's row does not exist
  yet. An instance that already has the row is unaffected, because the hook only calls the bind for a
  row it has just created. Such modules must therefore be re-released for this version. A module that must seed a method restricted to particular channels has
  no seam for that at install; restrict it in the admin.

  **Permissions.** Choosing a method's sales channels is part of configuring the method:
  `delivery_methods:write` / `payment_methods:write` is sufficient to assign, replace and clear them,
  and `sales_channels:write` is not required. The form reads its options from a route of the method
  module itself, `GET /api/v1/admin/{delivery,payment}-methods/sales-channels`, gated on that
  module's `:read` code, so an administrator who configures methods and does not administer sales
  channels can use the field.

  **A storefront must name the channel when it reads the two catalogues.** The reference storefront
  read `GET /api/v1/delivery-methods` and `GET /api/v1/payment-methods` with no `X-Sales-Channel`
  header; it forwards the header now, on the checkout and on the buyer's preferences page. A
  storefront created by an earlier release has the same omission in `lib/api/methods.ts`
  (`listDeliveryMethods` and `listPaymentMethods` take the request context as a required argument
  now) and, until it is changed, is answered with the default channel's methods on every channel;
  the steps are in _Upgrading an instance_.

  What changed, by package:

  - **`mod-delivery-methods`, `mod-payment-methods`** — `GET /api/v1/delivery-methods` and
    `GET /api/v1/payment-methods` list only the methods offered in the sales channel the request
    resolved. Both admin screens gain a **Sales channels** field in the form and a column in the
    list. `salesChannelIds` on `PUT /api/v1/admin/{delivery,payment}-methods/:code` now has three
    meanings: **omitted** leaves the assignment unchanged on an update and assigns a new method to
    the default channel (unchanged behaviour); **`[]`** removes every assignment, offering the method
    in every channel (it used to be ignored); a non-empty list replaces the assignment (unchanged).
    An id that names no sales channel is now refused with `400 VALIDATION_FAILED` and a
    `salesChannelIds` field error, before anything is written; it used to answer `500`. Channel
    changes made through these routes are audited with the acting administrator.
    The modules' sales-channel bridges are registered with `emptyMeansEveryChannel: true`.
  - **`mod-orders`** — placing an order and previewing its total refuse a delivery or payment method
    not offered in the order's sales channel: `400 VALIDATION_FAILED` with
    `details.code` `delivery_method_not_in_sales_channel` / `payment_method_not_in_sales_channel`.
    This covers `POST /api/v1/orders`, `POST /api/v1/orders/preview-total`, one-click buy, admin
    order creation and its preview, and the API-key order intake; the last three refuse before the
    customer's basket is touched. The admin order-creation form narrows its method lists to the
    chosen channel.
  - **`contracts`** — new `SalesChannelOptionSchema` / `SalesChannelOption`, the shape of the two
    channel-options routes. `DeliveryMethodReadPort` and `PaymentMethodReadPort` gain
    `isAvailableInChannel(id, salesChannelId): Promise<boolean>`. An implementation of either port
    outside this repository must add it.
  - **`platform`** — a sales-channel bridge registration may declare `emptyMeansEveryChannel`, and
    `SalesChannelMembershipPort` gains two methods that read it:
    `filterEntityIdsAvailableInChannel(channelId, entityType, entityIds)` — the ids bound to the
    channel, plus, for a declaring type only, the ids bound to none — and
    `clearChannelsForEntity(entityType, entityId, options?)`, refused with
    `ENTITY_WOULD_HAVE_ZERO_CHANNELS` for a type that does not declare it. Products keep the
    at-least-one-channel rule. An implementation of the port outside this repository must add both.
  - **`admin-kit`** — new `MethodSalesChannelsField`, `MethodSalesChannelsCell`,
    `useSalesChannelOptions(path, enabled)` and `salesChannelIdsToSubmit` on
    `@endora-commerce/admin-kit/components`.
  - **`mod-i18n`** — the `methodSalesChannels.*` strings of the `core` bundle, in English and Polish.
  - **`mod-quick-order`** — one-click buy is not offered when the buyer's default delivery or payment
    method is not offered in the sales channel of the request:
    `GET /api/v1/quick-order/one-click/eligibility` answers `{ enabled: false, reason: "missing_defaults" }`
    there, and `POST /api/v1/quick-order/one-click` refuses with `one_click_unavailable` without
    touching the basket.

- 27ab092: Order placement and order preview honour an Organization's delivery- and payment-method
  allow-lists (`PUT /api/v1/admin/organizations/:id/restrictions`) on every surface, as
  `GET /api/v1/delivery-methods` and `GET /api/v1/payment-methods` do.

  These requests answer **`400 VALIDATION_FAILED`** when the Organization the order is for has a
  non-empty allow-list that does not contain the chosen method:

  - `POST /api/v1/orders` and `POST /api/v1/orders/preview-total`
  - `POST /api/v1/admin/orders` and `POST /api/v1/admin/orders/preview`
  - `POST /api/v1/external/orders`
  - every other caller of `orderPlacementPort.placeOrder`

  `error.details.code` is `delivery_method_not_allowed_for_organization` (with `deliveryMethodId`) or
  `payment_method_not_allowed_for_organization` (with `paymentMethodId`). When both methods are
  outside the lists, the delivery method is the one reported. Nothing is written on a refusal — no
  order, no stock reservation, no payment — and the customer's basket is left as it was.

  - **The Organization** is the one the order is placed for: the signed-in buyer's, the one an API
    key is bound to, or the customer's when an administrator creates the order.
  - **An administrator is bound too.** An order created on a customer's behalf honours that
    customer's Organization allow-lists; there is no setting that exempts it. The create form lists
    every method, and the preview and the create answer the refusal above for one the Organization
    does not allow.
  - **An empty list is no restriction**, as before, and the two lists are independent.
  - **One-click buy** is unchanged: a default method the lists do not contain makes the buyer
    ineligible (`one_click_unavailable`, reason `missing_defaults`).

  What an integrator sees differently:

  - **Storefront and admin clients** receive the `400` above for a method outside the Organization's
    lists. Offer the methods `GET /api/v1/delivery-methods` and `GET /api/v1/payment-methods` return
    for the signed-in buyer, and handle the two `error.details.code` values.
  - **`POST /api/v1/external/orders`** answered `400 VALIDATION_FAILED` for such a method before, and
    still does. Three things about that answer are different:
    - `error.message` is _"The selected delivery method is not available to this Organization."_ or
      _"The selected payment method is not available to this Organization."_ (it ended _"… is not
      available for this order."_, and said _"shipping method"_), and `error.details` is present.
      Match on `error.details.code`.
    - when both methods are outside the lists, the refusal names the delivery method (it named the
      payment method);
    - when the allow-lists cannot be read, the request answers `500 INTERNAL` and places nothing.

- 335750c: A storefront order is recorded on the sales channel the request was made on.

  `POST /api/v1/orders` took the order's channel from the optional `salesChannelId` body field and
  fell back to the system-default channel, ignoring the channel the request itself resolved. A
  request that named its channel with `X-Sales-Channel`, as every other storefront request does, was
  therefore recorded on the default channel. The route now places the order on the channel the
  request resolved (`X-Sales-Channel`, `?salesChannel=`, the host map, else the system default).

  **The body field no longer chooses the channel.** Omitted, or equal to the resolved channel's id
  (in either letter case), the request is accepted as before. Naming a different channel — another
  one, one that does not exist, or one that is switched off — is refused with
  `422 VALIDATION_FAILED` and `details.code = "order_sales_channel_mismatch"`
  (`requestedSalesChannelId`, `resolvedSalesChannelId`), before anything is written. A client that
  sends `salesChannelId` should stop sending it and name its channel in `X-Sales-Channel`.

  **What changes on an instance with more than one sales channel.** New orders placed on a
  non-default channel's storefront record that channel instead of the default one, and everything
  read from an order's channel follows:

  - at placement: the minimum order value (`orders.min_order_value`), the candidate warehouses and
    the channel's fulfilment settings, the order-number prefix and suffix, and the extra
    confirmation recipients (`orders.confirmation_recipients`);
  - afterwards: the seller details and the number sequence of the order's invoices, the language and
    channel of its order, payment and shipment e-mails, whether it may be reordered
    (`orders.reorder_enabled`), and where it appears in the admin order list, per-channel reports and
    the channel's attribution count.

  Existing orders are not rewritten.

  **What changes on an instance with one sales channel.** One setting. A storefront order used to
  reach the minimum-order-value check with no channel at all, and a setting read with no channel
  answers its platform-wide value. It now arrives with the default channel's id, so a minimum order
  value (`orders.min_order_value`) set **for the default channel** — rather than for all channels —
  is enforced at checkout where it was not before. An instance that set it platform-wide, or not at
  all, sees no change. (The warehouses, the fulfilment settings and the order numbering were already
  read for the default channel on such an order.)

  **For authors of payment and shipping adapters.** `validateUseOnStorefront` (and `validateUseOnAdmin`
  for an impersonated checkout) now receives the order's channel id in `salesChannelId` on a
  storefront placement, where it received `null`. An adapter that treated `null` as "no channel
  configuration applies" will be asked about the real channel.

  **What is not reconciled, and is unchanged.** A basket is still created on the system-default
  channel whatever channel the buyer is shopping, and three things are still answered for the
  basket's channel rather than for the order's:

  - **assortment** — a product is checked against the channel of the request that added it to the
    basket, not against the order's channel, so an order can be recorded on a channel that does not
    sell one of its products;
  - **line prices** — resolved for the basket's channel;
  - **promotions** — evaluated for the basket's channel, at checkout exactly as in the cart, so a
    promotion restricted to a non-default channel does not yet apply to an order placed there.

  Until this change the order was recorded on the default channel too, so the three agreed with it;
  they can now differ from the order's channel on a multi-channel instance.

  **What this is not.** It makes an order's channel the request's channel; it does not bind a buyer
  to a channel. `X-Sales-Channel` and `?salesChannel=` are sent by whoever makes the request, and nothing restricts
  which channels a customer or an Organization may order on.

  Unchanged: admin order creation records the channel the operator chose, the API-key order intake
  records the key's bound channel, and one-click buy already used the resolved channel on the
  backend.

### Patch Changes

- 0184be5: An e-mail that was only written to the server log is no longer reported as sent. On an instance
  with no `SMTP_URL` the console mailer logs the message and used to answer `{ status: 'sent' }`,
  and the transactional e-mail service answered a constant `sent` of its own, so every module that
  records or reports a delivery recorded one that did not happen.

  **Breaking for a consumer of the two port types — three unions gain a member:**

  - `EmailMailerSendOutcome` gains `{ status: 'logged' }`. The console mailer answers it instead of
    `sent`; the SMTP mailer and `InMemoryMailer` still answer `sent`.
  - `TransactionalSendOutcome` gains `{ status: 'logged' }`, and `TransactionalEmailSender.send`
    passes the transport's `logged` on. A transport's `suppressed` (an already accepted message id)
    is still answered as `sent`, as before.
  - `emailDeliveryStatusSchema` / `EmailDeliveryStatus` gain `'logged'`, and
    `invoiceEmailNotSentReasonSchema` / `InvoiceEmailNotSentReason` gain `'logged'`.

  What to do: code with an exhaustive `switch` over one of these unions, or that passes
  `outcome.status` into a closed union of its own, stops compiling until it handles `logged`; code
  that reads `outcome.reason` after `outcome.status !== 'sent'` must narrow to
  `outcome.status === 'suppressed'` first, because `logged` carries no reason. Code that compares
  with `=== 'sent'` keeps compiling and now treats a logged message as not sent. `logged` is not a
  failure and there is nothing to retry: the same call would log the message again. An own
  implementation of `EmailMailerPort` or `TransactionalEmailSender` needs no change.

  What changes on an instance without a mail server:

  - `email_deliveries` rows are written with `status = 'logged'` instead of `'sent'`. The column is
    a plain `varchar(16)`, so there is no migration; rows written earlier keep `sent`.
  - The order, return, payment-status, shipment and invoice e-mail results answer
    `{ sent: false, reason: 'logged' }`, each with its usual "was not sent" log line. Issuing an
    invoice or re-sending its e-mail from the Admin UI says the e-mail was not sent because no mail
    server is configured, in English and Polish (`invoices.emailNotSent.logged`).
  - A CRM Event reminder is recorded as delivered to the bell alone — or as undeliverable when the
    bell is unavailable too — instead of "bell and e-mail".
  - `POST /api/v1/organizations/register` answers `emailVerificationSent: false` when the
    verification e-mail went through the in-code builder and was only logged.

  No setting, permission or migration changes.

- 8ee69de: The module documentation pages no longer list events that nothing emits. `orders` listed
  `order.cancelled.v1`, `payments` listed `payment.settled.v1` and `credit_limits` listed
  `credit_limit.reservation_released.v1` under "Events emitted"; none of the three has ever been
  emitted. A cancellation is announced as `order.status_changed.v1`, a settled payment as
  `payment.received.v1`, and releasing a credit reservation emits no event. The `payments` and
  `credit_limits` pages also say that their events are internal to the event bus and are not
  delivered to outbound webhooks.

  Documentation only: no event, API or behaviour changes.

- 34fe84f: A scheduled tick that finds nothing to do no longer writes a `tenant.escape_hatch` audit row. Four
  repeating jobs entered a system scope on every tick, and each entry is one row in
  `audit_log_entries` because ticks are further apart than the audit writer's ten-second aggregation
  window: the order follow-up sweep and the CRM event reminders (every 60 seconds, 1,440 rows a day
  each), the product feed stale-claim reaper and the price list status sweep (every 5 minutes, 288 a
  day each) — on an instance where none of them did anything.

  Each now asks first whether a pass would do anything, with a statement that runs outside any scope
  and returns one boolean and nothing else, and enters the system scope only when the answer is yes.
  A tick with work is recorded exactly as before. A question that fails counts as yes, so a failing
  probe can cost an audit row and never save one. Every probe goes through one helper,
  `anyRowExists` (`services/scheduled-work-probe.ts`, an identical file in each of the four modules),
  which builds the `select exists(…)` itself and returns a boolean, so a probe has no select list to
  widen. In `mod-orders`, `mod-crm` and `mod-product-feeds` the probe and the pass read the same
  statement of each condition, so the question cannot become narrower than the work. The rule is written down in
  `docs/docs/architecture/tenant-scoping.md` § _A scheduled tick with nothing to do enters no scope_.

  Not changed: the rows a process writes while it starts (`boot: …`), and the search reindex timer,
  which reads a setting before it can know whether it has work.

  For code that builds these consumers itself — inside 0.x, and nothing in the published surface of
  `@endora-commerce/platform` moves:

  - `mod-orders`: `TransitionEffectSweepDeps.effects` also needs `hasSweepWork`; new
    `OrderTransitionEffectService.hasSweepWork()` and `runTransitionEffectSweepTick()`.
  - `mod-crm`: `startEventReminders()` also takes `isPresent` and `hasWork`; new
    `EventReminderService.hasSweepWork()` and `runEventReminderJob()`.
  - `mod-product-feeds`: `createFeedReaperWorker(redis, hasWork, processor)` takes the question as its
    second argument; new `FeedRunReaperService.hasClaimedRuns()`, `runFeedReaperJob()` and
    `runFeedRunReaperTick()`.
  - `mod-price-lists`: new `PriceListStatusWorker.hasDueTransitions()` and `statusSweepTick()`.

- e308af9: `409 LIMIT_INSUFFICIENT` says the two amounts it is about. The refusal's English message carried
  them — "Available credit limit (500.5) is below order total (999.5)." — but the sentence a buyer
  actually receives, in English and in Polish, said only that the limit "does not cover this order".

  The error now carries `details`: `availableAmount` and `orderTotal` as two-decimal strings
  (`"500.50"`, `"999.50"`) and `currency` as the ISO 4217 code, and both sentences name them:
  "The available credit limit (500.50 PLN) does not cover this order (999.50 PLN). Reduce the order
  or choose a different payment method." Both amounts are the placing organization's own — the
  available amount is what `GET /api/v1/me/credit-limit` already answers the same buyer.

  The code and the status are unchanged; a client matching on either sees no difference. A client
  that compared the message text sees the longer sentence.

- c7dbfd1: `order.created.v1` and `promotion.used.v1` are emitted after the transaction that places the order
  has committed. They were emitted from inside it, and no placement path — storefront checkout,
  one-click buy, external order intake, an order an administrator creates — runs in an event scope
  that would have buffered them, so subscribers ran before the commit. A subscriber reading on a
  connection of its own could find no order, and a placement that failed after that point had
  already been announced: the webhook bridge had enqueued an `order.created.v1` delivery for an
  order that was then rolled back.

  A placement that fails now announces nothing. The payloads are unchanged. A caller that places an
  order inside an event scope of its own still has the events buffered until that scope ends.

- 6b2ba06: The order serialiser is typed by the published contract, and there is one of it.

  The function behind every order reply returned `Record<string, unknown>`, so the compiler held it to nothing, and it existed twice — once for the customer and admin routes and once, line for line, for `/api/v1/external/orders`. Both are now one `serializeOrder` whose return type is `Order` from `@endora-commerce/contracts`; the admin detail is typed as `AdminOrderDetail`. A field the contract does not declare, a required field that stops being emitted, or a value of the wrong type is a compile error instead of something a contract test may or may not meet.

  No reply changed: the two functions were identical apart from the buyer's `customerCancellable`, which the external surface never carried and still does not.

  The `Order` entity's `billingAddress.companyName` and `billingAddress.taxId` are now typed `string | undefined` rather than `string | null | undefined`. That is what placement — their only writer — has always stored, and what the published `addressSnapshotSchema` says. Code that reads them is unaffected; code that assigns `null` to either no longer compiles and should leave the key out instead.

- fd3f055: `409 STOCK_UNAVAILABLE` says which product and which quantity. The refusal's sentence was a
  placeholder — "Stock Unavailable." in English and "Błąd: stock unavailable." in Polish — while the
  message it replaced named only a product id, so a buyer with many lines was not told which one to
  change.

  The error now carries `details` — `productId`, `sku`, `productName` (the name the order line would
  have snapshotted) and `requestedQuantity` — and both sentences name them: "\"Example product\"
  (EXAMPLE-SIMPLE-001) is not available in the quantity ordered (5). Reduce the quantity or remove the
  product from the order."

  How many are left is deliberately **not** in `details`: the storefront shows an exact stock figure
  only in the `exact` stock display mode, and a refusal naming the available quantity would disclose
  it in the two modes that withhold it.

  The code and the status are unchanged; a client matching on either sees no difference.

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [1807ab0]
- Updated dependencies [202f0d9]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [79bd849]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [bdb823b]
- Updated dependencies [8ee69de]
- Updated dependencies [8d4440f]
- Updated dependencies [e308af9]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [82ca6dd]
- Updated dependencies [38e8818]
- Updated dependencies [fd3f055]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0
  - @endora-commerce/platform@0.105.0
  - @endora-commerce/admin-kit@0.105.0
  - @endora-commerce/mod-carts@0.105.0
  - @endora-commerce/mod-inventory@0.105.0
  - @endora-commerce/mod-credit-limits@0.105.0
  - @endora-commerce/mod-invoices@0.105.0
  - @endora-commerce/mod-promotions@0.105.0
  - @endora-commerce/email-components@0.105.0

## 0.104.0

### Minor Changes

- 32775d5: Two additive seams for other modules; an instance in which nobody uses them behaves as before.

  - **An opaque `origin` on an administrator-created order.** `POST /api/v1/admin/orders`
    accepts an optional `origin: { type, id }` and echoes it, unread, on `order.created.v1`. The
    key is absent from the event when the request carried none, so an existing subscriber sees
    the payload it always saw. For an order created with one, an outbound webhook subscribed to
    `order.created.v1` receives it too, since the webhook's payload is the event's. The value is
    not stored, not returned and not interpreted, and a storefront placement cannot set it.
    `OrderService.placeOrder` takes an optional third argument `{ origin? }`;
    `OrderPlacementPort` is unchanged.
  - **The create-order screen (`/orders/new`) can be opened by another screen**: it reads
    `originType`, `originId`, `organizationId`, `customerAccountId`, `salesChannelId` and
    `returnTo` from its query string. Opened without them it behaves as before.
  - **A new admin zone, `order.detail.after`**, mounted once at the end of the order screen,
    below its tabs, with `{ orderId }`. The module names no contributor; with nothing
    contributed the screen is unchanged.

- 85793d6: An order placed from an accepted quote request records it.

  `sourceQuoteRequestId` has been on the order's API shape and in `orders.source_quote_request_id`
  since the first release and was always `null`. It is now set when the order is placed from the
  basket a quote conversion seeded — and only after the quote request has been read back through
  `quoteRequestReadPort`:

  - it belongs to the **same organization** as the order;
  - it is still `Approved`;
  - **no other order records it already** — two people of one organization can each turn the same
    quote request into a basket, and the request's status only moves after the first order has
    committed, so placement asks its own table (behind a transaction-scoped advisory lock on the
    quote request's id, which makes two such placements take turns);
  - the basket still holds at least one of its lines, the same product and variant at the agreed
    unit price.

  When any of the four fails, the order is placed as usual and records nothing; the reason is
  logged at `warn`. No request body carries the field — the storefront, `POST
/api/v1/admin/orders` and the external order API cannot name a quote request. No route and no
  response shape changes; **a consumer that assumed the field is always `null` now sees a UUID**
  on such orders, in `GET /api/v1/orders/:id`, the admin order reads, the external API and
  `OrderRecord`.

  **A new non-binding edge**: `quote_requests` / `quoteRequestReadPort`, `degrades-without`. With
  the Quote Requests module switched off or not installed, orders are placed exactly as before
  and record no quote request.

  **Breaking for anyone composing the module by hand**: `OrdersModuleOptions` and
  `OrderServiceNeighbourPorts` gain a required accessor, `quoteRequestRead: () =>
QuoteRequestReadPort | null`. Return `null` to get the previous behaviour. The packaged
  composition supplies it.

### Patch Changes

- 7af6470: The Dictionary's Languages tab lists every ISO 639-1 language, each with the countries that use it.

  - **183 languages are seeded, inactive.** `mod-dictionaries` ships a static catalogue — code,
    English name, native name, text direction and ISO 3166-1 country codes — and its boot reconciler
    inserts the rows that are missing, so an existing installation receives them on its first boot
    after the upgrade. No migration and no new dependency. `en-US` and `pl-PL` stay the only active
    languages: the storefront registry, `GET /api/v1/i18n/config`, the catalogue's translation chains
    and the product feeds read the _active_ set and are unchanged. An operator activates a language on
    its row to start using it.
  - **Seeding never overwrites.** A language row that exists is left exactly as it is — label, sort
    order and activation included. A seeded row that is deleted returns on the next boot; leave it
    inactive instead. A language is linked only to countries the dictionary holds, never as the
    country's primary language, and a country added later is linked on the next boot.
  - **`LanguageSeedPort` gains `ensureSeeded(rows: readonly LanguageSeedRow[]): Promise<number>`**,
    and `@endora-commerce/contracts` exports `LanguageSeedRow`. It inserts every row whose `code` is
    missing with `is_active = false` and returns how many it inserted. An implementation of the port
    outside `mod-languages` has to add the method; a caller of `backfillNativeLabels` changes nothing.
  - **Admin.** The Countries column shows country-code chips instead of a count; the list is searchable
    by country, filterable by status and paged; translation completeness is requested for active
    languages only, and the translations panel offers active languages only (the backend already
    refused a label in an inactive one). `GET /api/v1/admin/dictionary/languages` builds its answer in
    two statements instead of one per language.
  - **A code that used to be unknown is now inactive.** A write naming a catalogue language that has
    not been activated — `de` on a sales channel, say — answers `409 DICTIONARY_ENTRY_INACTIVE` where
    it answered `409 DICTIONARY_ENTRY_NOT_FOUND`.
  - `mod-orders`: the order-status screen asks the dictionary for its full page of languages, so an
    active language cannot fall outside the first hundred rows.

- Updated dependencies [32775d5]
- Updated dependencies [2f95785]
- Updated dependencies [32775d5]
- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
- Updated dependencies [85793d6]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [7af6470]
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/mod-carts@0.104.0
  - @endora-commerce/mod-credit-limits@0.104.0
  - @endora-commerce/mod-inventory@0.104.0
  - @endora-commerce/mod-invoices@0.104.0
  - @endora-commerce/mod-promotions@0.104.0
  - @endora-commerce/platform@0.104.0
  - @endora-commerce/email-components@0.104.0

## 0.103.1

### Patch Changes

- Updated dependencies [7f6a4ba]
  - @endora-commerce/mod-inventory@0.103.1
  - @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/email-components@0.103.1
  - @endora-commerce/mod-carts@0.103.1
  - @endora-commerce/mod-credit-limits@0.103.1
  - @endora-commerce/mod-invoices@0.103.1
  - @endora-commerce/mod-promotions@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Minor Changes

- 9eb7ed9: An order transition and its follow-up work can no longer come apart.

  Cancelling an order releases its stock allocations and, for an order placed against a credit limit, its credit reservation; marking such an order paid releases the reservation. Those releases used to run after the new status had already been committed, so a release that failed or was refused left the order cancelled (or paid), answered the caller with an error, suppressed the status events — and could never be run again, because repeating the transition is a no-op.

  **What changes**
  - **A new table, `order_transition_effects`** (one migration, additive). The status, its audit entry and one row per release the transition owes are written in a single transaction, with the order row locked. The releases are attempted immediately afterwards, in the same request, so in the ordinary case nothing observable changes.
  - **A release that cannot complete is retried instead of failing the call.** A BullMQ sweep worker (queue `orders.transition_effects.sweep`, every 60 seconds, in processes that run queue consumers) retries outstanding releases with a back-off from one minute up to one hour, with no terminal failed state. From the fifth failure on, each failure is logged at `warn`.
  - **A switched-off module delays a release instead of losing or refusing it.** With `inventory` off, a cancelled order keeps its allocations and they are released within a minute of the module being switched back on. With `credit_limits` off, an order placed on credit can be cancelled or marked paid, and its reservation is released when the module returns.
  - **The status events are emitted after every committed transition**, whatever happened to the releases.

  **Behaviour a client may have relied on**
  - `POST /api/v1/admin/orders/:id/status`, `POST /api/v1/admin/orders/bulk/status` and `POST /api/v1/admin/orders/:id/payment-status` no longer answer `503 MODULE_DISABLED` or `500` after having moved the order. For an order placed on credit while `credit_limits` is off they now answer `200`; the bulk route lists such an order under `changed`, and an order under `skipped` has not moved.
  - The admin order responses carry an optional `pendingEffects` while a release is outstanding, and the admin order page shows a notice from it. No request, response, event or port shape that existed before changes.

  **After upgrading: run the repair's dry run once**

  Orders that an earlier version left cancelled or paid while still holding stock or credit have no follow-up row, so nothing releases them by itself. A new operator command finds them. Run it in the root of your instance:

  ```bash
  pnpm run cli orders transition-effects-repair           # lists, writes nothing
  pnpm run cli orders transition-effects-repair --apply   # releases
  ```

  In a checkout of the Endora Commerce repository the same command is `pnpm --filter backend run cli orders transition-effects-repair`. That form does nothing in an instance — the backend member there has another name, so pnpm prints `No projects matched the filters` and exits `0` — so a clean exit from it does not mean nothing is stranded.

  Read the list before applying it: a release changes reserved-stock counters and available credit. **The dry run cannot show whether a stock counter was already corrected by hand** for a listed order — its allocation row is still unreleased, so it is listed like any other, and applying it lowers the counter a second time. Leave such an order out with `--except=<order id>` (repeatable), or repair named orders only with `--order=<order id>`. The repair never runs on its own.

  A status route whose response cannot be read back after the commit answers `200` with the order's `id`, `businessId`, `status` and `paymentStatus` and `meta: { partial: true }`, rather than an error for a change that was applied. The shape is `orderCommittedWritePartialResponseSchema` in `@endora-commerce/contracts`; a client of the two admin status routes or of `POST /api/v1/orders/:id/cancel` should check `meta?.partial` before reading `data` as an order.

  **For a module author or a composition root**
  - `OrdersModuleOptions.transitionEffects` is a new **required** option of `commerceModule`: the `OrderTransitionEffectService` the module registers as `orderTransitionEffectService`. A root that builds `commerceModule` by hand must pass it; one that composes the module through `registerModule` needs no change.
  - `OrderTransitionService`'s fourth constructor argument is no longer a side-effects callback but that service, and a transition that owes a follow-up is refused when none was supplied.
  - The module resolves one more port, `creditLimitReadPort` of `credit_limits`, declared in its manifest as `degrades-without`: with `credit_limits` off, the repair command reports credit holdings as not examined.
  - `bullmq` joins the package's peer dependencies.

### Patch Changes

- 9b170e8: **Admin aggregates are narrowed to the organizations the administrator reaches.** The analytics
  summary, and the "in use" count shown beside each order status and each return status, are
  computed over organization-scoped data. They are now confined to the reader the way the lists
  beside them already are, so an administrator whose authority is a set of organizations — a sales
  representative — sees figures for those organizations only.
  - A platform administrator sees what they saw before.
  - An administrator confined to a set of organizations sees figures for those organizations, and
    one with no organization assigned sees none.
  - Analytics events that belong to no organization — anonymous storefront traffic — are counted
    for a platform administrator and are not visible to an administrator confined to a set of
    organizations.

  Upgrade to pick the change up; nothing in an instance has to be edited.

  `AnalyticsQueryService.summary` takes an optional second argument, the organization constraint to
  apply; it defaults to the one the ambient tenant context implies.

- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
- Updated dependencies [9eb7ed9]
- Updated dependencies [9eb7ed9]
- Updated dependencies [11c0962]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/email-components@0.103.0
  - @endora-commerce/platform@0.103.0
  - @endora-commerce/mod-credit-limits@0.103.0
  - @endora-commerce/mod-inventory@0.103.0
  - @endora-commerce/mod-carts@0.103.0
  - @endora-commerce/mod-invoices@0.103.0
  - @endora-commerce/mod-promotions@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [3f7f481]
- Updated dependencies [489a0b6]
- Updated dependencies [489a0b6]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [255b60b]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/mod-inventory@0.102.0
  - @endora-commerce/email-components@0.102.0
  - @endora-commerce/mod-invoices@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/mod-carts@0.102.0
  - @endora-commerce/mod-credit-limits@0.102.0
  - @endora-commerce/mod-promotions@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
  - @endora-commerce/mod-carts@0.101.1
  - @endora-commerce/mod-credit-limits@0.101.1
  - @endora-commerce/mod-inventory@0.101.1
  - @endora-commerce/mod-invoices@0.101.1
  - @endora-commerce/mod-promotions@0.101.1
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/admin-kit@0.101.1
  - @endora-commerce/contracts@0.101.1
  - @endora-commerce/email-components@0.101.1

## 0.101.0

### Patch Changes

- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/mod-carts@0.101.0
  - @endora-commerce/mod-credit-limits@0.101.0
  - @endora-commerce/mod-inventory@0.101.0
  - @endora-commerce/mod-invoices@0.101.0
  - @endora-commerce/mod-promotions@0.101.0
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0
  - @endora-commerce/email-components@0.101.0

## 0.100.2

### Patch Changes

- Updated dependencies [54c7417]
- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/mod-credit-limits@0.100.2
  - @endora-commerce/mod-carts@0.100.2
  - @endora-commerce/mod-inventory@0.100.2
  - @endora-commerce/mod-invoices@0.100.2
  - @endora-commerce/mod-promotions@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2
  - @endora-commerce/email-components@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/mod-carts@0.100.1
  - @endora-commerce/mod-credit-limits@0.100.1
  - @endora-commerce/mod-inventory@0.100.1
  - @endora-commerce/mod-invoices@0.100.1
  - @endora-commerce/mod-promotions@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1
  - @endora-commerce/email-components@0.100.1

## 0.10.8

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0
  - @endora-commerce/mod-carts@0.9.8
  - @endora-commerce/mod-credit-limits@0.9.8
  - @endora-commerce/mod-inventory@0.12.7
  - @endora-commerce/mod-invoices@0.11.1
  - @endora-commerce/mod-promotions@0.10.8

## 0.10.7

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [922d0c3]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [a12d4bf]
- Updated dependencies [9ef7f4b]
- Updated dependencies [9ef7f4b]
- Updated dependencies [6738f35]
- Updated dependencies [170cd2f]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0
  - @endora-commerce/mod-invoices@0.11.0
  - @endora-commerce/admin-kit@0.9.7
  - @endora-commerce/mod-carts@0.9.7
  - @endora-commerce/mod-credit-limits@0.9.7
  - @endora-commerce/mod-inventory@0.12.6
  - @endora-commerce/mod-promotions@0.10.7
  - @endora-commerce/platform@0.13.3

## 0.10.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/mod-carts@0.9.6
  - @endora-commerce/mod-credit-limits@0.9.6
  - @endora-commerce/mod-inventory@0.12.5
  - @endora-commerce/mod-invoices@0.10.5
  - @endora-commerce/mod-promotions@0.10.6
  - @endora-commerce/platform@0.13.2

## 0.10.5

### Patch Changes

- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [e915c1e]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [67dfca3]
- Updated dependencies [f89d305]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0
  - @endora-commerce/mod-inventory@0.12.4
  - @endora-commerce/admin-kit@0.9.5
  - @endora-commerce/email-components@0.9.5
  - @endora-commerce/mod-carts@0.9.5
  - @endora-commerce/mod-credit-limits@0.9.5
  - @endora-commerce/mod-invoices@0.10.4
  - @endora-commerce/mod-promotions@0.10.5
  - @endora-commerce/platform@0.13.1

## 0.10.4

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [e67a074]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0
  - @endora-commerce/platform@0.13.0
  - @endora-commerce/admin-kit@0.9.4
  - @endora-commerce/mod-carts@0.9.4
  - @endora-commerce/mod-credit-limits@0.9.4
  - @endora-commerce/mod-inventory@0.12.3
  - @endora-commerce/mod-invoices@0.10.3
  - @endora-commerce/mod-promotions@0.10.4

## 0.10.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3
  - @endora-commerce/mod-carts@0.9.3
  - @endora-commerce/mod-credit-limits@0.9.3
  - @endora-commerce/mod-inventory@0.12.2
  - @endora-commerce/mod-invoices@0.10.2
  - @endora-commerce/mod-promotions@0.10.3

## 0.10.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2
  - @endora-commerce/mod-carts@0.9.2
  - @endora-commerce/mod-credit-limits@0.9.2
  - @endora-commerce/mod-inventory@0.12.1
  - @endora-commerce/mod-invoices@0.10.1
  - @endora-commerce/mod-promotions@0.10.2

## 0.10.1

### Patch Changes

- 8f61a6b: Every published package now ships its own `LICENSE` and `README.md`.

  npm force-includes a file named `LICENSE` into the tarball exactly as it does `README.md`,
  whatever `files` says, so the text has to be in the package directory and not only at the
  repository root — `LICENSE-COMMERCIAL.md` states that rule and, until this release, no package
  obeyed it. Measured on `master`: **0** of the 82 publishable packages carried a `LICENSE` and
  **14** carried a `README.md`, so every tarball shipped without licence text and 68 registry
  pages would have rendered empty.

  Both files are **generated**, by `pnpm --filter backend run manifests:generate`, and refused
  when stale by `manifests:check` in the `quality` job:
  - the `LICENSE` is the repository's root `LICENSE`, copied verbatim — the same single source
    the `license: MIT` field is already rendered from. A package that declares a licence of its
    own in the `SEE LICENSE IN <file>` form is skipped and keeps the file it names.
  - the `README.md` is rendered from what the package's own manifest declares: its description,
    its module id where it has one, every published subpath with what that layer holds, its peer
    dependencies with the optional ones marked, the locales its `i18n/` carries and what the
    tarball ships. A `README.md` **without** the generated marker on its first line is a human's
    and is never rewritten — the fourteen that existed are untouched.

  Five module packages also get their npm description back. `@endora-commerce/mod-blog`,
  `mod-credit-limits`, `mod-dhl-parcel`, `mod-google-analytics` and `mod-quote-requests` carried
  the note written when they were moved out of `backend/src/modules` — _"the first module to
  leave backend/src/modules … the manifest id stays identity of record"_ — as the sentence a
  registry shows under the package name. Each now carries the sentence its own module manifest
  declares, which is where `descriptionFor` seeds one from in the first place.

  No API changes, no new dependency, no behaviour change: what moves is what the tarball carries
  and what a package page says.

- Updated dependencies [4915024]
- Updated dependencies [8f61a6b]
- Updated dependencies [6b2ed26]
- Updated dependencies [55fc950]
  - @endora-commerce/contracts@0.12.0
  - @endora-commerce/mod-invoices@0.10.0
  - @endora-commerce/mod-inventory@0.12.0
  - @endora-commerce/admin-kit@0.9.1
  - @endora-commerce/email-components@0.9.1
  - @endora-commerce/mod-carts@0.9.1
  - @endora-commerce/mod-credit-limits@0.9.1
  - @endora-commerce/mod-promotions@0.10.1
  - @endora-commerce/platform@0.11.1

## 0.10.0

### Minor Changes

- 0eeb9b5: Require Node >= 22.18.0.

  The previous floor was 22.17.0, which MikroORM 7 sets. 22.18.0 is the first release that
  strips TypeScript types without a flag, and that is what loads a deployment's overlay module:
  in a scaffolded instance `apps/` is outside every compiled member, so the unit the platform
  `import()`s is the client's own `.ts`. On 22.17.x that import throws
  `ERR_UNKNOWN_FILE_EXTENSION` and the process dies before it listens. Emitting a `.js` beside
  the client's source was measured and refused — the overlay loader resolves `.js` before `.ts`
  while the divergence derivation admits both, so the sibling doubles every seam site in the
  report.

  Derived by probing 22.17.0, 22.17.1, 22.18.0 and 22.19.0 against a `.ts` module imported with
  no flag; 22.18.0 is the lowest that loads it.

  If you run 22.17.x, upgrade to 22.18 or later. Nothing else in these packages changed.

### Patch Changes

- Updated dependencies [c7b3512]
- Updated dependencies [c9a64de]
- Updated dependencies [0eeb9b5]
  - @endora-commerce/platform@0.11.0
  - @endora-commerce/admin-kit@0.9.0
  - @endora-commerce/contracts@0.11.0
  - @endora-commerce/email-components@0.9.0
  - @endora-commerce/mod-carts@0.9.0
  - @endora-commerce/mod-credit-limits@0.9.0
  - @endora-commerce/mod-inventory@0.11.0
  - @endora-commerce/mod-invoices@0.9.0
  - @endora-commerce/mod-promotions@0.10.0

## 0.9.1

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5f64f59]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/mod-inventory@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/mod-carts@0.8.2
  - @endora-commerce/mod-credit-limits@0.8.2
  - @endora-commerce/mod-invoices@0.8.2
  - @endora-commerce/mod-promotions@0.9.1
  - @endora-commerce/admin-kit@0.8.2

## 0.9.0

### Minor Changes

- b9169a9: `orders` resolves the three registries it reads from `payment_methods` and
  `delivery_methods` per read, behind the presence probe its `degrades-without`
  declarations already promise (D-228).

  `OrdersModuleOptions`' `paymentAdapterRegistry`, `shippingAdapterRegistry` and
  `paymentOrderStatusRegistry` now return `T | null`, and `OrderService`'s
  `paymentDeps` takes the three as accessors rather than as values. A consumer
  composing the module through `registerModule` is unaffected; a consumer
  constructing `OrderService` directly passes `paymentAdapters: () => registry`
  where it passed `paymentAdapters: registry`.

  The plugin body no longer invokes the accessors. It ran under `avvio` while
  routes were being registered, so the container was asked before any request
  existed: a composition that never installed the owner threw
  `AwilixResolutionError` instead of degrading, and the one answer it did get was
  frozen for the life of the process, leaving placement dispatching through a
  table an operator had switched off.

- 8e86e55: Eleven container names a module read and nothing defaulted are now defaulted by
  the module that reads them, so a composition that contributes nothing can
  resolve every one of them.

  `@endora-commerce/platform` — `composeApp` registers two more names:
  `customerOrganizationIdResolver`, the tenth actor-shaped name, whose value
  expression reads `request.actor` and nothing else; and `newsletterTokenSecret`,
  the resolved `NEWSLETTER_TOKEN_SECRET`.

  `@endora-commerce/mod-newsletter` — `newsletterModule`'s `defaultChannelId`
  option becomes `resolveDefaultChannelId: () => Promise<string | null>`. A
  consumer composing the module through `registerModule` is unaffected; a consumer
  calling `newsletterModule` directly passes `async () => null` where it passed
  `null`. The `NewsletterBridge` interface is removed — the module reads its nine
  members itself.

  `mod-catalog`, `mod-customers`, `mod-ksef`, `mod-orders`, `mod-quote-requests` —
  each registers the names it reads. No published shape changes; a composition
  that contributes one of them still overrides the default, which is what the
  contribution window is for.

  `mod-catalog`, `mod-customers` and `mod-orders` declare new manifest edges for
  ports they now resolve themselves: `catalog` -> `search:searchReindexPort`,
  `customers` -> `admin_roles`, `orders` -> `admin_users` and `admin_roles`. Every
  one of those owners declares `activation.nonDeactivatable`, so no operator loses
  an activation control.

### Patch Changes

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [e6f053a]
- Updated dependencies [6c8d958]
- Updated dependencies [30430d1]
- Updated dependencies [6bd9ae9]
- Updated dependencies [c1d281f]
- Updated dependencies [02838b7]
- Updated dependencies [bd596a9]
- Updated dependencies [def780b]
- Updated dependencies [97f9233]
- Updated dependencies [8e86e55]
- Updated dependencies [2fe0b8d]
- Updated dependencies [ee80d6b]
- Updated dependencies [52c2bfd]
  - @endora-commerce/platform@0.9.0
  - @endora-commerce/contracts@0.9.0
  - @endora-commerce/mod-inventory@0.9.0
  - @endora-commerce/mod-promotions@0.9.0
  - @endora-commerce/mod-carts@0.8.1
  - @endora-commerce/mod-credit-limits@0.8.1
  - @endora-commerce/mod-invoices@0.8.1
  - @endora-commerce/admin-kit@0.8.1

## 0.8.0

### Minor Changes

- e27bf6c: Every package that ships scannable UI now publishes its own Tailwind `@source`
  declarations at a new `./tailwind.css` subpath.

  A host compiling this package's utility classes no longer has to know where the
  package's sources are. Import the subpath from the stylesheet that builds your
  admin, and the package names its own layers:

  ```css
  @import 'tailwindcss';
  @import '@endora-commerce/mod-blog/tailwind.css';
  ```

  `@source` resolves relative to the stylesheet that declares it, so the paths hold
  wherever the package is installed. The file is generated from the package's layer
  inventory, ships in the tarball beside `package.json`, and its `dist` line is the one
  that matters to you — the `src` line beside it is inert in a published package and
  exists so that a checkout of this repository keeps scanning source in `dev`.

  **Nothing is removed or renamed**: every existing subpath resolves exactly as before.
  What is new is the obligation on the _host_ side, and it is a build error rather than a
  silent one. Before this, a host reached these packages with a glob over the monorepo
  (`@source "../../packages/**"`), which named a directory no installed tree has —
  and Tailwind reports nothing at all about a source that matches nothing, so such a host
  built green and rendered every screen unstyled. A host that now names a package that is
  not installed gets `Can't resolve`, and one whose tarball omits the file gets
  `ERR_PACKAGE_PATH_NOT_EXPORTED`.

  `@endora-commerce/cms-components` deliberately does **not** publish this subpath. It
  ships a finished, prefixed stylesheet at `./styles.css` and must not also be scanned by
  its host.

### Patch Changes

- Updated dependencies [16a9a6d]
- Updated dependencies [5394b8f]
- Updated dependencies [0c9a799]
- Updated dependencies [e20276c]
- Updated dependencies [9f7591b]
- Updated dependencies [142fcdd]
- Updated dependencies [eb01958]
- Updated dependencies [4eeb5cd]
- Updated dependencies [a6a9d30]
- Updated dependencies [016524f]
- Updated dependencies [6e037cd]
- Updated dependencies [fb2659a]
- Updated dependencies [9eb0cb6]
- Updated dependencies [7e80824]
- Updated dependencies [e1748da]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [6521134]
- Updated dependencies [a2d2fb0]
- Updated dependencies [089d2d4]
- Updated dependencies [142fcdd]
- Updated dependencies [e83be80]
- Updated dependencies [74a4797]
- Updated dependencies [9a5d4d2]
- Updated dependencies [a655909]
- Updated dependencies [1beac89]
- Updated dependencies [7fb0567]
- Updated dependencies [304f6d8]
- Updated dependencies [db1ec0b]
- Updated dependencies [f7147b0]
- Updated dependencies [72013ed]
- Updated dependencies [e27bf6c]
- Updated dependencies [ec09593]
- Updated dependencies [dcface9]
- Updated dependencies [40e6e96]
- Updated dependencies [d321c67]
- Updated dependencies [03dec57]
- Updated dependencies [8249bb7]
- Updated dependencies [5ba2e97]
- Updated dependencies [0222f04]
- Updated dependencies [0ab2044]
  - @endora-commerce/admin-kit@0.8.0
  - @endora-commerce/contracts@0.8.0
  - @endora-commerce/platform@0.8.0
  - @endora-commerce/mod-credit-limits@0.8.0
  - @endora-commerce/mod-inventory@0.8.0
  - @endora-commerce/mod-invoices@0.8.0
  - @endora-commerce/email-components@0.8.0
  - @endora-commerce/mod-carts@0.8.0
  - @endora-commerce/mod-promotions@0.8.0

## 0.7.0

### Major Changes

- fd75757: `POST /api/v1/orders/:id/cancel` refuses with `ORDER_NOT_CANCELLABLE`, and the
  refusal is translated.

  `CustomerOrderCancellationService.cancelByCustomer` answered
  `409 VALIDATION_FAILED` when the buyer may not cancel the order. It now answers
  `409 ORDER_NOT_CANCELLABLE`, which is what
  `specs/001-b2b-platform-foundation/contracts/orders.contract.md` has specified
  for this route all along.

  **If you branch on the code**, this is the change to make:

  ```diff
   const res = await cancelOrder(orderId);
   if (res.status === 409) {
  -  if (res.body.error.code === 'VALIDATION_FAILED') showCannotCancel();
  +  if (res.body.error.code === 'ORDER_NOT_CANCELLABLE') showCannotCancel();
   }
  ```

  The status is unchanged, so a client that reads only the status needs nothing.
  The other 409 this route can answer is unchanged too: `INVALID_TRANSITION`,
  raised when the buyer _may_ cancel and the configured status graph refuses the
  move anyway, is a different condition and keeps its own code.

  **The reason this is worth a release note rather than a tidy-up.**
  `VALIDATION_FAILED` is the one code `localizeErrorEnvelope` returns _before_
  translating — deliberately, because the code is overloaded and several services
  carry machine-readable tokens in its message. So the refusal was served as the
  raise site's hard-coded English to every buyer, in every language, while
  `errors.ORDER_NOT_CANCELLABLE` sat written and translated in this package's own
  `i18n/en.json` and `i18n/pl.json`, unreachable. A buyer asking for Polish now
  gets _"Tego zamówienia nie można już anulować."_; the English sentence is the
  bundle's, not the service's, and the message written at the raise site is only
  the fallback the envelope substitutes when no bundle answers.

  The module's `errorCodes` declaration is not in this change and is not needed
  by it: feature 090's `orders` migration declares both codes this package owns,
  and `ORDER_NOT_CANCELLABLE` routes here through `@endora-commerce/mod-i18n`
  either way — by the declaration once it is composed, and by the `ORDER_*` prefix
  chain before that. The sentence was reachable all along; nothing raised the code
  that reaches it.

- 5253b3e: Four promise-form `catch`es stop swallowing `ModuleDisabledError`. Each is a call that
  answered "there is nothing here" for a capability the operator had switched off, and each
  therefore has a new contract for its caller.

  **Breaking — `OrderConfirmationService.resolveAdditional(organizationId, salesChannelId)`.**
  It documented "invalid or empty entries are dropped, never fatal" and returned `[]` for any
  failure of the organisation read, which goes through `organizationDetailsPort`. It now
  rejects with `ModuleDisabledError` when `organizations` is absent and still returns `[]` for
  every other failure.

      // before — an order confirmed with the buyer as its only recipient
      const extra = await confirmation.resolveAdditional(orgId, channelId);

      // after — the caller decides, because it can now tell the two apart
      let extra: string[];
      try {
        extra = await confirmation.resolveAdditional(orgId, channelId);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        throw error;
      }

  **Breaking — `resolveEmbedderConfig(settings, channelId, credentials)`.** It returned the
  empty config, which every caller reads as "LLM search is not configured", for an absent
  `credentials` module as well as for an unset reference. It now rejects with
  `ModuleDisabledError` for the first and still returns the empty config for the second.

  **Breaking — `LlmProviderFactory.capability()` and `.resolve()`.** `capability()` reported
  `not_configured` and `resolve()` threw `AssistantNotConfigured` when `credentials` was
  absent, sending the operator to configure a credential that was already configured. Both now
  let `ModuleDisabledError` through.

  **Breaking — `DeliveryConfigService.remove(productFeedId)`.** The credential cleanup after
  the configuration delete absorbed everything. It now rejects with `ModuleDisabledError` when
  `credentials` is absent — the configuration row is gone and its secret is not, and a retry
  cannot reach the secret because the code that named it went with the row. A credential that
  is merely already gone is still tolerated.

  `@endora-commerce/mod-pim-pimcore` is a rename with no API surface: one file-scoped `worker`
  binding becomes `deliveryWorker`.

### Minor Changes

- 543151a: `catalog` and `orders` ship their admin screens, and one icon name joins the allowlist.

  **`@endora-commerce/mod-catalog` gains an `./admin` subpath and `@endora-commerce/mod-orders`
  gains routes and nav on the one it had.** `catalog`'s new entry point exports `contributions`
  with eight `routes` and six `nav` declarations — the product roster and editor, the category
  tree, the attribute and attribute-set registries, the attachment types and the two
  bulk-operation screens. `orders`' entry point exported `contributions` with a `zones` array and
  nothing else since P4d; it now declares four routes and three nav entries beside it. A consumer
  that composes either package's `./admin` gets those screens without editing an application file.

  **`@endora-commerce/mod-catalog` declares three new manifest actions**: `open-products`,
  `open-categories` and `open-attributes`, each with the destination, permission code and keywords
  the admin's hand-written palette row carried, and with the labels and descriptions those rows
  rendered. `@endora-commerce/mod-orders`' manifest is unchanged — its palette row duplicated the
  `open-orders` action it had declared all along.

  **`@endora-commerce/contracts` adds `'ClipboardCheck'` to `KnownIconNameSchema`** and
  `@endora-commerce/admin-kit` adds the matching entry to `resolveIcon`'s map. A module
  declaration names its icon rather than importing it, and `orders`' three sidebar rows render
  that glyph.

  **Breaking for a consumer that imports these two modules' screens from the admin application.**
  Twenty-seven files moved out of `admin/src/modules/{catalog,orders}/` and four re-export shims
  were deleted with them:
  - `admin/src/modules/catalog/components/ProductPicker` — import `ProductPicker` from
    `@endora-commerce/admin-kit/components`.
  - `admin/src/modules/orders/Section` — import `Section` from `@endora-commerce/admin-kit/ui`.
  - `admin/src/modules/orders/StatusTransitionGraph` — import `StatusTransitionGraph` from
    `@endora-commerce/admin-kit/components`.
  - `admin/src/modules/orders/orderStatusColor` — `ORDER_STATUS_COLOR_PRESETS` and
    `ORDER_STATUS_DEFAULT_COLOR` are `@endora-commerce/contracts`'; `readableTextColor` and
    `statusBadgeStyle` (which that file also re-exported as `orderStatusBadgeStyle`) are
    `@endora-commerce/admin-kit/lib`'s.

  **`@endora-commerce/mod-i18n` drops fifteen keys** — nine `appShell.nav.*`, four
  `appShell.palette.sub.*`, `appShell.nav.quickOrder` and `appShell.crumb.detail` — from the
  shared bundle in both shipped languages, nothing rendering them any more. Their replacements are
  module-relative keys in `@endora-commerce/mod-catalog`'s and `@endora-commerce/mod-orders`' own
  bundles.

  **One route tightens.** `/orders/new` was declared by the admin application and therefore
  ungated, while the sidebar row that advertised it carried `orders:write`; the route is
  `@endora-commerce/mod-orders`' own now and takes that code. A read-only operator who could
  previously open an order-entry form whose save would refuse now meets the admin's not-found
  treatment instead.

- 9b2a43e: Added the `order.entry.tabs` admin zone, and `<RouteTabsZone>` — the renderer that makes a
  zone a tab strip.

  `@endora-commerce/contracts` gains the enum member `'order.entry.tabs'` and the props type
  `OrderEntryTabsZoneProps`, which is empty: the contributions _are_ the tabs, so the mount has
  no identifier to pass. `AdminZonePropsMap` gains the matching entry, so a host writing
  `<RouteTabsZone name="order.entry.tabs" props={{}} />` is type-checked against it exactly as
  an `<AdminZone>` mount is.

  `@endora-commerce/admin-kit` gains two exports:
  - `RouteTabsZone` on `./zones` — `{ name, props, className? }`. It renders the strip chrome
    and delegates the contributions to `<AdminZone>`, so the lazy-component cache, the
    per-contributor error boundary and the `weight` ordering are unchanged. **It renders
    nothing at all when fewer than two contributions survive presence and permission**: one tab
    is not a choice. The floor is a constant rather than a prop, deliberately — two is a
    property of tab strips, and a `minimum` prop would let a caller ask for the thing the rule
    refuses.
  - `RouteTabLink` on `./ui` — `{ to, label }`, the tab a contribution renders. It decides its
    own selected state, because in a contributed strip no component sees the whole set. That
    costs `RouteTabs`' _longest-wins_ tie-break: two contributed tabs whose paths are prefixes
    of one another would both read as selected. `RouteTabs` itself is unchanged and is still
    the primitive to use whenever one component knows every tab.

  `@endora-commerce/mod-orders` gains an `./admin` subpath — its first — contributing the
  _Standard order_ tab at weight 100. `@endora-commerce/mod-quick-order` gains the _Quick
  order_ tab at weight 200. Both are gated on `orders:write`, which is the code their routes
  enforce. Each label now ships in its own module's bundle
  (`orderEntry.tab.standard`, `orderEntry.tab.quick`) instead of the shared `core` one.

  **If you were rendering `OrderEntryTabs` from the admin application**, it is gone. It knew
  both module ids and both routes and belonged to neither module; mount the zone instead:

  ```diff
  -import { OrderEntryTabs } from '@/components/OrderEntryTabs';
  -<OrderEntryTabs />
  +import { RouteTabsZone } from '@endora-commerce/admin-kit/zones';
  +<RouteTabsZone name="order.entry.tabs" props={{}} className="mb-4" />
  ```

- 49164fb: `OrderRecord` gains `shippingAdapterData?: Record<string, unknown> | null`, and
  `orderReadPort` projects it.

  The adapter-specific shipping envelope captured at placement (feature 068). Opaque on the
  record on purpose: only the delivery method's own `ShippingAdapter` knows its shape, and
  the reader that needs it is that same adapter reading back what it wrote. It is published
  so a carrier module can read the order it is shipping over `OrderReadPort` instead of
  importing `orders`' entity.

  Additive: no existing field moves and no caller has to change.

- e41284d: `orders` and `payments` are module packages. Each publishes a root export (its
  manifest) and `./backend` (`registerModule` plus its `entities` array);
  `mod-orders` also publishes `./migrations` and a type-only `./ports`.

  **`mod-payments` publishes no `./ports`, and the interface you are looking for is
  on `mod-orders`.** `PaymentPlacementApplyPort` and `PaymentOpened` are declared by
  `@endora-commerce/mod-orders/ports` even though `payments` is what implements and
  registers them:

  ```diff
  -import type { PaymentPlacementApplyPort } from '@endora-commerce/mod-payments/ports';
  +import type { PaymentPlacementApplyPort } from '@endora-commerce/mod-orders/ports';
  ```

  The reason is structural rather than stylistic, and it is worth knowing if you are
  writing a module of your own that pairs with another. The two modules reach each
  other — order placement opens a payment row inside the order's transaction, and a
  gateway settlement stamps the order's payment status inside the payment's — so
  only one of the two npm edges can exist: a mutual devDependency between two module
  packages is a build **deadlock** rather than a race, because every package build
  sets `noEmitOnError`, so the side that loses emits nothing and the side that would
  have won never gets the `.d.ts` it is waiting for. The declaration therefore goes
  to the module the other names in its manifest `dependencies` — here `orders`,
  because `payments` declares it — which is the direction that adds no claim the
  manifest does not already make.

  Nothing about the seam itself changed: the container name is still
  `paymentPlacementApplyPort`, `payments` still provides it with a typed
  `providePort<T>` and still names it at its `implements` clause, and the
  `payments.order_id -> orders.id` foreign key that makes the call co-transactional
  is untouched. Resolve it exactly as before:

  ```ts
  const placement = lazyPort<PaymentPlacementApplyPort>(ctx, 'paymentPlacementApplyPort');
  ```

  `OrderPaymentStatusApplyPort` is on `@endora-commerce/mod-orders/ports` too, where
  it has always been, and is `orders`' own.

- 7af67c0: Declared as `peerDependencies` the packages these seven already publish types from (D-181).

  Each of them emits a `.d.ts` that imports a specifier its manifest declared only as a
  `devDependency`, which a consumer's install does not resolve. The consequence is silent:
  the type becomes `any`, and under `skipLibCheck: true` — what `tsc --init` writes — there
  is **no diagnostic at all**. Measured on `@endora-commerce/mod-catalog` with
  `@endora-commerce/mod-custom-fields` not installed: the exported
  `CatalogCradle.customFieldDefinitionService` typed as `any`, clean compile; with it
  installed, the correct `CustomFieldDefinitionApplyApi` and a refused assignment.

  Eleven peers, in two shapes:
  - **A published port interface of another module package** — `mod-catalog` →
    `mod-custom-fields`, `mod-customer-accounts` → `mod-organizations`, `mod-orders` →
    `mod-carts` / `mod-credit-limits` / `mod-inventory` / `mod-invoices` / `mod-promotions`,
    `mod-payments` → `mod-orders`. All are `import type … from '<pkg>/ports'` and all appear
    in the emitted declarations, so a consumer type-checking the package resolves them.
  - **A `@types/*` companion whose library reaches the declarations** — `@types/pdfmake`
    for `mod-invoices` and `mod-comparisons` (`pdfmake/interfaces.js` has no types without
    it), `@types/ssh2-sftp-client` for `mod-product-feeds`.

  **If you install one of these packages**, its peers are now install-time requirements
  rather than something your own tree happened to provide. `@types/nodemailer` and
  `@types/web-push` are deliberately _not_ among them: their libraries are imported inside
  function bodies and reach no published signature. Neither is `@types/react` or any other
  types package that contributes global declarations — those exist once in a program by
  construction, and forcing our copy is a conflict you could not fix.

  `minor` rather than `major`: nothing here changes an exported symbol or a call, and the
  requirement is one a consumer that type-checks these packages already had to satisfy for
  the types to mean anything. It is more than a patch because a resolver that was silently
  succeeding will now report an unmet peer.

- afedd32: Six modules declare the Page Builder blocks they own — all 74 of them.

  Each package's exported `manifest` gains `blocks` and `blockCategories`, and each
  ships the `blocks.<local>.label`, `blocks.<local>.description` and
  `blocks.category.<key>` entries for them in `i18n/en.json` and `i18n/pl.json`:

  | Package                    | Blocks              | Category declarations  |
  | -------------------------- | ------------------- | ---------------------- |
  | `mod-cms`                  | 30                  | 8 CMS sections         |
  | `mod-catalog`              | 8 (5 CMS, 3 e-mail) | 2                      |
  | `mod-orders`               | 8 e-mail            | 1 (`order`)            |
  | `mod-transactional-emails` | 17 e-mail           | 4                      |
  | `mod-invoices`             | 10 invoice          | 1 (`invoice`)          |
  | `mod-ksef`                 | 1 invoice           | 1 (`invoice`, joining) |

  **Nothing reads these declarations yet.** The Page Builder registry is still
  populated from the single hand-written `register('cms', …)` call, the three Puck
  configs are still keyed by the bare names, and no stored document changes. Read
  the block `name`s as the names those blocks will have, not as names anything
  resolves today.

  Two `(key, context)` sections are declared by two modules each and **merge**:
  the e-mail `content` section (`mod-transactional-emails` names it,
  `mod-catalog` joins) and the `invoice` section (`mod-invoices` names it,
  `mod-ksef` joins). A joining declaration carries its own `titleKey` and omits
  `weight` and `visible`, so it cannot take a presentation its author did not
  intend to take while still being able to title the section on its own when the
  namer is switched off.

  Three sections change owner or gain a member, which is the point of the exercise
  rather than a side effect: the CMS `catalog` section is `mod-catalog`'s (`cms`
  hand-writes it and owns no block in it); the e-mail `order` section is
  `mod-orders`'; `cms.InsertTemplate` and `transactional_emails.EmailInsertTemplate`
  gain a section, having had none; and `transactional_emails.EmailColumn` moves into
  a new hidden `internal` section.

  `mod-cms`' bundles rename one key: `pageBuilder.categories._internal` becomes
  `pageBuilder.categories.internal`, following the category key in
  `@endora-commerce/cms-components`. The rendered title is unchanged.

### Patch Changes

- f66359f: The stored Page Builder block names are namespaced, once, by five migrations.

  Each of the five table-owning modules rewrites **its own** columns — `cms` three, `blog`
  two, `transactional_emails` three, `newsletter` two, `invoices` one — with a recursive
  `pg_temp` function generated from `FROZEN_BLOCK_RENAMES`. A migration belongs to the module
  that owns the **table**, never to the module that owns the new name, so no new manifest
  `dependencies` edge arises: a block name is a string value inside a JSONB document, not a
  foreign key.

  The rewrite is **structural**: it replaces the value of a `type` property in a node position
  and nothing else. Twelve of the 74 names are ordinary English words (`Row`, `Text`, `Image`,
  `Map`, `Button`, …) that occur throughout shop content, so a textual substitution would
  corrupt a `RawHtml` block's markup and every `alt` attribute in the shop.

  It is **idempotent by construction** — every key of the map is bare and every value is
  dotted, so a second run finds nothing — and it **cannot fail on its input**: a name the map
  does not hold is left byte-identical and reported, never quarantined. `down()` applies the
  inverse over the identical walk.

  `cms` gains an operator command for the pre-flight:

  ```
  pnpm --filter backend run cli -- cms block-names
  ```

  Read-only, across all eleven columns, classifying every stored name as _will be renamed →
  new name_, _already namespaced_ or _unrecognised_. Run it before upgrading, resolve or accept
  the unrecognised set, take a backup, upgrade, and run it again: every _will be renamed_
  becomes _already namespaced_ and the unrecognised set is unchanged.

  `catalog`, `orders` and `ksef` are patch-bumped because their block declarations are now what
  the registry serves — the eight `catalog` blocks, the eight `orders` ones and
  `ksef.InvoiceSection` were previously registered as `cms`' and `invoices`'.

- 5d9bb88: Error-code ownership: Tier B's six already-bundled modules declare the codes they own, and eight
  placeholder sentences leave the platform bundle.

  `manifest.errorCodes` gains seven codes on `@endora-commerce/mod-customer-accounts`
  (`ACCOUNT_BLOCKED`, `CANNOT_DEMOTE_LAST_ADMIN`, `CANNOT_REMOVE_LAST_ADMIN` and the four
  `CUSTOMER_*` record codes), six on `@endora-commerce/mod-catalog` (`BULK_TOO_LARGE`, the three
  `PACKAGING_UNIT_*` codes, `SELECTION_TOO_LARGE`, `SYSTEM_ATTRIBUTE_SET_IMMUTABLE`), three on
  `@endora-commerce/mod-orders` (`CURRENCY_MISMATCH`, `IDEMPOTENCY_KEY_REQUIRED`,
  `IDEMPOTENCY_KEY_REUSED`), two on `@endora-commerce/mod-mfa` (`TWO_FACTOR_REQUIRED`,
  `TWO_FACTOR_REQUIRED_BY_ROLE`), one on `@endora-commerce/mod-newsletter`
  (`ALREADY_SUBSCRIBED`) and one on `@endora-commerce/mod-promotions` (`PROMOTION_INVALID`);
  `@endora-commerce/mod-i18n` drops the same twenty from its own declaration, which is what
  decides where the error envelope looks for a sentence (D-129's remaining sweep, MR 4 of eight;
  D-121 tiers T1 and T2; D-186 §1 and §2 in `specs/080-f4-real-scope/rulings.md`;
  `specs/090-module-owned-error-codes/d129-sweep.md`).

  `@endora-commerce/mod-customer-accounts`, `@endora-commerce/mod-newsletter` and
  `@endora-commerce/mod-promotions` declare an error code for the first time. No wire shape moves:
  `error.code` is unchanged for all twenty.

  **Eight sentences are deleted from `@endora-commerce/mod-i18n`'s bundle, and this is
  operator-visible.** Each was the error code rewritten twice — `"Currency Mismatch."` in `en` and
  `"Błąd: currency mismatch."` in `pl` — which D-186 §2 refuses to carry into a module's own
  bundle, where it would read as that module's answer rather than as an unwritten sentence. Four
  of the eight are replaced by real prose in both languages in the receiving module's own bundle:
  - `errors.SYSTEM_ATTRIBUTE_SET_IMMUTABLE` in `@endora-commerce/mod-catalog`
  - `errors.CANNOT_DEMOTE_LAST_ADMIN` and `errors.CANNOT_REMOVE_LAST_ADMIN` in
    `@endora-commerce/mod-customer-accounts`
  - `errors.CURRENCY_MISMATCH` in `@endora-commerce/mod-orders`

  The other four — `TWO_FACTOR_REQUIRED`, `TWO_FACTOR_REQUIRED_BY_ROLE`, `ALREADY_SUBSCRIBED` and
  `PROMOTION_INVALID` — are codes nothing in the platform raises, so there was no refusal to
  describe and the placeholder is deleted without a replacement. A consumer that reads those keys
  out of `@endora-commerce/mod-i18n`'s bundle directly will no longer find them; nothing in the
  platform produced the codes they belonged to.

- 73da94f: Each of these packages now carries the unit tests that cover its own sources,
  and a `vitest` configuration and `test` script to run them.

  For a consumer the manifest is what changed: `vitest` joins `peerDependencies`
  and `devDependencies`, and `scripts.test` is `vitest run`. Both are rendered by
  `manifests:generate` from the package's own layer inventory, so they follow the
  test files rather than being declared by hand. Nothing exported moves: the test
  files are excluded from `tsconfig.build.json`'s emit and from the `files` list,
  so the published tarball is byte-identical apart from the manifest.

  Running them needs nothing but the package — that is the property that decided
  which files moved. A test that composes a backend server, reads a live Postgres
  or Redis, or names anything under `backend/` stayed where it was.

- 4412591: `orders` declares the two error codes it owns.

  `manifest.ts` gains an `errorCodes` array — feature 090 Phase 3
  (`specs/090-module-owned-error-codes/`). Nothing the package exports changes
  shape. The observable difference for a consumer is that this module's error
  sentences are now routed by its own declaration rather than only by the prefix
  chain in `@endora-commerce/mod-i18n`, which continues to answer identically for
  both of them: the list is the chain's own answer, copied from the frozen
  capture, and is asserted equal to it in both directions.

  No `tokens` are declared: neither code carries a refusal discriminator. Every
  one of `ORDER_NOT_FOUND`'s fifteen raise sites is a three-argument
  `new HttpError`, so nothing can put a `details.code` on the wire, and
  `ORDER_NOT_CANCELLABLE` has no raise site at all.

  The list is short and the module is not. This package throws eighteen distinct
  error codes and owns exactly one of them — `INVOICE_NOT_READY` is `invoices`',
  `CART_EMPTY` is `carts`', `STOCK_UNAVAILABLE` is `inventory`', and fourteen more
  belong to the platform block. Ownership follows the domain noun and never the
  thrower.

- Updated dependencies [73d0887]
- Updated dependencies [0a08996]
- Updated dependencies [93a300c]
- Updated dependencies [68044b1]
- Updated dependencies [a85b425]
- Updated dependencies [4c9892c]
- Updated dependencies [972e7ed]
- Updated dependencies [b1589fd]
- Updated dependencies [316f44b]
- Updated dependencies [45e77bb]
- Updated dependencies [ebc08af]
- Updated dependencies [47c958f]
- Updated dependencies [b2552d5]
- Updated dependencies [7140eed]
- Updated dependencies [cebad9c]
- Updated dependencies [1d84094]
- Updated dependencies [196fbfa]
- Updated dependencies [543151a]
- Updated dependencies [e5ae42c]
- Updated dependencies [f11ccdb]
- Updated dependencies [21dac4f]
- Updated dependencies [43e1968]
- Updated dependencies [a28c796]
- Updated dependencies [727cbf5]
- Updated dependencies [f66359f]
- Updated dependencies [f66359f]
- Updated dependencies [81726cf]
- Updated dependencies [f2ffa45]
- Updated dependencies [1ba52e1]
- Updated dependencies [86359f8]
- Updated dependencies [b0df9c1]
- Updated dependencies [4ed4b84]
- Updated dependencies [4db867c]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [ed34cac]
- Updated dependencies [f8ffc57]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [5d9bb88]
- Updated dependencies [3b07abc]
- Updated dependencies [04cba90]
- Updated dependencies [fbf1bf8]
- Updated dependencies [469a5f4]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [b9d2f12]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [cc9c2f4]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
- Updated dependencies [6e6d7d7]
- Updated dependencies [214cbdb]
- Updated dependencies [3c8102e]
- Updated dependencies [4e964e0]
- Updated dependencies [dc5c19d]
- Updated dependencies [c53fef3]
- Updated dependencies [c94c52d]
- Updated dependencies [4013a8b]
- Updated dependencies [fc34995]
- Updated dependencies [1050b9a]
- Updated dependencies [32cc6e4]
- Updated dependencies [63be98c]
- Updated dependencies [73da94f]
- Updated dependencies [e637f56]
- Updated dependencies [9ce0b40]
- Updated dependencies [07b2715]
- Updated dependencies [af72a42]
- Updated dependencies [9b2a43e]
- Updated dependencies [c4703f9]
- Updated dependencies [49164fb]
- Updated dependencies [284276b]
- Updated dependencies [d59f846]
- Updated dependencies [566f233]
- Updated dependencies [0ec3f95]
- Updated dependencies [13e12bd]
- Updated dependencies [f2fa9ea]
- Updated dependencies [28c7f22]
- Updated dependencies [30a5475]
- Updated dependencies [98ef35e]
- Updated dependencies [1f4475e]
- Updated dependencies [ce1d197]
- Updated dependencies [028d8b4]
- Updated dependencies [81f4b08]
- Updated dependencies [31975ca]
- Updated dependencies [705d398]
- Updated dependencies [e1465e0]
- Updated dependencies [7af67c0]
- Updated dependencies [a92d972]
- Updated dependencies [e7bbadc]
- Updated dependencies [a84ad28]
- Updated dependencies [a47dcc8]
- Updated dependencies [a47dcc8]
- Updated dependencies [31975ca]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [afedd32]
- Updated dependencies [44d0ec3]
- Updated dependencies [7f02d62]
- Updated dependencies [2cd9c14]
- Updated dependencies [aab1f32]
- Updated dependencies [764b379]
- Updated dependencies [bbf9258]
- Updated dependencies [0a2bbd4]
- Updated dependencies [e3a6a02]
- Updated dependencies [184fa9f]
- Updated dependencies [2c8635b]
- Updated dependencies [aab5273]
  - @endora-commerce/contracts@0.7.0
  - @endora-commerce/admin-kit@0.7.0
  - @endora-commerce/mod-credit-limits@0.7.0
  - @endora-commerce/mod-carts@0.7.0
  - @endora-commerce/mod-inventory@0.7.0
  - @endora-commerce/mod-invoices@0.7.0
  - @endora-commerce/email-components@0.7.0
  - @endora-commerce/platform@0.7.0
  - @endora-commerce/mod-promotions@0.7.0
