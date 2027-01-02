# @endora-commerce/mod-returns

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/email-components@0.118.1
  - @endora-commerce/mod-orders@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- a5afebc: `demo reset` removes the files of the demo organization's return-case attachments and unclaimed uploads from object storage, after its transaction has committed. The report says how many files were removed and names each one it could not remove, with the reason. A demo composition may return `storedFiles` in its result, naming the module and the port that remove them; `@endora-commerce/mod-returns` publishes `returnStoredFilePort` for this.
- a36bea7: **Breaking.** For authors of payment gateway modules: a refund handler answers `failed` only for a definite refusal before any money moved, and marks it with the new `nothingMoved: true` (issue #2903).

  - `PaymentRefundResult.state` `failed` no longer covers an unknown result. A timeout, a lost connection or an error after the gateway accepted the refund is thrown. A handler that answers `failed` from a catch-all has to be changed.
  - A handler that is not changed stays safe: a `failed` without `nothingMoved`, and any `failed` answer to a repeated request, leaves the refund unconfirmed. The return then cannot be settled another way until the gateway confirms the refund, the provider reports it on the payment, or the operator states, after checking with the provider, what became of it: that it was made (`refundMade`, with the provider's reference and the date), or that it was not (`refundNotMade`). Both are recorded in the audit log and need no installed gateway (issue #3342). The settlement read carries `refundUnconfirmed`, and says when the second is not taken; a statement that is not is refused with the new `409 RETURN_REFUND_STATEMENT_REFUSED`.
  - `PaymentRefundPort` gains `stateNotMade(idempotencyKey)` and `stateMade(idempotencyKey, made)`, and `PaymentRefundRecordView` gains `reported` and `otherStatedMade`; a deployment that replaces the ports implements them.
  - A gateway refund made before the order had a paid payment now counts against that payment.

- 55f63ea: A return's settlement that failed half-way is finished with what it decided, and never pays twice (issue #2903).

  - `returns` stores what a refund or credit settlement decided on the case right before its money moves. A retry repeats it: the same amounts, documents and day. Other choices are refused with `409 RETURN_SETTLEMENT_DECIDED`. Until it is finished, the order's other cases, the case's own changes and the workflow step it needs are refused with `409 RETURN_SETTLEMENT_UNFINISHED`. A stored decision that cannot be read is refused with `409 RETURN_SETTLEMENT_DECISION_UNREADABLE`.
  - A case an earlier version left behind is finished with the amounts of the corrective invoice it issued, or as the refund or credit it recorded.
  - While a module that would know of such an attempt is switched off, a case filed before the upgrade is settled only on the operator's statement that nothing was done (`nothingDoneEarlier`, else `409 RETURN_EARLIER_ATTEMPT_UNKNOWN`), which the audit log records.
  - The case page shows a started settlement read-only, says whether the refund may already have gone out, and offers _Finish the settlement_. The settlement read carries it as `decision`.
  - `invoices` refuses an order's first VAT invoice while a return of it is being settled, with `409 INVOICE_RETURN_UNFINISHED`. An automatic invoice waits and is issued by itself once the return is finished; the order page and `GET /api/v1/admin/orders/:orderId/deferred-invoice` show the wait, and why it is still not issued once the return is finished. Its sale date is the day it was due.
  - `contracts` adds the five error codes, `unfinishedSettlementReadPort`, `settlementDecisionViewSchema` and `deferredInvoiceSchema`.
  - `payments` records a gateway refund also when the order has no paid payment row, so a retry with the same key is recognised. It is still not capped.

- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- afb6d87: **Breaking.** `@endora-commerce/mod-returns` no longer exports `RETURNS_DEFAULT_TIME_ZONE`. The default
  zone is the sales channel's: read it with `salesChannelTimeZoneFor`, or take
  `DEFAULT_SALES_CHANNEL_TIME_ZONE`, both from `@endora-commerce/contracts`.

  Customers see dates in the time zone of the sales channel, set on the channel's page: in the store, in
  e-mails, and in quote and comparison PDFs (issue #2991). `returns.time_zone` is empty by default and only
  overrides the channel's zone. The quote PDF prints the day of the current revision, not of the download
  (issue #3423).

- 6c75fd3: The returns CSV export starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. A program that reads the file finds the mark before the first column's name, and must read it as UTF-8 with a byte order mark (#3046).
- cbf8f61: **Breaking.** For a deployment that replaces or decorates `debitNotePort`: `DebitNotePort` gains the required `emailForReturn(input)`. Code that only calls the port changes nothing.

  The buyer sees how a return or a complaint was settled, and is told by e-mail (issue #3284).

  - `returns`: the storefront's read of a case carries what was withheld on each line with its reason, whether the parcel was refused, and the issued debit note; a guest's tracking view carries `resolutionType`. The reason typed for a refused parcel and the internal note stay with the shop.
  - `returns`: settling a case sends one e-mail, `return_settled` or `return_guest_settled`, in place of the status e-mail of that transition. **Buyers begin to get it after the upgrade**; an operator edits or switches it off under Transactional emails.
  - `invoices`: `invoices.email.send_on_issue` covers corrective invoices (`invoice_correction_issued`) and debit notes (`debit_note_issued`) too. Nothing is sent for documents issued before the upgrade. The debit note's e-mail leaves once the return is settled, and links the return only for a buyer who can open it; otherwise it carries the PDF.
  - `debitNotePort.emailForReturn({ returnCaseId, buyerReadsReturn })` is asked once the return is settled. What to write in a replaced port: e-mail the return's note to the buyer of the order, once, and leave out the link to the return when `buyerReadsReturn` is `false`; a port that sends no e-mail returns without doing anything. A decorator forwards the call.
  - `returns`: a credit for an organization without a credit limit promises the buyer no credit: the page and the e-mail (`outstandingCredit`) say that the shop settles it, and `creditDebt.restOutstanding` is set without a debt too.
  - `invoices`: `GET /api/v1/orders/:id/debit-notes/:noteId/pdf` gives the debit note of a return to whoever may see the order.
  - `orders`: the invoices of an order one pays for carry their `kind`, so the shop names a correction as a correction.

- c9c67e8: **Breaking.** For a deployment that replaces or decorates `paymentRefundPort` or `creditTopupPort`: they gain the required `stateNotMadeCommand` and `restoreDebtFromReturnCommand`. Code that only calls the port changes nothing.

  A started settlement whose refund nothing confirms can be taken back, and what the provider reports afterwards is not lost (issue #3342).

  - `POST /api/v1/admin/returns/:id/refund-statement` with `outcome: 'not_made'` also takes an open return whose settlement was started and not finished. The statement, the debt given back and the decision that goes are one transaction; the return stays open and can be settled, rejected or cancelled. `closedCaseRefundSchema` adds `open`.
  - A refund the provider reports after the statement that none was made is unconfirmed again and shown on the return page, on one settled another way too: `reportedAfterStatement` on `closedCaseRefundSchema` and `PaymentRefundRecordView`. It counts against the payment. A settlement as a refund that states nothing about it is refused with `RETURN_REFUND_STATEMENT_REFUSED` (`reported_after_statement`), and no gateway is asked.
  - The return page warns when the provider reports more refunded on a payment than the platform's refunds explain, as after a refund paid twice: `excess` on both, and the outcome `settled`.
  - `paymentRefundPort.stateNotMadeCommand` and `creditTopupPort.restoreDebtFromReturnCommand` answer a Command (`SettlementChildCommand`) for `returns` to run as a child of its own. What to write in a replaced port: the write that `stateNotMade` or `restoreDebtFromReturn` does, as a Command on the transaction it is given; `stateNotMadeCommand` answers `null` when no refund is recorded under the key, and also takes a refund already known not to have been made: it keeps the statement and answers `true`. A decorator forwards the call with all its arguments, `statement` included: without it nothing records who stated it and why. A replaced `paymentRefundRecordReadPort` that leaves out the optional `reportedAfterStatement` and `excess` compiles, and the return page then gives neither warning.
  - The documentation says to finish started settlements before uninstalling `payments`, `invoices` or `credit_limits`, and never to use `--hard` while one is started.

- 8de0da1: Messages about a return or a complaint are written in the language of its order; without an order, in the language of the customer's account when the sales channel offers it. A guest's complaint keeps the language the guest asked for the link in (`return_cases.language`, new), and every e-mail to the guest is written in it. The links in these e-mails open the shop in the same language. The shop's own copy stays in the channel's default language.
- **Breaking.** A return of an order bought on a credit limit first lowers what is still owed for the order (issue #3377). Before, store credit raised the granted limit by an amount nobody had paid, and a refund to the credit limit left the whole order owed.

  - Settled as store credit, the return raises the limit only by the part the customer has paid. Refunded to the credit limit the order was bought on, only that part is left to pay out.
  - A return that leaves nothing owed releases the reservation with the new reason `returned`. Marking the order as paid later releases only the rest. Each return case counts once.
  - `CreditTopupPort` gains `lowerDebtFromReturn`; `CreditTopupInput` gains the optional `owedOrderId`, `CreditTopupResult` gains `lowered`, and `OrderReturnContext` gains `owedOnCreditLimit`. A deployment that replaces these ports answers the new members.
  - `ReturnCreditTopup` tells a credit from a refund (`resolution`) and says how much lowered the debt (`reservationLowered`).
  - `credit_limit.adjusted.v1` is sent only when the granted limit rose.
  - Returns settled before the upgrade are not changed.

- c3ee7fe: **Breaking.** A refund of an order bought on a credit limit and not marked as paid first lowers what is owed for the order, whichever payment method it is made by (issue #3395). Before, a refund by bank transfer paid out money the shop had never received, and the order stayed owed.

  - Only what the return is worth above the debt is paid out. The settlement form shows both amounts and asks for no payment method when nothing is paid out.
  - A settlement request may state the `payoutAmount` it expects. Another amount than the one to be paid out is refused with the new `422 RETURN_PAYOUT_MISMATCH`, before anything moves. `refundPaymentMethodId` is needed only when something is paid out.
  - The settlement read carries `creditDebt` (what is still owed), and a settled case `creditDebt` (what it lowered, and the rest), which the buyer's page shows as well.
  - When the order is paid for between the decision and the money, nothing is lowered or paid out: the settlement is refused with `RETURN_PAYOUT_MISMATCH` and the new amounts, and the operator decides again. `lowerDebtFromReturn` takes the `expectedRemainder` for this and answers `unexpected`.
  - `return.refund.settled.v1` carries the new optional `paidOutAmount`: the part of a refund that is paid out. `amount` stays the whole refund, so an accounting integration that books money going out has to read `paidOutAmount`.
  - A settled credit whose rest raised no limit, because the organization has none, says `creditDebt.restOutstanding`, and the buyer's page says that the shop settles it.
  - For a deployment that replaces `paymentRefundPort`: when it definitely declines the rest, the debt is owed again and the case can be settled another way. The platform's own port asks a gateway only for orders paid through one.
  - `CreditTopupPort` gains `restoreDebtFromReturn` and `CreditTopupReadPort` gains `owedForOrder`; a deployment that replaces the ports implements them.
  - Returns settled before the upgrade are not changed.

- 8793642: **Breaking.** For a deployment that replaces or decorates `paymentRefundPort`: `PaymentRefundPort` gains the required `statePaidByHand(input)`. Code that only calls the port changes nothing.

  A started return settlement whose corrective invoice can no longer be issued can be finished without it (issue #3412). Before, every attempt to finish was refused, and the case held back the order's other returns and its first VAT invoice for good.

  - The case page offers _Finish without the corrective invoice_ once the invoice is refused and the money has moved, or the operator states that they paid it by hand. It sends no money.
  - The operator may enter the number and date of the document that replaces the correction; the case page and the audit log hold it. Without one the case stays marked _Correction to issue_, with a filter on the returns list and an entry in the command palette, until the correction is issued or the document is entered.
  - New: `withoutCorrectiveInvoice` on the settlement request, `PUT /api/v1/admin/returns/:id/corrective-invoice/replacement`, the list filter `correction=to_issue`, the outcome `replaced`, and the refusal `409 RETURN_CORRECTION_WAIVER_REFUSED`.
  - **For clients that switch over the values:** the outcome of a corrective invoice can now be `replaced`, and `correctiveInvoice.reason` can now be `refused` or `replaced`.
  - `paymentRefundPort.statePaidByHand(input)` records a refund the operator paid by hand as made, so nobody pays it again and it counts against what the payment can still refund. It takes the input of `refund`, sends no money and may be repeated. What to write in a replaced port: record the refund under `input.idempotencyKey` as `issued`, also when it was `pending_manual`, `failed` or never recorded, and answer `true`; answer `false`, changing nothing, while a gateway may have made it. A port that records no refunds answers `true`. A decorator forwards the call.

- 6e2b3f5: **Breaking.** For a deployment that replaces or decorates `paymentRefundPort`: `PaymentRefundPort` gains the required `eraseStatementReasons(idempotencyKeys)`. Code that only calls the port changes nothing. A decorator also has to pass on the new arguments of `stateMade` (`reason`) and `stateNotMade` (`statement`): one with the old signatures still compiles, and frees the money with no record of who said so and why.

  A gateway refund nothing confirms counts against its payment until somebody confirms the outcome, one an earlier version stored as failed included (issue #3419).

  - **Change of behaviour:** a later refund of the same payment can be refused `422 PAYMENT_REFUND_EXCEEDS_REMAINING` where it was let through. The refusal lists the returns to look at in `unconfirmedKeys`, and the return page links them.
  - On a return that has ended, an operator states once, with a reason, whether such a refund was made: `GET` and `POST /api/v1/admin/returns/:id/refund-statement` (`closedCaseRefundSchema`, `closedCaseRefundStatementRequestSchema`).
  - `paymentRefundPort.stateMade` and `stateNotMade` take an optional reason. With it, `stateNotMade` takes `despiteReported`, the unexplained amount the operator saw reported, and answers `false` when the provider reports another one by then; `PaymentRefundRecordView` adds `askedAt`, `statement` and `reportedOnOtherPayments`, the last also in `refundUnconfirmedSchema`.
  - `paymentRefundPort.eraseStatementReasons` clears those reasons; `returns` calls it when a customer's data is erased (Command `payment.erase_refund_statement_reason`). What to write in a replaced port: clear the reasons kept under these keys and answer how many were cleared; a port that keeps none answers `0`. A decorator forwards the call. The new members of `PaymentRefundRecordView` are optional: a replaced `paymentRefundRecordReadPort` without `statement` shows no statement on the return, and without `askedAt` a refund's date is not checked against the day it was asked for (`before_request`).
  - `RETURN_REFUND_STATEMENT_REFUSED` adds the codes `case_open`, `before_request` and `already_stated`.

- 0941166: An operator can mark a return as a consumer's withdrawal when the statement reached the shop by e-mail or letter, for example about a company's order (issue #3722).

  - _Mark as a consumer withdrawal_ on the case asks for the day the statement was received and a reason. From then on the case has the refund deadline and its notifications, is listed under _Refunds due to consumers_, needs the consumer's consent to another resolution, and refunds the delivery and the payment surcharge by default when the whole order is withdrawn from in time.
  - The mark can be corrected, and undone until the case is settled or money has moved for it. It sends the customer no e-mail.
  - The audit log records that a reason was given, not its text. Anonymising the customer's account clears the reason; the day stays as a date alone.
  - New: `PUT` and `DELETE /api/v1/admin/returns/:id/consumer-withdrawal-mark`, and `withdrawalMark` of the admin's return detail. `reimbursement.receivedAt` of that detail can be `null`.

- d3ee019: **Return address** (`returns.return_address`) is a form on the Settings screen, no longer JSON text (#3777): recipient name, company, street and number, postal code, city, country (picked from the list) and telephone, the required ones marked, for the whole shop or for the sales channel being viewed. A refused save names its fields at the fields, and _Clear address_ empties it. A stored value the form cannot show whole is still shown as JSON.
- b543368: The return address and who pays for sending the goods back (#3777, #3896).

  - New settings, for the whole shop and per sales channel: **Return address** (`returns.return_address`, JSON, a `ReturnAddressSnapshot`; a malformed one is refused when it is saved, naming the field) and **Who pays for sending the goods back** (`returns.return_shipping_cost_bearer`: `unstated`, `customer`, `shop`; default `unstated`). For a consumer's withdrawal the setting decides; for an ordinary return the free-return window still makes it the shop's; a complaint never says it. While the setting is `unstated`, no case says who pays.
  - What a case says about the cost is fixed when it is filed, in the new column `return_cases.stated_cost_bearer` (migration `Migration20261231T120000ReturnsStatedCostBearer`; no back-fill, so an older case says nothing). The recorded `returnCostBearer` follows the same rule, at filing and when a return delivery method is chosen.
  - The confirmation of a withdrawal and the e-mails about an authorised return or complaint carry the new variables `returnAddress`, `costByShop` and `costByCustomer` (a guest's complaint: `returnAddress` only); the default templates use them in English and Polish. The address is left out when no goods come back or a return delivery method fetches them.

  **Upgrade note.** The setting `returns.default_cost_bearer_outside_window` is removed (migration `Migration20261231T120500ReturnsRetireCostBearerOutsideWindow`). A shop that had it set to `shop` now has `returns.return_shipping_cost_bearer` set to `shop` at the same scope, and tells its customers that the shop pays; a value of `customer` is not carried over, so set the new setting to make the cost visible. Set `returns.return_address` to have the address shown. A template you edited does not get the new blocks: add `{{var returnAddress}}` inside `{{if returnAddress}}…{{/if}}`, and the cost sentences inside `{{if costByShop}}…{{/if}}` and `{{if costByCustomer}}…{{/if}}`, by hand.

- 9269990: The admin shows everything a return or complaint holds (#3791). The case page has the reason, the description and the serial number under each product, and names the customer and the organization, as links for an administrator who may open them. The _Customer_ and _Organization_ columns of the returns list are filled. `ReturnCaseDetail` has two new optional members for this, `customer` (`id`, `name`) and `organization` (`id`, `name`, `hasPage`), in the admin's view only; `customerName` and `organizationName` of `AdminReturnRow` are no longer always `null` for a customer with an account.
- 8ed48ca: The lists of returns no longer show a refund of 0.00 for a case that is not settled (#3800). The buyer's list and the admin's list show the expected amount, named as such, or a dash where there is none, and the CSV export leaves `totalRefundAmount` empty until the settlement. `ReturnCaseSummary` has two new optional members for this, `resolutionType` and `expectedRefundAmount`. `GET /api/v1/returns/:id` names the reason of each line in the buyer's language in the new optional `reasonLabel`, and the buyer's case page shows it with the description and the serial number.
- 6823cea: A consumer's withdrawal for which no goods are expected is settled straight from _Authorized_, without being set to _Received_ (#3824). It holds in a workflow the shop changed: the settlement needs no edge from _Authorized_ to _Resolved_ for such a case, while a plain status change still follows the workflow. _Goods are coming back_ closes the way until the goods are received; a case that waits for goods, a complaint and an ordinary return are refused as before.

  - The case page offers the settlement on _Authorized_ for such a case, so its list, its history and its e-mails never say _Received_.
  - Goods received on an inbound shipment after the settlement are recorded, and the settled case keeps its status, instead of the receipt answering `409`.
  - Replacing the workflow is no longer refused for such a case while its settlement is unfinished.
  - The guide on consumer withdrawals leaves out the step, in English and Polish.

- 0358cd9: The settlement form of a return shows what the settlement comes to before you settle (issue #3859).

  - Above _Settle case_: the goods, the delivery and the surcharge given back, what is withheld, what lowers a debt or the amount to pay, and what is paid out, by the payment gateway or by hand. The server works it out by the settlement's own rules; before, the page did so itself, and only for an order owed on a credit limit.
  - What is still missing is listed below the sum. No earlier sum stays while a new one is on its way or the form is refused, and nothing is settled then.
  - The page sends the payout it showed with every refund that pays out money or lowers a debt, so a settlement whose figure has changed is refused with `RETURN_PAYOUT_MISMATCH`.
  - New: `POST /api/v1/admin/returns/:id/settlement/preview`, under `returns:write`.

- 566b963: A consumer's withdrawal settled with nothing paid out, because the order had no recorded payment (#3757), gets a refund deadline again when a payment opened before still takes the full total (#3887). It is listed under _Refunds due to consumers_ for the difference the order owes, with 14 days from the day the payment was received, and the goods rule applies on top. The list shows the amount still owed, the case says when the payment arrived, and the bell rings as for any refund. Recording on the order that the difference was returned (#3765) takes it off the list within an hour; a part recorded leaves the rest listed. A company's order and a case settled with a payout are unchanged. The payment is judged when `payments` reports it, through `paymentReadPort` (a new `degrades-without` dependency), and again every hour while a difference is owed, and for 60 days after the settlement or the difference's due date, so a payment whose report was lost, or a withdrawn return record, is still found. Migration: `return_cases.difference_owed` and `difference_due_at`.
- 6052e83: The acknowledgement of a consumer's withdrawal does not give up when it cannot be sent (#905). The hourly `returns-housekeeping` pass tries it at every pass during the first day after the statement, then once a day, until it is sent or the customer's address is erased. The administrators are told once, after the fifth failure. A pass takes at most 200, the oldest first by the time they were received. An acknowledgement sent days late states when the statement was received, not when it is sent.

  - **The case page shows the acknowledgement**: when it was sent, or, while it is not, how often it was tried, when last, why it failed, and whether the address was erased.
  - **Send the confirmation again** (`returns:write`) tries it once through the same send as the hourly pass. It is the Command `return_case.withdrawal_acknowledgement.send`, whose audit entry records whether it went out and the answer by code, never the address.
  - **When it cannot go out**, the case offers the text of the acknowledgement in the customer's language, to copy or print. It is the wording the e-mail comes with, not a version the shop edited.
  - The bell entry _acknowledgement not sent_ points to the case, where the operator can send it again or take its text.
  - One try at a time: two operators pressing at once, or a press and the hourly pass, send one message.
  - Three nullable columns on `return_withdrawal_statements`: `acknowledgement_last_attempt_at`, `acknowledgement_last_failure` and `acknowledgement_claimed_until`.

- dd308c9: The customer's page of a return says what is expected in total, and why a complaint left less of a product (issue #905).

  - Under the lines, the delivery and the surcharge stands the total that is expected, the same amount as on the list.
  - A line whose refund an earlier complaint lowered says what was paid, how much the complaint already settled, and its number. New: `earlierComplaints` of an item of `ReturnCaseDetail`, in the buyer's view only.

- 705d295: Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept until 30 days after payout). When a customer's account is erased, the bank account number of a consumer's withdrawal stays where a transfer can still follow, and nowhere else. Everything else the erasure cleared still goes at once.

  - The number stays when the withdrawal is not settled yet and its case is not marked as owing nothing (`return_cases.nothing_owed`), when its refund is one a person sends and is not marked as paid out, or when it was paid out less than 30 days ago. On every other case it goes at once, as before: the case ended without a refund, was settled another way, or nothing is owed. The confirmation's digest is always cleared.
  - The hourly pass that clears account numbers finds a kept number by the case's state, also after the module was off, and clears it 30 days after the payout, closed or not, or as soon as the case ends with nothing to pay out or is marked as owing nothing. Money that arrives afterwards does not bring the number back.
  - Nobody can add or change the number on the case of a customer who deleted their account. `PUT /api/v1/admin/returns/:id/refund-account` now always answers `409` with `details.code: 'customer_erased'` on such a case, even while money is still owed. Before, it took a number while money was owed. Its message says that the transfer can still be made and marked as paid out without a number. Clearing the number still works.
  - A refund account number is recorded or changed only while a refund is owed or can still be owed, by the rule the erasure keeps a number by: an open withdrawal not marked as owing nothing, or a refund a person sends that is not marked as paid out. `PUT /api/v1/admin/returns/:id/refund-account` answers `409` with `details.code: 'no_refund_owed'` anywhere else; before, a closed case settled as a refund always took one. The admin's detail says which in `refundAccountWritable`, and the case's panel offers the number only then. Deleting the number still works.
  - The kept-number notice on the case names the order's recipient as the name for the transfer, and says to ask the customer if the account belonged to somebody else.
  - On such a case whose number is gone, _Take back the confirmation_ of a payout asks first and says that the number is no longer on the case, so the operator has to ask the customer for it.
  - The case page says that the customer deleted their account and until when the number is kept (`refundAccount.keptAfterErasure` of the admin's detail). It does not offer to record or change the number.
  - The audit entry of `return_case.erase_personal_data` counts the cases that kept a number (`refundAccountsKept`). It never holds the number.
  - The erasure locks the account's cases and their refunds before it decides. A settlement, or a payout being confirmed or taken back, either finishes first or waits for the erasure.
  - New: `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept` (`returns:read`), and a note in the dialog that deletes a customer (zone `customer.delete.choices`). The note is shown only when a refund is still owed to that customer, and asks the operator to tell the customer that its account number is kept until 30 days after the payout. When the note cannot be read, or the operator confirms before it is back, the dialog behaves as it does for the newsletter's question.
  - `GET /api/v1/orders/:orderId/withdrawal` answers `nothingPaid: true` when no payment is recorded for the order, by the rule the settlement uses (issue #905). The storefront's withdrawal form then does not say that money comes back, and still takes an optional account number.

  Numbers cleared before the upgrade do not come back.

- 6052e83: When the hourly pass cannot clear a refund's bank account number 30 days after the case closed, the administrators who may read returns get a bell entry for the case, not only a line in the log (#905). They are told once per case; a pass that fails again tells nobody again. The time they were told is kept in a new nullable column, `return_cases.refund_account_clear_failure_notified_at`.
- 8f93222: A consumer who withdraws from an order whose payment cannot be returned the way it came may give a bank account number and the consent to a refund by transfer (#905). Both are optional and never hold the withdrawal back: a number that is not valid is not kept, and the answer and the acknowledgement e-mail say so.

  - **Operators** record, replace and delete both in the _Consumer withdrawal_ panel, for a customer who gives them by e-mail or telephone. Everybody who may read the case sees the number masked; the whole one needs `returns:write`, and each reading is in the audit log.
  - **The number is deleted** 30 days after the case was closed and its refund was made, whichever is later (for a refund a person sends: after an operator confirmed the payout), by the hourly `returns-housekeeping` queue, and with the customer's personal data.
  - **The e-mails of a withdrawal name the shop's contact** (`shopContact`): the customer service address, or the main one, and the telephone number of its settings.
  - **The acknowledgement e-mail has a new variable**, `refundAccountRejected`. A shop that changed the text of `return_withdrawal_acknowledgement` adds it to say that a number was not kept.

- 850941a: A consumer's withdrawal is refunded the way they paid, and waits only for goods that were sent (issue #905).

  - A refund by another payment method than the order was paid with needs the consumer's consent, given in the shop or recorded by an operator with its date and source. Without it the settlement answers `422 RETURN_REFUND_METHOD_CONSENT_REQUIRED`; an id that names no payment method answers `422 RETURN_REFUND_METHOD_UNKNOWN`. The settlement form says what is missing and records the consent. When the order's own method cannot carry money back, the form says that choosing it means cash handed back in person. A settlement already started can be finished.
  - The refund deadline waits for the goods unless nothing had left the shop: nobody had worked on the order and it had no shipment. Before, it did not wait on any order that was not completed yet, also when its parcel was on the way.
  - _No goods are coming back_ on the case, with a reason, and _Goods are coming back_ correct it. New: `PUT /api/v1/admin/returns/:id/goods-not-expected`, `reimbursement.goodsStatement` of the admin's return detail, and the action `return_case.goods_not_expected.set` in the audit log.
  - Two days before the deadline the bell asks once whether goods are coming back, while nobody has said and none are recorded as received.
  - The customer sees on the page of the case that they have nothing to send back (`nothingToSendBack`), and the e-mail about its approval follows the same fact.
  - The order's return context answers `notStartedByShop`.

- 974f6fd: The admin shows by when a consumer who withdrew has to be refunded (issue #905): 14 days after the shop received the withdrawal.

  - The case has a _Refund deadline_ card, and the returns list a _Refund due_ column, a filter and a sort. _Refunds due to consumers_ in the command palette opens the list on what needs attention.
  - The refund may be withheld until the goods or the proof of sending arrive, so such a case waits and is not overdue. A case withdrawn before its order was completed does not wait: the goods may never have been sent. A refund that a person sends is due until its payout is confirmed.
  - An operator can set an earlier date on which the withdrawal was received, and can take a case out of the deadline with a reason, which is kept.
  - The admin bell tells whoever may view returns when such a refund is due soon and when its date has passed.
  - Open returns filed before the upgrade get their deadline from the new hourly job `returns-housekeeping`, without a bell for what is late already.
  - Anonymising a customer account now also clears the notes an operator wrote about a withdrawal, the evidence note of a consent included. Cases erased earlier lose that note in the migration.
  - New: `PUT /api/v1/admin/returns/:id/withdrawal-received-at`, `PUT /api/v1/admin/returns/:id/reimbursement-exclusion`, the optional `reimbursement` of the admin's return detail and list row, and the list query `reimbursement`.

- 2e3eea7: A refund that a person sends is confirmed on the return case once it is paid out (issue #905). Before, a refund by bank transfer was recorded as issued when the case was settled, and nothing said whether the money had gone out.

  - A settled case shows _Refund payout_ with the amount to send, and _Mark as paid out_. The confirmation keeps its date and who made it, and may be taken back. The settlement state, the documents and the buyer's view do not change.
  - A refund that a payment gateway made asks for nothing.
  - Refunds settled before the upgrade ask for nothing either, except those recorded as `pending_manual`.
  - New: `PUT /api/v1/admin/returns/:id/refund-payout`, the optional `refundPayout` of the admin's return detail, and the `details.code` values `no_payout_due` and `gateway_asked` of `RETURN_REFUND_STATEMENT_REFUSED`.
  - **For a deployment that replaces `paymentRefundPort`:** the answer of `refund` may now carry `moneySent: true` beside `issued`. Set it when a gateway sent the money. Without it the case asks an operator to confirm the payout. A gateway's refund handler needs no change: the platform's `payments` sets it.

- 39685e7: Times and names on the return case pages read in the shop's time zone and the operator's language.

  - The admin returns list sends `timeZone` on every row. The _Submitted_ column shows its time in that zone and names the zone, as the refund deadline already did.
  - On the return case page, "Sent to the customer on …", the last attempt to send the acknowledgement and the date until which a deleted customer's account number is kept are shown in the shop's time zone and name it, like the line that says when the withdrawal was received.
  - The refund methods of the settlement form, the order's own method among them, are named in the operator's language. The method names are stored by locale (`pl-PL`), and the admin language (`pl`) did not match them, so every name was shown in English.
  - The acknowledgement of a consumer's withdrawal has a new template variable, `goodsExpected`. The default wording says that the refund may wait for the goods only when goods are expected back, and leaves that sentence out for an order that was never shipped. A template the operator has edited does not change.

  Issue #905.

- ef03383: A consumer can withdraw from units a complaint was about (issue #905).

  - Units whose complaint was settled by a replacement, a repair or a price reduction can be withdrawn from, and count towards the whole order, so delivery and the payment surcharge are given back with the last of them. Before, no unit of a live complaint could ever be withdrawn from.
  - A price reduction already paid, in money or as store credit, is left out of the refund the settlement proposes: it is shared evenly over its units, and units without a reduction are taken first. The operator can change the amount up to the line's ceiling, as before (`maxRefundAmount` of the settlement form's lines).
  - Units a complaint refunded in full are not offered again, and count as given back when the rest of the order is withdrawn from.
  - The withdrawal form names the products in a complaint that is not settled yet and asks the customer to contact the shop. New in its availability: `underComplaintQty` and `refundedQty` of a line.
  - Any other return, a company's too, counts units as before.

- 6052e83: When a customer account is anonymised, the comment the consumer sent with the withdrawal function is deleted with their name and address (#905). It was kept as the case's first comment. The audit entry of `return_case.erase_personal_data` names it as `withdrawalComment`. Later replies, and the comment of a return filed through the returns form, stay.
- 1ec84f0: The dates of a consumer's withdrawal say what they are counted from (issue #905).

  - The page of the order, the withdrawal form and the e-mail about a cancelled withdrawal say that the last day counts from the day the shop completed the order, and that a customer who received the goods later has longer and may contact the shop. The 7 extra days stay as they are.
  - While the shop's own longer return period runs, the form names its last day and no longer says that the 14 days have ended. New: `shopPeriodEndsAt` in the availability of the withdrawal.
  - The admin sees the date of filing, of the approval, of the payout and the refund deadline of a case in the time zone the shop counts in, with the zone named. New: `timeZone` in the admin's return detail and in the rows of the returns list that have a deadline.
  - The sentence about a withdrawal sent after the 14 days says that one sent on the next working day after a public holiday is to be accepted.
  - `formatDateTime` of the admin kit takes an optional time zone and names it after the time.

- 53de46f: **Breaking.** A shop's own text of _Return or complaint received_ (`return_submitted`) no longer reaches a return that is a consumer's withdrawal: a template of its own confirms it now. Copy what customers need to know there.

  A consumer can withdraw from the contract (#905): `GET` and `POST /api/v1/orders/:orderId/withdrawal`, for the account that placed the order, from the moment it is placed until the period ends, also after the account became a company's. The confirmed statement is stored with the server's date and time beside the return case it opens. A repeated `submissionId` answers the first one; with other content it is refused. An account may confirm 10 times an hour, and an administrator signed in as the customer cannot confirm or cancel for them.

  - **A new e-mail replaces another.** A return that is a consumer's withdrawal is now confirmed with _Withdrawal from the contract received_ (`return_withdrawal_acknowledgement`) instead of _Return or complaint received_ (`return_submitted`), also when it is filed with the returns form. It cannot be switched off. It goes to the account's address as well when the consumer stated another one.
  - **A cancelled withdrawal has an e-mail** (`return_withdrawal_cancelled`), which says whether the customer or the shop cancelled it. It cannot be switched off either. The submission key of a cancelled withdrawal answers `409 RETURN_WITHDRAWAL_CANCELLED`, on `POST /api/v1/returns` too.
  - **A new queue**, `returns-housekeeping`, runs every hour and sends the acknowledgements that did not go out.
  - A withdrawal before the order is completed proposes the refund of the delivery and the payment surcharge.
  - **Migration:** `return_withdrawal_statements` gets three nullable columns.
  - `returns` now depends on `email`, which is always on.

- 180a4cd: Whether an order was a consumer's is decided by what the order recorded when it was placed (#905). A personal account that gave a tax ID at checkout may withdraw too, and the _Consumer withdrawal_ panel shows the operator that tax ID. An order placed before that was recorded goes by its organization, as until now.
- c237dff: No refund deadline while nothing was paid, and no receipt of goods that never left (issue #905).

  - A consumer's withdrawal from an order with no recorded payment has no refund deadline: it is not on the overdue list and the bell does not ring. When money arrives, the deadline is back, still counted from the day of the withdrawal. Both lists and the customer's page of the case say that no payment was received, instead of an expected refund. New: `reimbursement.nothingOwed` of the admin's return detail and `nothingOwed` of `ReturnCaseSummary`.
  - Both lists no longer show a refund where a settlement paid out nothing: they say that the amount to pay, or the debt on a credit limit, is lower. Where a part was given back, they show that part. New: `refundLowered` of `ReturnCaseSummary`.
  - Setting such a case to _Received_ when no goods come back records no date of receipt and sends no status e-mail, and the customer goes on reading that there is nothing to send back.
  - The settlement form of a complaint says when a full refund would give the whole order back without delivery and the surcharge (`chargesNotReturned`); the guide says how to give them back.

- d95825c: After a withdrawal the storefront's page of the order says when the consumer withdrew, the status of the case and leads to it (issue #905). `GET /api/v1/orders/:orderId/withdrawal` answers the withdrawals the account sent for the order in `sent`.
- e4a91f0: The storefront has the consumer's withdrawal from a contract (#905): a button on the page of the order, the link of the order confirmation e-mail, and `/withdraw` from the footer. The form, its summary and the receipt work without JavaScript. An account that moved to another organization still opens, answers and cancels the withdrawal it sent.

  **A CMS page with the address `/withdraw` is no longer shown;** give it another one. **A URL redirect rule whose old address starts with `/withdraw` no longer redirects,** and the list of rules does not say so: give it another old address or delete it. A shop with its own storefront builds the function on `GET` and `POST /api/v1/orders/:orderId/withdrawal`: the e-mail's link leads to `/orders/<id>/withdraw`.

- 6052e83: A consumer who confirms their withdrawal again with the same submission id, for example after losing the answer, gets their statement back even beyond the limit of 10 confirmations an hour (#905). A repetition sends no e-mail, so the limit has nothing to protect there. Only the signed-in account's own submission for the same order with the same content is let through; another account's id, another order or other content is counted as before, so the limit says nothing about anybody else's submissions.
- 3728817: The consumer's withdrawal, from the shop's side (issue #905).

  - The admin warns when private customers can order and no product is marked as returnable, because then nobody can withdraw from a contract in the shop: on the empty list of returns and on _Statuses_. New: `GET /api/v1/admin/returns/withdrawal-readiness`.
  - The e-mail about an authorised return no longer asks for a parcel when the customer withdrew before the order was completed. New variables of that e-mail: `goodsExpected` and `goodsNotExpected`. A template you saved yourself keeps its text.
  - After a customer's data was erased, an account number for the refund is recorded only while money is still owed to them.
  - The storefront's footer keeps the link to withdraw from a contract while a private customer has an account, also when private registration is off. `GET /api/v1/storefront/settings/customer-registration` answers `personalAccountExists`.
  - New ports: `catalogReturnableReadPort` and `personalOrganizationReadPort`.

- 0612654: Three fixes to the consumer's withdrawal (issue #905).

  - _Record inbound shipment_ asks for the tracking number in a dialog before anything is recorded. The number may be left out, and the dialog then says that the reimbursement deadline goes on waiting for the goods. One confirmation records one shipment.
  - The customer's case read (`GET /api/v1/returns/:id`) and the answer of `POST /api/v1/returns/:id/cancel` carry the optional `customerCancellable`: whether the cancel route takes the case from the reader now, by its own rule.
  - A consumer withdrawal is refunded to a credit-limit payment method only when the order was paid by a credit limit. Otherwise the settlement answers `422 RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE`, whatever consent is on record, and the settlement form does not offer it. Company returns and complaints are unchanged.

- 563a5a6: The settlement form of a return names, under the product, each earlier complaint that paid money back on the same order line, with the amount and a link, so the operator can lower the amount when the same unit comes back (issue #921). `settlementPrefillSchema` adds the optional `items[].earlierComplaints`. No amount changes by itself.
- 7682b1b: A refund that a person sends counts as given back from the moment an operator marks it as paid out, on an invoice, a proforma and in the figures of the _refunded_ mark (issue #3819). For an order paid through a gateway it was counted nowhere; a bank transfer was counted from the settlement on, before the money went out. A refund settled before the platform recorded payouts counts as it did.

  - `OrderReturnRefund` gains the optional `payout`: `due` or `paid_out`.
  - `PaymentRecord` gains the optional `reportedOfPaidByHand`, given by `paymentReadPort.listByOrderId`: the part of `refundedAmount` that is the provider's report of a refund paid by hand. `refundedThroughPayments` and `refundsOutsidePayments` in the contracts count the same money once.

- 0202451: An order bought on a credit limit, returned in part before its VAT invoice and then paid, is invoiced with what the customer paid (issue #3764). The invoice stated the full total as paid. The figures of the _refunded_ mark count the same way.

  - `OrderReturnRefund` gains the optional `creditDebtLowered`: the part of `amount` that lowered a debt on a credit limit. A sum of the refunds of your own must leave it out; `amountGivenBack` in the contracts gives the rest.
  - On a return whose settlement was started and not finished, focus moves to the form with _Settle again with other choices_, and back to the started settlement with _Back to the started settlement_.

- 7859271: An order whose returns lowered the amount to pay (issue #3765):

  - An operator records on the order that the difference a customer paid above the lowered amount was returned: `POST /api/v1/admin/orders/:id/overpayment-returns` with `amount` and `returnedOn`, and `DELETE …/overpayment-returns/:returnId` to withdraw the record (`orders:write`). It lowers what is owed, and an invoice and the figures of the _refunded_ mark count it once. `OrderAmountDue` gains `overpaymentReturned` and `overpaymentReturns` for the admin; a refusal is `409 ORDER_OVERPAYMENT_RETURN_REFUSED`. The return's page only says that a difference is owed and links to the order: `owedAfterPayment` of a return is `true` in place of the amounts.
  - Once a return of the order was settled as paid for (`payment_received`), a later one cannot be settled with `amount_due_lowered`: `409 RETURN_PAYMENT_STATED_RECEIVED`. The settlement read answers `paymentStatedReceivedBy`.
  - A refund of a later return that a person sends is no longer taken for a part of what the gateway gave back.
  - Money a payment provider reported in an amount other than the one due is kept in a list, `providerDetails.settlementMismatches` (the last twenty), and shown when an order is marked as paid and when its return is settled. `providerDetails.settlementMismatch` stays the latest one. The order's reads for the admin and the settlement read gain `unmatchedPayments`.
  - The organization that pays for the order sees the lowered amount on the order, and the cancellation e-mail gets the variable `order.amountDue`. A text you saved yourself does not show it until you add it.
  - The panel shows the amount to pay only until the order is paid.

- 9f6ddef: A return refunds the discount of the line that comes back (issue #3406). A line paid in full is refunded in full, a free one refunds nothing, and a coupon on the whole order counts on each line in proportion to the units returned. Example: 3 x 312.34 net free and 1 x 9.53 net paid, both at 23 %. Returning the paid item refunds 11.72, and returning a free one 0.00. It was 0.12 and up to 11.61.

  The refund, the corrective invoice and a proforma issued after the return now agree, with several VAT rates and with the VAT of the delivery and the payment surcharge. So does the first invoice of an order with a refused parcel. Where only the delivery and the payment surcharge are left at a VAT rate, that rate's VAT is counted from the gross: 5.27 at 23 % is 4.28 net and 0.99 VAT. An integration has to take a rate's VAT from `vatSummary` and not work it out from the net.

  An amount withheld on a return is now placed on the proforma beside the delivery and the surcharge of its VAT rate. The total could be 0.01 off.

  A free line that comes back refunds 0.00, and a proforma issued afterwards stays at what was paid. It could be 0.01 more.

  An order placed before the upgrade is refunded as before: its record does not say which products a discount came from.

  `OrderReturnContextLine` gains the optional `discountAmount`, what the discount took off the line, gross. An overlay that builds this context and does not set it keeps the old split by value. `OrderReturnedQuantity` gains the optional `refund`, the default refund of the line; without it a proforma after a return can be 0.01 more than the money kept.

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

- 087363d: The storefront stops waiting for the backend after 10 seconds on the cart page, its upsells and the list of the organization's carts, on product comparisons, on returns made without an account, and when a file attached to a return is opened; 30 seconds for the PDF of a comparison. The buyer then gets the page's usual error with a retry instead of a page that keeps loading. Changes the buyer makes have no limit. A storefront of your own takes over `lib/api/time-limit.ts`, `read-timeout.ts`, `cart.ts`, `comparisons.ts`, `returns.ts` and `returns-guest.ts`.
- 5ca35c2: The list of new-case recipients is read by `emailRecipientListOf` of `@endora-commerce/contracts`. Nothing changes for shops.
- 9c431a8: The server and the worker can start at the same moment also when a predefined CMS block or the default return statuses and reasons are missing: the later one waits for the first and finds them written, where it could stop or write them twice. When both store the default channel's invoice numbering pattern, the later one no longer warns that it could not.
- 40c6236: Links to the shop follow the platform's one rule for its address. A _Storefront URL_ that is not a usable `http(s)` address no longer makes a broken link in quote requests, review requests and product feeds: `STOREFRONT_BASE_URL` is used, and the log names the channel.
- d1d97bb: The e-mails to a customer about their return or complaint, and the shop's e-mail about a new one, have a button to the case instead of its address in the text. The plain text part still gives the address. A text you saved yourself is not changed.
- 20afdcc: The guest routes use the platform's `runAsAnonymous` (#3397). Nothing changes for guests.
- `unfinishedSettlementReadPort` no longer has `timeZoneFor`: the day an invoice that waited for a return was due is read in the time zone its other days are read in. No release carried the method.
- f0dc4a9: Keyboard focus is no longer lost when the page redraws late (issue #3498). After a return was rejected, a customer deleted, or a former spelling of a category's URL key switched off or on again, the page looked for its next control one moment after it had read the record again. When the page had not been drawn by then, focus fell to the start of the page. It now moves once the control is there.
- 9af5841: The e-mails about an issued document are no longer lost when the backend restarts or the mail server does not answer for a moment (issue #3513).

  - `invoices`: the e-mail about an invoice issued automatically, an invoice whose number the accounting system assigned, and a correction leaves from the new queue `invoices.issued.email`. A failed sending is tried up to five times; whoever was already told is left out, except when the process stops right after the mail server took the message. A process that stops between storing the document and queuing its e-mail sends none; for an invoice numbered by the accounting system, the system's repeated report of the number then sends it, within seven days of the invoice's creation. `invoices.email.send_on_issue` is read when the job runs. Without a queue connection the e-mail is sent at once, as before.
  - `returns`: the debit note's e-mail is a job of `returns-notifications`, which decides at each attempt whether the buyer may open the return. Without a queue connection, or while `invoices` is off when the job runs, the e-mail is not sent and the log says so.
  - `debitNotePort.emailForReturn` is asked from that job. It answers once the e-mail is sent and fails when the sending is worth another attempt; in a replaced port, let the mail server's error through.

- c60837b: A complaint or return sent again after the storefront did not get the answer is no longer filed twice, and its files are no longer refused. The storefront's form keeps its submission key while it comes back with the customer's answers, so the API answers the case filed the first time, and the page says so. A storefront of your own that calls `POST /api/v1/returns` or `POST /api/v1/returns/guest/cases` should do the same: send the same `submissionKey` until the case is filed (#3547).
- 474bb84: Shorter admin field hints: every English `…Hint` text is now at most 80 characters, and its Polish counterpart is shortened to match. The keys and their interpolation placeholders are unchanged; the longer explanations remain on the modules' documentation pages (#3583).
- 4093a7f: In a time zone west of Greenwich whose clock changes at midnight, such as America/Santiago, the date an operator enters for a withdrawal received outside the shop begins with that day also on the day of the change. It began one hour early, in the day before. Other time zones, Europe/Warsaw among them, were not affected (#3802).
- ec76090: The guide on consumer withdrawals says what the order button of a private customer reads and how to change its wording (issue #3803).
- da8aa8d: The amount, percentage and rate fields of the admin take a comma and a dot as the decimal sign in every browser (#3817). They were the browser's own number field, which drops the sign the browser's language does not use, so `150,50` became `15050`. Text that is not a number, or has too many decimal places, is refused at the field.

  `@endora-commerce/admin-kit/ui` gains `DecimalInput`, the field to use for an amount in a module's screen, and `focusInvalidDecimal` for a screen that saves without the browser's form validation. The controls `platform.number` and `platform.decimal`, a number in a custom field, a number setting and a product attribute of the type _number_ or _price_ use it.

- 04c84fe: A settled return leaves its order open, and nothing said that the order still had to be cancelled (#3864). While everything on the order was given back, no goods are known to have been sent and the order is neither completed nor closed, the case page now says so, with a link to the order. The order page lists the order's returns and complaints in its sidebar, each with its status and a link. Nothing is cancelled automatically.
- c972972: On a phone, each card of the returns list and of the orders list has one check box, named after its case or order. The box that selects the whole page stands once above the cards instead of on every card (#3869). Both lists use the admin kit's `selectionColumn` and `SelectionBar`; the texts `list.selection.selectAll` and `list.selection.selectRow` of `returns` and `orders`, and `returns.bulk.selected` and `orders.bulk.selected`, are gone.
- 930e959: A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
- 88be8e6: A value a path cannot name answers `400` or `404`, never `500` (issue #3870).

  - `404`: an id that is not a UUID on a product's channel settings and values, a category's page content and an organization's credit limit and two-factor policy. A credit limit for an organization that does not exist answers the same. The two-factor policy of such an organization is no longer stored: it answers `404`, where it answered `200`.
  - `400`: a language or currency code of another form than `en`, `en-GB` or `EUR` (`PUT`), and a display-mode override for a scope other than `organization`, `category` or `product`.
  - An id that is not a UUID when coupons are switched on or off together changes none and answers `updated: 0`, as an unknown promotion does.
  - Answers to a form whose id is not a UUID are refused with `409 FORM_NOT_ACCEPTING`, as for an unknown form, instead of `400`.
  - The refund account of a return that does not exist answers `404` whatever number is sent.

- 3e7d693: The panel writes every amount, count and rate in its own language: `PLN 1,234.56` in English, `1234,56 zł` in Polish, on the quote request screens too. It used to follow the currency, the browser or the screen. A tax rate shows no trailing zero and keeps its decimals (`23%`, `5.5%`). Fields, exports and the API are unchanged (#3882).

  The history of a quote request writes each price with its currency (`PLN 110.00 → PLN 105.00`), and the difference from the reference price reads `−16.67%`. In the `core` bundle, `rfq.detail.history.change.line_agreed_unit_price` and `rfq.detail.history.change.line_proposed_unit_price` no longer have the `{currency}` placeholder: `{before}` and `{after}` carry it. An override that still has `{currency}` keeps working; there it is empty. `rfq.detail.history.money` is no longer used and is gone.

- 072dedb: A return or a complaint of an order with no recorded payment no longer names an expected refund. The buyer's list and case page and the admin's list say that no payment was received, as they do for a consumer's withdrawal, until the case is settled (issue #3889).
- 431249d: The consumer withdrawal panel of an open case says when a withdrawal was sent after the statutory 14 days, and whether the shop's own return period was still running (#905).
- 669fa55: Corrections to the consumer's withdrawal, found by walking it as a buyer and as the shop (issue #905).

  - The order confirmation offers _Withdraw from contract here_ only when the order has a product that can be returned.
  - The acknowledgement of a withdrawal no longer says that the page of the case tells how to send the goods back. It does not. A template you saved yourself keeps its text.
  - `notIncludedItems` is listed among the variables of that e-mail.
  - Returns in the notification bell are hidden while the returns module is off. Entries written before this version stay.
  - _Refund due_ is shown on a phone too, in the list of returns.
  - The list of debit notes names the return without a link while the returns module is off.

- 5575762: A customer can return, complain about or withdraw from up to 1,000 lines of one order in a single case (#943). An order converted from a large quote can hold that many lines, and `POST /api/v1/returns` and `POST /api/v1/orders/:orderId/withdrawal` refused more than 200 of them. A photo can be tied to any of those lines. A complaint without a platform order, from a customer or a guest, still takes at most 200 lines.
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

- 6a1e40f: The module declares that it keeps customers' personal data while it is switched off, so the switch-off confirmation on **Platform → Modules** says that the data of customers who delete their account stays until the module is switched on again. Its guide now points to the one statement of that rule, _Personal data in a switched-off module_ in the _Module lifecycle_ guide.
- 5bce53e: On the return's page, the focus reliably moves to the message when a statement about a refund is refused, and to the deduction field that has to be filled in. On a slow machine it could stay on the page itself.
- 4319803: The case page of a return in the administration panel offers only what the case's status and the operator's role allow. _Authorize_ and _Reject_ follow the configured status graph, as _Move to …_ already did, so a settled case is no longer offered a rejection the API refuses. Without `returns:write` the page is read-only: no action, settlement form, shipment, comment or consent control. The order is a link only with `orders:read`, and the corrective invoice only with `invoices:read` while the invoices module is on.
- f49db39: The e-mails about an accepted or declined complaint call it a complaint, in English and Polish; they called it a return. The subject of the accepted e-mail gives the RMA number once ("Your complaint RMA-62 was approved"), where it said "RMA RMA-62". The templates `return_authorized` and `return_rejected` take two new variables, `isReturn` and `isComplaint` ("yes" or empty). A text an operator saved for these e-mails is not changed: add the variables to it to tell the two apart.
- 31425fe: The e-mails to a guest about a complaint have a button to the complaint form or to the page of the case, in English and Polish; the address was plain text, which some mail programs do not turn into a link. The plain text part keeps the bare address. The template `return_guest_verification` takes a new variable, `accountSignInUrl`, the sign-in page when the address belongs to a customer account and empty otherwise. A text an operator saved for these e-mails is not changed: add a button to it with `{{var trackingUrl}}`, or `{{var verifyUrl}}` in the verification, as its address.
- feff0b4: The case page of a return in the administration panel no longer offers a second way to reject or settle a case. _Move to Rejected_ stood beside _Reject_ and rejected without the reason _Reject_ asks for. _Move to Resolved_ stood beside the settlement form and closed a received case with no refund, no correction and no message to the customer, after which it could not be settled. Both buttons are gone; a status with no settlement form keeps its _Move to Resolved_. The API is unchanged.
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
- Updated dependencies [901c115]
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
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [b1a95f1]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [7ca0b99]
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
- Updated dependencies [179b5a8]
- Updated dependencies [dff033e]
- Updated dependencies [fe6ec4d]
- Updated dependencies [bae5e94]
- Updated dependencies [1026cbb]
- Updated dependencies [c9c67e8]
- Updated dependencies [45d71ee]
- Updated dependencies [8de0da1]
- Updated dependencies [45d71ee]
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
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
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
- Updated dependencies [8ec73a1]
- Updated dependencies [8ec73a1]
- Updated dependencies [3daab38]
- Updated dependencies [adde73b]
- Updated dependencies [711c615]
- Updated dependencies [8e092e1]
- Updated dependencies [f929574]
- Updated dependencies [7057cfc]
- Updated dependencies [474bb84]
- Updated dependencies [1db4c9b]
- Updated dependencies [32ea4ec]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [167c9e6]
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
- Updated dependencies [ee1c9ae]
- Updated dependencies [ee1c9ae]
- Updated dependencies [edb08ac]
- Updated dependencies [08626f9]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [995642e]
- Updated dependencies [b756dc9]
- Updated dependencies [b756dc9]
- Updated dependencies [fa139d3]
- Updated dependencies [cb5fa7f]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f430163]
- Updated dependencies [b51913d]
- Updated dependencies [b51913d]
- Updated dependencies [0316daf]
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
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [da8aa8d]
- Updated dependencies [601e63a]
- Updated dependencies [601e63a]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [5a7e023]
- Updated dependencies [470fd2f]
- Updated dependencies [e74cc7f]
- Updated dependencies [509d4d5]
- Updated dependencies [78b63f2]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [0a6235e]
- Updated dependencies [79a5373]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [abc224b]
- Updated dependencies [d2fc964]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [c972972]
- Updated dependencies [7c930a2]
- Updated dependencies [930e959]
- Updated dependencies [88be8e6]
- Updated dependencies [b8adcac]
- Updated dependencies [3e7d693]
- Updated dependencies [3e7d693]
- Updated dependencies [fc43ef6]
- Updated dependencies [0df88b9]
- Updated dependencies [0df88b9]
- Updated dependencies [566b963]
- Updated dependencies [072dedb]
- Updated dependencies [072dedb]
- Updated dependencies [9b3460e]
- Updated dependencies [a339cef]
- Updated dependencies [d364b82]
- Updated dependencies [cde2115]
- Updated dependencies [dd161dd]
- Updated dependencies [c73fc55]
- Updated dependencies [9275328]
- Updated dependencies [9275328]
- Updated dependencies [300377d]
- Updated dependencies [584cd38]
- Updated dependencies [b65617f]
- Updated dependencies [aa4820c]
- Updated dependencies [9031b0e]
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
- Updated dependencies [6356ab7]
- Updated dependencies [760094a]
- Updated dependencies [8120aea]
- Updated dependencies [343da23]
- Updated dependencies [fe32fc9]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [1ac6ec7]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
- Updated dependencies [6e0a100]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [5884d47]
- Updated dependencies [0202451]
- Updated dependencies [8b10357]
- Updated dependencies [c99c368]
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
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [f166b11]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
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
- Updated dependencies [38a4e8b]
- Updated dependencies [71d789a]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/admin-kit@0.118.0
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/platform@0.118.0
  - @endora-commerce/mod-orders@0.118.0
  - @endora-commerce/email-components@0.118.0

## 0.117.0

### Minor Changes

- f4db2ce: `return.refund.settled.v1` gains `orderId: string | null`, the settled case's order (`null` for a case without a platform order). The event name and its payload are now published as `RETURN_REFUND_SETTLED_EVENT` and `ReturnRefundSettledEventV1` (with `ReturnRefundSettledEventV1Schema`). Additive: every field it carried before is unchanged.
- b478396: **Breaking.** `POST /api/v1/admin/returns/:id/settlement` now requires `deductionReason` (1–200 characters) on every return line approved below its default, with or without `deductionKind`; without it the request answers `422 VALIDATION_FAILED`, `details.code` `deduction_reason_required`, `details.returnCaseItemId`. A client that settled a reduced line with `lines: [{ "returnCaseItemId": "…", "approvedRefundAmount": 80 }]` must now send `lines: [{ "returnCaseItemId": "…", "approvedRefundAmount": 80, "deductionReason": "Damaged packaging" }]` (and `"deductionKind": "damages"` for damages; no kind is a fee). Ruled under D-307.

  Issue #2787: the operator says whether an amount withheld on a return line is a fee or damages, and damages get a debit note.

  - The settlement asks, for each return line approved below its default, _Fee / part of the sale (with VAT)_ or _Damages / contractual penalty (debit note, outside VAT)_, with neither preselected (a refused parcel's one kind, _Damages_, is chosen already) and a hint under each, and a required _Reason_ whose label names the document that prints it. A fee stays on the invoice and the correction names it with the operator's reason. Damages are credited with the goods in full and documented on a debit note issued by invoices, checked before any money moves and issued after the refund and the correction.
  - `deductionReason` is required on a reduced return line: `422 VALIDATION_FAILED`, `details.code` `deduction_reason_required`. No kind is a fee. A kind on a line that withholds nothing, or on a complaint line, answers `deduction_not_applicable`.
  - A refused parcel withholds damages only: a fee, or no kind, answers `delivery_refused_withheld` with `allowedKinds: ["damages"]`, and the settlement offers only _Damages_ on its lines.
  - With invoices off the settlement warns and settles, recording the note `unavailable`; a failed note is recorded `failed`. `POST /api/v1/admin/returns/:id/debit-note` (`returns:write`) issues it later, recorded as `return_case.debit_note.record`: `503` while invoices is off, `409 INVALID_TRANSITION`, `details.code` `debit_note_not_pending`, when nothing is pending.
  - The case page shows each line's deduction and the case's debit note, with its download and its retry. The admin detail carries `items[].deduction` and `debitNote`; the storefront's does not. `return.settled` names each reduced line's kind and the note's outcome and id, never an amount or a reason.
  - The customer's and the guest's erasure clear the reason on the lines of the erased cases; an issued note keeps its copy.
  - Migration `20261221T133825_returns_deduction_kind_and_debit_note` adds the kind, amount and reason to `return_case_items` and the note's outcome, id and number to `return_cases`. A line settled before it reads as a fee and gets no note.

- ca55f0e: Issue #2787: a return settled before the order's first VAT invoice is corrected straight after it.

  - Each return case settled with a refund or a credit before the first invoice gets its own corrective invoice, issued straight after that invoice under the returns lock, in the order the refunds were recorded. The invoice less its corrections is what was paid less what was refunded. One that cannot be issued leaves the invoice issued, shows as failed on its case, and is issued from the case with _Issue corrective invoice_, now offered on a return as on a complaint.
  - Before the first invoice the correction is mandatory for a return: the settlement answers `correctiveInvoiceRequired: true`, shows _Create corrective invoice_ ticked and disabled, and ignores `createCorrectiveInvoice: false`. After the invoice the choice is the operator's, as before.
  - When a line came back in full before the invoice after a complaint on it, the return case that completes it issues one correction crediting the return refund and the complaint money together. The complaint gets no correction of its own for that line; its outcome is recorded as issued with that document, and its audit entry `return_case.corrective_invoice.record` carries `includedInReturnCaseIds`.
  - A correction names the return and the day it was settled in `returns.time_zone`, and states an amount the operator withheld below the line's default as a gross fee included in the sale.
  - Outcomes recorded before the upgrade are read at runtime, with no migration. On an order not invoiced yet, a return's `not_due` and a return's or complaint's `not_requested` are shown as `awaiting_invoice` and corrected after the invoice. On an order invoiced before the upgrade nothing changes.
  - A complaint left failed on an invoice issued under 0.116.0, whose line returned in full before that invoice, is refused with `409 RETURN_CORRECTION_MANUAL_REQUIRED` and nothing is issued: hand it to the accountant for a manual correction.
  - A case with a refund but no product line and no charge refunded, which no filing path creates, is never issued a correction that would credit nothing: it is recorded failed through `return_case.corrective_invoice.record`, reported with `RETURN_CORRECTION_NO_LINES`, and refused from the case with `422 RETURN_CORRECTION_NO_LINES` until it is repaired. A case with no product line that refunds a charge is corrected for that charge.

- a6da94d: Issue #2787: a refused parcel settled after the order's first VAT invoice has a mandatory correction.

  - When a case marked _Parcel refused — never delivered_ is settled after the first VAT invoice the platform issued for the order, that invoice covers goods never delivered, so their correction is mandatory, as it is for a return settled before the invoice. `GET /api/v1/admin/returns/:id/settlement` answers `correctiveInvoiceRequired: true`, the settlement shows _Create corrective invoice_ ticked and disabled with a hint saying why, and `createCorrectiveInvoice: false` is ignored.
  - A refused case settled before the first VAT invoice is unchanged: no correction, and its goods stay off that invoice. After a VAT invoice the platform issued, an ordinary return and a complaint settled with a refund or a credit are corrected as well (issue #2819); after a VAT invoice imported from an ERP the correction stays the operator's choice. While `invoices` is off nothing is mandatory.
  - The contracts only describe the new `true` answer of `correctiveInvoiceRequired`; no shape changes.

- bc7b1e9: Issue #2787: an operator can mark a return case _Parcel refused — never delivered_ before settling it.

  - The case page's _Case_ card has a switch for it, saved at once, with a _Parcel refused_ badge in the header while it is on. It is offered on a return of a platform order only, to an operator with `returns:write`, and is shown read-only once the case is settled or closed. The write goes through the Command Bus as `return_case.delivery_refused.set`, recording the mark before and after.
  - `PUT /api/v1/admin/returns/:id/delivery-refused` sets or clears it. A settled case is refused with `409 INVALID_TRANSITION`, `details.code` `delivery_refused_frozen`; a case in a terminal status with `details.code` `delivery_refused_closed`; a complaint with `422 VALIDATION_FAILED`, `details.code` `delivery_refused_not_a_return`.
  - Settled before the order's first VAT invoice, a refused case needs no correction: the settlement answers `correctiveInvoiceRequired: false`, its outcome is a final `not_due`, its refund is not held back for a correction, and _Issue corrective invoice_ is not offered. The invoice leaves its goods off instead.
  - Settled after the invoice, it is corrected like a return, and the correction names the refusal.
  - Migration `20261221T093810_returns_case_delivery_refused` adds `return_cases.delivery_refused`, `false` for every existing case.

- e892dfc: **Breaking.** `POST /api/v1/admin/returns/:id/settlement` with `resolutionType` `refund` or `credit` and `createCorrectiveInvoice: false` is now refused with `422 VALIDATION_FAILED`, `details.code` `corrective_invoice_required`, when the order has a VAT invoice the platform issued; nothing is settled and no money moves. Before, the request was accepted and the case recorded its correction as `not_requested`. A client that sent `{ "resolutionType": "refund", "lines": [ … ], "createCorrectiveInvoice": false }` for such an order must now send `"createCorrectiveInvoice": true`, or leave the field out. Ruled under D-307.

  Issue #2819: once the platform issued the order's VAT invoice, every settlement that lowers its value issues a corrective invoice.

  - This covers a returned-goods refund, partial or full, a complaint settled with a refund or a credit, and a refused parcel. The settlement shows _Create corrective invoice_ ticked and disabled, with a hint saying the platform issued the order's VAT invoice. If that invoice is issued while the form is open, the settlement is refused, the page says so, and the option is fixed on.
  - Unchanged: when the order's VAT invoice was imported from an ERP, or `invoices` is off, the option stays the operator's and the hint says the corrective invoice is issued where the invoice was issued. A replacement or a repair moves no money and issues no correction. Before the order's first VAT invoice the correction follows that invoice and `createCorrectiveInvoice: false` is still ignored; a refused parcel before it needs none.
  - Outcomes already recorded as `not_requested` are not migrated and no correction is issued for them; the 0.117.0 upgrade note asks to review them with an accountant.
  - `GET /api/v1/admin/returns/:id/settlement` gains `correctiveInvoiceBasis` on an open case with an order: `platform_invoice`, `awaiting_first_invoice` or `issued_elsewhere`, absent where nothing is corrected. `settlementPrefillSchema` and the new `correctiveInvoiceBasisSchema` in `@endora-commerce/contracts` describe it.

### Patch Changes

- 1eb9eaf: Issue #2713: the returns status, reason and clause editors offer every language enabled on the Languages screen, not only English and Polish.

  - A return status's name and a return reason's label have one field per enabled language, plus any other language the record already stores. One is enough. The status's default name is the English one, or else the first offered language that has one. A save keeps every stored language.
  - The clause editor has a tab per enabled language, after the default language (`en`), plus any other language the clause holds.
  - The _Missing_ badge in the status, reason and clause lists counts the enabled languages and names them in the admin's language.
  - Bundle keys: `statusConfig.field.nameEn` / `namePl` become `statusConfig.field.nameIn`, and `reasons.field.labelEn` / `labelPl` become `reasons.field.labelIn`. `names.language.en` / `.pl` are removed. The validation messages and the field hints no longer name English and Polish.
  - `NameDraft` is `Record<string, string>`. `primaryName(draft, order?)` and `missingLanguages(names, languages)` take the offered languages.

- 28f1de2: Issue #2903: a return settlement retried with other damages than the debit note already issued for the case, or with no damages at all, is refused.

  - `ERROR_CODES.DEBIT_NOTE_AMOUNT_CHANGED` (422): a debit note asked again for a return case with other line amounts or another total than the note issued for it, or a settlement of the case that withholds no damages while its note stands.
  - `DebitNotePort.validateNoNoteForReturn(returnCaseId)`: refuses with `DEBIT_NOTE_AMOUNT_CHANGED`, `requestedTotal` `0.00` and no `requestedLines`, when a note is already issued for the case; a case with no note answers nothing. A first note with no line stays `DEBIT_NOTE_EMPTY`.
  - `debitNotePort.validateForReturn` and `issueForReturn` compare the note already issued for the case with the input: the same amount on each order line and the same total answer that note, as before; other amounts are refused with `422 DEBIT_NOTE_AMOUNT_CHANGED` and nothing is issued. `details` carry the issued note's `debitNoteId`, `number`, `currency`, `total`, `lines` and `lineAmounts`, beside `requestedTotal` and `requestedLines`, with `returnCaseId`. The English and Polish sentences name the note's number, total and amount on each line.
  - A settlement whose last step failed after the note was issued can be settled again. With the same damages it takes that note; with other damages, or with none (every line refunded in full, or the amount withheld as a fee), it is refused before the refund and the correction, and the case page shows the sentence. While `invoices` is off nothing is asked, and a settlement without damages settles as before.

- f6ad306: The links in the e-mails about a return or complaint open the shop of the case's own sales channel (**Storefront URL**, `sales_channels.storefront_url`). They always used `STOREFRONT_BASE_URL` before, so a shop with two channels on two hosts sent every buyer to one of them. A channel without a Storefront URL still uses `STOREFRONT_BASE_URL`.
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
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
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
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/email-components@0.117.0

## 0.116.0

### Minor Changes

- 44b600e: Issue #1364 — `returnRefundReadPort` implements `listPriceReductions(orderId)`: per order line, the sum of the approved amounts of the order's complaints settled with a refund or a credit, whatever state the refund is in, read in the caller's tenant scope. It is the same set and the same amounts the default refund counts against the line (the new `complaintMoney`, which `caseDefaults` now reads too), so an invoice issued afterwards and the refunds agree about the order. No behaviour of a settlement changes.
- bba807c: Issue #2754 — a complaint settled with a refund or a credit before the order's first VAT invoice records its refund's corrective invoice as `awaiting_invoice` instead of `not_due`; a return settled before the invoice stays `not_due`. The new `returnCaseCommandPort` (`ReturnCorrectiveInvoiceService`) issues those corrections straight after the invoice, through `correctiveInvoicePort.createCorrection` with the input the settlement builds (`buildCorrectionInput`, shared by both), and records each outcome, `issued` or `failed`, through the Command `return_case.corrective_invoice.record`. Its audit-log entry holds the refund and the correction by id, the outcome and the trigger code (`invoice_issued` or `operator`).

  The Command lives in `src/backend/commands/return-case-corrective-invoice-record.command.ts`. A case whose lines cannot be read or whose outcome cannot be recorded is reported in `failed` for that case, and the next case is still attempted; only a `ModuleDisabledError` is thrown.

  `POST /api/v1/admin/returns/:id/corrective-invoice` (`returns:write`) issues a waiting, failed or legacy `not_due` complaint's correction, under the order's returns lock; an issued one answers as it is, and one whose order still has no VAT invoice answers its outcome unchanged. The case screen shows a waiting and a failed corrective invoice, both with _Issue corrective invoice_, and reads the session only where that action can appear.

  The correction is mandatory for a complaint settled with money before the order's first VAT invoice: the settlement ignores `createCorrectiveInvoice: false` for it, the prefill answers `correctiveInvoiceRequired: true`, and the settlement form shows the option ticked and disabled with a hint. Whether the order has its VAT invoice is read through `invoices`' published `invoiceReadPort.listForOrder`, a new `degrades-without` edge in the manifest; with `invoices` off the correction is not mandatory.

  The day a complaint's reduction was agreed is the calendar day in the channel's `returns.time_zone`, not the UTC day, both at the settlement and after the invoice (`calendarDay` is exported from `domain/withdrawal-period.ts`; `createReturnsTimeZoneResolver` is shared by the plugin and the port).

  `listForOrder` marks a complaint's refund whose correction waits with `awaitingCorrection: true`.

  **Complaints 0.115.0 left on `not_due`.** 0.115.0 recorded a complaint settled with money before the order's first VAT invoice as `not_due`. Nothing is backfilled; at runtime a complaint's `not_due` is read as `awaiting_invoice`: `issuePendingCorrectiveInvoices` picks it up after the order's first VAT invoice, `listForOrder` marks it `awaitingCorrection`, and the case offers _Issue corrective invoice_ for it. The refund keeps no reason of its own, so the case's `kind = complaint` is what tells it apart: in 0.115.0 `not_due` was written only for `order_not_invoiced`, and since 0.116.0 no complaint is recorded `not_due`. A return's `not_due` is final and untouched.

  **Migration.** One migration widens the `refunds_corrective_invoice_outcome_check` constraint to `awaiting_invoice` and `failed`. Its `down` maps both to `not_requested`. Rows written before it are not backfilled: a complaint settled before the upgrade keeps `not_due` on its row and is picked up at runtime, as above.

  `@endora-commerce/mod-i18n` ships the sentence for the new `INVALID_TRANSITION` detail token `corrective_invoice_not_pending` (a case with no corrective invoice waiting), in English and Polish.

### Patch Changes

- 8727385: Issue #1365 — a return settled after the invoice sends its corrective invoice the line's whole default share of the order discount, whatever amount was approved, instead of a share scaled to the approved amount. The correction credits the returned goods at the approved amount plus that share, at their VAT rate, and the share on the 0 % discount line, so what was withheld stays at the goods' rate and the corrected invoice splits VAT the same way as an invoice issued after the same return. The correction's total, the refund and the credit are unchanged. The settlement and the returns read port take the figure from one helper, `returnedLineDiscount`; `carriedDiscount` is removed.

  **Behaviour change on upgrade.** It applies to new corrections only: a correction for a return approved below its default now shows more VAT credited at the goods' rate and a larger discount-line credit, for the same total. Corrections issued before the upgrade are not changed, and a later correction of the same invoice is never refused because of them.

- 0a4ccac: `paymentRefundPort` caps a gateway refund at what the order's paid payment can still refund, and
  recognises a retry by its `idempotencyKey`. Each key gets a row in the new
  `payment_refund_records` table (`Migration20261213T153842PaymentsRefundRecords`), written as
  `pending` with the payment row locked, before the gateway is called. The gateway's answer is
  stored on the row after the lock is released. Both writes are Commands,
  `payment.refund_claim` and `payment.refund_record`, and their audit entries record ids, the key
  and the state, never an amount.

  - A new or failed key above `amount − max(refundedAmount, the payment's other issued and pending
refunds)` is refused with `422 PAYMENT_REFUND_EXCEEDS_REMAINING` (`requested`, `maximum`,
    `currency`), and the `GatewayRefundHandler` is not called.
  - A key already issued (or `pending_manual`) for the same amount is replayed: the stored answer is
    returned and the handler is not called. A return settlement retried after its corrective
    invoice failed therefore settles instead of being refused or refunded twice.
  - A key reused for another amount is refused with `422 PAYMENT_REFUND_AMOUNT_CHANGED`
    (`requested`, `recorded`, `currency`).
  - A key left `pending` by a handler that threw is sent to the handler again, uncapped, with the
    same key.

  A gateway order without a paid payment row is refunded as before. Both codes are declared in the
  payments manifest, with English and Polish sentences. `GatewayRefundHandler` and
  `@endora-commerce/contracts` are unchanged. The returns module page documents the two refusals
  on its settlement route.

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

- 6c659b1: The values a template e-mail carries follow every enabled language, not only English and Polish.
  The role in an organization invitation (`organizations`) is named in the system-default sales
  channel's language when it is enabled. The kind of a return or complaint (`returns`) is read from
  the module's translations, new keys `notifications.kind.return` and `notifications.kind.complaint`,
  so an operator's translation applies; its status, and the sales channel in a quote request e-mail
  (`quote_requests`), are named in the e-mail's language, then by a name stored for the same primary
  language, then by the default name, then in English. A quote request e-mail names a channel with
  none of these by its code rather than by a name in a third language. A language that is not enabled
  reads English.
- 935843f: Every returns write that recorded its audit-log entry by hand runs as a Command: a return status's create, update and removal and the transition set (`return_status.create`, `.update`, `.delete`, `.replace_transitions`); a return reason's and a return delivery method's create, update and removal (`return_reason.*`, `return_delivery_method.*`); a case's status change (`return.status_changed`), from the admin transition, authorize, reject, bulk transition and shipment receipt routes and from a customer cancelling their own case; the customer's choice of a return delivery method (`return_case.select_delivery_method`); a return shipment's create and receipt (`return_shipment.create`, `.receive`); and a settlement (`return.settled`). Each write and its one audit-log entry commit together, and a write that is refused or fails records nothing. A status change used to be recorded after it had committed, and an entry that could not be written was dropped; it is now part of the write. A settlement still records `return.settled` and the case's `return.status_changed` into `resolved`, now on one transaction. The action names, the objects, the recorded state and the number of entries are unchanged. The Command Bus names the actor from the request: an administrator's entry now carries the request's IP address and user agent, which these entries left empty until now, and a customer cancelling their own case is recorded as `actorCustomerAccountId`, where it was recorded as `impersonatedCustomerAccountId`, with no IP address or user agent. `ReturnStatusGraphService`, `ReturnTransitionService`, `ReturnReasonService`, `ReturnDeliveryMethodService`, `ReturnShipmentService` and `ReturnSettlementService` take the Command Bus in place of the audit-log writer they took; `ReturnTransitionService.prepare` hands back a transition as a Command that has not run, which the settlement runs as a child of its own; the `auditLog` option of the module's composition and `ReturnsCradle.auditLogService` are removed.
- b4522a8: A record's child rows now carry their record's tenancy classification instead of none: `CartItem`
  is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestItem` is
  `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, `OrderItem` and `OrderAppliedPromotion`
  are `@TransitivelyScoped('Order', 'orderId')`, and `ReturnCaseComment`, `ReturnCaseItem`,
  `Refund` and `ReturnShipment` are `@TransitivelyScoped('ReturnCase', 'returnCaseId')`. They were
  `@GlobalEntity`. The classification attaches no query filter, so no table, column or reply
  changes: the rows are still read only after their cart, quote request, order or return case has
  been loaded through the module's scoped read, and only by that record's id. A guest return case's
  rows follow the case's empty organization.
- f539269: `return_case_comments`, `return_case_items`, `return_shipments` and `refunds` now reference `return_cases(id)` by `return_case_id` (`<table>_return_case_id_foreign`), all `on update cascade`. Deleting a return case deletes its comments, lines and shipments (`on delete cascade`); deleting a case that has a refund is refused (`on delete restrict`), so a refund is never removed with its case. A row naming a case that does not exist is refused when its transaction commits (`deferrable initially deferred`), so filing a case still writes the case, its lines and its comments in one flush; the delete rules act at the delete itself. The migration `Migration20261217T180428ReturnsChildForeignKeys` deletes nothing and does not stop: a table with no row naming a missing case gets a validated reference; a table with such rows keeps them, gets the reference `NOT VALID`, which checks every new or changed row, and the migration raises a `NOTICE` with the table and the count, which `migrate` does not print. The 0.116.0 upgrade note gives the query that lists a reference left `NOT VALID`, the query that finds those rows and the `validate constraint` statement to run once they are removed or repaired. A second run changes nothing; `down()` drops all four references.
- c17c7fb: Returns replies follow every language enabled on the Languages screen, not only English and Polish. The buyer's and the guest's form, case list, case detail and tracking page, and the clause copy a filed case stores, are answered in the request's language. A clause's label and text are read together in that language, then in a language stored for the same primary language, then in English, then in the first language that has both, and the case records the language they were read in (before, it recorded the request's language even when the clause was shown in English). A status label is read in that language, then in its same-primary-language name, then by its default name, then by its English name, then as its code. The admin CSV export is worded in the administrator's language, and the shop's new-case e-mail names a guest ("{name} (guest)") in the sales channel's language.
- b6ad139: `return_case_attachments.return_case_id` now references `return_cases(id)` (`return_case_attachments_return_case_id_foreign`), and `return_cases.order_id` now references `orders(id)` (`return_cases_order_id_foreign`), both `on update cascade on delete restrict`. Deleting a return case that has attachments is refused, so whoever deletes a case removes its attachments and their stored files first; deleting an order that has a return case is refused, as it already is for its payments, invoices and shipments. A null stays allowed in both columns: a pending upload has no case yet, and a complaint without a platform order has no order. The attachment reference is checked when its transaction commits (`deferrable initially deferred`), so filing a case still claims its pending uploads in the same flush that inserts the case; the order reference is checked at once. The migration `Migration20261217T193830ReturnsCaseAttachmentAndOrderForeignKeys` deletes nothing and does not stop: a table with no non-null value naming a missing row gets a validated reference; a table with such rows keeps them, gets the reference `NOT VALID`, which checks every new or changed row, and the migration raises a `NOTICE` with the table and the count, which `migrate` does not print. The 0.116.0 upgrade note gives the query that lists a reference left `NOT VALID`, the queries that find those rows and the `validate constraint` statements to run once they are removed or repaired. A second run changes nothing; `down()` drops both references.
- 757733f: Issue #2700 — the module page gains a _Demo reset_ section: a demo reset leaves the attachment files of the demo organization's return cases and unclaimed uploads in object storage and reports them, and the section says how to remove them by hand for the `local`, `s3` and `gcs` backends.
- 9a264e8: Issue #2701 — `returns` declares an `uninstallHook`. On a hard uninstall (`module:uninstall returns --hard`), before the module's migrations drop `return_case_attachments`, it logs a warning for each storage backend that still holds attachment files: the backend, the key prefix `returns/`, the number of files, how many of them are unclaimed uploads, and up to three example keys. It deletes no file and no row; the files are left in object storage and the operator removes them by hand after the uninstall, as the module page's _Uninstalling_ section and the 0.116.0 upgrade note describe. A soft uninstall returns at once and logs nothing. A database without the table logs nothing either, so the hook never refuses an uninstall.
- 74e5cec: `return_case_items.order_item_id` now references `order_items(id)` (`return_case_items_order_item_id_foreign`, `on update cascade on delete restrict`, checked at once), and `return_case_attachments.return_case_item_id` now references `return_case_items(id)` (`return_case_attachments_return_case_item_id_foreign`, `on update cascade on delete set null`, checked when its transaction commits). Deleting an order line that a return line names is refused, as it already is for an order line that holds stock; deleting a return line keeps its attachments on the return case and clears the line they named. A null stays allowed in both columns: a line of a complaint without a platform order has no order line, and a file sent for the whole case has no line. Filing a case still records each claimed file's line in the same flush that inserts the lines. The migration `Migration20261218T200247ReturnsLineForeignKeys` deletes nothing and does not stop: a table with no non-null value naming a missing row gets a validated reference; a table with such rows keeps them, gets the reference `NOT VALID`, which checks every new or changed row, and the migration raises a `NOTICE` with the table and the count, which `migrate` does not print. The 0.116.0 upgrade note gives the query that lists a reference left `NOT VALID`, the queries that find those rows and the `validate constraint` statements to run once they are removed or repaired. A second run changes nothing; `down()` drops both references.
- 2dc04e9: Choosing a return delivery method for a return case records, in the audit-log entry
  `return_case.select_delivery_method`, the chosen method's id and who bears the cost, and no longer
  the cost itself (`appliedReturnCost`). The buyer is still answered the cost and the case still
  stores it; a report that read it from the entry reads it from the case or from the method the entry
  names. Entries recorded before the upgrade are left as they are.
- e700c18: `ReturnCommentService.listForCustomer` is removed. Nothing in the module called it; a buyer's
  return-case comments are read as before.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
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
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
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
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [a202da3]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
  - @endora-commerce/email-components@0.116.0

## 0.115.0

### Minor Changes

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

- edfc1fc: `request.responseLanguage()` answers any enabled translation language (#2437).

  - `platform`: **breaking for module and overlay code.** `request.responseLanguage()` now returns a
    `TranslationLanguage` — any language enabled on the Languages screen, as the error envelope
    already did — instead of `'en' | 'pl'`. Code that assigns it to a `SupportedLanguage` no longer
    compiles: pass it on as a `TranslationLanguage` where it only reaches module prose, read operator
    text with `pickOperatorText`, or keep the old answer with
    `supportedLanguageOf(await request.responseLanguage())`.
  - `contracts`: `pickOperatorText(texts, language, recordDefault)` reads operator-entered text in a
    language: the exact key, then the same primary language (`de-AT` for `de`), then the record's own
    default, then English — never a third language, and never a blank entry. `operatorTextIn(texts,
language)` answers the text with the language that supplied it, or `null`.
  - `contracts`: `CustomFieldValuePort.validateForCustomerInput` and
    `validateAndMergeForCustomerInput`, `QuoteRequestReadPort.statusName` and
    `TaskContextDescriptor.renderNote` take a `TranslationLanguage`. An implementation of
    `renderNote` or `statusName` must accept any language code.
  - `mod-custom-fields`: field and option labels on the buyer input surfaces and in
    `describeForCustomer` are read with `pickOperatorText`.
  - `mod-tasks`, `mod-projects`, `mod-organizations`, `mod-quote-requests`, `mod-cms`,
    `mod-customer-notifications`, `mod-transactional-emails`: replies worded from the module's own
    bundle follow any enabled language.
  - `mod-projects`, `mod-quote-requests`, `mod-returns`: project links, quote channel names and return
    labels still answer in English or Polish; the remaining sites are listed in #2437.

- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- c68fde0: `%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
- c68fde0: Every CSV writer writes its cells through one shared `csvCell(value, { separator?, numeric? })`, new in `@endora-commerce/contracts`: a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with an apostrophe so a spreadsheet does not read it as a formula, then quoted per RFC 4180. A column the writer marks `numeric` keeps a plain number such as `-12.50` or `-3,00` as it is. `readCsvCell(value)` is the inverse an import applies: it drops that apostrophe. `neutraliseSpreadsheetCell` moves to the same file and is still exported from `forms-logic`. The writers: the order and return exports, the newsletter subscriber export, the import and export centre (whose products file keeps its own guard, `ImportExportAdapter.guardsOwnCells`), a product feed's run issues, a coupon batch export, the forms entry export, the price-book export and refused rows, and the dictionary orphan list. The categories, stock and price-book imports read the prefix back off.
- Updated dependencies [e8de3cb]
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
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [19d9ab3]
- Updated dependencies [19d9ab3]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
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
  - @endora-commerce/platform@0.115.0
  - @endora-commerce/email-components@0.115.0

## 0.114.0

### Patch Changes

- 8b82f19: `return_case.erase_personal_data` and `return_case.guest_data.erase` are declared erasures
  (manifest `erasureActions`, `specs/189-command-middleware/` T102), each carrying its own erasure
  grant, so erasing an anonymised account's return-case personal data — from the event and from the
  daily sweep — and erasing a closed guest case's personal data — from the retention sweep and on an
  operator's request — pass a deployment's catch-all or prefix `admit`, which refused them before.
  Only an `admit` that names the action exactly can hold one. `ReturnErasureService` and
  `GuestDataErasure` take a required `erasure` grant.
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
  - @endora-commerce/admin-kit@0.114.0
  - @endora-commerce/email-components@0.114.0

## 0.113.0

### Minor Changes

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

- 24d63e2: Organization merge participant (issue #1907, `specs/192-organization-merge/` T050): the loser's return cases, their attachments and its withdrawal statements are re-pointed to the survivor through the new irreversible `return_case.merge_reassign` Command (`records` phase).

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

- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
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
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [3086641]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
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
  - @endora-commerce/admin-kit@0.113.0
  - @endora-commerce/email-components@0.113.0

## 0.112.0

### Minor Changes

- 8a06dc5: **Returns: notifications, and complaints about goods bought elsewhere, with attachments and clauses.**

  **Breaking for API callers: `attachmentAssetIds` and the JSON `{ assetId }` attachment body are removed.** They linked any asset id without checking that it existed, belonged to the caller or was a file a case may hold, and nothing displayed the link. Files are now uploaded and stored by `returns` itself.

  - Old: `POST /api/v1/returns` with `{ …, attachmentAssetIds: [assetId] }`, and `POST /api/v1/returns/:id/attachments` with the JSON body `{ assetId }` (`addReturnAttachmentRequestSchema`).
  - New: upload each file first with `POST /api/v1/returns/uploads` (multipart: `file`, `type` = `photo` | `proof_of_purchase` | `other`), which answers `{ uploadId, … }`. Then file the case with `{ …, attachments: [{ uploadId }] }`. To add a file to a case already filed, post it as multipart (`file`, `type`) to `POST /api/v1/returns/:id/attachments`. Download with `GET /api/v1/returns/:id/attachments/:attachmentId/file` (customer) or `GET /api/v1/admin/returns/:id/attachments/:attachmentId/file` (admin).
  - `returnAttachmentSchema` no longer carries `assetId`. It now carries `type`, `filename`, `mimeType` and `sizeBytes`. `addReturnAttachmentRequestSchema` is gone; `returnUploadSchema`, `returnAttachmentUploadFieldsSchema` and `RETURN_ATTACHMENT_LIMITS` are new. Limits: JPEG, PNG, WebP or PDF, judged by content; 10 MB per file, 30 MB per submission, 10 files per case. A refused file answers `422 RETURN_ATTACHMENT_REJECTED`.
  - **Upgrade note:** attachment rows written by the old API keep their `asset_id`. The migration fills in their `organization_id` from their case and types them `other`. They stay in the database but are not listed on the case and cannot be downloaded, because no stored file stands behind them.

  **`@endora-commerce/mod-returns`**

  - **Notifications.** Four transactional e-mails, editable and switchable under _Transactional emails_ (group `returns`), in English and Polish:
    - `return_new_case`, to the new setting `returns.new_case_recipients` (`string_list`, up to 10 addresses, per sales channel).
    - `return_submitted`, to the filer.
    - `return_comment_added`, for a customer-visible comment posted with `notifyCustomer: true`.
    - `return_status_entered`, for a status marked `notifyCustomerOnEntry`.
    - Administrators holding `returns:read` also get a bell entry per new case, while `admin_notifications` is present.
    - Delivery runs on the `returns-notifications` BullMQ queue, after commit.
    - `GET /api/v1/admin/returns/notification-health` reports channels whose new-case e-mail goes to nobody.
  - **Who authorized a case.** `return_cases.authorized_by_admin_user_id` is recorded on entering _Authorized_. Existing cases are back-filled from the audit log. The admin list, the detail and the CSV export (`reference`, `authorizedBy`) show it. Every case has a `reference`: the RMA number, else `#` and the first eight characters of the id.
  - **Complaints without a platform order.** Switched on per channel with `returns.off_platform_complaints_enabled` (default off); `returns.proof_of_purchase_required` makes a proof-of-purchase file mandatory.
    - `POST /api/v1/returns` accepts `createOffPlatformComplaintRequestSchema`: lines naming a catalogue product or a model name, a purchase date, a contact and a return address. `createReturnCaseRequestSchema` is now the union of the order and the no-order shapes.
    - Both shapes take an optional `submissionKey`, which makes a repeated submission answer the case already filed (`200` instead of `201`).
    - Such a case has `orderId: null` and `offPlatform: true`, and is settled by `replacement`, `repair` or the new `settled_outside` (with a mandatory `resolutionNote`). Refund, credit and a corrective invoice answer `422 RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM`.
    - New refusals: `403 RETURN_OFF_PLATFORM_DISABLED` and `422 RETURN_PROOF_OF_PURCHASE_REQUIRED`.
    - Admin list filter `origin` (`platform` | `off_platform`).
    - Summaries carry `offPlatform`, `productLabel`, `lineCount` and `purchaseDate`.
  - **Clauses.** `GET|POST /api/v1/admin/returns/clauses` and `PATCH|DELETE …/clauses/:id`, plus the _Return and complaint terms_ screen and palette action.
    - A clause is `must_accept` or `inform_only`, per language, for returns, complaints or both, on one channel or all.
    - `GET /api/v1/returns/form-config` serves the clauses with the toggles and limits.
    - A filed case stores the clauses shown with it (`acceptedClauses`, `clausesAcceptedAt`). A missing or outdated acceptance answers `422 RETURN_CLAUSES_NOT_ACCEPTED`.
  - **Erasing personal data.** On `customer_account.anonymized.v1` the account's cases lose their contact, return address and files (`personalDataErasedAt`). The daily `returns-maintenance` pass catches up on an anonymisation missed while the module was off, and deletes uploads never filed after 24 hours.
  - **Event** `return_case.created.v1` (`ReturnCaseCreatedEventV1Schema`) is emitted after a case is filed. `ReturnStatusEvent.orderId` may now be `null`.
  - **Dependencies.** New binding dependencies: `_i18n`, `admin_users`, `assets_library` and `catalog`. `admin_notifications` is a `degrades-without` edge. The package now has a peer dependency on `@fastify/multipart` `^10`.
  - **Migrations.**
    - `20261113T145001_returns_authorizer_status_notifications` adds the authorizer and the per-status e-mail flag.
    - `20261113T155433_returns_off_platform_complaints` makes `return_cases.order_id` nullable, adds the purchase, contact, address, clause, note, submission-key and erasure columns, reshapes `return_case_attachments`, and creates `return_case_clauses`. Rolling it back is refused while a case without a platform order exists.

  **`@endora-commerce/mod-transactional-emails`** publishes `transactionalEmailStatePort` (`TransactionalEmailStatePort.isActive(code)` in contracts). It reports whether a transactional e-mail is switched on, and `false` for an unknown code.

  **`@endora-commerce/admin-kit`** resolves the palette icon `FileCheck`, which `KnownIconNameSchema` now accepts.

- bd47236: **Returns: complaints from guests without a customer account, followed through a private tracking link.**

  **`@endora-commerce/contracts`**

  - **Widened, handle `null`:** `returnCaseSummarySchema.customerAccountId` and `returnCaseDetailSchema.customerAccountId` are now `uuid | null`. `null` means a guest's case, which also has no `organizationId`. An admin consumer that read the field as always set must handle `null`.
  - `ReturnCaseCreatedEventV1Schema` gains `guest: boolean`, and its `organizationId` is `uuid | null` (`null` exactly when `guest`).
  - Admin shapes: `adminReturnsListQuerySchema.origin` accepts `off_platform_customer` and `guest` beside `platform` and `off_platform` (unchanged meaning: both kinds bought elsewhere). Summaries and details carry `guest`; details carry `contactVerifiedAt`, `trackingLinkValidUntil` and `guestDataErasureDueAt`; a comment's `authorKind` may be `guest`; an attachment carries `uploadedByGuest`. New `adminEraseGuestDataRequestSchema` (`{ confirm: true }`) and `adminEraseGuestDataResultSchema`.
  - Guest shapes, new: `guestAvailabilitySchema`, `guestVerificationRequestSchema`, `guestVerificationAcceptedSchema`, `guestSessionRedeemRequestSchema`, `guestSessionSchema`, `guestFormConfigSchema` (180's `returnFormConfigSchema` plus `reasons` — the active complaint reasons, since `GET /api/v1/returns/reasons` needs a customer session — `verifiedEmail`, `sessionExpiresAt` and `confirmationEmailEnabled`), `createGuestComplaintRequestSchema` (`.strict()`: a body naming an account, an organization or an order is refused), `guestCaseFiledSchema`, `guestCaseViewSchema` (which includes `rejectionReason`, `string | null`), `guestCommentRequestSchema`, `guestTrackingAttachmentFieldsSchema` and `guestLimitSchema`.
  - Error codes: `RETURN_GUEST_COMPLAINTS_DISABLED` (403), `RETURN_GUEST_SESSION_REQUIRED` (401), `RETURN_GUEST_LINK_INVALID` (410), `RETURN_TRACKING_LINK_INVALID` (404), `RETURN_GUEST_LIMIT_REACHED` (429, `details.limit`) and `RETURN_GUEST_DATA_ERASED` (409).

  **`@endora-commerce/mod-returns`**

  - **Complaints from guests.** New per-channel setting `returns.guest_complaints_enabled` (default off), effective only while `returns.off_platform_complaints_enabled` is on for the same channel. A visitor without an account confirms an e-mail address by a one-time link (60 minutes, redeemed by a POST so mail scanners cannot use it up), gets a 24-hour guest session, and files a complaint without a platform order on 180's form. The case has no customer account and no organization and is never attached to an account. Anonymous routes under `/api/v1/returns/guest/*`.
  - **Tracking link.** Every guest case has one private link, `/api/v1/returns/track*` with the token in the `X-Returns-Tracking-Token` header: read the case, reply and add files while it is open. It stops working 90 days after the case closes, on erasure, or when an administrator sends a new one (`POST /api/v1/admin/returns/:id/guest/tracking-link`, `returns:write`). The link is sealed with the platform's cursor seal, so rotating `SESSION_COOKIE_SECRET` voids every guest link.
  - **Who sees guest cases.** Only administrators whose tenant scope is unrestricted; for everyone else a guest case is absent from lists, counts, search, export, saved views and the bell, and a direct id answers 404. The admin list filters by the new origins, marks guest rows, and finds a case by its exact contact e-mail; the CSV export gains a `guest` column.
  - **Retention and erasure.** New global setting `returns.guest_data_retention_days` (default 90, read clamped to 30–3650). The daily `returns-maintenance` sweep erases a guest's contact, return address and files that long after the case enters a terminal status (`closed_at` is now written on terminal entry), and deletes verification records after 7 days. New permission `returns:erase_personal_data` (requires `returns:read`) and `POST /api/v1/admin/returns/:id/guest/erase` erase at once, in any status. Anonymising a customer account does not touch guest cases with the same address.
  - **E-mails.** Seven transactional templates in English and Polish: `return_guest_verification` and `return_guest_submitted` (neither can be switched off), `return_guest_comment_added`, `return_guest_status_entered`, `return_guest_authorized`, `return_guest_rejected` and `return_guest_link_reissued`. The shop's `return_new_case` names a guest as "{name} (guest)".
  - **Audit.** Guest writes are Commands recorded with `by: 'guest'`: `return_case.create`, the new `return_case.comment.add_by_guest`, and `return_case.attachment.add`; plus the new `return_case.tracking_link.reissue` and `return_case.guest_data.erase`. No entry holds a guest's contact value, comment text or token.
  - **Migration** `20261116T104415_returns_guest_complaints` makes `return_cases.customer_account_id` nullable with checks that a guest case has no organization, adds the guest columns to cases, comments and attachments, and creates `return_guest_verifications`. Rolling it back is refused while a guest case exists.

- 8b29aae: A credit resolution on a return of an order paid by a related payer credits the payer (`payerOrganizationId ?? organizationId` from the order's return context) instead of the buyer.

### Patch Changes

- e78d27d: Adds source comments only. Each comment marks a place where the new raw-enum lint rule is waived on purpose. Nothing these packages emit changes.
- 988436f: Sales admin screens drop the page descriptions that repeated their title or addressed developers (issue #1436, UX audit 2026-11-17, DS-02). The Orders, Customers, Returns, Quote requests, Carts and Organizations lists, the order and quote-request create screens, Order statuses, Return statuses, Payment methods, Credit limits, the promotion editor, Promotion statistics, Order on behalf, New organization, Change tax ID and Convert to company no longer show a description. The payment and delivery method Integrations cards drop their one-line intro.

  Kept descriptions are now one line: Return delivery methods ("A return cost of 0 means the shop pays for the return."), Delivery methods ("Price changes don't affect orders already placed."), Promotion rules, Online customers and Customer groups ("A customer's own group overrides their organization's."). New organization says that members are invited from the organization's page beside its Save, as `create.hint.inviteMembers`.

  Translation keys removed from both `en` and `pl`: `core` `orders.page.description`, `orderCreate.description`, `orderStatusConfig.description`, `rfq.list.description`, `rfqCreate.description`, `organizations.page.description`, `returns.description`, `returns.statuses.description`, `legacyMethods.payment.description`, `legacyMethods.integrations.description`, `legacyMethods.integrations.shippingDescription`, `creditLimits.page.description`, `promotions.edit.description`, `promotionStats.description`, and the unused `rfq.detail.convert.description` and `rfq.detail.approveDescription`; customers `list.description`; carts `carts.page.description`; quick_order `onBehalf.page.description`; organizations `create.description`, `changeTaxId.page.description` and `convertToCompany.page.description`. A deployment that overrides one of these keys can drop the override.

- 4fdc335: More admin screens follow the DS-03 rule that a frame inside a card is a defect unless it is a field (issue #1437, UX audit 2026-11-17).

  - **My profile** is one form card with three sections (identity, author profile, password) under the one Save, and the language preference, which is saved on its own, is the one card beside it. The language Save's result is a status line beside its button, with an icon, in place of a red or green box inside the card. The language select is named by its heading. The screen is on the kit's primitives.
  - **Organization detail, price display mode** (`price_lists`, `organization.detail.after`): the panel has a heading (_Pricing_) and renders as an `EditorSection`, so it follows the mount — one titled card at page level, a section inside a host card. It was a card without a heading.
  - **Return detail** (`returns`): comments and the accepted clauses are rows divided by a rule, not a bordered box each.
  - **Settings** (`settings`): a group's settings are rows divided by a rule inside the group card, not a bordered box each; a changed row keeps its tint and its _Unsaved_ badge.
  - **Form entry notes** (`forms`): notes are rows divided by a rule, not a bordered box each.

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

- c4addef: The three returns configuration lists — return reasons, return delivery methods and return statuses — create from a _New …_ button in the page header that opens a dialog, instead of a form drawn open under the list (issue #1439). With no reason or method yet, the empty state carries that button instead. A missing required field is said at the field, a server refusal stays in the dialog with what was typed, and a success closes the dialog and is said next to the header's button. The statuses screen now says _Status added._ after a create. When every delivery method already has a return setting, the dialog says so instead of offering an empty choice. An operator without `returns:write` — the permission every write route already requires — still sees the three lists, but without _New …_, the row _Delete_ buttons, or the active and e-mail toggles, which are shown disabled. No API, setting, permission or migration changes.
- 35e0829: `ContentLanguageTabs` (`@endora-commerce/admin-kit/components`) is now drawn by the kit's `Tabs` (issue #1445): one tab in the tab order (roving `tabindex`), ←/→ select and wrap, Home/End jump to the ends, and the `.b2b-tabs` look of every other strip instead of filled and outline buttons.

  It gains an optional `idBase` prop. Pass it and wrap the per-language content in `TabPanel`, and every tab names that panel through `aria-controls`; leave it out for a strip that switches page state spread over the screen, which then names no panel:

  ```tsx
  <ContentLanguageTabs languages={languages} activeLanguage={language} onChange={setLanguage} idBase="product-content-language" />
  <TabPanel idBase="product-content-language" value={language} tabIndex={-1}>{fields}</TabPanel>
  ```

  `Tabs` gains the matching optional `controlsPanel` prop (default `true`); `false` omits `aria-controls`.

  With no language to offer the strip draws the kit's `EmptyState` (issue #1448) instead of a grey sentence, with the new `core` key `contentLanguageTabs.emptyHint` (EN and PL) as its line. The catalog's product and category content screens, the CMS block and template editors (their canvas) and the returns clause dialog name their language panel; the CMS page editor and the blog editors, whose language also switches settings fields, keep a strip with no panel.

- b8d1fab: The returns admin screens are translated in full and show names instead of codes (issue #1472). On the case detail, the authorize action, the status transition buttons (now named after the target status, "Move to Received" rather than "→ received"), the items table, the return shipments card (direction and status translated) and the load and action errors have English and Polish text; the order is a link to the order, named by its order number; amounts are formatted in the case currency.

  The return reasons, return statuses and return delivery methods screens use the admin kit's labelled form fields, switches and empty states. A reason's label and what it applies to, a status's name and a return delivery method's name are shown in the operator's language, and a return delivery method is chosen by name instead of by pasting its ID (the ID field stays as a fallback when the delivery methods cannot be read). A return cost of 0 is shown as free. Deleting a reason, a status or a return delivery method now asks for confirmation; the delete runs inside the dialog, which shows a refusal, and focus moves to the next row's Delete or to the form's first field.

  On the case detail, an action's result (authorized, moved, rejected, settled, a shipment recorded or received, a comment added, the consent recorded or revoked) is said beside the control that produced it instead of in a banner at the top of the page; errors are still a banner.

  The `returns.methods.description` key is removed from the shared bundle: the "0 = free" note is now the return cost field's hint, `methods.field.costHint` in the `returns` bundle. A deployment that overrides the old key must move its text there.

- 89dc3b1: Screen readers now read the admin's visible labels, in the admin's language, instead of developer ids (issue #1475). Before, some controls had an `aria-label` that replaced their visible label, such as `customerNote`, `select-all` or `deliveryAddress-street`.

  - **New order** and **new quote request**: the customer, sales channel, payment and delivery method pickers, the customer note and the new-address fields are now named by their labels through `FormField`. Each address side is a group named "Delivery address" or "Billing address", and its saved-address picker carries the same name.
  - **Order detail**: the comment box has a visible label, "Add a comment".
  - **Orders** and **Returns** lists: the selection checkboxes read "Select all orders on this page" and "Select order ORD-…", with the returns equivalents.
  - **Order statuses**: the edit and delete icon buttons read "Edit status …" and "Delete status …". The actions column has a hidden heading, and the delete confirmation is named by its title.

  A new lint rule (`no-restricted-syntax` in the root `eslint.config.js`, admin sources only) rejects an `aria-label` or `ariaLabel` written as a camelCase or hyphenated id. The two sites left in the catalog attribute manager are tracked in #1590.

  Tests that found these controls by their developer ids now find them by their accessible name, or by `id` where two controls share a name.

- 87fb9c3: On the Settings screen a boolean setting is a switch instead of a `true` / `false` list, and an enum setting's options read as labels in English and Polish instead of machine codes (issue #1479). The switch changes the draft like every other field; the page's one Save still writes it. The default and global values under a field read as "On" / "Off" and as option labels too.

  A module labels its enum setting's options in its own bundle, under `settingLabels.<setting code>.options.<option value>`; an option without a label is shown as its value. Every enum setting shipped in the platform now has those labels, except `seo.default_robots`, whose directive pairs are the vocabulary.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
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

- 306a659: The back link above an admin page title now names the screen it leads to, in the words that screen uses for its own title — _Organizations_, _Price books_, _CMS pages_ — instead of _Back to organizations_, _All warehouses_, _Back to list_ or a bare _Back_ (follow-up of issue #1549). A generic _Back_ remains only where a screen was opened from somewhere else and leads back there. The rule is described under `PageHeader` in the admin-kit README.

  The back-only translation keys these screens no longer read are removed: `categoryEditor.backToTree` and `postEditor.backToList` (blog), `bulkOperations.detail.back` and `categoryContent.action.back` (catalog), `common.back` (cms, megamenu), `detail.backToList` (comparisons), `entry.back` (forms), `priceBooks.common.backToList` (price lists), `detail.back` (returns), and `inventory.import.back`, `warehouses.editor.backToList`, `organizations.detail.back` and `rfqCreate.back` (core bundle). A deployment that overrides one of them overrides the destination screen's title key instead. `taxIdScope.back` (organizations) and `productContent.action.back` (catalog, now the fallback while the product name loads) keep their keys with new text; `runs.detail.feedFallback` (product feeds) is new.

- 7ea72af: The way back from a detail, create or settings screen is now always the page header's back link above the title (issue #1549). Organization, New organization, Tax ID scope, Change tax ID, Convert to company, Order statuses, Return, Form entry, Category content, Product content and Comparison drew it as an outline Back button among the header actions, an arrow link above the header, or a button at the bottom of the page. Order statuses now goes back to "Orders" rather than a bare "Back". A form entry that is missing or cannot be loaded shows a "Form entry" heading with the same back link. The admin-kit README names `PageHeader` `back` as the one pattern.
- bfc21d3: Shorter admin copy on the order, quote-request, organization, promotion, invoice and return screens (UX audit text-to-cut pass, issue #1567):

  - Removed lines that repeated what the screen already shows: the description on the invoices list, the line under the customer's price-negotiation override, the line above the default payment / delivery / address fields, and the description of the organization's Roles section.
  - Shortened to one line: the read-only note on price negotiation, the warehouse-precedence hint, the order-confirmation e-mails hint, the parent-organization hint, the empty sales-reps note, the sales-channel hints on order and quote-request creation, the saved-rule copy hint on promotions, and the pending-effects notice on an order.
  - Shortened notices: the "carrier not contacted" shipment notice and the "different refund method" warning on a return.

  Removed translation keys (EN and PL): `invoices.description`, `defaultPreferences.description` (core bundle), `negotiation.customer.description` (quote requests), `roles.tab.description` (organizations). A theme or overlay that overrode them can drop the override.

- 8688a1f: Nine more admin list screens now use the kit `ListPage` (issue #1749): Inventory, Low stock, Warehouses, Availability notifications, Product feeds, Price books, Return reasons, Return delivery methods and Return clauses. Each one has the kit's loading skeleton, a load error with **Retry**, and the result count at the end of the toolbar row. The inventory lists' toolbar is a row above the results, not a strip inside their card. A filter or page change on Inventory, Warehouses, Availability notifications and Price books keeps the rows on screen while it reloads. Return clauses show the kit empty state instead of a bare sentence. Product feeds no longer show _New feed_ twice while there is no feed.

  - `@endora-commerce/admin-kit`: the `ListPage` `tabs` slot is documented as the band between the header and the toolbar, which can also hold a KPI strip.
  - New `en` / `pl` keys: core `warehouses.count`, `inventory.count`, `inventory.lowStock.count`, `inventory.availability.count`; `product_feeds` `feeds.count`; `returns` `reasons.count`, `methods.count`, `clauses.count`.

- 2d0537e: The admin returns list (`GET /api/v1/admin/returns`) now orders both its sorts by `id` after the chosen key, so cases filed at the same instant no longer repeat or go missing across pages (#1760).
- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- c37a362: The returns admin names a return status in the admin's language on the returns list (the status column and the status filter) and in the return detail's header (issue #1815). Before, both showed the status's default (English) name to a Polish admin, while the statuses configuration page and the transition buttons already used the Polish name. A status name stored under a regional key (`pl-PL`) now also answers its language, as the backend's resolution does.
- 5e380e3: An amount withheld on a return is now invoiced as part of the goods' price, at their VAT rate
  (issue #854, owner ruling of 2026-11-07). When a return settled before the order was invoiced
  approved less than its default refund, for example to keep a handling fee, the invoice adds a line
  _Retained on return: product_ (`line_kind: retained`) per order line at that line's VAT rate. Its
  gross is what was withheld and its net makes the rate's VAT row the kept goods' gross plus that
  amount. Until now the amount showed as an overpayment with no VAT document. An order whose every
  line came back is now invoiced when something was withheld on it.

  The returned goods take their whole share of the order discount off the invoice's discount line,
  and the withheld amount carries none. Issued invoices are not rewritten. Run the `invoices`
  migrations: `invoice_lines.line_kind` admits `retained`.

- 599168b: **Returns: reasons and statuses take a Polish name, not only an English one.** The _Return reasons_ and _Return statuses_ screens now have one name field per language, English and Polish, when you create a reason or status. Either name is enough. Each row also has an _Edit_ action, which opens the same dialog to change its names. Editing keeps any other language the record already stores. A status's default name and its suggested code come from the English name, or from the Polish one when there is no English name. The list shows a "Missing: …" badge on a row that lacks a language. The API and the stored data are unchanged.
- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [d908737]
- Updated dependencies [1042e2a]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [f5b8275]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [84b89ed]
- Updated dependencies [b2cd2d3]
- Updated dependencies [e5b17ae]
- Updated dependencies [e78d27d]
- Updated dependencies [596ce81]
- Updated dependencies [b2b41eb]
- Updated dependencies [932821f]
- Updated dependencies [28181ed]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [cec9beb]
- Updated dependencies [d4bda8d]
- Updated dependencies [8e7684c]
- Updated dependencies [87fb9c3]
- Updated dependencies [998ac87]
- Updated dependencies [d0a6c2c]
- Updated dependencies [35e0829]
- Updated dependencies [3f66b6f]
- Updated dependencies [61bdc2a]
- Updated dependencies [649d662]
- Updated dependencies [38adf84]
- Updated dependencies [7329865]
- Updated dependencies [84ed7b6]
- Updated dependencies [1064839]
- Updated dependencies [d2d9d79]
- Updated dependencies [f687479]
- Updated dependencies [074f500]
- Updated dependencies [7624db6]
- Updated dependencies [cec9beb]
- Updated dependencies [7be07f6]
- Updated dependencies [2614e4f]
- Updated dependencies [90320fd]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [cb75825]
- Updated dependencies [a4455db]
- Updated dependencies [f3b2ec8]
- Updated dependencies [f093a02]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [447e829]
- Updated dependencies [2040ae9]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [eeed5c8]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [50d451b]
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [bfbcac2]
- Updated dependencies [ee6062c]
- Updated dependencies [820f089]
- Updated dependencies [f33ffed]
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
- Updated dependencies [bfab5bd]
- Updated dependencies [8a0ec92]
- Updated dependencies [81fcc3f]
- Updated dependencies [12c63fa]
- Updated dependencies [2d6d031]
- Updated dependencies [72637e0]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/email-components@0.112.0

## 0.111.0

### Minor Changes

- d14a4fd: **Personal → company conversion.** An operator can turn a personal (B2C) organization into a company in place: same id, orders, carts, addresses and channels, now with a company name, legal name, tax ID, registered address and VAT status.

  - **Command** `organization.convert_to_company` — one transaction. The tax ID is normalised and checked against the active tax-ID scope. The organization keeps its status; it is stamped approved by the operator when it never was. Its member stays its Administrator, and the conversion is refused when that is not so. `personalAccountId` is cleared and `convertedToCompanyAt` set. The audit records only which fields changed (`changedFields`), whether the approval was stamped, and the scope. Refusals: `409 ORGANIZATION_CONVERSION_REFUSED` (`not_personal`, `deleted`, `owner_not_administrator`; new in `ERROR_CODES`) and `409 ORGANIZATION_TAX_ID_EXISTS`. There is no reverse.
  - **Admin API** `POST /api/v1/admin/organizations/:id/convert-to-company` (`adminOrganizationConvertToCompanyBodySchema`) under the new permission `organizations:convert-to-company`. With `validateTaxId: true` — which also needs `customers:manage`, the VAT validation's own permission — a VAT validation runs **after** the conversion commits; its outcome is returned as `vatValidation`, and a failing provider does not undo the conversion. The admin conversion form offers _Validate the tax ID after converting_ (ticked by default) only to an operator holding `customers:manage` and sends `validateTaxId: false` otherwise, so the default form is never refused `403`.
  - **Port** `organizationCommandPort` (`OrganizationCommandPort.convertToCompany`) for admin routes and server code, never for a customer-facing route. **It checks no permission**: the caller is the gate. It runs with the ambient actor and runs no VAT validation.
  - **Event** `organization.converted_to_company.v1` `{ eventId, occurredAt, organizationId, convertedAt }`, dispatched once on commit (`OrganizationConvertedToCompanyEvent`).
  - **Returns** — a return of an order placed while the organization was personal is still a consumer withdrawal after a later conversion (`organizationWasConsumerAt`). The `isPersonalOrganization` dependency of the returns services takes the order's placement time as an optional second argument.
  - To move the converted company's only member out, give a second member the Administrator role first, as for any company.

- 15f5bca: Issue #470 (D-288) — return-case audit entries hold no amount and no free-text reason. A return case is `@OrgScoped`, and the platform audit log is read under `audit_log:read` without Organization reach.

  - `return.settled` no longer records `amount`, `charges` (each charge's cap and approved amount), `recomputedDefaults` (line, from, to) or `lineCeilings` (line, default, ceiling). It records `refundedCharges` (charge kinds), `recomputedDefaultItemIds` and `ceilingBoundItemIds` instead. `resolutionType`, `currency`, `settlementState`, `correctiveInvoice` and the withdrawal flags stay.
  - `return.status_changed` no longer records `reason`. It records `hasReason`. The reason is still passed to the status events. It is no longer stored anywhere.
  - Audit entries written before the upgrade are not rewritten (owner ruling O-4).

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new return entries show no amounts, and a status change no longer shows the reason typed with it. See _Return amounts and reasons leave the platform audit log_ in the upgrade guide.

- 1c3366d: Thirteen `returns` refusals have error codes of their own instead of `VALIDATION_FAILED`, and a
  sentence in English and Polish (issue #625, part of #86). **A caller that matches on
  `VALIDATION_FAILED`, or on the reason in `details.code`, now sees the specific code.** The HTTP
  status is unchanged. Until now the buyer and the operator read the thrower's English sentence
  whatever language they asked for, because the error envelope never replaces the message of
  `VALIDATION_FAILED`.

  | Route                                                                              | Was                                                                                                      | Is                                           | `details`                                                                    |
  | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
  | `POST /api/v1/returns`                                                             | `422 VALIDATION_FAILED`, `details.code` `order_not_completing`                                           | `422 RETURN_ORDER_NOT_ELIGIBLE`              | `orderId`                                                                    |
  | `POST /api/v1/returns`                                                             | `422 VALIDATION_FAILED`, `details.code` `qty_exceeds_returnable`                                         | `422 RETURN_QUANTITY_EXCEEDS_RETURNABLE`     | `orderItemId`, `requested`, `remaining`                                      |
  | `POST /api/v1/returns`, a reason that exists but is switched off                   | `422 VALIDATION_FAILED`, `details.code` `unknown_reason`                                                 | `422 RETURN_REASON_INACTIVE`                 | `reasonId`                                                                   |
  | `POST /api/v1/returns/:id/comments`, `POST /api/v1/admin/returns/:id/comments`     | `409 VALIDATION_FAILED`, `details.code` `case_terminal`                                                  | `409 RETURN_COMMENTS_CLOSED`                 | `returnCaseId`, `statusCode`                                                 |
  | `POST /api/v1/returns/:id/select-delivery-method`, a finished case                 | `409 VALIDATION_FAILED`, `details.code` `case_terminal`                                                  | `409 RETURN_CASE_CLOSED`                     | `returnCaseId`, `statusCode`                                                 |
  | `POST /api/v1/returns/:id/select-delivery-method`, a method not offered            | `422 VALIDATION_FAILED`, `details.code` `method_not_allowed`                                             | `422 RETURN_DELIVERY_METHOD_UNAVAILABLE`     | `returnDeliveryMethodId`                                                     |
  | `POST /api/v1/admin/returns/:id/settlement`                                        | `409 VALIDATION_FAILED`, `details.code` `settlement_in_progress`                                         | `409 RETURN_SETTLEMENT_IN_PROGRESS`          | `orderId`                                                                    |
  | `POST /api/v1/admin/returns/:id/settlement`, a line                                | `422 VALIDATION_FAILED`, `details.code` `refund_exceeds_paid`                                            | `422 RETURN_REFUND_EXCEEDS_PAID`             | `returnCaseItemId`, `requested`, `maximum` (two-decimal strings), `currency` |
  | `POST /api/v1/admin/returns/:id/settlement`, the delivery or the payment surcharge | `422 VALIDATION_FAILED`, `details.code` `refund_exceeds_paid`                                            | `422 RETURN_REFUND_EXCEEDS_PAID`             | `code: 'delivery'` or `'surcharge'`, `requested`, `maximum`, `currency`      |
  | `POST /api/v1/admin/returns/:id/settlement`                                        | `502 VALIDATION_FAILED`, message = the gateway's `failureReason`, `details.code` `gateway_refund_failed` | `502 RETURN_REFUND_GATEWAY_FAILED`           | `settlementState`, `failureReason`, `providerDetails`                        |
  | `POST /api/v1/admin/returns/statuses`                                              | `409 VALIDATION_FAILED`, _Status "X" already exists._                                                    | `409 RETURN_STATUS_CODE_TAKEN`               | `statusCode`                                                                 |
  | `PATCH /api/v1/admin/returns/statuses/:code`                                       | `409 VALIDATION_FAILED`, _Cannot mark "X" terminal while it has outgoing transitions._                   | `409 RETURN_STATUS_TERMINAL_HAS_TRANSITIONS` | `code: 'mark_terminal'`, `statusCode`, `outgoingCount`                       |
  | `PUT /api/v1/admin/returns/transitions`                                            | `422 VALIDATION_FAILED`, _Terminal status "X" cannot have outgoing transitions._                         | `422 RETURN_STATUS_TERMINAL_HAS_TRANSITIONS` | `code: 'add_transition'`, `statusCode`, `toStatusCode`                       |
  | `DELETE /api/v1/admin/returns/statuses/:code`                                      | `409 VALIDATION_FAILED`, _The initial status cannot be deleted._                                         | `409 RETURN_STATUS_NOT_DELETABLE`            | `code: 'initial'`, `statusCode`                                              |
  | `DELETE /api/v1/admin/returns/statuses/:code`                                      | `409 VALIDATION_FAILED`, _Cannot delete status "X" while N case(s) use it._                              | `409 RETURN_STATUS_IN_USE`                   | `statusCode`, `caseCount`                                                    |

  The status code travels as `details.statusCode`, because `details.code` is the slot for a
  refusal's token. The gateway's own words are `details.failureReason` and never the sentence. An
  unknown order line or return line, a reason id that names nothing (`unknown_reason`), a missing
  refund payment method, a blank rejection reason and a transition naming a status that does not
  exist stay `VALIDATION_FAILED`. The thirteen codes are members of `ERROR_CODES` in
  `@endora-commerce/contracts`, declared by the `returns` manifest, and the module's documentation
  page lists them. No setting, permission or migration changes.

- 42a9a4b: One sales-representative reach rule on every admin surface (issue #305, owner ruling 2026-11-07). A sales representative reaches every Organization not governed by another representative — the ones assigned to them (with `organizations:rollup`, their subtrees, the nearest assignment winning) and every Organization nobody is assigned to. `adminTenantScopePort` answers that reach as its complement, computed in one statement per request (`SalesRepAssignmentService.reachOf`), so the tenant-scoped reads and writes of every module, the Organizations list and its pickers, admin search and the Organization screens answer by the same rule. Every module that read the reach as a list of assigned ids now reads it through the platform's helpers.

  `mod-orders`: `resolveAdminOrdersScope` answers `{ allowAll: boolean }` (was `{ allowAll: false, allowedOrganizationIds }`); the list's reach is the ambient tenant context's. `mod-customers`: `ResolveModerationActor` answers `{ adminUserId, isPlatformAdmin }` (was with `allowedOrganizationIds`).

  **Behaviour change on upgrade.** Every sales representative gains the tenant data of every unassigned Organization — members, customers, orders, invoices, carts, returns, quote requests and customer-level settings — and, since no representative can be assigned to a personal Organization, of every B2C customer (confirmed by the owner on 2026-11-08). The Organizations list, its pickers and admin search stop showing Organizations assigned to other representatives. A sales representative with no assignment used to be treated as a platform administrator by the quick-order default-preference routes; they now manage only the Organizations they reach, and a write naming an Organization that does not exist answers `404 NOT_FOUND`. The read-only query in _Upgrading an instance_ ("One sales-representative reach rule on every surface") counts, per representative, what they gain and what leaves their lists.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- fc4585c: The return detail screen's **Reject** action asks for the rejection reason in a dialog instead of
  the browser's `window.prompt()` (issue #311). The reason is a required, multi-line field: an empty
  or whitespace-only reason, or one over 2000 characters, is refused in the dialog before anything is
  sent, and the reason is sent trimmed. **Reject** is destructive and shows a busy state while the
  request runs; an error from the server is shown in the dialog with the reason kept. Cancel and
  Escape close the dialog and return focus to **Reject**. Every string is in the `returns` bundle in
  English and Polish. No API change.
- 4efb051: The module page lists the attachment route and documents that a consumer withdrawal is judged at the order's placement, also after a personal organization becomes a company. Documentation only.
- Updated dependencies [baa0dae]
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
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [097b599]
- Updated dependencies [761d9c4]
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
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [d591709]
- Updated dependencies [577e94c]
- Updated dependencies [e435bad]
- Updated dependencies [7bdf512]
- Updated dependencies [5c148de]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [036865c]
- Updated dependencies [0beb869]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
- Updated dependencies [20cda0c]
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
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [de28088]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/platform@0.111.0
  - @endora-commerce/email-components@0.111.0

## 0.110.0

### Minor Changes

- ed5cf6a: Returns and complaints follow the buyer's organization role (`specs/170-organization-roles/` FR-052 – FR-054, owner ruling OR-11, research R-41). The manifest declares two organization permissions, labelled in English and Polish: `returns.create` ("Create returns and complaints", member-default) and `returns.view_organization` ("View the organization's returns and complaints", not member-default); _Administrator_ holds both. `organizations` joins `dependencies` (it is `nonDeactivatable`, so no operator control is lost).

  Behaviour on the buyer routes:

  - `POST /api/v1/returns` is gated by `organizationPermissionPreHandler(…, 'returns.create')` after `requireCustomer`: a role without it is refused `403 ORGANIZATION_PERMISSION_REQUIRED` before the order is read.
  - `GET /api/v1/orders/:orderId/returnable` and `POST /api/v1/returns` judge the order through `orderReadPort.findByIdForCustomer` instead of comparing the order's placer with the caller: a member holding `orders.view_organization` (or _Administrator_) may start a return from a colleague's order, filed in the starter's name; an order out of reach is still `404`.
  - `GET /api/v1/returns` and `GET /api/v1/returns/:id` widen for a holder of `returns.view_organization` to every case of the Organization (its subtree for a roll-up login); anyone else keeps the cases they filed. The case summary and the operator's row carry `customerAccountId`.
  - Comments, attachments, the delivery-method choice and cancelling stay the filer's (`404` to anyone else) and need no code.

  _Member_ keeps exactly its former reach. An administrator's reach widens on upgrade (owner's answer to Q-R3).

  Shape changes: `ReturnsModuleOptions` gains the required `orderReadPort: OrderReadPort` and `organizationPermissions: OrganizationPermissionPort`; `ReturnCaseServiceDeps` gains the required `orderRead` and `scope: ReturnCaseScope`; `ReturnCaseService.getReturnable`, `.createCase`, `.listForCustomer` and `.getForCustomer` take a `ReturnCustomerContext` (`{ customerAccountId, organizationId, organizationRoleId? }`) where they took a `customerAccountId: string`.

- 6bd2ab7: Issue #876 — a consumer's withdrawal from the whole order refunds the delivery cost and the payment surcharge (Directive 2011/83/EU art. 13(1), Polish Consumer Rights Act art. 32 ust. 1; owner rulings E1–E3 of 2026-11-07). The case that brings back the last unit of a B2C order (its organization `isPersonal`, read through `organizationDetailsPort`) refunds both, besides the goods, when it is a `return` settled with a refund or a credit. A partial case, a complaint, a replacement or repair, and a business customer's return refund neither, and an order with a line not returnable at purchase is never withdrawn in full.

  - Each charge is capped at what was paid for it less what earlier cases refunded. The default is the cap when the case was opened within 14 days of the order's completion or within the channel's longer `returns.free_return_days`, and 0 outside it. A channel set to `0` keeps the 14 days.
  - The settlement takes `deliveryRefundAmount` / `surchargeRefundAmount`. An omitted one settles at the default recomputed under the order's lock. A present one settles exactly as sent, `0` included, when it is within the cap (art. 13(2), a premium delivery). One above the cap is refused `422 refund_exceeds_paid` with nothing written. This deliberately differs from the line amounts, where an amount equal to a default means the default approved. A replacement or a repair has a cap of 0. The admin form sends only an amount the operator edited. The prefill reports `charges` (on a settled case `cap` equals `approved`), the case detail `chargeRefunds`, and the `return.settled` audit entry `charges: { delivery: { cap, approved }, surcharge: { cap, approved } }`.
  - `totalRefundAmount`, the gateway refund, the credit top-up and the corrective invoice's `total` include the charges, and the correction names them (`CorrectiveInvoiceInput.charges`).
  - `returnRefundReadPort.listRefundedCharges` reports what settled returns refunded of each charge.
  - The admin settlement form shows a _Delivery cost_ and a _Payment surcharge_ row when there is something to refund (strings in `mod-i18n`, EN and PL).
  - `Migration20261108T125405ReturnsCaseChargeRefunds` adds `default_delivery_refund`, `approved_delivery_refund`, `default_surcharge_refund` and `approved_surcharge_refund` to `return_cases`, `0.00` by default, with no backfill.

  **Behaviour change on upgrade.** A B2C return that completes a withdrawal now refunds more than the sum of its lines: the settlement form prefills the delivery and the surcharge, and an API client that settles without the two new fields refunds them. Cases settled before the upgrade are not changed and nothing is refunded retroactively (owner ruling E4). To list B2C orders already returned in full whose delivery or surcharge was not refunded, use the query in _A consumer's withdrawal refunds the delivery and the surcharge_ in the upgrade guide. The window that decides the default is counted as the withdrawal period is (#905): from the order's completion, in calendar days of `returns.time_zone`, with a last day on a weekend moved to the Monday.

- 71a7a6a: The free-return window counts calendar days in a new setting, `returns.time_zone` (#905). The setting is an IANA zone name (default `Europe/Warsaw`), can be set per sales channel, and refuses a zone the runtime does not know with `422 VALIDATION_FAILED`. The window now ends at the end of its last day in that zone, and a last day on a Saturday or Sunday moves to the following Monday. It used to end exactly `free_return_days × 24 h` after the anchor, so a case can now be free-return eligible up to a day (or, over a weekend, up to three days) later than before, never earlier. The anchor is the order's completion (`orders.completed_at`, through `OrderReturnContextPort`), no longer its last edit. A new pure module, `domain/withdrawal-period.ts`, derives the consumer's statutory withdrawal period from that anchor: 14 calendar days, the same weekend roll, and a 7-day grace before the withdrawal function closes. An order that has not been completed has not started its period. Nothing reads it yet besides the free-return window; the withdrawal function and its stored in-period flag come in later releases. `isWithinFreeWindow` takes the time zone as a fourth argument.
- 5ff8302: A consumer's withdrawal settles as a refund unless the consumer's consent to another resolution is on record (#905). A `return` filed by a personal Organization while the withdrawal is still possible for the order (the statutory 14 days, the channel's longer free-return window, or the 7-day grace after them) is classified as a consumer withdrawal when it is filed, read through `organizationDetailsPort`; the case detail reports `consumerWithdrawal`. Such a case can no longer be settled as credit, a replacement or a repair until an operator records the consumer's consent to that resolution: the settlement answers `422 RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED` with `details.resolution`. `POST /api/v1/admin/returns/:id/alternative-consent` (`returns:write`) records the consent (resolution, when, and an evidence note) and `DELETE` on the same path revokes it; both are Commands, audited as `return_case.alternative_consent.record` and `.revoke` without the note's text, and both answer `409` (`consent_frozen`) once the case is settled, or `409` (`case_closed`) while it sits in a terminal status of the configured workflow (rejected, cancelled, or one an operator marked terminal), writing nothing. The settlement prefill proposes a refund to the order's own payment method; a refund to another method is accepted and its `return.settled` audit entry records `refundMethodDiffers`. Company returns and complaints are unchanged, and cases filed before this release stay unclassified (`null`) and settle as before. A new migration adds the consumer-withdrawal columns to `return_cases` and creates `return_withdrawal_statements`, which nothing writes yet. The `returns.free_return_days` description now cites Directive 2011/83 art. 9 for the 14 days instead of Directive (EU) 2023/2673. In the admin, the case detail of a consumer withdrawal carries a warning badge and a Consumer withdrawal panel that records, changes or revokes the consent (revoking asks first, because it deletes the evidence note); the settlement form lists the resolutions as radios, marks those that need consent, and offers the refund payment method by name, falling back to the method's id when the payment-method list cannot be read.
- 32b4d0c: **The content of an invoice issued after a return changes** (issue #435). An invoice or proforma issued once a return has been settled, while the order has no invoice yet, now lists only what the buyer kept: each order line is invoiced at its ordered quantity less the quantity of the order's settled `return`-kind cases resolved with a refund or a credit — whether or not the money has been paid out — and a line returned in full is left off. The discount line carries only the kept goods' share: the order's `discountTotal` less the discount those cases carried back with their refunds (as recorded at settlement), left off when nothing remains. Before, every order line and the whole discount were invoiced, so the amount due included goods the buyer had returned. Replacement, repair and complaint cases change no line; the delivery and payment-surcharge lines, the per-rate VAT on the sum of the nets and `paidTotal` (captured − refunded) are unchanged; an invoice for an order refunded in full is still refused with `422 INVOICE_ORDER_REFUNDED` (a proforma is not). With `returns` switched off, every line is invoiced as before. Invoices already issued are not touched.

  **A default return refund can differ by one cent from before.** For an order placed under the per-rate VAT method, the default refund of a case is now the drop in the value of the goods kept — what was left paid less VAT per rate on the nets kept after the case, net of the discount the kept part carries — instead of the value of the returned units on their own, so the kept-lines invoice equals what is left paid to the cent. Example: 3 × 10.01 at 23 % (36.94) refunds 12.32 for one unit, not 12.31. All of an order's returns together still refund exactly what was paid, and a cent an earlier case refunded under the previous rule is absorbed by the next case on the same order. Orders placed before 0.108.0 keep their rule. This is not a breaking change.

  `ReturnRefundReadPort` (`returnRefundReadPort`, owned by `@endora-commerce/mod-returns`) gains `listReturnedQuantities(orderId)`, returning the new `OrderReturnedQuantity` (`{ orderItemId, quantity, discount }`) from `@endora-commerce/contracts`. The change is additive for a consumer of the port; an implementation of `ReturnRefundReadPort` outside `@endora-commerce/mod-returns` adds the method.

  An invoice for an order **returned in full** before it was invoiced — every product line back through settled returns and no delivery or payment surcharge kept — is refused with the existing `422 INVOICE_ORDER_REFUNDED`, whatever the state of the refund (issued, waiting for a person, or waiting for the gateway's webhook); a proforma is not refused. The error carries `details.reason` (`refunded_in_full` or `returned_in_full`), its message (`errors.INVOICE_ORDER_REFUNDED`) now covers both causes, and automatic issuance skips such an order and logs the cause. When the delivery or the surcharge is kept, the invoice lists only that line.

  Issuing an invoice now holds the order's returns lock, the one `@endora-commerce/mod-returns` takes to create and to settle a case, so an invoice is never drawn from a return being settled; it waits, and answers `409 VERSION_CONFLICT` (`details.code: settlement_in_progress`), retryable, after 15 s. The key is the new `returnCaseOrderLockKey(orderId)` in `@endora-commerce/contracts`. A return line whose default refund is 0.00 because its discount share takes its whole value now carries that discount back, so the invoice's discount line no longer keeps it. None of this is breaking. `@endora-commerce/mod-i18n` adds the sentence for `errors.VERSION_CONFLICT.settlement_in_progress` in English and Polish.

- 7ce9b8a: **Behaviour change for API clients** — the saved views of the admin Returns list follow the rules
  of the order, product and quote request lists' saved views (#312), and the Returns list gains the
  _Saved views_ control.

  `GET`/`POST /api/v1/admin/returns/list-views` and `PATCH`/`DELETE /api/v1/admin/returns/list-views/:id`
  stay gated by `returns:read`, and change as follows:

  - **`PATCH` and `DELETE` with an id that is not a UUID answer `404 NOT_FOUND`** (was `500 INTERNAL`).
  - **Another admin's private view answers `404 NOT_FOUND`** on `PATCH` and `DELETE` (was `403 FORBIDDEN`),
    so a view the caller may not see is indistinguishable from one that does not exist.
  - **A shared view can be changed or deleted by its owner or by a platform admin** — an admin whose
    access is not restricted to a set of organizations. Anyone else gets `403 FORBIDDEN` (before, only
    the owner could).
  - **Names are stricter**: trimmed before they are stored, 1–160 characters (was 1–200, untrimmed, so
    `"   "` was accepted), and without control or format characters; a name breaking these answers
    `400 VALIDATION_FAILED`.
  - **New `409 RETURN_SAVED_VIEW_NAME_TAKEN`** on `POST`, and on a `PATCH` that changes the name, when the
    view's owner already holds a view on the return list whose name differs only by letter case or
    surrounding spaces. The message is translated (English and Polish). Two admins may each use a name.
  - **Size caps** — `filters` at most 8 KB of JSON (UTF-8), `visibleColumns` at most 64 entries of at
    most 64 characters, `sort.field` at most 64 characters; over a cap answers `400 VALIDATION_FAILED`.
  - **`shared` is required on `POST`** (was optional, defaulting to `false`), as on the other lists;
    `sort` stays required.
  - **List items and write answers carry `ownerAdminUserId`, `ownedByCaller` and `canModify`**, and the
    list is ordered by name (was by creation time).
  - **`DELETE` answers `{ "data": { "deleted": "<id>" } }`** (was `{ "data": { "ok": true } }`).

  Views saved before this release are kept exactly as stored — a blank name, a name over 160
  characters or two names of one owner sharing a key included. No migration rewrites them: they are
  listed as they are, a `PATCH` that leaves the name alone is never refused for it, and renaming one
  must meet the rules above.

  `@endora-commerce/contracts`: `returnSavedViewSortSchema`, `returnSavedViewSchema`,
  `ReturnSavedViewDto`, `returnSavedViewCreateSchema` and `returnSavedViewUpdateSchema` are removed.
  Use `createReturnSavedViewRequestSchema` and `updateReturnSavedViewRequestSchema` (with the types
  `CreateReturnSavedViewRequest` and `UpdateReturnSavedViewRequest`) for the requests, and the shared
  `savedListViewSchema` / `SavedListView` for a view. `ERROR_CODES.RETURN_SAVED_VIEW_NAME_TAKEN` is new.

### Patch Changes

- 45c9893: The organization role form, on the storefront and in the admin Roles tab, heads the Addresses, Carts, Orders, Quote Requests and Returns permission groups in the reader's language. The five modules now ship `module.name` in English and Polish ("Adresy", "Koszyki", "Zamówienia", "Zapytania ofertowe", "Zwroty"); before this, Polish pages showed the English manifest name.
- 75b053f: A customer record read by an id that is not a UUID answers `404` with the route's own not-found code, exactly as a well-formed id that names nothing does, instead of `500` (issue #753). This covers `GET /api/v1/orders/:id` (`ORDER_NOT_FOUND`), `GET /api/v1/returns/:id`, `GET /api/v1/quote-requests/:id`, `GET /api/v1/shopping-lists/:id` and `GET /api/v1/organization/carts/:id` (`NOT_FOUND`), and every other route that reads its record through the same lookup.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- ead3ee3: The default refund of a return is now recomputed at settlement, from the cases already settled
  (issue #875). The kept state is the return cases settled with a refund or a credit: a case that was
  rejected, replaced or repaired takes nothing off it, and a complaint never enters it (issue #874).
  A complaint settled with money is a price reduction of goods the buyer keeps, so it counts only
  against what is left paid for the order and against the line it names. A case settled out of the
  order it was opened in, or after an earlier case was rejected, therefore refunds what leaves the
  kept-lines invoice and the corrected invoice equal to what is left paid, to the cent.

  The figure an open case shows is provisional until settlement and may move by a cent or two. The
  settlement prefill previews the recomputed figure. An approved amount equal to a default the case
  showed settles at the recomputed default; a lower amount is kept as typed; a higher one is refused
  with `422 VALIDATION_FAILED` (`refund_exceeds_paid`) and nothing written.

  No order line refunds more than it was paid. A complaint and the returns of its line are bounded
  by the line's value, and only the unabsorbed part of the complaint money lowers what is left paid
  for the order. A return after a complaint gets its full default until that bound binds; the figure
  shown when the case is opened is already bounded. The operator lowers the amount by hand
  when the unit the complaint compensated is the one coming back. The
  stored default stays the value of the goods that came back. The `return.settled` audit entry
  records `recomputedDefaults` and `lineCeilings` when either applies.

  `ReturnSettlementService` takes `orderContext` (`OrderReturnContextPort`) in its dependencies;
  `returnsModule` wires it from the options it already receives. A settlement whose order cannot be
  read is refused with `404 NOT_FOUND` before anything happens; a switched-off `orders` still answers
  `503 MODULE_DISABLED`.

- ca120cc: Every settings group a module declares now has a translated heading on the Settings screen (#884). Each module's bundle gains `settingGroups.<group code>.name` in English and Polish, so a Polish operator no longer reads group headings such as _Orders_, _Carts_ or _Security / MFA_ in English. `@endora-commerce/mod-admin-notifications` and `@endora-commerce/mod-shipments` ship translation bundles for the first time: their manifests declare `i18n: { bundlesDir: 'i18n' }` and their tarballs carry `i18n/`.
- a3502c0: A complaint refunded or credited after the order was invoiced is now documented as a price
  reduction, not as goods coming back (issue #885, product-owner ruling of 2026-11-07). The
  settlement sends its lines with `basis: 'price_reduction'`, no discount and the case's RMA number.
  The correction credits the approved amount at the line's VAT rate on a line stored with quantity 0
  and named in the document's language, _Obniżka ceny (reklamacja RMA-…): product_
  (`invoices.lines.priceReduction`, or `lines.priceReductionUnreferenced` without an RMA number). It
  credits no discount, and it does not lower the quantity a later return of the line is credited
  from. A complaint resolved by replacement or repair still issues no correction.

  The provider refuses, before any money moves, a price-reduction line that carries a discount
  (`422 VALIDATION_FAILED`, `price_reduction_carries_discount`) and a correction that credits more
  goods at one VAT rate than the invoice still charges there (`422 VALIDATION_FAILED`,
  `correction_exceeds_rate_remaining`, with `taxRate`, `remaining` and `vatRatePercent`; the operator
  sentence is in `@endora-commerce/mod-i18n`). The `invoice.corrected` audit entry records
  `priceReductionLines`.

  Wire `CorrectiveInvoiceProvider`'s new last constructor argument, `{ translate, language }`, to name
  the line; without it the line is named in English.

  A complaint refunded before the order was invoiced is unchanged: the invoice still lists the goods
  in full and shows the complaint refund as amount due.

- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [86e8761]
- Updated dependencies [9bfb0b8]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [bf1cc2d]
- Updated dependencies [ff60e93]
- Updated dependencies [6f19230]
- Updated dependencies [06cf85b]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [248bf1b]
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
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
- Updated dependencies [6bd2ab7]
- Updated dependencies [a3502c0]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [fc7db4c]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [6d1d284]
- Updated dependencies [974be57]
- Updated dependencies [99c075e]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/platform@0.110.0
  - @endora-commerce/admin-kit@0.110.0
  - @endora-commerce/email-components@0.110.0

## 0.109.0

### Patch Changes

- c73366c: The command-palette actions of `credentials`, `orders`, `organizations`, `quick_order` and `returns` keep only English `keywords` in their manifests; their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #560). A Polish operator finds the same screens by the same words. The template-variable samples `order.shippingAddressText` (`order_confirmation`) and `statusLabel` (`new_org_registration`) are English in the manifest and carry their Polish form under a `sampleValueKey`.
- 5114576: An invoice's `paidTotal` deducts every refund made before it was issued, each once: what `payments` recorded, plus the issued refunds of the order's settled returns that never pass through `payments` — a credit-limit top-up, and a money refund of an order not paid through a gateway — and an order an operator marked `refunded` counts as refunded everything received — its total with nothing captured, what was captured otherwise — taken as the larger of the recorded refunds and what was received, never their sum. An order refunded in full that way is not invoiced (`422 INVOICE_ORDER_REFUNDED`). `@endora-commerce/mod-returns` publishes the new `returnRefundReadPort` (`ReturnRefundReadPort`, `OrderReturnRefund` in `@endora-commerce/contracts`), which `@endora-commerce/mod-invoices` reads as a `degrades-without` dependency.

  `InvoiceDetail.amountDue` is now `max(0, grossTotal − paidTotal)` and never negative, and the new required `InvoiceDetail.overpayment` is `max(0, paidTotal − grossTotal)`. The invoice PDF's totals block prints it as _Nadpłata_ (`showOverpayment`, `labelOverpayment`), the admin invoice screen as _Overpayment_, and `{{var invoice.overpayment}}` is a new merge field. A consumer that built an `InvoiceDetail` by hand adds the field.

- Updated dependencies [42b1038]
- Updated dependencies [5d192d3]
- Updated dependencies [9b45768]
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [c3165da]
- Updated dependencies [0e33ca9]
- Updated dependencies [e64ed74]
- Updated dependencies [e03e6a9]
- Updated dependencies [50338a6]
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
- Updated dependencies [a166cfd]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [42189ce]
- Updated dependencies [d9053a7]
- Updated dependencies [23489bf]
- Updated dependencies [f40ce92]
- Updated dependencies [55864a1]
- Updated dependencies [ed85493]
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
  - @endora-commerce/contracts@0.109.0
  - @endora-commerce/email-components@0.109.0

## 0.108.0

### Minor Changes

- 0bd5a2b: Returns honour the per-line returnable flag recorded at purchase; complaints stay unrestricted.

  - **Behaviour change for API clients.** `GET /api/v1/orders/:orderId/returnable` gives each line `returnable` and, when it may not be returned, `notReturnableReason: 'product_not_returnable'`. **`eligible: false` with the new reason `no_returnable_lines` still allows a complaint** — `eligible` answers for `return`-kind cases only.
  - `POST /api/v1/returns` with `kind: 'return'` naming a line recorded as not returnable is refused with `422 RETURN_LINE_NOT_RETURNABLE` (`details.productName`, `orderItemIds[]`, `lines[]`). Complaints are never restricted.
  - **Behaviour change — a complaint on a non-returnable line refunds nothing by default.** A `complaint` line recorded as not returnable at purchase is stored with `approvedRefundAmount` `0`; its `defaultRefundAmount` stays the amount paid (the settlement cap). The admin settlement form now pre-fills each line from its stored approved amount rather than from the amount paid, and the case view marks such a line **Not returnable at purchase** (`mod-i18n` `core` key `returns.detail.notReturnableAtPurchase`, English and Polish). The case detail's items carry `returnableAtPurchase`, read through `OrderReturnContextPort`.
  - **Duplicate order lines in one request are summed** per order line, for both kinds, and checked against the remaining quantity (`qty_exceeds_returnable`). An unknown line is reported before any quantity error.
  - Lines of orders placed before this release carry no recorded value and count as returnable. **FR-034: products default to not returnable, so lines of orders placed after the upgrade are not returnable until their products are marked** in the catalogue (Bulk edit → Returnable); orders placed before the upgrade are unaffected.
  - New bundle sentence `errors.RETURN_LINE_NOT_RETURNABLE` in English and Polish.

- 357a13d: A return's default refunds are cumulative over the order's live cases (issue #417, review of PR #423). For each group of what the order charged — a VAT rate of an order placed under the per-rate method, a line of an order placed before it — a case refunds the group's amount for everything returned so far, this case included, minus what earlier returns already refunded in it; capped at what remains of the order's stored products total. No sequence of returns refunds more than was paid (two returns of 1 × 1.07 at 23 % refund 1.32 + 1.31 = 2.63, not 2.64), and a return that completes the order refunds exactly what it charged. Only returnable lines enter the rule; a non-returnable complaint line gets its own amount as the cap an operator may approve up to. What was paid is read from the order's stored figures (`OrderReturnContext.vatMethod`, `productsPaidTotal`, each line's stored `lineTotal`), never recomputed. `defaultRefunds` is replaced by `caseDefaultRefunds`.
- cabb2a0: Return refunds account for the order-level discount, include complaints, and are created one at a time per order (issue #417, review of PR #423).

  - **The discount**: an order takes its discount off the gross, so a return refunds the goods less the share of the discount they carried — shared over the order's rate groups (lines, for an order placed before 0.108.0) by their amounts, and carried in proportion to what came back. A full return of an order that captured 83.00 for 100.00 net + 23.00 VAT − 50.00 discount + 10.00 delivery refunds 73.00, where it refunded 123.00. Each line records the discount its default refund carries (new column `return_case_items.default_discount_amount`, migration `Migration20261024T174052ReturnsCaseItemDiscount`, default 0), and the settlement passes it to the correction in proportion to the amount approved (new `carriedDiscount`).
  - **Complaints**: a complaint on a line that was not returnable enters the same cumulative accounting and the same cap, so a return and a complaint can no longer refund more than was paid (0.08 against 0.07). `caseDefaultRefunds` answers `{ refund, discount }` per line and takes the order's `discountTotal`.
  - **The target**: a case that completes the order — every unit of every line back, returned or complained about — refunds exactly what remains of the stored products total (subtotal + tax − discount); for an order placed before 0.108.0 that may be a cent off the sum of its stored line totals, and the money charged decides. The correction credits exactly that refund.
  - **Concurrency**: creating a case takes a transaction-scoped advisory lock keyed by the order and reads the order's earlier cases once, inside that transaction, so two cases created at once no longer both see none (three simultaneous returns of the last unit created three cases).

- a4a677b: A return case's default refunds follow the one VAT method (owner ruling of 2026-10-24, issue #417; new `defaultRefunds`): the returned nets — net unit price × returned quantity — with VAT per rate on their sum, rounded once, and each line its net plus its share. A full return refunds exactly what the invoice charged for those lines (9.05 × 3 at 8 % is 29.32, where the paid unit gross × 3 was 29.31); a partial return applies the same rule to the returned quantity. `defaultRefundForQuantity` is removed.

### Patch Changes

- 7a9678c: Refund amounts are computed in exact decimal arithmetic (issue #417). An approved amount is rounded half-up on its decimal digits (new `approvedAmount`) before it is capped, summed and stored: a typed 1.005 was the refund 1.00. `exceedsCap` compares the amount at the two places it would be stored at, so 100.005 against a 100.00 cap is refused, where the half-cent tolerance on doubles let it through; `defaultRefundForQuantity` and `sumApproved` are exact. A return delivery method's `returnCost` is stored half-up.
- cb35881: A settlement refunds and corrects one set of lines, and the settlements of one order run one at a time (issue #417, review of PR #423).

  - **`@endora-commerce/mod-returns`**: the settlement's total covers every line of the case — a line the request leaves out counts at its stored `approvedRefundAmount`, as the correction already did — so a request naming one of two discounted lines no longer refunds 113.00 while its correction credits 246.00 of goods (46.00 VAT) less 20.00 of discount. A settlement takes the same per-order advisory lock as case creation, on a connection of its own, so two cases of one order settled at once no longer both read the same earlier corrections (2 × 0.03 at 23 % credited 0.02 VAT of the 0.01 invoiced). One that waits more than 15 seconds answers `409` (`details.code: settlement_in_progress`) with nothing moved.
  - **`@endora-commerce/mod-invoices`**: `correctionAmounts` credits the goods at `amount + discount` and the discount back only when the correction credits exactly what its lines add up to; any other total is credited as goods in line order, with no discount line.

- a4cd906: A correction that cannot be made never follows money that moved (issue #417, review of PR #423).

  - `CorrectiveInvoicePort` gains `validateCorrection(input)` (`@endora-commerce/contracts`): it refuses, writing nothing, what `createCorrection` would refuse for the same input. `invoices` implements both from one preparation step.
  - The returns settlement builds its correction once and validates it **before** the refund or the credit top-up; a refusal leaves the case in `received` with nothing moved. With `invoices` switched off, a settlement asking for a correction is refused before the credit, where it used to credit first and refuse after.
  - A cancelled correction no longer counts against the cap or the cumulative nets of later corrections.

- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
- Updated dependencies [291ec86]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
- Updated dependencies [c8aa175]
- Updated dependencies [1284428]
- Updated dependencies [1df7a5e]
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [e47b84b]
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
- Updated dependencies [cc98507]
- Updated dependencies [ced7b20]
- Updated dependencies [f3598cd]
- Updated dependencies [6177c81]
- Updated dependencies [2effab9]
- Updated dependencies [c8b20f6]
- Updated dependencies [29180cd]
- Updated dependencies [0f09369]
- Updated dependencies [52884d6]
- Updated dependencies [0071cd7]
- Updated dependencies [3e949eb]
- Updated dependencies [403ccc1]
- Updated dependencies [2b8bd26]
- Updated dependencies [8a2fc1b]
- Updated dependencies [ec14b96]
- Updated dependencies [a4cd906]
- Updated dependencies [3a9dc6e]
- Updated dependencies [5bddd11]
- Updated dependencies [5bddd11]
- Updated dependencies [4a05f32]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/platform@0.108.0
  - @endora-commerce/admin-kit@0.108.0
  - @endora-commerce/email-components@0.108.0

## 0.107.0

### Patch Changes

- Updated dependencies [97d24cf]
- Updated dependencies [fcf4d09]
- Updated dependencies [09e72a3]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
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
  - @endora-commerce/platform@0.107.0
  - @endora-commerce/email-components@0.107.0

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
  - @endora-commerce/email-components@0.106.0

## 0.105.0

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

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [202f0d9]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [79bd849]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [bdb823b]
- Updated dependencies [8d4440f]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [82ca6dd]
- Updated dependencies [38e8818]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0
  - @endora-commerce/platform@0.105.0
  - @endora-commerce/admin-kit@0.105.0
  - @endora-commerce/email-components@0.105.0

## 0.104.0

### Patch Changes

- Updated dependencies [32775d5]
- Updated dependencies [2f95785]
- Updated dependencies [32775d5]
- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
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
  - @endora-commerce/platform@0.104.0
  - @endora-commerce/email-components@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/email-components@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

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
- Updated dependencies [11c0962]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/email-components@0.103.0
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Patch Changes

- 489a0b6: Documentation: migrations are now named by the file that actually ships. The pages cited
  migrations by a retired numbering (`024_settings_init.ts`, "migration 102", `080_returns_init.ts`
  and others), which matches no file in any package. Each reference now gives the real
  timestamped filename, such as `20260611T140346_catalog_product_value_overrides_init.ts`, and
  says which module owns it where that is a different module. The organizations page also no
  longer claims that the `suspended` → `blocked` migration writes an audit-log entry: it writes
  an explanatory `blocked_reason` on each remapped row.
- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [255b60b]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/email-components@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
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
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0
  - @endora-commerce/email-components@0.101.0

## 0.100.2

### Patch Changes

- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2
  - @endora-commerce/email-components@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1
  - @endora-commerce/email-components@0.100.1

## 0.9.8

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.9.7

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0
  - @endora-commerce/admin-kit@0.9.7
  - @endora-commerce/platform@0.13.3

## 0.9.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.9.5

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
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [67dfca3]
- Updated dependencies [f89d305]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0
  - @endora-commerce/admin-kit@0.9.5
  - @endora-commerce/email-components@0.9.5
  - @endora-commerce/platform@0.13.1

## 0.9.4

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

## 0.9.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3

## 0.9.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2

## 0.9.1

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
  - @endora-commerce/admin-kit@0.9.1
  - @endora-commerce/email-components@0.9.1
  - @endora-commerce/platform@0.11.1

## 0.9.0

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

## 0.8.2

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2

## 0.8.1

### Patch Changes

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [e6f053a]
- Updated dependencies [6c8d958]
- Updated dependencies [30430d1]
- Updated dependencies [6bd9ae9]
- Updated dependencies [c1d281f]
- Updated dependencies [bd596a9]
- Updated dependencies [def780b]
- Updated dependencies [97f9233]
- Updated dependencies [8e86e55]
- Updated dependencies [2fe0b8d]
- Updated dependencies [ee80d6b]
- Updated dependencies [52c2bfd]
  - @endora-commerce/platform@0.9.0
  - @endora-commerce/contracts@0.9.0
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

- 686cd9d: Removed `ReturnsBridge` from `@endora-commerce/mod-returns/backend`, and with it every
  name a composition root had to contribute for this module.

  The bridge carried eight members and none of them was a composition's answer to give.
  `orderContext`, `paymentRefund`, `correctiveInvoice` and `creditTopup` were forwarders
  onto `orderReturnContextPort`, `paymentRefundPort`, `correctiveInvoicePort` and
  `creditTopupPort`; the module resolves those four itself now, with `lazyPort`, and
  declares each edge in its manifest — `orders` and `customer_accounts` in `dependencies`,
  and `payments`, `invoices` and `credit_limits` as `refuses-without`
  `nonBindingDependencies`, because settling a return is a choice among resolutions and
  switching one owner off must stop that resolution rather than the module.
  `resolveCustomerEmail` is `customer_accounts`' published `customerAccountReadPort`,
  `resolveChannelLanguage` is a read of the platform's own `SalesChannel`, and
  `resolveCustomerAccountId` / `resolveAdminUserId` are the platform's own
  `customerAccountIdResolver` and `adminContextResolver` under a second pair of names.

  **If you contributed `returnsBridge`**, delete the contribution: the container name is
  read by nobody and registering it now does nothing. There is no replacement to write.
  Make sure the composition registers `customerAccountIdResolver` and
  `adminContextResolver` — `@endora-commerce/platform`'s `composeApp` contributes both, so
  a platform-composed deployment already has them.

  `ReturnCommentNotifier` and `ReturnCommentServiceDeps.notifier` are removed in the same
  change. The optional notifier was declared, guarded and supplied by nobody — `plugin.ts`
  builds `ReturnCommentService` with `emFactory` and `graphService` and no third member —
  so its body was unreachable. Sending on a customer-visible comment is a product decision
  that has not been taken; when it is, it takes a notifier a composition really supplies.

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
- Updated dependencies [fb2659a]
- Updated dependencies [9eb0cb6]
- Updated dependencies [7e80824]
- Updated dependencies [e1748da]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [6521134]
- Updated dependencies [089d2d4]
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
  - @endora-commerce/email-components@0.8.0

## 0.7.0

### Minor Changes

- 196fbfa: Six modules ship their admin surfaces, and the delivery-methods list becomes a zone its
  carriers contribute to.

  **New `./admin` subpath on six packages.** `@endora-commerce/mod-seo`,
  `mod-taxes`, `mod-credit-limits`, `mod-delivery-methods`, `mod-megamenu` and `mod-returns`
  each export `contributions` — an `AdminContributions` object — from
  `@endora-commerce/mod-<id>/admin`. Every component is a dynamic-import factory, so a
  consumer's bundler emits one chunk per screen. The routes are unchanged: `/seo`, `/taxes`,
  `/credit-limits`, `/delivery-methods`, `/megamenu` plus `/megamenu/:id`, and `/returns`
  plus its four sub-screens.

  Three things a consumer has to know about that half:
  - **The subpath needs a build.** `./admin` resolves at `dist/admin/index.js`, emitted by
    each package's new `tsconfig.ui.json`; a checkout that has not run
    `pnpm run build:packages` cannot resolve it.
  - **`@endora-commerce/admin-kit` and `react` become peer dependencies of all six.** The kit
    is where every screen's design-system import resolves, and `react` is peered rather than
    depended on so the application resolves one copy.
  - **Each package now ships an `i18n/` bundle carrying its own `nav.*.label`.** The sidebar
    label is module-relative — `nav.seo.label`, `nav.taxes.label`, `nav.creditLimits.label`,
    `nav.deliveryMethods.label`, `nav.megamenu.label`, `nav.returns.label` — resolved in the
    module's own namespace instead of the shared `core` one.

  **New in `@endora-commerce/contracts`:**
  - `AdminZoneNameSchema` gains `'delivery_method.list.integrations'`, the first member whose
    host is not the product editor, with `DeliveryMethodIntegrationsZoneProps` (empty: the
    host renders one card per shipping integration and has no identifier to name one by) and
    its `AdminZonePropsMap` entry.
  - `KnownIconNameSchema` gains `'Newspaper'`, which `megamenu`'s sidebar entry names now
    that it declares its own row rather than importing the glyph.

  **New in `@endora-commerce/admin-kit`:** `DeliveryMethodIntegrationsZoneProps` is re-exported
  from `./contributions`, and `resolveIcon('Newspaper')` answers.

  **`mod-dhl-parcel` and `mod-inpost` each gain a zone contribution**, on the `./admin`
  subpath they already had:

  ```ts
  zoneComponent(
    'delivery_method.list.integrations',
    () => import('./zones/DeliveryMethodIntegrationCard.js'),
    {
      weight: 100,
      requiredPermission: 'dhl_parcel:read',
    },
  );
  ```

  `delivery_methods` used to render both cards itself, with each carrier's title, description,
  route and permission code written into its own file. A third carrier now needs no edit to a
  file its author does not own, and the presence gate, the permission gate and the ordering are
  the zone renderer's.

  Nothing is removed and no existing export changes shape, so a consumer of any package's
  `./backend`, `./migrations` or root subpath is unaffected.

- 661e80d: Fourteen new packages: the **second** batch of modules to leave `backend/src/modules/`
  (feature 080, T040b). Five moved one at a time, then ten together; these fourteen are the
  same shape as the ten, and the properties below hold fourteen times over.

  **One changeset, not fourteen**, for the reason batch one gives: a changeset is written for
  the consumer of a package, and a package that did not exist a moment ago has no upgrader to
  instruct. What genuinely differs per package is its layer inventory, and that is the table.

  Every subpath is compiled output (D-164); none has a root wildcard; each package's `.` is
  its `manifest.ts`, where the generated manifest index reads the module's identity, its
  `dependencies`, its permission codes, its command-palette actions, its settings and its
  activation control.

  | Package                                     | Subpaths                         | Entities                                                                                                                                                                                                                                                                                                                                       | Migrations | Ships          |
  | ------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------- |
  | `@endora-commerce/mod-admin-notifications`  | `.`, `./backend`, `./migrations` | `AdminNotificationRead`, `AdminNotification`                                                                                                                                                                                                                                                                                                   | 1          | `dist`         |
  | `@endora-commerce/mod-api-keys`             | `.`, `./backend`, `./migrations` | `ApiKey`                                                                                                                                                                                                                                                                                                                                       | 1          | `dist`         |
  | `@endora-commerce/mod-linkedin-ads`         | `.`, `./backend`, `./migrations` | `LinkedInConversionMapping`                                                                                                                                                                                                                                                                                                                    | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-sales-channels`       | `.`, `./backend`                 | —                                                                                                                                                                                                                                                                                                                                              | —          | `dist`, `i18n` |
  | `@endora-commerce/mod-shopping-lists`       | `.`, `./backend`, `./migrations` | `ShoppingListItem`, `ShoppingList`                                                                                                                                                                                                                                                                                                             | 2          | `dist`         |
  | `@endora-commerce/mod-delivery-methods`     | `.`, `./backend`, `./migrations` | `DeliveryMethod`                                                                                                                                                                                                                                                                                                                               | 2          | `dist`         |
  | `@endora-commerce/mod-prompt-actions`       | `.`, `./backend`, `./migrations` | `PromptActionRequest`                                                                                                                                                                                                                                                                                                                          | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-mfa`                  | `.`, `./backend`, `./migrations` | `MfaEnrolment`, `MfaOrganizationPolicy`, `MfaRecoveryCode`, `MfaSocialIdentity`                                                                                                                                                                                                                                                                | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-webhooks`             | `.`, `./backend`, `./migrations` | `WebhookDelivery`, `Webhook`                                                                                                                                                                                                                                                                                                                   | 3          | `dist`         |
  | `@endora-commerce/mod-transactional-emails` | `.`, `./backend`, `./migrations` | `EmailBlockSalesChannel`, `EmailBlock`, `EmailTemplateSalesChannel`, `EmailTemplate`, `TransactionalEmailContent`, `TransactionalEmail`                                                                                                                                                                                                        | 2          | `dist`, `i18n` |
  | `@endora-commerce/mod-cms`                  | `.`, `./backend`, `./migrations` | `CmsBlock`, `CmsHookBlockAttachment`, `CmsHook`, `CmsPage`, `CmsTemplate`                                                                                                                                                                                                                                                                      | 2          | `dist`, `i18n` |
  | `@endora-commerce/mod-pwa`                  | `.`, `./backend`, `./migrations` | `PushMessageDelivery`, `PushMessage`, `PushSubscription`, `PwaIconRendition`                                                                                                                                                                                                                                                                   | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-newsletter`           | `.`, `./backend`, `./migrations` | `NewsletterAutomationRun`, `NewsletterAutomation`, `NewsletterCampaignSubscriber`, `NewsletterCampaign`, `NewsletterCustomField`, `NewsletterEmailBlockSalesChannel`, `NewsletterEmailBlock`, `NewsletterEngagementEvent`, `NewsletterSendRecord`, `NewsletterSubscriberTag`, `NewsletterSubscriber`, `NewsletterSuppression`, `NewsletterTag` | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-returns`              | `.`, `./backend`, `./migrations` | `Refund`, `ReturnCaseAttachment`, `ReturnCaseComment`, `ReturnCaseItem`, `ReturnCase`, `ReturnDeliveryMethod`, `ReturnListSavedView`, `ReturnReason`, `ReturnShipment`, `ReturnStatusTransition`, `ReturnStatus`                                                                                                                               | 2          | `dist`, `i18n` |

  **`./backend` publishes `registerModule(ctx)` and an `entities` array, and no entity class by
  name** (D-168) — type-only exports included, which this batch measured rather than assumed:
  two packages published their entities' row types so the dev seed could name them, and
  `module-package-entity-surface.test.ts` refused both, in as many words — _"that is the one
  thing that makes a foreign module's `import type { … }` compile"_. The exports are gone and
  the seed takes each class off the published array by name.

  **One of the fourteen owns no table and says so with an empty array rather than by
  omission.** `@endora-commerce/mod-sales-channels` exports `entities: readonly never[] = []`.
  The distinction is not cosmetic: the platform's package loader answers a _missing_ export
  with `[]`, so "this module has no table" and "somebody forgot the array" would otherwise
  arrive as one silence, whose only symptom is a query against a table nobody created.

  **One package publishes a type on `./backend` that is not an entity**, and it is there
  because a composition root has to name a contribution it supplies:
  `@endora-commerce/mod-shopping-lists` re-exports `ShoppingListService`. A root cannot reach
  a package's internal file — `rootDir` makes a relative specifier into `packages/` TS6059
  even for an `import type` — so a contribution shape has to be on a published subpath or it
  is unnameable.

  **Two packages declare a `@fastify/*` dependency nothing imports.**
  `@endora-commerce/mod-mfa` peers on `@fastify/cookie` and `@endora-commerce/mod-pwa` on
  `@fastify/multipart`, because `reply.setCookie`, `request.isMultipart()` and
  `request.file()` are declaration-merging augmentations rather than imports. Inside the
  application those arrived ambiently through the host's own dependency; a package compiles
  against its own manifest, where an unnamed dependency does not exist. Both write
  `import type {} from '@fastify/…'`, which is type-only: the plugin is still the host's to
  register.

  **`@endora-commerce/mod-newsletter` and `@endora-commerce/mod-pwa` also carry a companion
  `@types/*` in `devDependencies`** — `@types/nodemailer` and `@types/web-push` — which the
  manifest generator now derives. Nothing imports a `@types` package; the compiler finds it
  through `node_modules/@types`, which inside a package is the package's own declaration, so
  a module importing a JS-only library did not build until this landed.

### Patch Changes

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
- Updated dependencies [81726cf]
- Updated dependencies [1ba52e1]
- Updated dependencies [86359f8]
- Updated dependencies [b0df9c1]
- Updated dependencies [4ed4b84]
- Updated dependencies [4db867c]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [04cba90]
- Updated dependencies [fbf1bf8]
- Updated dependencies [469a5f4]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [cc9c2f4]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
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
- Updated dependencies [9ce0b40]
- Updated dependencies [07b2715]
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
- Updated dependencies [1f4475e]
- Updated dependencies [ce1d197]
- Updated dependencies [028d8b4]
- Updated dependencies [81f4b08]
- Updated dependencies [31975ca]
- Updated dependencies [e1465e0]
- Updated dependencies [a92d972]
- Updated dependencies [e7bbadc]
- Updated dependencies [a84ad28]
- Updated dependencies [a47dcc8]
- Updated dependencies [a47dcc8]
- Updated dependencies [31975ca]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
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
  - @endora-commerce/email-components@0.7.0
  - @endora-commerce/platform@0.7.0
